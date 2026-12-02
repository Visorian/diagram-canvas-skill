import {
  Position,
  type HandleBounds,
  type InternalNodeBase,
  type NodeDragItem,
  type Viewport,
  type XYDragParams,
} from "@xyflow/system";
import type { CSSProperties, InjectionKey } from "vue";

export interface Point {
  x: number;
  y: number;
}

// A node of a fixed size. Background nodes, such as group boxes, sit behind the edges, let input
// through to the pane and have no handles.
export interface FlowNode<T = unknown> {
  id: string;
  type: string;
  position: Point;
  width: number;
  height: number;
  data: T;
  selected?: boolean;
  background?: boolean;
  zIndex?: number;
}

export interface FlowEdge<T = unknown> {
  id: string;
  source: string;
  target: string;
  data: T;
  label?: string;
  animated?: boolean;
  class?: string;
  selected?: boolean;
  // A closed arrow at the target; its size scales with the stroke width.
  marker: { color: string; size: number };
  style?: CSSProperties;
  labelStyle?: CSSProperties;
  // Width of the invisible stroke that catches clicks.
  interactionWidth?: number;
}

// An edge leaves its source at the bottom center and enters its target at the top center.
export interface EdgeEnds<N extends FlowNode> {
  source: N;
  target: N;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  // Position of the edge in the list of edges.
  index: number;
}

// `leader` is an extra path, such as a line from a label set off the edge to the edge.
export interface EdgeRoute {
  path: string;
  labelX: number;
  labelY: number;
  leader?: string;
}

export type EdgeRouter<N extends FlowNode, E extends FlowEdge> = (
  edge: E,
  ends: EdgeEnds<N>,
  nodes: readonly N[],
) => EdgeRoute;

export interface FitOptions {
  // The nodes to fit; all by default.
  ids?: string[];
  // Room around the nodes, as a share of their size.
  padding: number;
  maxZoom: number;
  duration?: number;
  // Height of the visible part of the canvas, from its top; the whole canvas by default.
  height?: number;
}

export interface FlowApi {
  viewport(): Viewport;
  setCenter(x: number, y: number, options: { zoom: number; duration?: number }): void;
  fitView(options: FitOptions): void;
  // Converts a point in client coordinates to canvas coordinates.
  screenToFlow(point: Point): Point;
}

// What the canvas shares with its nodes.
export interface FlowContext {
  draggable(): boolean;
  connectable(): boolean;
  dragStore: XYDragParams["getStoreItems"];
  dragStart(): void;
  dragStop(items: Map<string, NodeDragItem>): void;
  connect(event: MouseEvent | TouchEvent, handle: HandleBounds): void;
  nodeEvent(kind: "click" | "dblclick" | "contextmenu", id: string, event: MouseEvent): void;
}

export const flowKey: InjectionKey<FlowContext> = Symbol("flow");

// Class prefix and id the xyflow helpers use to find handles in the DOM.
export const lib = "xy";
export const flowId = "flow";

const handleSize = 10;

// Every foreground node has a target handle centered on its top border and a source handle centered
// on its bottom border; the handles' styles in flow.css match.
export function handlesOf({ id, width, height }: FlowNode): HandleBounds[] {
  const x = width / 2 - handleSize / 2;
  const size = { nodeId: id, x, width: handleSize, height: handleSize };
  return [
    { ...size, id: "top", type: "target", position: Position.Top, y: -handleSize / 2 },
    {
      ...size,
      id: "bottom",
      type: "source",
      position: Position.Bottom,
      y: height - handleSize / 2,
    },
  ];
}

// The node as the xyflow drag and connection helpers see it.
export function toInternalNode(node: FlowNode): InternalNodeBase {
  const { id, position, width, height, selected, background, zIndex = 0 } = node;
  const userNode = {
    id,
    position,
    data: {},
    width,
    height,
    selected,
    measured: { width, height },
    ...(background && { draggable: false, connectable: false }),
  };
  const handles = background ? undefined : handlesOf(node);
  return {
    ...userNode,
    internals: {
      positionAbsolute: position,
      z: zIndex,
      userNode,
      isParent: false,
      handleBounds: handles && {
        source: handles.filter((handle) => handle.type === "source"),
        target: handles.filter((handle) => handle.type === "target"),
      },
    },
  };
}
