<script setup lang="ts">
import { XYDrag } from '@xyflow/system'
import type { XYDragInstance } from '@xyflow/system'
import { computed, inject, onUnmounted, useTemplateRef, watchPostEffect } from 'vue'

import { flowId, flowKey, handlesOf } from './types'
import type { FlowNode } from './types'

const props = defineProps<{ node: FlowNode }>()
defineSlots<{ default: () => unknown }>()
const flow = inject(flowKey)
if (!flow) {
  throw new Error('FlowNode renders only inside FlowCanvas')
}
const element = useTemplateRef('element')

const draggable = computed(() => !props.node.background && flow.draggable())
const handles = computed(() =>
  !props.node.background && flow.connectable() ? handlesOf(props.node) : [],
)

// xyflow's drag helper moves the node and pans near the canvas edges. Without it, dragging a node
// pans the canvas, like dragging the pane.
let drag: XYDragInstance | undefined
watchPostEffect(() => {
  const domNode = element.value
  if (domNode && draggable.value) {
    drag ??= XYDrag({
      getStoreItems: flow.dragStore,
      onDragStart: () => flow.dragStart(),
      onDragStop: (_event, items) => flow.dragStop(items),
    })
    drag.update({ domNode, nodeId: props.node.id, noDragClassName: 'nodrag' })
  } else {
    drag?.destroy()
    drag = undefined
  }
})
onUnmounted(() => drag?.destroy())
</script>

<template>
  <div
    ref="element"
    class="xy-flow__node"
    :class="{
      selected: node.selected,
      background: node.background,
      draggable,
      nopan: draggable,
    }"
    :data-id="node.id"
    :style="{
      width: `${node.width}px`,
      height: `${node.height}px`,
      transform: `translate(${node.position.x}px, ${node.position.y}px)`,
      zIndex: node.zIndex,
    }"
    @click="flow.nodeEvent('click', node.id, $event)"
    @dblclick="flow.nodeEvent('dblclick', node.id, $event)"
    @contextmenu="flow.nodeEvent('contextmenu', node.id, $event)"
  >
    <slot />
    <div
      v-for="handle in handles"
      :key="handle.type"
      class="xy-flow__handle nodrag nopan connectable connectableend"
      :class="[handle.type, handle.position]"
      :data-id="`${flowId}-${node.id}-${handle.id}-${handle.type}`"
      :data-nodeid="node.id"
      :data-handleid="handle.id"
      @mousedown="flow.connect($event, handle)"
      @touchstart.passive="flow.connect($event, handle)"
    />
  </div>
</template>
