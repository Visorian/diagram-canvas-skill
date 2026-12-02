<script setup lang="ts" generic="N extends FlowNode, E extends FlowEdge">
// A canvas on xyflow's framework-free core: its pan and zoom, node drag and connection helpers do the
// input handling, and Vue renders nodes and edges. Nodes have fixed sizes, so nothing is measured.
import {
  ConnectionMode,
  PanOnScrollMode,
  Position,
  XYHandle,
  XYPanZoom,
  getBezierPath,
  getBoundsOfRects,
  getSmoothStepPath,
  getViewportForBounds,
  infiniteExtent,
  panBy as panViewportBy,
  pointToRendererPoint,
} from '@xyflow/system'
import type {
  ConnectionInProgress,
  HandleBounds,
  NodeDragItem,
  PanZoomInstance,
  Transform,
  XYPosition,
} from '@xyflow/system'
import {
  computed,
  onMounted,
  onUnmounted,
  provide,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'

import FlowNodeView from './FlowNode.vue'
import { flowId, flowKey, lib, toInternalNode } from './types'
import type { EdgeEnds, EdgeRoute, EdgeRouter, FlowApi, FlowEdge, FlowNode, Point } from './types'

import './flow.css'

const props = withDefaults(
  defineProps<{
    nodes: N[]
    edges: E[]
    route?: EdgeRouter<N, E>
    nodesDraggable?: boolean
    nodesConnectable?: boolean
    minZoom?: number
    maxZoom?: number
  }>(),
  { route: undefined, nodesDraggable: true, nodesConnectable: true, minZoom: 0.5, maxZoom: 2 },
)

const emit = defineEmits<{
  init: [api: FlowApi]
  // The user starts panning or zooming.
  moveStart: []
  nodeClick: [id: string, event: MouseEvent]
  nodeDoubleClick: [id: string, event: MouseEvent]
  nodeContextMenu: [id: string, event: MouseEvent]
  edgeClick: [id: string, event: MouseEvent]
  edgeDoubleClick: [id: string, event: MouseEvent]
  edgeContextMenu: [id: string, event: MouseEvent]
  paneClick: [event: MouseEvent]
  paneDoubleClick: [event: MouseEvent]
  paneContextMenu: [event: MouseEvent]
  nodeDragStop: [moved: { id: string; position: Point }[]]
  connect: [connection: { source: string; target: string }]
}>()

defineSlots<{ node: (props: { node: N }) => unknown }>()

const root = useTemplateRef('root')
const transform = shallowRef<Transform>([0, 0, 1])
const panning = ref(false)

// Dragged nodes keep their new positions until the next `nodes` arrive, which have them.
const dragged = shallowRef(new Map<string, XYPosition>())
let dragging = false
watch(
  () => props.nodes,
  () => {
    if (!dragging && dragged.value.size > 0) {
      dragged.value = new Map()
    }
  },
)
const placed = computed(() =>
  props.nodes.map((node) => {
    const position = dragged.value.get(node.id)
    return position ? { ...node, position } : node
  }),
)
const byId = computed(() => new Map(placed.value.map((node) => [node.id, node])))
const nodeLookup = computed(
  () => new Map(placed.value.map((node) => [node.id, toInternalNode(node)])),
)
const backgroundNodes = computed(() => placed.value.filter((node) => node.background))
const foregroundNodes = computed(() => placed.value.filter((node) => !node.background))

const smoothStep = (_edge: E, ends: EdgeEnds<N>): EdgeRoute => {
  const [path, labelX, labelY] = getSmoothStepPath({
    ...ends,
    sourcePosition: Position.Bottom,
    targetPosition: Position.Top,
  })
  return { path, labelX, labelY }
}
const markerId = ({ color, size }: FlowEdge['marker']) =>
  `${lib}-arrow-${color.replaceAll(/[^\da-z]/giu, '')}-${size}`
const drawnEdges = computed(() =>
  props.edges.flatMap((edge, index) => {
    const source = byId.value.get(edge.source)
    const target = byId.value.get(edge.target)
    if (!source || !target) {
      return []
    }
    const ends: EdgeEnds<N> = {
      source,
      target,
      sourceX: source.position.x + source.width / 2,
      sourceY: source.position.y + source.height,
      targetX: target.position.x + target.width / 2,
      targetY: target.position.y,
      index,
    }
    const route = (props.route ?? smoothStep)(edge, ends, placed.value)
    return [{ edge, route, marker: markerId(edge.marker) }]
  }),
)
const markers = computed(() => [
  ...new Map(props.edges.map(({ marker }) => [markerId(marker), marker])).entries(),
])
const labels = computed(() => drawnEdges.value.filter(({ edge }) => edge.label))

let panZoom: PanZoomInstance | undefined
const size = () => ({ width: root.value?.clientWidth ?? 0, height: root.value?.clientHeight ?? 0 })
const panBy = (delta: XYPosition) =>
  panViewportBy({
    delta,
    panZoom: panZoom ?? null,
    transform: transform.value,
    translateExtent: infiniteExtent,
    ...size(),
  })

// The connection the user is drawing from a handle.
const connection = shallowRef<ConnectionInProgress>()
function connectionLine(drawn: ConnectionInProgress): string {
  // `to` is relative to the canvas element, `from` in canvas coordinates.
  const to = pointToRendererPoint(drawn.to, transform.value)
  const [path] = getBezierPath({
    sourceX: drawn.from.x,
    sourceY: drawn.from.y,
    sourcePosition: drawn.fromPosition,
    targetX: to.x,
    targetY: to.y,
    targetPosition: drawn.toPosition,
  })
  return path
}
const connectionPath = computed(() => connection.value && connectionLine(connection.value))

function updatePanZoom() {
  panZoom?.update({
    noWheelClassName: 'nowheel',
    noPanClassName: 'nopan',
    preventScrolling: true,
    panOnScroll: false,
    panOnDrag: true,
    panOnScrollMode: PanOnScrollMode.Free,
    panOnScrollSpeed: 0.5,
    userSelectionActive: false,
    zoomOnPinch: true,
    zoomOnScroll: true,
    zoomOnDoubleClick: false,
    zoomActivationKeyPressed: false,
    lib,
    onTransformChange: (next) => (transform.value = next),
    connectionInProgress: connection.value !== undefined,
    paneDragThreshold: 1,
  })
}
watch(() => connection.value !== undefined, updatePanZoom)

const api: FlowApi = {
  viewport: () => {
    const [x, y, zoom] = transform.value
    return { x, y, zoom }
  },
  setCenter: (x, y, { zoom, duration }) => {
    const { width, height } = size()
    void panZoom?.setViewport(
      { x: width / 2 - x * zoom, y: height / 2 - y * zoom, zoom },
      { duration },
    )
  },
  fitView: ({ ids, padding, maxZoom, duration, height }) => {
    const nodes = ids ? placed.value.filter((node) => ids.includes(node.id)) : placed.value
    if (!panZoom || nodes.length === 0) {
      return
    }
    const bounds = nodes
      .map(({ position: { x, y }, width, height: nodeHeight }) => ({
        x,
        y,
        width,
        height: nodeHeight,
      }))
      .reduce((all, rect) => getBoundsOfRects(all, rect))
    // The padding is a share of the nodes' size, around them.
    const padded = {
      x: bounds.x - (bounds.width * padding) / 2,
      y: bounds.y - (bounds.height * padding) / 2,
      width: bounds.width * (1 + padding),
      height: bounds.height * (1 + padding),
    }
    const canvas = size()
    const viewport = getViewportForBounds(
      padded,
      canvas.width,
      height ?? canvas.height,
      props.minZoom,
      maxZoom,
    )
    void panZoom.setViewport(viewport, { duration })
  },
  screenToFlow: ({ x, y }) => {
    const rect = root.value?.getBoundingClientRect()
    return pointToRendererPoint(
      { x: x - (rect?.left ?? 0), y: y - (rect?.top ?? 0) },
      transform.value,
    )
  },
}

provide(flowKey, {
  draggable: () => props.nodesDraggable,
  connectable: () => props.nodesConnectable,
  dragStore: () => ({
    nodes: [],
    nodeLookup: nodeLookup.value,
    edges: [],
    nodeExtent: infiniteExtent,
    snapGrid: [1, 1],
    snapToGrid: false,
    nodeOrigin: [0, 0],
    multiSelectionActive: false,
    domNode: root.value,
    transform: transform.value,
    autoPanOnNodeDrag: true,
    nodesDraggable: props.nodesDraggable,
    selectNodesOnDrag: false,
    nodeDragThreshold: 1,
    panBy,
    unselectNodesAndEdges: () => {
      // The app owns the selection, which stays while another node is dragged.
    },
    updateNodePositions: (items, moving) => {
      // A drag ends with `moving` false, also when xyflow aborts it without a stop, e.g. when a
      // second finger touches the screen.
      dragging = moving === true
      const next = new Map(dragged.value)
      for (const [id, { position }] of items) {
        next.set(id, { ...position })
      }
      dragged.value = next
    },
  }),
  dragStart: () => (dragging = true),
  dragStop: (items: Map<string, NodeDragItem>) => {
    dragging = false
    emit(
      'nodeDragStop',
      [...items.values()].map(({ id, position }) => ({ id, position })),
    )
  },
  connect: (event: MouseEvent | TouchEvent, handle: HandleBounds) => {
    if ((event instanceof MouseEvent && event.button !== 0) || !root.value) {
      return
    }
    if (!(event.currentTarget instanceof Element)) {
      return
    }
    XYHandle.onPointerDown(event, {
      autoPanOnConnect: true,
      connectionMode: ConnectionMode.Loose,
      connectionRadius: 20,
      domNode: root.value,
      handleId: handle.id ?? null,
      nodeId: handle.nodeId,
      isTarget: handle.type === 'target',
      nodeLookup: nodeLookup.value,
      lib,
      flowId,
      panBy,
      updateConnection: (state) => (connection.value = state.inProgress ? state : undefined),
      cancelConnection: () => (connection.value = undefined),
      onConnect: ({ source, target }) => emit('connect', { source, target }),
      getTransform: () => transform.value,
      getFromHandle: () => connection.value?.fromHandle ?? null,
      handleDomNode: event.currentTarget,
    })
  },
  nodeEvent: (kind, id, event) => {
    if (kind === 'click') {
      emit('nodeClick', id, event)
    } else if (kind === 'dblclick') {
      emit('nodeDoubleClick', id, event)
    } else {
      emit('nodeContextMenu', id, event)
    }
  },
})

onMounted(() => {
  if (!root.value) {
    return
  }
  panZoom = XYPanZoom({
    domNode: root.value,
    minZoom: props.minZoom,
    maxZoom: props.maxZoom,
    translateExtent: infiniteExtent,
    viewport: { x: 0, y: 0, zoom: 1 },
    onDraggingChange: (value) => (panning.value = value),
    onPanZoomStart: () => emit('moveStart'),
  })
  updatePanZoom()
  emit('init', api)
})
onUnmounted(() => panZoom?.destroy())
</script>

<template>
  <div ref="root" class="xy-flow">
    <div
      class="xy-flow__pane"
      :class="{ dragging: panning }"
      @click="emit('paneClick', $event)"
      @dblclick="emit('paneDoubleClick', $event)"
      @contextmenu="emit('paneContextMenu', $event)"
    />
    <!-- `xyflow__viewport` is the class xyflow's helpers look for. -->
    <div
      class="xy-flow__viewport xyflow__viewport"
      :style="{
        transform: `translate(${transform[0]}px, ${transform[1]}px) scale(${transform[2]})`,
      }"
    >
      <FlowNodeView v-for="node in backgroundNodes" :key="node.id" :node>
        <slot name="node" :node />
      </FlowNodeView>
      <svg class="xy-flow__edges">
        <defs>
          <marker
            v-for="[id, { color, size: markerSize }] in markers"
            :id
            :key="id"
            viewBox="-10 -10 20 20"
            refX="0"
            refY="0"
            :markerWidth="markerSize"
            :markerHeight="markerSize"
            markerUnits="strokeWidth"
            orient="auto-start-reverse"
          >
            <polyline
              :stroke="color"
              :fill="color"
              stroke-width="1"
              stroke-linecap="round"
              stroke-linejoin="round"
              points="-5,-4 0,0 -5,4 -5,-4"
            />
          </marker>
        </defs>
        <g
          v-for="{ edge, route: drawn, marker } in drawnEdges"
          :key="edge.id"
          class="xy-flow__edge"
          :class="[edge.class, { animated: edge.animated, selected: edge.selected }]"
          :data-id="edge.id"
          @click="emit('edgeClick', edge.id, $event)"
          @dblclick="emit('edgeDoubleClick', edge.id, $event)"
          @contextmenu="emit('edgeContextMenu', edge.id, $event)"
        >
          <path v-if="drawn.leader" class="xy-flow__edge-leader" :d="drawn.leader" />
          <path
            class="xy-flow__edge-path"
            :d="drawn.path"
            :style="edge.style"
            :marker-end="`url(#${marker})`"
          />
          <path
            class="xy-flow__edge-interaction"
            :d="drawn.path"
            :stroke-width="edge.interactionWidth ?? 20"
          />
        </g>
      </svg>
      <div
        v-for="{ edge, route: drawn } in labels"
        :key="edge.id"
        class="xy-flow__edge-label"
        :class="{ selected: edge.selected }"
        :style="[
          { transform: `translate(${drawn.labelX}px, ${drawn.labelY}px) translate(-50%, -50%)` },
          edge.labelStyle,
        ]"
        @click="emit('edgeClick', edge.id, $event)"
        @dblclick="emit('edgeDoubleClick', edge.id, $event)"
        @contextmenu="emit('edgeContextMenu', edge.id, $event)"
      >
        {{ edge.label }}
      </div>
      <FlowNodeView v-for="node in foregroundNodes" :key="node.id" :node>
        <slot name="node" :node />
      </FlowNodeView>
      <svg v-if="connectionPath" class="xy-flow__connection">
        <path class="xy-flow__connection-path" :d="connectionPath" />
      </svg>
    </div>
  </div>
</template>
