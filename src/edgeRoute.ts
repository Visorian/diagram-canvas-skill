import { Position, getSmoothStepPath } from "@xyflow/system";
import { step } from "./diagram/connections";
import type { Connection } from "./diagram/layout";
import { roundedPath } from "./diagram/scene";
import type { EdgeEnds, EdgeRoute, FlowEdge, FlowNode } from "./flow/types";

export interface EdgeData {
  connection?: Connection;
  step?: number;
  offset?: number;
  leader?: number;
}

const gap = 20;
const channelOffset = 24;
const radius = 8;

type Point = [x: number, y: number];

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const centerX = ({ position: { x }, width }: FlowNode) => x + width / 2;

const placedAt = ({ position: { x, y } }: FlowNode, [placedX, placedY]: Point) =>
  Math.abs(x - placedX) < 1 && Math.abs(y - placedY) < 1;

// Node boxes shrunk by a pixel, so segments that only touch a node's border don't count as hits.
// Group boxes are only a background. All edges of a render share the node list, so its boxes are
// computed once.
const boxCache = new WeakMap<readonly FlowNode[], Box[]>();
function boxesOf(nodes: readonly FlowNode[]) {
  let boxes = boxCache.get(nodes);
  if (!boxes) {
    boxes = nodes
      .filter((node) => node.type === "diagram")
      .map(({ position: { x, y }, width, height }) => ({
        left: x + 1,
        right: x + width - 1,
        top: y + 1,
        bottom: y + height - 1,
      }));
    boxCache.set(nodes, boxes);
  }
  return boxes;
}

const crossesNode = (boxes: Box[], [x1, y1]: Point, [x2, y2]: Point) =>
  boxes.some(
    (box) =>
      Math.max(x1, x2) > box.left &&
      Math.min(x1, x2) < box.right &&
      Math.max(y1, y2) > box.top &&
      Math.min(y1, y2) < box.bottom,
  );
const isClear = (boxes: Box[], points: Point[]) =>
  points.every((point, index) => index === 0 || !crossesNode(boxes, points[index - 1]!, point));

// The auto layout's connection holds while both ends sit where it placed them and nothing moved
// into it.
function laidOut(
  { source, target, label, data }: FlowEdge<EdgeData>,
  ends: EdgeEnds<FlowNode>,
  boxes: Box[],
): EdgeRoute | undefined {
  if (data.step !== undefined) {
    const route = step(
      centerX(ends.source),
      centerX(ends.target),
      data.step,
      label ?? "",
      source === target,
    );
    return { path: roundedPath(route.points), labelX: route.label[0], labelY: route.label[1] };
  }
  const connection = data.connection;
  if (!connection) return undefined;
  if (!placedAt(ends.source, connection.source) || !placedAt(ends.target, connection.target)) {
    return undefined;
  }
  if (!isClear(boxes, connection.points)) return undefined;
  const [labelX, labelY] = connection.label;
  return {
    path: roundedPath(connection.points),
    labelX,
    labelY,
    ...(data.leader !== undefined && { leader: `M${labelX},${data.leader} V${labelY}` }),
  };
}

// Smooth step edge that avoids nodes. In a sequence, an edge runs across its row at `step`, between
// the nodes' timelines wherever the nodes are. Elsewhere it follows the connection the auto layout
// drew for it while its ends stay where the layout placed them. Otherwise, when the plain smooth
// step would cut through a node, and for back edges to a node above, the edge leaves through the
// gap below its source, follows the nearest free vertical channel and enters its target from the
// gap above it; `offset` moves both ends sideways, which keeps parallel edges apart. A label off the
// connection gets a leader from `leader`, the height where it meets the connection.
export function routeEdge(
  edge: FlowEdge<EdgeData>,
  ends: EdgeEnds<FlowNode>,
  nodes: readonly FlowNode[],
): EdgeRoute {
  const boxes = boxesOf(nodes);
  const laid = laidOut(edge, ends, boxes);
  if (laid) return laid;
  const offset = edge.data.offset ?? 0;
  const { sourceY, targetY } = ends;
  const [sourceX, targetX] = [ends.sourceX + offset, ends.targetX + offset];
  const middle = (sourceY + targetY) / 2;
  if (
    targetY > sourceY &&
    isClear(boxes, [
      [sourceX, sourceY],
      [sourceX, middle],
      [targetX, middle],
      [targetX, targetY],
    ])
  ) {
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition: Position.Bottom,
      targetX,
      targetY,
      targetPosition: Position.Top,
      borderRadius: radius,
    });
    // Parallel steps share their middle height, so their labels move apart vertically too.
    return { path, labelX, labelY: labelY + offset * 1.5 };
  }
  const below = sourceY + gap;
  const above = targetY - gap;
  const via = (x: number): Point[] => [
    [sourceX, sourceY],
    [sourceX, below],
    [x, below],
    [x, above],
    [targetX, above],
    [targetX, targetY],
  ];
  // Channels run beside the nodes in the edge's vertical range, shifted a little per edge so
  // parallel edges stay apart. The first clear one with the shortest detour wins.
  const shift = ((ends.index % 3) - 1) * 8;
  const inRange = boxes.filter(
    (box) => box.top < Math.max(below, above) && box.bottom > Math.min(below, above),
  );
  const channels = [
    sourceX,
    targetX,
    ...inRange.flatMap((box) => [
      box.left - channelOffset + shift,
      box.right + channelOffset + shift,
    ]),
  ].toSorted(
    (a, b) =>
      Math.abs(sourceX - a) + Math.abs(targetX - a) - Math.abs(sourceX - b) - Math.abs(targetX - b),
  );
  const x =
    channels.find((candidate) => isClear(boxes, via(candidate))) ??
    Math.max(sourceX, targetX, ...inRange.map((box) => box.right)) + channelOffset;
  // The label sits on the last bend above the target, where it is easy to tell apart.
  return { path: roundedPath(via(x)), labelX: (x + targetX) / 2, labelY: above };
}
