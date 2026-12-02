// server/canvas.ts
import { mkdir as mkdir4, writeFile as writeFile3 } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve as resolve3 } from "node:path";
import { parseArgs } from "node:util";
import { brotliDecompressSync } from "node:zlib";

// server/diagrams.ts
import { watch } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";

// src/diagram/notes.ts
var answerPattern = /^\s*→\s*(.+)$/;
var notePattern = /^- (?:\[([ x])\] (?:(>user) )?(?:#([\w-]+) )?)?(?:@([\w-]+(?:->[\w-]+(?:#\d+)?)?) )?(.+)$/;
function parseLine(text) {
  const match = notePattern.exec(text.trim());
  const [, box, forUser, tag, target, body] = match ?? [];
  if (!body)
    return { type: "other", text };
  const note = {
    kind: box === undefined ? "note" : "question",
    text: body,
    done: box === "x"
  };
  if (tag)
    note.tag = tag;
  if (target)
    note.target = target;
  if (forUser && note.kind === "question")
    note.forUser = true;
  return { type: "note", note };
}
function serializeLine(line) {
  if (line.type === "other")
    return line.text;
  const { kind, target, tag, forUser, text, answer, done } = line.note;
  const box = kind === "question" ? `[${done ? "x" : " "}] ${forUser ? ">user " : ""}` : "";
  const answerLine = answer ? `
  → ${answer}` : "";
  return `- ${box}${tag ? `#${tag} ` : ""}${target ? `@${target} ` : ""}${text}${answerLine}`;
}
function parseLines(source) {
  const lines = [];
  for (const text of source === "" ? [] : source.replace(/\n$/, "").split(`
`)) {
    const previous = lines.at(-1);
    const answer = answerPattern.exec(text)?.[1]?.trim();
    if (answer && previous?.type === "note" && previous.note.kind === "question" && previous.note.answer === undefined) {
      previous.note.answer = answer;
      continue;
    }
    lines.push(parseLine(text));
  }
  return lines;
}
var sameNote = (a, b) => a.kind === b.kind && a.target === b.target && a.tag === b.tag && Boolean(a.forUser) === Boolean(b.forUser) && a.text === b.text;
var parseNotes = (source) => parseLines(source).flatMap((line) => line.type === "note" ? [line.note] : []);
function applyNoteOp(source, op) {
  let lines = parseLines(source);
  if (op.type === "add-note") {
    lines.push({ type: "note", note: op.note });
  } else if (op.type === "remove-note") {
    lines = lines.filter((line) => !(line.type === "note" && sameNote(line.note, op.note)));
  } else {
    lines = lines.map((line) => line.type === "note" && sameNote(line.note, op.note) ? { type: "note", note: op.next } : line);
  }
  return lines.length === 0 ? "" : `${lines.map(serializeLine).join(`
`)}
`;
}

// src/diagram/format.ts
var kinds = ["service", "db", "queue", "ext", "ui"];
var layoutKinds = ["flow", "architecture", "sequence"];
var partPattern = /^([\w-]+)(\.txt|\.layout\.json|\.notes\.md|\.marks|\.handoff)$/;
var partNames = (files, suffix) => files.flatMap((file) => {
  const match = partPattern.exec(file);
  return match?.[1] && match[2] === suffix ? [match[1]] : [];
});
var idPattern = String.raw`[\w-]+`;
var edgePattern = new RegExp(String.raw`^(${idPattern})\s*(->|=>)\s*(${idPattern})\s*(?::\s*(.*))?$`);
var nodePattern = new RegExp(String.raw`^(${idPattern})\s*:\s*(.*?)\s*(?:\[(\w+)\])?$`);
var groupPattern = new RegExp(String.raw`^\[\s*(${idPattern})\s*(?::\s*(.*?))?\s*\]$`);
var outerGroupPattern = new RegExp(String.raw`^\[\[\s*(${idPattern})\s*(?::\s*(.*?))?\s*\]\]$`);
var tagPattern = /^# tag: ([\w-]+) (#[\da-fA-F]{6})$/;
var layoutPattern = new RegExp(`^# layout: (${layoutKinds.join("|")})$`);
var edgeId = ({
  source,
  target,
  ordinal
}) => `${source}->${target}${ordinal !== undefined && ordinal > 1 ? `#${ordinal}` : ""}`;
var nodeStatement = ({ id, label, kind }) => `${id}: ${label}${kind === "service" ? "" : ` [${kind}]`}`;
var edgeStatement = ({ source, target, label, animated }) => `${source} ${animated ? "=>" : "->"} ${target}${label ? `: ${label}` : ""}`;
function isKind(value) {
  return kinds.includes(value);
}
function parseLine2(text, lineNumber, errors) {
  const trimmed = text.trim();
  if (trimmed.startsWith("# tag:") && !tagPattern.test(trimmed)) {
    errors.push(`line ${lineNumber}: invalid tag definition`);
  }
  if (trimmed.startsWith("# layout:") && !layoutPattern.test(trimmed)) {
    errors.push(`line ${lineNumber}: unknown layout, use flow, architecture or sequence`);
  }
  if (trimmed === "" || trimmed.startsWith("#"))
    return { type: "other", text };
  const edge = edgePattern.exec(trimmed);
  if (edge?.[1] && edge[3]) {
    const [, source, arrow, target, label = ""] = edge;
    return {
      type: "edge",
      edge: { source, target, label, ...arrow === "=>" && { animated: true } }
    };
  }
  const outer = outerGroupPattern.exec(trimmed);
  if (outer?.[1]) {
    return { type: "group", group: { id: outer[1], label: outer[2] || outer[1], outer: true } };
  }
  const group = groupPattern.exec(trimmed);
  if (group?.[1])
    return { type: "group", group: { id: group[1], label: group[2] || group[1] } };
  const node = nodePattern.exec(trimmed);
  if (node?.[1]) {
    const kind = node[3] ?? "service";
    if (!isKind(kind))
      errors.push(`line ${lineNumber}: unknown kind "${kind}"`);
    const label = node[2] || node[1];
    return { type: "node", node: { id: node[1], label, kind: isKind(kind) ? kind : "service" } };
  }
  errors.push(`line ${lineNumber}: cannot parse "${trimmed}"`);
  return { type: "other", text };
}
function parseLines2(source, errors = []) {
  return source.replace(/\n$/, "").split(`
`).map((text, index) => parseLine2(text, index + 1, errors));
}
function serializeLine2(line) {
  if (line.type === "other")
    return line.text;
  if (line.type === "edge")
    return edgeStatement(line.edge);
  if (line.type === "node")
    return nodeStatement(line.node);
  const { id, label, outer } = line.group;
  const inside = label === id ? id : `${id}: ${label}`;
  return outer ? `[[${inside}]]` : `[${inside}]`;
}
function parseDiagram(source) {
  const errors = [];
  const nodes = new Map;
  const edges = new Map;
  const groups = new Map;
  const tags = new Map;
  const parallels = new Map;
  let layout = "flow";
  let outer;
  let group;
  for (const line of parseLines2(source, errors)) {
    if (line.type === "group") {
      const { id } = line.group;
      if (groups.has(id))
        errors.push(`duplicate group "${id}"`);
      if (line.group.outer)
        outer = id;
      groups.set(id, line.group.outer || outer === undefined ? line.group : { ...line.group, parent: outer });
      group = id;
    } else if (line.type === "node") {
      if (nodes.has(line.node.id))
        errors.push(`duplicate node "${line.node.id}"`);
      nodes.set(line.node.id, group === undefined ? line.node : { ...line.node, group });
    } else if (line.type === "edge") {
      const pair = edgeId({ source: line.edge.source, target: line.edge.target });
      const ordinal = (parallels.get(pair) ?? 0) + 1;
      parallels.set(pair, ordinal);
      const edge = ordinal === 1 ? line.edge : { ...line.edge, ordinal };
      edges.set(edgeId(edge), edge);
    } else {
      const kind = layoutPattern.exec(line.text.trim())?.[1];
      const known = layoutKinds.find((candidate) => candidate === kind);
      if (known)
        layout = known;
      const [, name, color] = tagPattern.exec(line.text.trim()) ?? [];
      if (!name || !color)
        continue;
      if (tags.has(name))
        errors.push(`duplicate tag "${name}"`);
      tags.set(name, { name, color });
    }
  }
  for (const id of groups.keys()) {
    if (nodes.has(id))
      errors.push(`"${id}" is both a node and a group`);
  }
  for (const edge of edges.values()) {
    for (const id of [edge.source, edge.target]) {
      if (!nodes.has(id) && !groups.has(id))
        nodes.set(id, { id, label: id, kind: "service" });
    }
  }
  return {
    layout,
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    groups: [...groups.values()],
    tags: [...tags.values()],
    errors
  };
}
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isId = (value) => typeof value === "string" && new RegExp(`^${idPattern}$`).test(value);
var isTarget = (value) => typeof value === "string" && new RegExp(`^${idPattern}(?:->${idPattern}(?:#\\d+)?)?$`).test(value);
var isOrdinal = (value) => value === undefined || typeof value === "number" && Number.isInteger(value) && value >= 1;
var isText = (value) => typeof value === "string" && !/[\r\n]/.test(value);
var isPosition = (value) => Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number");
var isLayout = (value) => isRecord(value) && Object.values(value).every(isPosition);
function toDiagramFiles(name, parts) {
  let layout = {};
  try {
    layout = JSON.parse(parts[".layout.json"] ?? "{}");
  } catch {}
  return {
    name,
    source: parts[".txt"] ?? "",
    layout: isLayout(layout) ? layout : {},
    notes: parts[".notes.md"] ?? "",
    marks: (parts[".marks"] ?? "").split(`
`).map((mark) => mark.trim()).filter((mark) => mark !== ""),
    ...parts[".handoff"] !== undefined && { handoff: parts[".handoff"].trim() }
  };
}
var isEntryText = (value) => isText(value) && typeof value === "string" && value.trim() !== "";
var isNote = (value) => {
  if (!isRecord(value) || value.kind !== "note" && value.kind !== "question")
    return false;
  const question = value.kind === "question";
  return (value.target === undefined || isTarget(value.target)) && isEntryText(value.text) && (value.tag === undefined || question && isId(value.tag)) && (value.forUser === undefined || question && value.forUser === true) && (value.answer === undefined || question && isEntryText(value.answer)) && typeof value.done === "boolean";
};
function isOp(value) {
  if (!isRecord(value))
    return false;
  const { node, edge } = value;
  switch (value.type) {
    case "upsert-node":
      return isRecord(node) && isId(node.id) && isText(node.label) && typeof node.kind === "string" && isKind(node.kind) && (node.group === undefined || isId(node.group)) && (value.position === undefined || isPosition(value.position));
    case "upsert-edge":
      return isRecord(edge) && isId(edge.source) && isId(edge.target) && isText(edge.label) && (edge.animated === undefined || typeof edge.animated === "boolean") && isOrdinal(edge.ordinal);
    case "remove-node":
      return isId(value.id);
    case "remove-edge":
      return isId(value.source) && isId(value.target) && isOrdinal(value.ordinal);
    case "move":
      return isId(value.id) && isPosition(value.position);
    case "reset-layout":
    case "clear-marks":
      return true;
    case "mark":
      return isTarget(value.target) && typeof value.marked === "boolean";
    case "handoff":
      return value.text === undefined || isText(value.text);
    case "add-note":
    case "remove-note":
      return isNote(value.note);
    case "update-note":
      return isNote(value.note) && isNote(value.next);
    default:
      return false;
  }
}
var isOps = (value) => Array.isArray(value) && value.every(isOp);
function applyOps(state, ops) {
  let lines = parseLines2(state.source);
  let nextLayout = { ...state.layout };
  let { notes } = state;
  let marks = new Set(state.marks);
  let { handoff } = state;
  const lastIndex = (type) => lines.findLastIndex((line) => line.type === type);
  const insertAfterLast = (type, line) => {
    const index = lastIndex(type);
    lines.splice(index === -1 ? lines.length : index + 1, 0, line);
  };
  const edgeLine = ({
    source,
    target,
    ordinal = 1
  }) => {
    let seen = 0;
    return lines.findIndex((line) => line.type === "edge" && line.edge.source === source && line.edge.target === target && ++seen === ordinal);
  };
  const groupAt = (index) => {
    let group;
    for (const line of lines.slice(0, index))
      if (line.type === "group")
        group = line.group.id;
    return group;
  };
  const insertNode = (node) => {
    let group;
    let at;
    lines.forEach((line, index) => {
      if (line.type === "group")
        group = line.group.id;
      if (line.type !== "other" && line.type !== "edge" && group === node.group)
        at = index + 1;
    });
    if (at === undefined && node.group === undefined) {
      const first = lines.findIndex((line) => line.type === "group");
      at = first === -1 ? lines.length : first;
    } else if (at === undefined && node.group !== undefined) {
      const last = lines.at(-1);
      if (!(last?.type === "other" && last.text === ""))
        lines.push({ type: "other", text: "" });
      lines.push({ type: "group", group: { id: node.group, label: node.group } });
    }
    lines.splice(at ?? lines.length, 0, { type: "node", node });
  };
  for (const op of ops) {
    if (op.type === "upsert-node") {
      const index = lines.findIndex((line) => line.type === "node" && line.node.id === op.node.id);
      if (index !== -1 && groupAt(index) === op.node.group) {
        lines[index] = { type: "node", node: op.node };
      } else {
        if (index !== -1) {
          lines.splice(index, 1);
          delete nextLayout[op.node.id];
        }
        insertNode(op.node);
      }
      if (op.position)
        nextLayout[op.node.id] = op.position;
    } else if (op.type === "remove-node") {
      const touches = (edge) => edge.source === op.id || edge.target === op.id;
      for (const line of lines) {
        if (line.type === "edge" && touches(line.edge))
          marks.delete(edgeId(line.edge));
      }
      lines = lines.filter((line) => !(line.type === "node" && line.node.id === op.id) && !(line.type === "edge" && touches(line.edge)));
      delete nextLayout[op.id];
      marks.delete(op.id);
    } else if (op.type === "upsert-edge") {
      const { ordinal, ...edge } = op.edge;
      const index = edgeLine({ ...edge, ordinal });
      if (index === -1)
        insertAfterLast("edge", { type: "edge", edge });
      else
        lines[index] = { type: "edge", edge };
    } else if (op.type === "remove-edge") {
      const index = edgeLine(op);
      if (index !== -1)
        lines.splice(index, 1);
      marks.delete(edgeId(op));
    } else if (op.type === "move") {
      nextLayout[op.id] = op.position;
    } else if (op.type === "reset-layout") {
      nextLayout = {};
    } else if (op.type === "mark") {
      if (op.marked)
        marks.add(op.target);
      else
        marks.delete(op.target);
    } else if (op.type === "clear-marks") {
      marks = new Set;
    } else if (op.type === "handoff") {
      handoff = op.text?.trim();
    } else {
      notes = applyNoteOp(notes, op);
    }
  }
  return {
    source: `${lines.map(serializeLine2).join(`
`)}
`,
    layout: nextLayout,
    notes,
    marks: [...marks],
    ...handoff !== undefined && { handoff }
  };
}

// server/versions.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var run = promisify(execFile);
var isRef = (value) => /^(?:[0-9a-f]{4,40}|HEAD(?:~\d{1,4})?)$/.test(value);
async function listVersions(dir, name) {
  try {
    const { stdout } = await run("git", ["log", "-n", "50", "--format=%H%x1f%cI%x1f%s", "--", `${name}.txt`], { cwd: dir });
    return stdout.split(`
`).filter((line) => line !== "").map((line) => {
      const [ref = "", date = "", subject = ""] = line.split("\x1F");
      return { ref, date, subject };
    });
  } catch {
    return [];
  }
}
async function readVersion(dir, name, ref) {
  const show = async (suffix) => {
    try {
      const { stdout } = await run("git", ["show", `${ref}:./${name}${suffix}`], {
        cwd: dir,
        maxBuffer: 16 * 1024 * 1024
      });
      return stdout;
    } catch {
      return;
    }
  };
  const [source, layout] = await Promise.all([show(".txt"), show(".layout.json")]);
  const files = toDiagramFiles(name, { ".txt": source, ".layout.json": layout });
  return { ref, source: files.source, layout: files.layout };
}

// server/diagrams.ts
var namePattern = /^[\w-]+$/;
var hostName = (host) => {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[(.*)\]$/, "$1");
  } catch {
    return;
  }
};
function isAllowedRequest(request, allowedHosts) {
  const listed = (name) => allowedHosts !== true && allowedHosts.some((allowed) => allowed.startsWith(".") ? `.${name}`.endsWith(allowed) : name === allowed);
  const { host, origin } = request.headers;
  const name = host ? hostName(host) : undefined;
  if (!name)
    return false;
  const hostAllowed = allowedHosts === true || isIP(name) !== 0 || name === "localhost" || name.endsWith(".localhost") || listed(name);
  if (!hostAllowed)
    return false;
  if (origin === undefined)
    return true;
  try {
    const url = new URL(origin);
    return url.host === host || listed(url.hostname);
  } catch {
    return false;
  }
}
async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return;
  }
}
function serializeLayout(layout) {
  const entries = Object.entries(layout).map(([id, [x, y]]) => `  ${JSON.stringify(id)}: [${x}, ${y}]`);
  return entries.length === 0 ? "" : `{
${entries.join(`,
`)}
}
`;
}
var serializeMarks = (marks) => marks.map((mark) => `${mark}
`).join("");
var parts = [
  { suffix: ".txt", serialize: (state) => state.source },
  { suffix: ".layout.json", serialize: (state) => serializeLayout(state.layout) },
  { suffix: ".notes.md", serialize: (state) => state.notes },
  { suffix: ".marks", serialize: (state) => serializeMarks(state.marks) },
  {
    suffix: ".handoff",
    serialize: (state) => state.handoff === undefined ? "" : `${state.handoff}
`
  }
];
function createDiagramsService(dir, allowedHosts = []) {
  const root = resolve(dir);
  const reject = (request, response) => {
    if (isAllowedRequest(request, allowedHosts))
      return false;
    response.statusCode = 403;
    response.end();
    return true;
  };
  const path = (name, suffix) => join(root, `${name}${suffix}`);
  const clients = new Set;
  let watcher;
  let version = 0;
  const nextVersion = () => version = Math.max(version + 1, Date.now());
  const list = async () => {
    await mkdir(root, { recursive: true });
    return partNames(await readdir(root), ".txt");
  };
  const load = async (name) => {
    const stamp = nextVersion();
    const contents = await Promise.all(parts.map(async ({ suffix }) => [suffix, await readOptional(path(name, suffix))]));
    return { ...toDiagramFiles(name, Object.fromEntries(contents)), version: stamp };
  };
  const save = async (name, ops) => {
    const current = await load(name);
    const next = applyOps(current, ops);
    await Promise.all(parts.map(async ({ suffix, serialize }) => {
      const content = serialize(next);
      if (content === serialize(current))
        return;
      if (content === "" && suffix !== ".txt")
        await rm(path(name, suffix), { force: true });
      else
        await writeFile(path(name, suffix), content);
    }));
    return { name, ...next, version: nextVersion() };
  };
  const broadcast = async (name) => {
    if (clients.size === 0)
      return;
    const event = JSON.stringify({ names: await list(), diagram: await load(name) });
    for (const client of clients)
      client.write(`data: ${event}

`);
  };
  const startWatching = async () => {
    await mkdir(root, { recursive: true });
    watcher = watch(root, (_event, file) => {
      const name = file ? partPattern.exec(file)?.[1] : undefined;
      if (name)
        broadcast(name);
    });
  };
  startWatching();
  return {
    root,
    close: () => watcher?.close(),
    events(request, response) {
      if (reject(request, response))
        return;
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      });
      response.write(`: connected

`);
      clients.add(response);
      request.on("close", () => clients.delete(response));
    },
    async api(request, response, url) {
      if (reject(request, response))
        return;
      const [name = "", action, ref] = (url.split("?")[0] ?? "").replace(/^\//, "").split("/").map(decodeURIComponent);
      const send = (status, body) => {
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(body));
      };
      if (name === "")
        return send(200, await list());
      if (!namePattern.test(name))
        return send(400, { error: "invalid diagram name" });
      if (action === "versions")
        return send(200, await listVersions(root, name));
      if (action === "at") {
        if (ref === undefined || !isRef(ref))
          return send(400, { error: "invalid version" });
        return send(200, await readVersion(root, name, ref));
      }
      if (action !== undefined)
        return send(404, { error: "not found" });
      if (request.method !== "POST")
        return send(200, await load(name));
      const ops = JSON.parse(await text(request));
      return isOps(ops) ? send(200, await save(name, ops)) : send(400, { error: "invalid ops" });
    }
  };
}

// server/export.ts
import { readFile as readFile2, readdir as readdir2 } from "node:fs/promises";
import { join as join2 } from "node:path";

// src/diagram/compare.ts
function compare(base, current) {
  const changes = new Map;
  const merge = (currentItems, baseItems, key, differs) => {
    const baseByKey = new Map(baseItems.map((item) => [key(item), item]));
    const currentKeys = new Set(currentItems.map(key));
    for (const item of currentItems) {
      const before = baseByKey.get(key(item));
      if (!before)
        changes.set(key(item), "added");
      else if (differs(before, item))
        changes.set(key(item), "changed");
    }
    const merged = [...currentItems];
    baseItems.forEach((item, index) => {
      if (currentKeys.has(key(item)))
        return;
      changes.set(key(item), "removed");
      const previous = baseItems[index - 1];
      const at = previous === undefined ? 0 : merged.findIndex((other) => key(other) === key(previous)) + 1;
      merged.splice(at, 0, item);
    });
    return merged;
  };
  const nodes = merge(current.diagram.nodes, base.diagram.nodes, (node) => node.id, (a, b) => a.label !== b.label || a.kind !== b.kind || a.group !== b.group);
  const groups = merge(current.diagram.groups, base.diagram.groups, (group) => group.id, (a, b) => a.label !== b.label || Boolean(a.outer) !== Boolean(b.outer) || a.parent !== b.parent);
  const edges = merge(current.diagram.edges, base.diagram.edges, edgeId, (a, b) => a.label !== b.label || Boolean(a.animated) !== Boolean(b.animated));
  const removedPins = Object.entries(base.layout).filter(([id]) => changes.get(id) === "removed");
  return {
    union: { ...current.diagram, nodes, groups, edges, errors: [] },
    changes,
    layout: { ...Object.fromEntries(removedPins), ...current.layout }
  };
}
// src/diagram/connections.ts
var portPitch = 16;
var portInset = 16;
var sidePortPitch = 12;
var sidePortInset = 14;
var trackPitch = 10;
var trackGap = 8;
var passClearance = 12;
var labelCharWidth = 6.2;
var labelPadding = 12;
var labelHeight = 18;
var lineClearance = 6;
function gridConnections(edges, grid) {
  const loops = edges.filter(({ source, target }) => source === target && grid.terminals.has(source));
  const blocked = ({ points }) => crossesNode(points, grid.obstacles);
  let drawn = drawAll(edges, grid, new Set);
  const retry = drawn.filter(blocked).map(({ id }) => id);
  if (retry.length > 0)
    drawn = drawAll(edges, grid, new Set(retry));
  drawn = drawn.filter((connection) => !blocked(connection));
  const labels = placeLabels(drawn, grid);
  const corner = (id) => {
    const { x, y } = grid.terminals.get(id).box;
    return [x, y];
  };
  const connections = Object.fromEntries(drawn.map(({ id, edge, points }) => [
    id,
    { points, label: labels.get(id), source: corner(edge.source), target: corner(edge.target) }
  ]));
  for (const edge of loops) {
    const { box, slot } = grid.terminals.get(edge.source);
    connections[edgeId(edge)] = {
      ...loop(box, slot === "left" ? "left" : "right", edge.label),
      source: corner(edge.source),
      target: corner(edge.source)
    };
  }
  return connections;
}
var loopReach = 36;
var loopSpan = 20;
var labelWidth = (label) => Math.max(label.length, 1) * labelCharWidth + labelPadding;
function loop(box, side, label) {
  const x = side === "right" ? box.x + box.width : box.x;
  const out = side === "right" ? x + loopReach : x - loopReach;
  const y = Math.round(box.y + box.height / 2);
  const beside = out + Math.sign(out - x) * (6 + labelWidth(label) / 2);
  return loopAt(x, out, y, beside);
}
var loopAt = (x, out, y, labelX) => ({
  points: [
    [x, y - loopSpan / 2],
    [out, y - loopSpan / 2],
    [out, y + loopSpan / 2],
    [x, y + loopSpan / 2]
  ],
  label: [Math.round(labelX), y]
});
function step(sourceX, targetX, y, label, isLoop) {
  if (isLoop) {
    const out = sourceX + loopReach;
    return loopAt(sourceX, out, y, out + 6 + labelWidth(label) / 2);
  }
  return {
    points: [
      [sourceX, y],
      [targetX, y]
    ],
    label: [Math.round((sourceX + targetX) / 2), y]
  };
}
function drawAll(edges, grid, viaChannel) {
  const paths = edges.flatMap((edge) => {
    const path = planPath(edge, grid, viaChannel.has(edgeId(edge)));
    return path ? [path] : [];
  });
  const ports = placePorts(paths, grid);
  const walkWith = (path, at) => walk(path, ports.get(`${path.id} source`), ports.get(`${path.id} target`), at);
  const tracks = assignTracks(paths, (path) => walkWith(path, (ref) => channel(grid, ref).at), grid);
  return paths.map((path) => ({
    id: path.id,
    edge: path.edge,
    points: withoutStraightBends(walkWith(path, (ref, index) => tracks.get(trackKey(path, ref, index)) ?? channel(grid, ref).at))
  }));
}
var channel = (grid, ref) => ("horizontal" in ref) ? grid.horizontal[ref.horizontal] : grid.vertical[ref.vertical];
var bottomOf = (box) => box.y + box.height;
var encloses = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y && inner.x + inner.width <= outer.x + outer.width && bottomOf(inner) <= bottomOf(outer);
function planPath(edge, grid, viaChannel) {
  const { source, target } = edge;
  const from = grid.terminals.get(source);
  const to = grid.terminals.get(target);
  if (!from || !to || source === target)
    return;
  if (encloses(from.box, to.box) || encloses(to.box, from.box))
    return;
  const id = edgeId(edge);
  const fromX = from.box.x + from.box.width / 2;
  const toX = to.box.x + to.box.width / 2;
  const toY = to.box.y + to.box.height / 2;
  const path = (sourceSide, targetSide, bends, targetToward = ([x]) => x) => ({ edge, id, sourceSide, targetSide, bends, targetToward });
  const holds = (group, box) => {
    const outer = grid.terminals.get(group)?.box;
    return outer !== undefined && encloses(outer, box);
  };
  const blockers = [
    ...grid.obstacles,
    ...[...grid.headers].filter(([group]) => !holds(group, from.box) && !holds(group, to.box)).map(([, header]) => header)
  ];
  const passes = (x, top, bottom) => blockers.every((box) => bottomOf(box) <= top || box.y >= bottom || x <= box.x - passClearance || x >= box.x + box.width + passClearance);
  const inLine = Math.min(Math.max(fromX, to.box.x + portInset), to.box.x + to.box.width - portInset);
  const byDetour = grid.vertical.map(({ at }, index) => ({ at, index, detour: Math.abs(at - fromX) + Math.abs(at - toX) })).toSorted((a, b) => a.detour - b.detour);
  const across = (sourceSide, targetSide, leaving, entering, [top, bottom]) => {
    if (leaving === entering)
      return path(sourceSide, targetSide, [{ horizontal: entering }, { target: true }]);
    if (!viaChannel && passes(fromX, top, bottom))
      return path(sourceSide, targetSide, [{ horizontal: entering }, { target: true }]);
    if (!viaChannel && passes(inLine, top, bottom))
      return path(sourceSide, targetSide, [{ horizontal: leaving }, { target: true }]);
    const { at, index } = byDetour.find((candidate) => passes(candidate.at, top, bottom)) ?? byDetour[0];
    return path(sourceSide, targetSide, [{ horizontal: leaving }, { vertical: index }, { horizontal: entering }, { target: true }], () => at);
  };
  if (to.rows[0] > from.rows[1]) {
    return across("bottom", "top", from.rows[1] + 1, to.rows[0], [bottomOf(from.box), to.box.y]);
  }
  if (to.rows[1] < from.rows[0] && !grid.flow) {
    return across("top", "bottom", from.rows[0], to.rows[1] + 1, [bottomOf(to.box), from.box.y]);
  }
  if (to.rows[1] < from.rows[0]) {
    const side = to.slot === "single" ? fromX < toX ? "left" : "right" : to.slot;
    const beside = side === "left" ? to.columns[0] : to.columns[1] + 1;
    return path("bottom", side, [{ horizontal: from.rows[1] + 1 }, { vertical: beside }, { target: true }], () => toY);
  }
  const [left, right] = fromX < toX ? [from.box, to.box] : [to.box, from.box];
  const y = Math.round((Math.max(from.box.y, to.box.y) + Math.min(bottomOf(from.box), bottomOf(to.box))) / 2);
  const between = grid.obstacles.some((box) => box.x >= left.x + left.width && box.x + box.width <= right.x && box.y < y + passClearance && bottomOf(box) > y - passClearance);
  if (left.x + left.width <= right.x && !between) {
    return {
      ...path(fromX < toX ? "right" : "left", fromX < toX ? "left" : "right", [
        { midway: true },
        { target: true }
      ]),
      sourceToward: y,
      targetToward: ([, sourceY]) => sourceY
    };
  }
  return path("bottom", "bottom", [
    { horizontal: Math.max(from.rows[1], to.rows[1]) + 1 },
    { target: true }
  ]);
}
function walk(path, start, end, at) {
  const points = [start];
  let [x, y] = start;
  let vertical = along(path.sourceSide) === 0;
  path.bends.forEach((bend, index) => {
    const value = "target" in bend ? end[vertical ? 1 : 0] : ("midway" in bend) ? Math.round((start[0] + end[0]) / 2) : at(bend, index);
    if (vertical)
      y = value;
    else
      x = value;
    points.push([x, y]);
    vertical = !vertical;
  });
  points.push(end);
  return points;
}
var along = (side) => side === "top" || side === "bottom" ? 0 : 1;
function sideSpan(box, side) {
  return along(side) === 0 ? [box.x + portInset, box.x + box.width - portInset] : [box.y + sidePortInset, bottomOf(box) - sidePortInset];
}
function onSide(box, side, position) {
  if (side === "top")
    return [position, box.y];
  if (side === "bottom")
    return [position, bottomOf(box)];
  if (side === "left")
    return [box.x, position];
  return [box.x + box.width, position];
}
function placePorts(paths, grid) {
  const sourceSlot = (path) => fansOut(path) ? `${path.edge.source} ${path.sourceSide}` : `${path.id} source`;
  const box = (id) => grid.terminals.get(id).box;
  const sourceDemands = (toward) => paths.map((path, order) => ({
    slot: sourceSlot(path),
    terminal: path.edge.source,
    box: box(path.edge.source),
    side: path.sourceSide,
    toward: toward(path),
    order
  }));
  const middle = (path) => {
    const [low, high] = sideSpan(box(path.edge.source), path.sourceSide);
    return path.sourceToward ?? (low + high) / 2;
  };
  const sources = spreadPorts(sourceDemands(middle));
  const sourcePort = (path) => onSide(box(path.edge.source), path.sourceSide, sources.get(sourceSlot(path)));
  const placed = spreadPorts([
    ...sourceDemands((path) => sources.get(sourceSlot(path))),
    ...paths.map((path, order) => ({
      slot: `${path.id} target`,
      terminal: path.edge.target,
      box: box(path.edge.target),
      side: path.targetSide,
      toward: path.targetToward(sourcePort(path)),
      order
    }))
  ]);
  return new Map(paths.flatMap((path) => [
    [
      `${path.id} source`,
      onSide(box(path.edge.source), path.sourceSide, placed.get(sourceSlot(path)))
    ],
    [
      `${path.id} target`,
      onSide(box(path.edge.target), path.targetSide, placed.get(`${path.id} target`))
    ]
  ]));
}
function spreadPorts(demands) {
  const positions = new Map;
  const bySide = Map.groupBy(demands, ({ terminal, side }) => `${terminal} ${side}`);
  for (const sideDemands of bySide.values()) {
    const slots = [
      ...new Map(sideDemands.map((demand) => [demand.slot, demand])).values()
    ].toSorted((a, b) => a.toward - b.toward || a.order - b.order);
    const { box, side } = slots[0];
    const [low, high] = sideSpan(box, side);
    const pitch = along(side) === 0 ? portPitch : sidePortPitch;
    const spacing = slots.length > 1 ? Math.min(pitch, (high - low) / (slots.length - 1)) : 0;
    const placed = slots.map(({ toward }) => Math.min(Math.max(toward, low), high));
    for (let index = 1;index < placed.length; index++)
      placed[index] = Math.max(placed[index], placed[index - 1] + spacing);
    placed[placed.length - 1] = Math.min(placed.at(-1), high);
    for (let index = placed.length - 2;index >= 0; index--)
      placed[index] = Math.min(placed[index], placed[index + 1] - spacing);
    slots.forEach(({ slot }, index) => positions.set(slot, Math.round(placed[index])));
  }
  return positions;
}
var fansOut = (path) => along(path.sourceSide) === 0 && (path.edge.ordinal ?? 1) === 1;
function trackKey(path, ref, index) {
  const name = "horizontal" in ref ? `horizontal ${ref.horizontal}` : `vertical ${ref.vertical}`;
  const shared = index === 0 && fansOut(path);
  return `${name} ${shared ? `${path.edge.source} ${path.sourceSide}` : `${path.id} ${index}`}`;
}
function assignTracks(paths, centers, grid) {
  const legs = new Map;
  paths.forEach((path, order) => {
    const points = centers(path);
    path.bends.forEach((bend, index) => {
      if ("target" in bend || "midway" in bend)
        return;
      const axis = "horizontal" in bend ? 0 : 1;
      const [a, b] = [points[index + 1][axis], points[index + 2][axis]];
      if (Math.abs(a - b) < 1)
        return;
      const key = trackKey(path, bend, index);
      const name = key.split(" ", 2).join(" ");
      const inChannel = legs.get(name) ?? new Map;
      const known = inChannel.get(key);
      inChannel.set(key, {
        low: Math.min(a, b, known?.low ?? Infinity),
        high: Math.max(a, b, known?.high ?? -Infinity),
        order: known?.order ?? order
      });
      legs.set(name, inChannel);
    });
  });
  const tracks = new Map;
  for (const [name, inChannel] of legs) {
    const [kind, index] = name.split(" ");
    const { at, room } = channel(grid, kind === "horizontal" ? { horizontal: Number(index) } : { vertical: Number(index) });
    const ends = [];
    const trackOf = new Map;
    for (const [key, leg] of [...inChannel].toSorted(([, a], [, b]) => a.low - b.low || a.order - b.order)) {
      let track = ends.findIndex((end) => end + trackGap <= leg.low);
      if (track === -1)
        track = ends.push(leg.high) - 1;
      else
        ends[track] = leg.high;
      trackOf.set(key, track);
    }
    const count = ends.length;
    const pitch = count > 1 ? Math.min(trackPitch, Math.max(0, room) / (count - 1)) : 0;
    for (const [key, track] of trackOf)
      tracks.set(key, Math.round(at + (track - (count - 1) / 2) * pitch));
  }
  return tracks;
}
function crossesNode(points, obstacles) {
  return points.slice(1).some(([x2, y2], index) => {
    const [x1, y1] = points[index];
    return obstacles.some((box) => Math.max(x1, x2) > box.x + 1 && Math.min(x1, x2) < box.x + box.width - 1 && Math.max(y1, y2) > box.y + 1 && Math.min(y1, y2) < bottomOf(box) - 1);
  });
}
var axisOf = ({ from, to }) => from[0] === to[0] ? 1 : 0;
function extent(segment, axis) {
  const [a, b] = [segment.from[axis], segment.to[axis]];
  return a < b ? [a, b] : [b, a];
}
function uncovered([low, high], covered) {
  const pieces = [];
  let from = low;
  for (const [start, end] of covered.toSorted((a, b) => a[0] - b[0])) {
    if (start > from)
      pieces.push([from, Math.min(start, high)]);
    from = Math.max(from, end);
  }
  if (from < high)
    pieces.push([from, high]);
  return pieces.filter(([start, end]) => end - start > 1);
}
var intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < bottomOf(b) && b.y < bottomOf(a);
function placeLabels(drawn, grid) {
  const segments = drawn.flatMap(({ id, points }) => points.slice(1).map((to, index) => ({ id, from: points[index], to })));
  const taken = [
    ...grid.obstacles.map((box) => ({
      x: box.x - 4,
      y: box.y - 4,
      width: box.width + 8,
      height: box.height + 8
    })),
    ...grid.headers.values()
  ];
  const lines = (id) => segments.filter((segment) => segment.id !== id).map(({ from, to }) => ({
    x: Math.min(from[0], to[0]) - lineClearance,
    y: Math.min(from[1], to[1]) - lineClearance,
    width: Math.abs(to[0] - from[0]) + 2 * lineClearance,
    height: Math.abs(to[1] - from[1]) + 2 * lineClearance
  }));
  const labels = new Map;
  for (const { id, edge } of drawn) {
    const width = labelWidth(edge.label);
    const around = ([x, y]) => ({
      x: x - width / 2,
      y: y - labelHeight / 2,
      width,
      height: labelHeight
    });
    const candidates = segments.filter((segment) => segment.id === id).flatMap((segment) => {
      const axis = axisOf(segment);
      const line = segment.from[1 - axis];
      const at = (value) => axis === 1 ? [line, Math.round(value)] : [Math.round(value), line];
      const covered = segments.filter((other) => other.id !== id && axisOf(other) === axis && other.from[1 - axis] === line).map((other) => extent(other, axis));
      const room = axis === 1 ? labelHeight + 16 : width + 8;
      const whole = extent(segment, axis);
      return [
        ...uncovered(whole, covered).map((piece) => ({ piece, own: true })),
        { piece: whole, own: false }
      ].map(({ piece: [start, end], own }) => ({
        middle: at((start + end) / 2),
        own,
        fits: end - start >= room,
        length: end - start
      }));
    }).toSorted((a, b) => Number(b.own) - Number(a.own) || Number(b.fits) - Number(a.fits) || b.length - a.length);
    const free = candidates.filter(({ middle }) => !taken.some((box) => intersects(box, around(middle))));
    const apart = free.find(({ middle }) => !lines(id).some((box) => intersects(box, around(middle))));
    const label = (apart ?? free[0] ?? candidates[0]).middle;
    labels.set(id, label);
    taken.push(around(label));
  }
  return labels;
}
function withoutStraightBends(points) {
  const kept = [];
  for (const point of points) {
    const last = kept.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1])
      continue;
    const before = kept.at(-2);
    const straight = before && last && (before[0] === last[0] && last[0] === point[0] || before[1] === last[1] && last[1] === point[1]);
    if (straight)
      kept.pop();
    kept.push(point);
  }
  return kept;
}
// src/diagram/grid.ts
var nodeSize = { width: 208, height: 56 };
var layerSeparation = 72;
var groupPadding = 16;
var groupHeader = 40;
var headerGap = 16;
var trackClearance = 12;
var covers = ([first, last], index) => first <= index && index <= last;
var across = (axis) => axis === "columns" ? "rows" : "columns";
var contains = (outer, inner) => outer.columns[0] <= inner.columns[0] && inner.columns[1] <= outer.columns[1] && outer.rows[0] <= inner.rows[0] && inner.rows[1] <= outer.rows[1];
function table(columnWidths, rowHeights, spans, channels, extra = {}) {
  const rowCount = rowHeights.length;
  const starting = (axis, gap) => spans.filter((span) => span[axis][0] === gap);
  const ending = (axis, gap) => spans.filter((span) => span[axis][1] === gap - 1);
  const stacked = (borders, axis, count) => Math.max(0, ...Array.from({ length: count }, (_, index) => borders.filter((span) => covers(span[across(axis)], index)).length));
  const depth = (span, borders) => 1 + Math.max(0, ...borders.filter((border) => border !== span && contains(span, border)).map((border) => depth(border, borders)));
  const vertical = [];
  const columnX = [];
  let x = 0;
  for (let gap = 0;gap <= columnWidths.length; gap++) {
    const channel = channels.vertical + (extra.vertical?.[gap] ?? 0);
    x += stacked(ending("columns", gap), "columns", rowCount) * groupPadding;
    vertical.push({ at: x + channel / 2, room: channel - 2 * trackClearance });
    x += channel + stacked(starting("columns", gap), "columns", rowCount) * groupPadding;
    if (gap < columnWidths.length) {
      columnX.push(x);
      x += columnWidths[gap];
    }
  }
  const horizontal = [];
  const rowY = [];
  let y = 0;
  for (let gap = 0;gap <= rowCount; gap++) {
    const channel = (gap === 0 ? 0 : gap === rowCount ? channels.bottom : channels.horizontal) + (extra.horizontal?.[gap] ?? 0);
    y += stacked(ending("rows", gap), "rows", columnWidths.length) * groupPadding;
    horizontal.push({ at: y + channel / 2, room: channel - 2 * trackClearance });
    y += channel + stacked(starting("rows", gap), "rows", columnWidths.length) * (groupHeader + headerGap);
    if (gap < rowCount) {
      rowY.push(y);
      y += rowHeights[gap];
    }
  }
  const boxes = new Map(spans.map((span) => {
    const [first, last] = span.columns;
    const [top, bottom] = span.rows;
    const left = columnX[first] - depth(span, starting("columns", first)) * groupPadding;
    const right = columnX[last] + columnWidths[last] + depth(span, ending("columns", last + 1)) * groupPadding;
    const upper = rowY[top] - depth(span, starting("rows", top)) * (groupHeader + headerGap);
    const lower = rowY[bottom] + rowHeights[bottom] + depth(span, ending("rows", bottom + 1)) * groupPadding;
    return [span.id, { x: left, y: upper, width: right - left, height: lower - upper }];
  }));
  return { columnX, rowY, boxes, vertical, horizontal };
}
function outermostFirst(spans, boxes) {
  const ancestors = (span) => spans.filter((other) => other !== span && contains(other, span)).length;
  return spans.toSorted((a, b) => ancestors(a) - ancestors(b)).map(({ id }) => ({ id, box: boxes.get(id) }));
}
function connect(diagram, spans, cells, grid, flow) {
  const terminals = new Map;
  const obstacles = [];
  for (const [id, { row, column, slot, box }] of cells) {
    terminals.set(id, { box, rows: [row, row], columns: [column, column], slot });
    obstacles.push(box);
  }
  for (const { id, rows, columns } of spans) {
    terminals.set(id, { box: grid.boxes.get(id), rows, columns, slot: "single" });
  }
  const headers = new Map([...grid.boxes].map(([id, { x, y, width }]) => [id, { x, y, width, height: groupHeader }]));
  return gridConnections(diagram.edges, {
    terminals,
    obstacles,
    headers,
    horizontal: grid.horizontal,
    vertical: grid.vertical,
    flow
  });
}
var positionsOf = (cells) => Object.fromEntries([...cells].map(([id, { box }]) => [id, [box.x, box.y]]));
function backEdges(diagram) {
  const successors = Map.groupBy(diagram.edges, (edge) => edge.source);
  const back = new Set;
  const onPath = new Set;
  const done = new Set;
  const visit = (id) => {
    onPath.add(id);
    for (const edge of successors.get(id) ?? []) {
      if (onPath.has(edge.target))
        back.add(edge);
      else if (!done.has(edge.target))
        visit(edge.target);
    }
    onPath.delete(id);
    done.add(id);
  };
  for (const node of diagram.nodes)
    if (!done.has(node.id))
      visit(node.id);
  return back;
}
var columnGap = 16;
var columnWidth = 2 * nodeSize.width + columnGap;
var slotX = {
  single: (columnWidth - nodeSize.width) / 2,
  left: 0,
  right: nodeSize.width + columnGap
};
function flowGrid(diagram, extra = {}) {
  const order = new Map(diagram.nodes.map((node, index) => [node.id, index]));
  const back = backEdges(diagram);
  const incoming = Map.groupBy(diagram.edges.filter((edge) => edge.source !== edge.target && !back.has(edge) && order.has(edge.source) && order.has(edge.target)), (edge) => edge.target);
  const layers = new Map;
  const layerOf = (id) => {
    let layer = layers.get(id);
    if (layer === undefined) {
      layer = Math.max(0, ...(incoming.get(id) ?? []).map((edge) => layerOf(edge.source) + 1));
      layers.set(id, layer);
    }
    return layer;
  };
  const usedLayers = [...new Set(diagram.nodes.map((node) => layerOf(node.id)))].toSorted((a, b) => a - b);
  const rowOfLayer = new Map(usedLayers.map((layer, row) => [layer, row]));
  const columns = [undefined, ...diagram.groups.map((group) => group.id)].map((id) => ({ id, members: diagram.nodes.filter((node) => node.group === id) })).filter(({ members }) => members.length > 0);
  const columnOf = new Map(columns.flatMap(({ members }, column) => members.map((node) => [node.id, column])));
  const neighbors = new Map;
  const betweenNodes = diagram.edges.filter((edge) => order.has(edge.source) && order.has(edge.target));
  for (const { source, target } of betweenNodes) {
    neighbors.set(source, [...neighbors.get(source) ?? [], columnOf.get(target) ?? 0]);
    neighbors.set(target, [...neighbors.get(target) ?? [], columnOf.get(source) ?? 0]);
  }
  const barycenter = (id) => {
    const around = neighbors.get(id) ?? [columnOf.get(id) ?? 0];
    return around.reduce((sum, column) => sum + column, 0) / around.length;
  };
  const seats = [];
  let rowCount = 0;
  columns.forEach(({ members }, column) => {
    const rows = [];
    const byLayer = members.toSorted((a, b) => rowOfLayer.get(layerOf(a.id)) - rowOfLayer.get(layerOf(b.id)) || order.get(a.id) - order.get(b.id));
    for (const node of byLayer) {
      const layer = layerOf(node.id);
      const open = rows.at(-1);
      if (open && open.ids.length === 1 && open.layer === layer)
        open.ids.push(node.id);
      else {
        const row = Math.max((open?.row ?? -1) + 1, rowOfLayer.get(layer));
        rows.push({ row, layer, ids: [node.id] });
      }
    }
    for (const { row, ids } of rows) {
      rowCount = Math.max(rowCount, row + 1);
      const pair = ids.toSorted((a, b) => barycenter(a) - barycenter(b) || order.get(a) - order.get(b));
      pair.forEach((id, index) => {
        const slot = pair.length === 1 ? "single" : index === 0 ? "left" : "right";
        seats.push({ id, row, column, slot });
      });
    }
  });
  const allRows = [0, rowCount - 1];
  const spans = diagram.groups.flatMap((group) => {
    const held = columns.flatMap(({ id }, column) => inGroup(diagram.groups, id, group) ? [column] : []);
    return held.length === 0 ? [] : [{ id: group.id, columns: [held[0], held.at(-1)], rows: allRows }];
  });
  const grid = table(columns.map(() => columnWidth), Array.from({ length: rowCount }, () => nodeSize.height), spans, { vertical: 48, horizontal: layerSeparation, bottom: 32 }, extra);
  const cells = new Map(seats.map(({ id, row, column, slot }) => [
    id,
    {
      row,
      column,
      slot,
      box: { x: grid.columnX[column] + slotX[slot], y: grid.rowY[row], ...nodeSize }
    }
  ]));
  return {
    positions: positionsOf(cells),
    connections: connect(diagram, spans, cells, grid, true),
    groups: outermostFirst(spans, grid.boxes),
    channels: { vertical: grid.vertical, horizontal: grid.horizontal }
  };
}
var blockWidth = 3;
function architectureGrid(diagram, gap = 48, extra = {}) {
  const nodesIn = (group) => diagram.nodes.filter((node) => node.group === group);
  const bands = [
    {
      id: undefined,
      groups: diagram.groups.filter((group) => !group.outer && group.parent === undefined)
    },
    ...diagram.groups.filter((group) => group.outer).map(({ id }) => ({ id, groups: diagram.groups.filter((group) => group.parent === id) }))
  ];
  const seats = [];
  const spans = [];
  let rowCount = 0;
  let columnCount = 0;
  for (const band of bands) {
    const blocks = [
      { id: undefined, nodes: nodesIn(band.id) },
      ...band.groups.map(({ id }) => ({ id, nodes: nodesIn(id) }))
    ].filter(({ id, nodes }) => id !== undefined || nodes.length > 0);
    if (blocks.length === 0 && band.id === undefined)
      continue;
    let column = 0;
    let height = 1;
    for (const { id, nodes } of blocks) {
      const width = Math.max(1, Math.min(nodes.length, blockWidth));
      const rows = Math.max(1, Math.ceil(nodes.length / blockWidth));
      nodes.forEach((node, index) => seats.push({
        id: node.id,
        row: rowCount + Math.floor(index / blockWidth),
        column: column + index % blockWidth
      }));
      if (id !== undefined) {
        spans.push({
          id,
          columns: [column, column + width - 1],
          rows: [rowCount, rowCount + rows - 1]
        });
      }
      column += width;
      height = Math.max(height, rows);
    }
    if (band.id !== undefined) {
      spans.push({
        id: band.id,
        columns: [0, Math.max(column, 1) - 1],
        rows: [rowCount, rowCount + height - 1]
      });
    }
    columnCount = Math.max(columnCount, column, 1);
    rowCount += height;
  }
  if (rowCount === 0)
    return { positions: {}, connections: {}, groups: [] };
  const grid = table(Array.from({ length: columnCount }, () => nodeSize.width), Array.from({ length: rowCount }, () => nodeSize.height), spans, { vertical: gap, horizontal: 64, bottom: 32 }, extra);
  const cells = new Map(seats.map(({ id, row, column }) => [
    id,
    {
      row,
      column,
      slot: "single",
      box: { x: grid.columnX[column], y: grid.rowY[row], ...nodeSize }
    }
  ]));
  return {
    positions: positionsOf(cells),
    connections: connect(diagram, spans, cells, grid, false),
    groups: outermostFirst(spans, grid.boxes),
    channels: { vertical: grid.vertical, horizontal: grid.horizontal }
  };
}
var stepHeight = 40;
function sequenceGrid(diagram) {
  const columnOf = new Map(diagram.nodes.map((node, column) => [node.id, column]));
  const steps = diagram.edges.filter(({ source, target }) => columnOf.has(source) && columnOf.has(target));
  const rowCount = 1 + steps.length;
  const spans = diagram.groups.flatMap((group) => {
    const held = diagram.nodes.flatMap((node, column) => inGroup(diagram.groups, node.group, group) ? [column] : []);
    return held.length === 0 ? [] : [{ id: group.id, columns: [held[0], held.at(-1)], rows: [0, rowCount - 1] }];
  });
  const grid = table(diagram.nodes.map(() => nodeSize.width), [nodeSize.height, ...steps.map(() => stepHeight)], spans, { vertical: 48, horizontal: 0, bottom: 16 });
  const positions = Object.fromEntries(diagram.nodes.map((node, column) => [
    node.id,
    [grid.columnX[column], grid.rowY[0]]
  ]));
  const timeline = rowCount === 1 ? 0 : grid.rowY.at(-1) + stepHeight - grid.rowY[0] - nodeSize.height;
  const middle = (id) => positions[id][0] + nodeSize.width / 2;
  const rows = steps.map((edge, index) => [
    edge,
    grid.rowY[index + 1] + stepHeight / 2
  ]);
  return {
    positions,
    connections: Object.fromEntries(rows.map(([edge, y]) => [
      edgeId(edge),
      {
        ...step(middle(edge.source), middle(edge.target), y, edge.label, edge.source === edge.target),
        source: positions[edge.source],
        target: positions[edge.target]
      }
    ])),
    groups: outermostFirst(spans, grid.boxes),
    steps: Object.fromEntries(rows.map(([edge, y]) => [edgeId(edge), y])),
    timelines: Object.fromEntries(diagram.nodes.map((node) => [node.id, timeline]))
  };
}
var inGroup = (groups, group, outer) => group === outer.id || groups.some(({ id, parent }) => id === group && parent === outer.id);
// src/diagram/scene.ts
var labelHeight2 = 20;
var labelLimit = 28;
var radius = 8;
var aboveGap = 3;
var besideGap = 8;
var nodeClearance = 4;
var lineClearance2 = 6;
var labelClearance = 4;
var step2 = 24;
var calloutReach = aboveGap + labelHeight2 / 2 + 4 * step2;
var maxGrowth = 3;
var sequenceLift = 16;
function shortLabel(label, limit = labelLimit) {
  const characters = Array.from(label);
  return characters.length <= limit ? label : `${characters.slice(0, limit - 1).join("").trimEnd()}…`;
}
var round = (value) => Number(value.toFixed(2));
function roundedPath(points) {
  return points.map(([x, y], index) => {
    const previous = points[index - 1];
    const next = points[index + 1];
    if (!previous || !next)
      return `${index === 0 ? "M" : "L"}${round(x)},${round(y)}`;
    const r = Math.min(radius, Math.hypot(x - previous[0], y - previous[1]) / 2, Math.hypot(next[0] - x, next[1] - y) / 2);
    const before = [x - Math.sign(x - previous[0]) * r, y - Math.sign(y - previous[1]) * r];
    const after = [x + Math.sign(next[0] - x) * r, y + Math.sign(next[1] - y) * r];
    return `L${before.map(round).join(",")} Q${round(x)},${round(y)} ${after.map(round).join(",")}`;
  }).join(" ");
}
function compareVersions(base, current) {
  const comparison = compare(base, current);
  if (comparison.changes.size === 0)
    return;
  const reserved = new Map(base.diagram.edges.flatMap((edge) => {
    const id = edgeId(edge);
    return comparison.changes.get(id) === "changed" ? [[id, edge.label]] : [];
  }));
  return { ...comparison, reserved };
}
var intersects2 = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
var widened = (box, by) => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by
});
var spanOf = ([[x1, y1], [x2, y2]]) => ({
  x: Math.min(x1, x2),
  y: Math.min(y1, y2),
  width: Math.abs(x2 - x1),
  height: Math.abs(y2 - y1)
});
var lengthOf = ([[x1, y1], [x2, y2]]) => Math.abs(x2 - x1) + Math.abs(y2 - y1);
function arrowOf(route, size) {
  const [[x1, y1], [x2, y2]] = route.at(-1);
  const [dx, dy] = [Math.sign(x2 - x1), Math.sign(y2 - y1)];
  return {
    x: Math.min(x2, x2 - dx * size) - (dx === 0 ? size / 2 : 0),
    y: Math.min(y2, y2 - dy * size) - (dy === 0 ? size / 2 : 0),
    width: size,
    height: size
  };
}
function leaderOf({ at: [x], routeY, box }) {
  const bottom = box.y + box.height;
  if (routeY > bottom)
    return { x, y: bottom, width: 0, height: routeY - bottom };
  if (routeY < box.y)
    return { x, y: routeY, width: 0, height: box.y - routeY };
  return;
}
var fineStep = 4;
function stops(low, high, size) {
  const middle = (low + high) / 2;
  const fits = high - low > size;
  const from = fits ? low + size / 2 : low + fineStep;
  const to = fits ? high - size / 2 : high - fineStep;
  if (to <= from)
    return [middle];
  const count = Math.min(fits ? 8 : 16, Math.ceil((to - from) / (fits ? step2 : fineStep)));
  return [
    middle,
    ...Array.from({ length: count + 1 }, (_, index) => from + (to - from) * index / count)
  ].toSorted((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
}
function ownPieces(segment, others) {
  const axis = segment[0][1] === segment[1][1] ? 0 : 1;
  const extent = ([a, b]) => a[axis] < b[axis] ? [a[axis], b[axis]] : [b[axis], a[axis]];
  const covered = others.filter(([a, b]) => a[1 - axis] === segment[0][1 - axis] && b[1 - axis] === a[1 - axis]).map(extent).toSorted((a, b) => a[0] - b[0]);
  const [low, high] = extent(segment);
  const pieces = [];
  let from = low;
  for (const [start, end] of covered) {
    if (start > from)
      pieces.push([from, Math.min(start, high)]);
    from = Math.max(from, end);
  }
  if (from < high)
    pieces.push([from, high]);
  return pieces.filter(([start, end]) => end > start);
}
function candidates(route, others, width, obstacles, below) {
  const segments = route.toSorted((a, b) => lengthOf(b) - lengthOf(a));
  const horizontal = segments.filter(([[x1, y1], [x2, y2]]) => y1 === y2 && x1 !== x2);
  const vertical = segments.filter(([[x1, y1], [x2, y2]]) => x1 === x2 && y1 !== y2);
  const place = (anchor, x, y, routeY) => ({
    at: [x, y],
    routeY,
    box: { x: x - width / 2, y: y - labelHeight2 / 2, width, height: labelHeight2 },
    anchor
  });
  const nearest = aboveGap + labelHeight2 / 2;
  const distances = (line, direction) => [
    ...[1, 2, 3, 4].map((count) => nearest + count * step2),
    ...obstacles.map((box) => direction < 0 ? line - (box.y - nodeClearance - labelHeight2 / 2) : box.y + box.height + nodeClearance + labelHeight2 / 2 - line)
  ].filter((distance) => distance > nearest && distance <= calloutReach).toSorted((a, b) => a - b);
  const across = (direction, callouts) => horizontal.flatMap((anchor) => {
    const line = anchor[0][1];
    const xs = ownPieces(anchor, others).flatMap(([low, high]) => stops(low, high, width));
    return (callouts ? distances(line, direction) : [nearest]).flatMap((distance) => xs.map((x) => ({
      distance,
      placement: place(anchor, x, line + direction * distance, line)
    })));
  }).toSorted((a, b) => a.distance - b.distance).map(({ placement }) => placement);
  const beside = vertical.flatMap((anchor) => {
    const line = anchor[0][0];
    const ys = ownPieces(anchor, others).flatMap(([low, high]) => stops(low, high, labelHeight2));
    return ys.flatMap((y) => [1, -1].map((side) => place(anchor, line + side * (besideGap + width / 2), y, y)));
  });
  const preferred = [...across(-1, false), ...beside, ...across(-1, true)];
  const [x, y] = route[0]?.[0] ?? [0, 0];
  return {
    preferred: preferred.length > 0 ? preferred : [
      place(route[0] ?? [
        [x, y],
        [x, y]
      ], x, y, y)
    ],
    fallback: below ? [...across(1, false), ...across(1, true)] : []
  };
}
var extentOf = ({ at, room }) => [
  at - room / 2 - trackClearance,
  at + room / 2 + trackClearance
];
function roomFor([[x1, y1], [x2, y2]], width, { vertical, horizontal }) {
  const y = (y1 + y2) / 2;
  const channel = Math.max(0, horizontal.findLastIndex((at) => extentOf(at)[0] <= y));
  const inChannel = horizontal.some((at) => {
    const [top, bottom] = extentOf(at);
    return top <= y && y <= bottom;
  });
  if (x1 !== x2 && inChannel)
    return { channel };
  const gap = vertical.map((at, index) => ({
    index,
    extent: extentOf(at),
    distance: Math.abs(at.at - (x1 + x2) / 2)
  })).slice(1, -1).toSorted((a, b) => a.distance - b.distance)[0];
  return gap && gap.extent[1] - gap.extent[0] < width + 2 * nodeClearance ? { channel, gap: gap.index } : { channel };
}
var lift = (values = {}) => Object.fromEntries(Object.entries(values).map(([id, value]) => [id, value + sequenceLift]));
function lifted(auto) {
  return {
    ...auto,
    connections: Object.fromEntries(Object.entries(auto.connections).map(([id, connection]) => [
      id,
      {
        ...connection,
        points: connection.points.map(([x, y]) => [x, y + sequenceLift]),
        label: [connection.label[0], connection.label[1] + sequenceLift]
      }
    ])),
    groups: auto.groups.map(({ id, box }) => ({
      id,
      box: { ...box, height: box.height + sequenceLift }
    })),
    steps: lift(auto.steps),
    timelines: lift(auto.timelines)
  };
}
function placeAll(diagram, auto, settings, below) {
  const sequence = auto.steps !== undefined;
  const nodeBoxes = diagram.nodes.flatMap((node) => {
    const position = auto.positions[node.id];
    return position ? [{ x: position[0], y: position[1], ...nodeSize }] : [];
  });
  const headers = auto.groups.map(({ box }) => ({ ...box, height: groupHeader }));
  const boxOf = (id) => {
    const position = auto.positions[id];
    return position ? { x: position[0], y: position[1], ...nodeSize } : auto.groups.find((group) => group.id === id)?.box;
  };
  const routed = diagram.edges.flatMap((edge) => {
    const source = boxOf(edge.source);
    const target = boxOf(edge.target);
    if (!source || !target)
      return [];
    const id = edgeId(edge);
    const sx = source.x + source.width / 2;
    const sy = source.y + source.height;
    const tx = target.x + target.width / 2;
    const ty = target.y + target.height - nodeSize.height;
    const points = auto.connections[id]?.points ?? [
      [sx, sy],
      [sx, (sy + ty) / 2],
      [tx, (sy + ty) / 2],
      [tx, ty]
    ];
    return [{ id, edge, points }];
  });
  const segmented = routed.map(({ points }) => points.slice(1).map((to, index) => [points[index], to]));
  const lines = segmented.flat();
  const blocked = [
    ...nodeBoxes.map((box) => widened(box, nodeClearance)),
    ...headers,
    ...segmented.filter((route) => route.length > 0).map((route) => arrowOf(route, settings.arrowSize))
  ];
  const clear = (placement) => {
    const leader = leaderOf(placement);
    return (leader ? [placement.box, leader] : [placement.box]).every((part) => !blocked.some((box) => intersects2(part, box)) && !lines.some((line) => line !== placement.anchor && intersects2(part, widened(spanOf(line), lineClearance2))));
  };
  const crowded = new Map;
  const edges = routed.map(({ id, edge, points }, index) => {
    if (!edge.label)
      return { id, edge, points };
    const text = shortLabel(edge.label, settings.limit);
    const reserved = settings.reserved.get(id);
    const width = Math.max(settings.measure(text), reserved === undefined ? 0 : settings.measure(shortLabel(reserved, settings.limit)));
    if (sequence) {
      const [x, y] = auto.connections[id]?.label ?? points[0];
      const at = edge.source === edge.target ? [Math.max(...points.map(([px]) => px)) + 14 + width / 2, y] : [x, y - sequenceLift];
      return { id, edge, points, label: { text, at, width, routeY: at[1] } };
    }
    const route = segmented[index];
    const { preferred, fallback } = candidates(route, lines.filter((line) => !route.includes(line)), width, [...nodeBoxes, ...headers], below === true || below.has(id));
    let placement = preferred.find(clear) ?? fallback.find(clear);
    if (!placement) {
      placement = preferred[0];
      crowded.set(id, auto.channels && roomFor(placement.anchor, width, auto.channels));
    }
    const leader = leaderOf(placement);
    for (const part of leader ? [placement.box, leader] : [placement.box])
      blocked.push(widened(part, labelClearance));
    return { id, edge, points, label: { text, at: placement.at, width, routeY: placement.routeY } };
  });
  return { edges, crowded };
}
function scene(diagram, layout, options = {}) {
  const settings = {
    measure: options.labelWidth ?? labelWidth,
    limit: options.labelLimit ?? labelLimit,
    reserved: options.reserved ?? new Map,
    arrowSize: options.arrowSize ?? 10
  };
  const extra = { vertical: [], horizontal: [] };
  const below = new Set;
  for (;; ) {
    const laid = layout(extra);
    const auto = laid.steps ? lifted(laid) : laid;
    const { edges, crowded } = placeAll(diagram, auto, settings, below);
    const widening = new Set;
    const growing = new Set;
    for (const [id, room] of crowded) {
      if (!room)
        continue;
      const { channel, gap } = room;
      if (gap !== undefined) {
        widening.add(gap);
        continue;
      }
      if (channel === 0)
        below.add(id);
      const index = Math.max(channel, 1);
      if ((extra.horizontal[index] ?? 0) < maxGrowth * step2)
        growing.add(index);
    }
    if (widening.size === 0 && growing.size === 0) {
      return {
        layout: auto,
        edges: crowded.size === 0 ? edges : placeAll(diagram, auto, settings, true).edges
      };
    }
    for (const index of widening)
      extra.vertical[index] = (extra.vertical[index] ?? 0) + step2;
    for (const index of growing)
      extra.horizontal[index] = (extra.horizontal[index] ?? 0) + step2;
  }
}
// node_modules/@dagrejs/dagre/dist/dagre.esm.js
var Te = Object.defineProperty;
var In = (e, n, t) => (n in e) ? Te(e, n, { enumerable: true, configurable: true, writable: true, value: t }) : e[n] = t;
var Sn = (e, n) => {
  for (var t in n)
    Te(e, t, { get: n[t], enumerable: true });
};
var je = (e, n, t) => In(e, typeof n != "symbol" ? n + "" : n, t);
var ie = {};
Sn(ie, { Graph: () => T, alg: () => H });
var Mn = Object.defineProperty;
var Se = (e, n) => {
  for (var t in n)
    Mn(e, t, { get: n[t], enumerable: true });
};
var Q = class {
  constructor(e) {
    this._isDirected = true, this._isMultigraph = false, this._isCompound = false, this._nodes = {}, this._in = {}, this._preds = {}, this._out = {}, this._sucs = {}, this._edgeObjs = {}, this._edgeLabels = {}, this._nodeCount = 0, this._edgeCount = 0, this._defaultNodeLabelFn = () => {}, this._defaultEdgeLabelFn = () => {}, e && (this._isDirected = ("directed" in e) ? e.directed : true, this._isMultigraph = ("multigraph" in e) ? e.multigraph : false, this._isCompound = ("compound" in e) ? e.compound : false), this._isCompound && (this._parent = {}, this._children = {}, this._children["\x00"] = {});
  }
  isDirected() {
    return this._isDirected;
  }
  isMultigraph() {
    return this._isMultigraph;
  }
  isCompound() {
    return this._isCompound;
  }
  setGraph(e) {
    return this._label = e, this;
  }
  graph() {
    return this._label;
  }
  setDefaultNodeLabel(e) {
    return typeof e != "function" ? this._defaultNodeLabelFn = () => e : this._defaultNodeLabelFn = e, this;
  }
  nodeCount() {
    return this._nodeCount;
  }
  nodes() {
    return Object.keys(this._nodes);
  }
  sources() {
    return this.nodes().filter((e) => Object.keys(this._in[e]).length === 0);
  }
  sinks() {
    return this.nodes().filter((e) => Object.keys(this._out[e]).length === 0);
  }
  setNodes(e, n) {
    return e.forEach((t) => {
      n !== undefined ? this.setNode(t, n) : this.setNode(t);
    }), this;
  }
  setNode(e, n) {
    return e in this._nodes ? (arguments.length > 1 && (this._nodes[e] = n), this) : (this._nodes[e] = arguments.length > 1 ? n : this._defaultNodeLabelFn(e), this._isCompound && (this._parent[e] = "\x00", this._children[e] = {}, this._children["\x00"][e] = true), this._in[e] = {}, this._preds[e] = {}, this._out[e] = {}, this._sucs[e] = {}, ++this._nodeCount, this);
  }
  node(e) {
    return this._nodes[e];
  }
  hasNode(e) {
    return e in this._nodes;
  }
  removeNode(e) {
    if (e in this._nodes) {
      let n = (t) => this.removeEdge(this._edgeObjs[t]);
      delete this._nodes[e], this._isCompound && (this._removeFromParentsChildList(e), delete this._parent[e], this.children(e).forEach((t) => {
        this.setParent(t);
      }), delete this._children[e]), Object.keys(this._in[e]).forEach(n), delete this._in[e], delete this._preds[e], Object.keys(this._out[e]).forEach(n), delete this._out[e], delete this._sucs[e], --this._nodeCount;
    }
    return this;
  }
  setParent(e, n) {
    if (!this._isCompound)
      throw new Error("Cannot set parent in a non-compound graph");
    if (n === undefined)
      n = "\x00";
    else {
      n += "";
      for (let t = n;t !== undefined; t = this.parent(t))
        if (t === e)
          throw new Error("Setting " + n + " as parent of " + e + " would create a cycle");
      this.setNode(n);
    }
    return this.setNode(e), this._removeFromParentsChildList(e), this._parent[e] = n, this._children[n][e] = true, this;
  }
  parent(e) {
    if (this._isCompound) {
      let n = this._parent[e];
      if (n !== "\x00")
        return n;
    }
  }
  children(e = "\x00") {
    if (this._isCompound) {
      let n = this._children[e];
      if (n)
        return Object.keys(n);
    } else {
      if (e === "\x00")
        return this.nodes();
      if (this.hasNode(e))
        return [];
    }
    return [];
  }
  predecessors(e) {
    let n = this._preds[e];
    if (n)
      return Object.keys(n);
  }
  successors(e) {
    let n = this._sucs[e];
    if (n)
      return Object.keys(n);
  }
  neighbors(e) {
    let n = this.predecessors(e);
    if (n) {
      let t = new Set(n), r = this.successors(e);
      if (r)
        for (let o of r)
          t.add(o);
      return Array.from(t.values());
    }
  }
  isLeaf(e) {
    var n;
    let t;
    return this.isDirected() ? t = this.successors(e) : t = this.neighbors(e), ((n = t == null ? undefined : t.length) != null ? n : 0) === 0;
  }
  filterNodes(e) {
    let n = new this.constructor({ directed: this._isDirected, multigraph: this._isMultigraph, compound: this._isCompound });
    n.setGraph(this.graph()), Object.entries(this._nodes).forEach(([o, i]) => {
      e(o) && n.setNode(o, i);
    }), Object.values(this._edgeObjs).forEach((o) => {
      n.hasNode(o.v) && n.hasNode(o.w) && n.setEdge(o, this.edge(o));
    });
    let t = {}, r = (o) => {
      let i = this.parent(o);
      return !i || n.hasNode(i) ? (t[o] = i, i) : (i in t) ? t[i] : r(i);
    };
    return this._isCompound && n.nodes().forEach((o) => n.setParent(o, r(o))), n;
  }
  setDefaultEdgeLabel(e) {
    return typeof e != "function" ? this._defaultEdgeLabelFn = () => e : this._defaultEdgeLabelFn = e, this;
  }
  edgeCount() {
    return this._edgeCount;
  }
  edges() {
    return Object.values(this._edgeObjs);
  }
  setPath(e, n) {
    return e.reduce((t, r) => (n !== undefined ? this.setEdge(t, r, n) : this.setEdge(t, r), r)), this;
  }
  setEdge(e, n, t, r) {
    let o, i, s, a, l = false;
    typeof e == "object" && e !== null && "v" in e ? (o = e.v, i = e.w, s = e.name, arguments.length === 2 && (a = n, l = true)) : (o = e, i = n, s = r, arguments.length > 2 && (a = t, l = true)), o = "" + o, i = "" + i, s !== undefined && (s = "" + s);
    let u = z(this._isDirected, o, i, s);
    if (u in this._edgeLabels)
      return l && (this._edgeLabels[u] = a), this;
    if (s !== undefined && !this._isMultigraph)
      throw new Error("Cannot set a named edge when isMultigraph = false");
    this.setNode(o), this.setNode(i), this._edgeLabels[u] = l ? a : this._defaultEdgeLabelFn(o, i, s);
    let d = Pn(this._isDirected, o, i, s);
    return o = d.v, i = d.w, Object.freeze(d), this._edgeObjs[u] = d, Re(this._preds[i], o), Re(this._sucs[o], i), this._in[i][u] = d, this._out[o][u] = d, this._edgeCount++, this;
  }
  edge(e, n, t) {
    let r = arguments.length === 1 ? oe(this._isDirected, e) : z(this._isDirected, e, n, t);
    return this._edgeLabels[r];
  }
  edgeAsObj(e, n, t) {
    let r = arguments.length === 1 ? this.edge(e) : this.edge(e, n, t);
    return typeof r != "object" || r === null ? { label: r } : r;
  }
  hasEdge(e, n, t) {
    return (arguments.length === 1 ? oe(this._isDirected, e) : z(this._isDirected, e, n, t)) in this._edgeLabels;
  }
  removeEdge(e, n, t) {
    let r = arguments.length === 1 ? oe(this._isDirected, e) : z(this._isDirected, e, n, t), o = this._edgeObjs[r];
    if (o) {
      let { v: i, w: s } = o;
      delete this._edgeLabels[r], delete this._edgeObjs[r], Ie(this._preds[s], i), Ie(this._sucs[i], s), delete this._in[s][r], delete this._out[i][r], this._edgeCount--;
    }
    return this;
  }
  inEdges(e, n) {
    return this.isDirected() ? this.filterEdges(this._in[e], e, n) : this.nodeEdges(e, n);
  }
  outEdges(e, n) {
    return this.isDirected() ? this.filterEdges(this._out[e], e, n) : this.nodeEdges(e, n);
  }
  nodeEdges(e, n) {
    if (e in this._nodes)
      return this.filterEdges({ ...this._in[e], ...this._out[e] }, e, n);
  }
  _removeFromParentsChildList(e) {
    delete this._children[this._parent[e]][e];
  }
  filterEdges(e, n, t) {
    if (!e)
      return;
    let r = Object.values(e);
    return t ? r.filter((o) => o.v === n && o.w === t || o.v === t && o.w === n) : r;
  }
};
function Re(e, n) {
  e[n] ? e[n]++ : e[n] = 1;
}
function Ie(e, n) {
  e[n] !== undefined && !--e[n] && delete e[n];
}
function z(e, n, t, r) {
  let o = "" + n, i = "" + t;
  if (!e && o > i) {
    let s = o;
    o = i, i = s;
  }
  return o + "\x01" + i + "\x01" + (r === undefined ? "\x00" : r);
}
function Pn(e, n, t, r) {
  let o = "" + n, i = "" + t;
  if (!e && o > i) {
    let a = o;
    o = i, i = a;
  }
  let s = { v: o, w: i };
  return r && (s.name = r), s;
}
function oe(e, n) {
  return z(e, n.v, n.w, n.name);
}
var Fn = {};
Se(Fn, { read: () => Yn, write: () => An });
function An(e) {
  let n = { options: { directed: e.isDirected(), multigraph: e.isMultigraph(), compound: e.isCompound() }, nodes: Vn(e), edges: Dn(e) }, t = e.graph();
  return t !== undefined && (n.value = structuredClone(t)), n;
}
function Vn(e) {
  return e.nodes().map((n) => {
    let t = e.node(n), r = e.parent(n), o = { v: n };
    return t !== undefined && (o.value = t), r !== undefined && (o.parent = r), o;
  });
}
function Dn(e) {
  return e.edges().map((n) => {
    let t = e.edge(n), r = { v: n.v, w: n.w };
    return n.name !== undefined && (r.name = n.name), t !== undefined && (r.value = t), r;
  });
}
function Yn(e) {
  let n = new Q(e.options);
  return e.value !== undefined && n.setGraph(e.value), e.nodes.forEach((t) => {
    n.setNode(t.v, t.value), t.parent && n.setParent(t.v, t.parent);
  }), e.edges.forEach((t) => {
    n.setEdge({ v: t.v, w: t.w, name: t.name }, t.value);
  }), n;
}
var H = {};
Se(H, { CycleException: () => K, bellmanFord: () => Me, components: () => Xn, dijkstra: () => J, dijkstraAll: () => qn, findCycles: () => $n, floydWarshall: () => Jn, isAcyclic: () => Qn, postorder: () => et, preorder: () => nt, prim: () => tt, shortestPaths: () => rt, tarjan: () => Fe, topsort: () => Ae });
var Wn = () => 1;
function Me(e, n, t, r) {
  return Bn(e, String(n), t || Wn, r || function(o) {
    var i;
    return (i = e.outEdges(o)) != null ? i : [];
  });
}
function Bn(e, n, t, r) {
  let o = {}, i, s = 0, a = e.nodes(), l = function(c) {
    let f = o[c.v], h = o[c.w];
    if (!f || !h)
      return;
    let p = t(c);
    f.distance + p < h.distance && (o[c.w] = { distance: f.distance + p, predecessor: c.v }, i = true);
  }, u = function() {
    a.forEach(function(c) {
      r(c).forEach(function(f) {
        let h = f.v === c ? f.v : f.w, p = h === f.v ? f.w : f.v;
        l({ v: h, w: p });
      });
    });
  };
  a.forEach(function(c) {
    let f = c === n ? 0 : Number.POSITIVE_INFINITY;
    o[c] = { distance: f, predecessor: "" };
  });
  let d = a.length;
  for (let c = 1;c < d && (i = false, s++, u(), !!i); c++)
    ;
  if (s === d - 1 && (i = false, u(), i))
    throw new Error("The graph contains a negative weight cycle");
  return o;
}
function Xn(e) {
  let n = {}, t = [], r;
  function o(i) {
    var s, a;
    i in n || (n[i] = true, r.push(i), (s = e.successors(i)) == null || s.forEach(o), (a = e.predecessors(i)) == null || a.forEach(o));
  }
  return e.nodes().forEach(function(i) {
    r = [], o(i), r.length && t.push(r);
  }), t;
}
var Pe = class {
  constructor() {
    this._arr = [], this._keyIndices = {};
  }
  size() {
    return this._arr.length;
  }
  keys() {
    return this._arr.map((e) => e.key);
  }
  has(e) {
    return e in this._keyIndices;
  }
  priority(e) {
    let n = this._keyIndices[e];
    if (n !== undefined)
      return this._arr[n].priority;
  }
  min() {
    if (this.size() === 0)
      throw new Error("Queue underflow");
    return this._arr[0].key;
  }
  add(e, n) {
    let t = this._keyIndices, r = String(e);
    if (!(r in t)) {
      let o = this._arr, i = o.length;
      return t[r] = i, o.push({ key: r, priority: n }), this._decrease(i), true;
    }
    return false;
  }
  removeMin() {
    if (this.size() === 0)
      throw new Error("Queue underflow");
    this._swap(0, this._arr.length - 1);
    let e = this._arr.pop();
    return delete this._keyIndices[e.key], this._heapify(0), e.key;
  }
  decrease(e, n) {
    let t = this._keyIndices[e];
    if (t === undefined)
      throw new Error(`Key not found: ${e}`);
    let r = this._arr[t].priority;
    if (n > r)
      throw new Error(`New priority is greater than current priority. Key: ${e} Old: ${r} New: ${n}`);
    this._arr[t].priority = n, this._decrease(t);
  }
  _heapify(e) {
    let n = this._arr, t = 2 * e, r = t + 1, o = e;
    t < n.length && (o = n[t].priority < n[o].priority ? t : o, r < n.length && (o = n[r].priority < n[o].priority ? r : o), o !== e && (this._swap(e, o), this._heapify(o)));
  }
  _decrease(e) {
    let n = this._arr, t = n[e].priority, r;
    for (;e !== 0 && (r = e >> 1, !(n[r].priority < t)); )
      this._swap(e, r), e = r;
  }
  _swap(e, n) {
    let t = this._arr, r = this._keyIndices, o = t[e], i = t[n];
    t[e] = i, t[n] = o, r[i.key] = e, r[o.key] = n;
  }
};
var zn = () => 1;
function J(e, n, t, r) {
  let o = function(i) {
    var s;
    return (s = e.outEdges(i)) != null ? s : [];
  };
  return Hn(e, String(n), t || zn, r || o);
}
function Hn(e, n, t, r) {
  let o = {}, i = new Pe, s, a, l = function(u) {
    let d = u.v !== s ? u.v : u.w, c = o[d];
    if (!c)
      return;
    let f = t(u), h = a.distance + f;
    if (f < 0)
      throw new Error("dijkstra does not allow negative edge weights. Bad edge: " + u + " Weight: " + f);
    h < c.distance && (c.distance = h, c.predecessor = s, i.decrease(d, h));
  };
  for (e.nodes().forEach(function(u) {
    let d = u === n ? 0 : Number.POSITIVE_INFINITY;
    o[u] = { distance: d, predecessor: "" }, i.add(u, d);
  });i.size() > 0; ) {
    s = i.removeMin();
    let u = o[s];
    if (!u || u.distance === Number.POSITIVE_INFINITY)
      break;
    a = u, r(s).forEach(l);
  }
  return o;
}
function qn(e, n, t) {
  return e.nodes().reduce(function(r, o) {
    return r[o] = J(e, o, n, t), r;
  }, {});
}
function Fe(e) {
  let n = 0, t = [], r = {}, o = [];
  function i(s) {
    var a;
    let l = r[s] = { onStack: true, lowlink: n, index: n++ };
    if (t.push(s), (a = e.successors(s)) == null || a.forEach(function(u) {
      if (u in r) {
        let d = r[u];
        d != null && d.onStack && (l.lowlink = Math.min(l.lowlink, d.index));
      } else {
        i(u);
        let d = r[u];
        d && (l.lowlink = Math.min(l.lowlink, d.lowlink));
      }
    }), l.lowlink === l.index) {
      let u = [], d;
      do {
        d = t.pop();
        let c = r[d];
        c && (c.onStack = false), u.push(d);
      } while (s !== d);
      o.push(u);
    }
  }
  return e.nodes().forEach(function(s) {
    s in r || i(s);
  }), o;
}
function $n(e) {
  return Fe(e).filter(function(n) {
    var t;
    let r = n[0];
    return r ? n.length > 1 || n.length === 1 && ((t = e.outEdges(r, r)) != null ? t : []).length > 0 : false;
  });
}
var Un = () => 1;
function Jn(e, n, t) {
  return Kn(e, n || Un, t || function(r) {
    var o;
    return (o = e.outEdges(r)) != null ? o : [];
  });
}
function Kn(e, n, t) {
  let r = {}, o = e.nodes();
  return o.forEach(function(i) {
    let s = {};
    r[i] = s, s[i] = { distance: 0, predecessor: "" }, o.forEach(function(a) {
      i !== a && (s[a] = { distance: Number.POSITIVE_INFINITY, predecessor: "" });
    }), t(i).forEach(function(a) {
      let l = a.v === i ? a.w : a.v, u = n(a);
      s[l] = { distance: u, predecessor: i };
    });
  }), o.forEach(function(i) {
    let s = r[i];
    s && o.forEach(function(a) {
      let l = r[a];
      l && o.forEach(function(u) {
        let d = l[i], c = s[u], f = l[u];
        if (d && c && f) {
          let h = d.distance + c.distance;
          h < f.distance && (f.distance = h, f.predecessor = c.predecessor);
        }
      });
    });
  }), r;
}
var K = class extends Error {
  constructor(e) {
    super(e), this.name = "CycleException";
  }
};
function Ae(e) {
  let n = {}, t = {}, r = [];
  function o(i) {
    var s;
    if (i in t)
      throw new K;
    i in n || (t[i] = true, n[i] = true, (s = e.predecessors(i)) == null || s.forEach(o), delete t[i], r.push(i));
  }
  if (e.sinks().forEach(o), Object.keys(n).length !== e.nodeCount())
    throw new K;
  return r;
}
function Qn(e) {
  try {
    Ae(e);
  } catch (n) {
    if (n instanceof K)
      return false;
    throw n;
  }
  return true;
}
function Zn(e, n, t, r, o) {
  Array.isArray(n) || (n = [n]);
  let i = (a) => {
    var l;
    return (l = e.isDirected() ? e.successors(a) : e.neighbors(a)) != null ? l : [];
  }, s = {};
  return n.forEach(function(a) {
    if (!e.hasNode(a))
      throw new Error("Graph does not have node: " + a);
    o = Ve(e, a, t === "post", s, i, r, o);
  }), o;
}
function Ve(e, n, t, r, o, i, s) {
  return n in r || (r[n] = true, t || (s = i(s, n)), o(n).forEach(function(a) {
    s = Ve(e, a, t, r, o, i, s);
  }), t && (s = i(s, n))), s;
}
function De(e, n, t) {
  return Zn(e, n, t, function(r, o) {
    return r.push(o), r;
  }, []);
}
function et(e, n) {
  return De(e, n, "post");
}
function nt(e, n) {
  return De(e, n, "pre");
}
function tt(e, n) {
  var t;
  let r = new Q, o = {}, i = new Pe, s;
  function a(d) {
    let c = d.v === s ? d.w : d.v, f = i.priority(c);
    if (f !== undefined) {
      let h = n(d);
      h < f && (o[c] = s, i.decrease(c, h));
    }
  }
  if (e.nodeCount() === 0)
    return r;
  e.nodes().forEach(function(d) {
    i.add(d, Number.POSITIVE_INFINITY), r.setNode(d);
  });
  let l = e.nodes()[0];
  l !== undefined && i.decrease(l, 0);
  let u = false;
  for (;i.size() > 0; ) {
    if (s = i.removeMin(), s in o)
      r.setEdge(s, o[s]);
    else {
      if (u)
        throw new Error("Input graph is not connected: " + e);
      u = true;
    }
    (t = e.nodeEdges(s)) == null || t.forEach(a);
  }
  return r;
}
function rt(e, n, t, r) {
  return ot(e, n, t, r != null ? r : (o) => {
    var i;
    return (i = e.outEdges(o)) != null ? i : [];
  });
}
function ot(e, n, t, r) {
  if (t === undefined)
    return J(e, n, t, r);
  let o = false, i = e.nodes();
  for (let s = 0;s < i.length; s++) {
    let a = i[s];
    if (a === undefined)
      continue;
    let l = r(a);
    for (let u = 0;u < l.length; u++) {
      let d = l[u];
      if (!d)
        continue;
      let c = d.v === a ? d.v : d.w, f = c === d.v ? d.w : d.v;
      t({ v: c, w: f }) < 0 && (o = true);
    }
    if (o)
      return Me(e, n, t, r);
  }
  return J(e, n, t, r);
}
var T = Q;
function M(e, n, t, r) {
  let o = r;
  for (;e.hasNode(o); )
    o = $(r);
  return t.dummy = n, e.setNode(o, t), o;
}
function Ye(e) {
  let n = new T().setGraph(e.graph());
  return e.nodes().forEach((t) => n.setNode(t, e.node(t))), e.edges().forEach((t) => {
    let r = n.edge(t.v, t.w) || { weight: 0, minlen: 1 }, o = e.edge(t);
    n.setEdge(t.v, t.w, { weight: r.weight + o.weight, minlen: Math.max(r.minlen, o.minlen) });
  }), n;
}
function Z(e) {
  let n = new T({ multigraph: e.isMultigraph() }).setGraph(e.graph());
  return e.nodes().forEach((t) => {
    e.children(t).length || n.setNode(t, e.node(t));
  }), e.edges().forEach((t) => {
    n.setEdge(t, e.edge(t));
  }), n;
}
function se(e, n) {
  let { x: t, y: r } = e, o = n.x - t, i = n.y - r, s = e.width / 2, a = e.height / 2;
  if (!o && !i)
    throw new Error("Not possible to find intersection inside of the rectangle");
  let l, u;
  return Math.abs(i) * s > Math.abs(o) * a ? (i < 0 && (a = -a), l = a * o / i, u = a) : (o < 0 && (s = -s), l = s, u = s * i / o), { x: t + l, y: r + u };
}
function P(e) {
  let n = A(de(e) + 1).map(() => []);
  return e.nodes().forEach((t) => {
    let r = e.node(t), o = r.rank;
    o !== undefined && (n[o] || (n[o] = []), n[o][r.order] = t);
  }), n;
}
function We(e) {
  let n = e.nodes().map((r) => {
    let o = e.node(r).rank;
    return o === undefined ? Number.MAX_VALUE : o;
  }), t = R(Math.min, n);
  e.nodes().forEach((r) => {
    let o = e.node(r);
    Object.hasOwn(o, "rank") && (o.rank -= t);
  });
}
function Be(e) {
  let n = e.nodes().map((s) => e.node(s).rank).filter((s) => s !== undefined), t = R(Math.min, n), r = [];
  e.nodes().forEach((s) => {
    let a = e.node(s).rank - t;
    r[a] || (r[a] = []), r[a].push(s);
  });
  let o = 0, i = e.graph().nodeRankFactor;
  Array.from(r).forEach((s, a) => {
    s === undefined && a % i !== 0 ? --o : s !== undefined && o && s.forEach((l) => e.node(l).rank += o);
  });
}
function ae(e, n, t, r) {
  let o = { width: 0, height: 0 };
  return arguments.length >= 4 && (o.rank = t, o.order = r), M(e, "border", o, n);
}
function it(e, n = Xe) {
  let t = [];
  for (let r = 0;r < e.length; r += n) {
    let o = e.slice(r, r + n);
    t.push(o);
  }
  return t;
}
var Xe = 65535;
function R(e, n) {
  if (n.length > Xe) {
    let t = it(n);
    return e(...t.map((r) => e(...r)));
  } else
    return e(...n);
}
function de(e) {
  let t = e.nodes().map((r) => {
    let o = e.node(r).rank;
    return o === undefined ? Number.MIN_VALUE : o;
  });
  return R(Math.max, t);
}
function ze(e, n) {
  let t = { lhs: [], rhs: [] };
  return e.forEach((r) => {
    n(r) ? t.lhs.push(r) : t.rhs.push(r);
  }), t;
}
function q(e, n) {
  return n();
}
var st = 0;
function $(e) {
  let n = ++st;
  return e + ("" + n);
}
function A(e, n, t = 1) {
  n == null && (n = e, e = 0);
  let r = (i) => i < n;
  t < 0 && (r = (i) => n < i);
  let o = [];
  for (let i = e;r(i); i += t)
    o.push(i);
  return o;
}
function B(e, n) {
  let t = {};
  for (let r of n)
    e[r] !== undefined && (t[r] = e[r]);
  return t;
}
function X(e, n) {
  let t;
  return typeof n == "string" ? t = (r) => r[n] : t = n, Object.entries(e).reduce((r, [o, i]) => (r[o] = t(i, o), r), {});
}
function He(e, n) {
  return e.reduce((t, r, o) => (t[r] = n[o], t), {});
}
var D = "\x00";
function ee(e, n, t) {
  var u, d, c, f, h, p;
  if (!(e && n && t && n.dummy === "edge" && t.dummy === "edge" && n.edgeObj && t.edgeObj && e[n.edgeObj.v] && e[t.edgeObj.v] && e[n.edgeObj.w] && e[t.edgeObj.w]))
    return 0;
  let r = true;
  n.edgeObj.w === t.edgeObj.w && (r = false);
  let o = r ? (d = (u = e[n.edgeObj.v]) == null ? undefined : u.rank) != null ? d : NaN + 1 : (f = (c = e[n.edgeObj.w]) == null ? undefined : c.rank) != null ? f : NaN - 1, i = Object.entries(e).find((E) => {
    var y, L;
    return ((y = E[1].edgeObj) == null ? undefined : y.v) === n.edgeObj.v && ((L = E[1].edgeObj) == null ? undefined : L.w) === n.edgeObj.w && E[1].rank === o;
  }), s = Object.entries(e).find((E) => {
    var y, L;
    return ((y = E[1].edgeObj) == null ? undefined : y.v) === t.edgeObj.v && ((L = E[1].edgeObj) == null ? undefined : L.w) === t.edgeObj.w && E[1].rank === o;
  });
  if (!i || !s)
    return 0;
  let a = (h = i[1].order) != null ? h : NaN, l = (p = s[1].order) != null ? p : NaN;
  return isNaN(a - l) ? 0 : a - l;
}
var ce = class {
  constructor() {
    je(this, "_sentinel");
    let n = {};
    n._next = n._prev = n, this._sentinel = n;
  }
  dequeue() {
    let n = this._sentinel, t = n._prev;
    if (t !== n)
      return qe(t), t;
  }
  enqueue(n) {
    let t = this._sentinel;
    n._prev && n._next && qe(n), n._next = t._next, t._next._prev = n, t._next = n, n._prev = t;
  }
  toString() {
    let n = [], t = this._sentinel, r = t._prev;
    for (;r !== t; )
      n.push(JSON.stringify(r, at)), r = r._prev;
    return "[" + n.join(", ") + "]";
  }
};
function qe(e) {
  e._prev._next = e._next, e._next._prev = e._prev, delete e._next, delete e._prev;
}
function at(e, n) {
  if (e !== "_next" && e !== "_prev")
    return n;
}
var $e = ce;
var dt = () => 1;
function be(e, n) {
  if (e.nodeCount() <= 1)
    return [];
  let t = ut(e, n || dt);
  return lt(t.graph, t.buckets, t.zeroIdx).flatMap((o) => e.outEdges(o.v, o.w) || []);
}
function lt(e, n, t) {
  var a;
  let r = [], o = n[n.length - 1], i = n[0], s;
  for (;e.nodeCount(); ) {
    for (;s = i.dequeue(); )
      fe(e, n, t, s);
    for (;s = o.dequeue(); )
      fe(e, n, t, s);
    if (e.nodeCount()) {
      for (let l = n.length - 2;l > 0; --l)
        if (s = (a = n[l]) == null ? undefined : a.dequeue(), s) {
          r = r.concat(fe(e, n, t, s, true) || []);
          break;
        }
    }
  }
  return r;
}
function fe(e, n, t, r, o) {
  let i = [], s = o ? i : undefined;
  return (e.inEdges(r.v) || []).forEach((a) => {
    let l = e.edge(a), u = e.node(a.v);
    o && i.push({ v: a.v, w: a.w }), u.out -= l, he(n, t, u);
  }), (e.outEdges(r.v) || []).forEach((a) => {
    let l = e.edge(a), u = a.w, d = e.node(u);
    d.in -= l, he(n, t, d);
  }), e.removeNode(r.v), s;
}
function ut(e, n) {
  let t = new T, r = 0, o = 0;
  e.nodes().forEach((a) => {
    t.setNode(a, { v: a, in: 0, out: 0 });
  }), e.edges().forEach((a) => {
    let l = t.edge(a.v, a.w) || 0, u = n(a), d = l + u;
    t.setEdge(a.v, a.w, d);
    let c = t.node(a.v), f = t.node(a.w);
    o = Math.max(o, c.out += u), r = Math.max(r, f.in += u);
  });
  let i = ct(o + r + 3).map(() => new $e), s = r + 1;
  return t.nodes().forEach((a) => {
    he(i, s, t.node(a));
  }), { graph: t, buckets: i, zeroIdx: s };
}
function he(e, n, t) {
  var r, o, i;
  t.out ? t.in ? (i = e[t.out - t.in + n]) == null || i.enqueue(t) : (o = e[e.length - 1]) == null || o.enqueue(t) : (r = e[0]) == null || r.enqueue(t);
}
function ct(e) {
  let n = [];
  for (let t = 0;t < e; t++)
    n.push(t);
  return n;
}
function Ue(e, n) {
  (e.graph().acyclicer === "greedy" ? be(e, r(e)) : ft(e, n != null ? n : null)).forEach((o) => {
    let i = e.edge(o);
    e.removeEdge(o), i.forwardName = o.name, i.reversed = true, e.setEdge(o.w, o.v, i, $("rev"));
  });
  function r(o) {
    return (i) => o.edge(i).weight;
  }
}
function ft(e, n) {
  let t = [], r = {}, o = {};
  function i(l) {
    Object.hasOwn(o, l) || (o[l] = true, r[l] = true, e.outEdges(l).forEach((u) => {
      Object.hasOwn(r, u.w) ? t.push(u) : i(u.w);
    }), delete r[l]);
  }
  function s(l) {
    var u;
    Object.hasOwn(o, l) || (o[l] = true, r[l] = true, (u = e.outEdges(l)) == null || u.forEach((d) => {
      var c, f;
      Object.hasOwn(r, d.w) || ((c = n.node(l)) == null ? undefined : c.rank) > ((f = n.node(d.w)) == null ? undefined : f.rank) && ht(e, d.w, d) ? t.push(d) : s(d.w);
    }), delete r[l]);
  }
  let a = i;
  return n && typeof n.node == "function" && (a = s), e.sources().forEach(a), e.nodes().forEach(a), t;
}
function Je(e) {
  e.edges().forEach((n) => {
    let t = e.edge(n);
    if (t.reversed) {
      e.removeEdge(n);
      let r = t.forwardName;
      delete t.reversed, delete t.forwardName, e.setEdge(n.w, n.v, t, r);
    }
  });
}
function ht(e, n, t) {
  let r = new Set;
  function o(i) {
    var s;
    if (e.sources().includes(i))
      return true;
    r.add(i);
    for (let a of (s = e.inEdges(i)) != null ? s : [])
      if (!(a.v === t.v && a.w === t.w) && !r.has(a.v) && o(a.v))
        return true;
    return false;
  }
  return o(n);
}
function Ke(e) {
  e.graph().dummyChains = [], e.edges().forEach((n) => gt(e, n));
}
function gt(e, n) {
  let t = n.v, r = e.node(t).rank, o = n.w, i = e.node(o).rank, s = n.name, a = e.edge(n), l = a.labelRank;
  if (i === r + 1)
    return;
  e.removeEdge(n);
  let u, d, c;
  for (c = 0, ++r;r < i; ++c, ++r)
    a.points = [], d = { width: 0, height: 0, edgeLabel: a, edgeObj: n, rank: r }, u = M(e, "edge", d, "_d"), r === l && (d.width = a.width, d.height = a.height, d.dummy = "edge-label", d.labelpos = a.labelpos), e.setEdge(t, u, { weight: a.weight }, s), c === 0 && e.graph().dummyChains.push(u), t = u;
  e.setEdge(t, o, { weight: a.weight }, s);
}
function Qe(e) {
  e.graph().dummyChains.forEach((n) => {
    let t = e.node(n), r = t.edgeLabel, o;
    for (e.setEdge(t.edgeObj, r);t.dummy; )
      o = e.successors(n)[0], e.removeNode(n), r.points.push({ x: t.x, y: t.y }), t.dummy === "edge-label" && (r.x = t.x, r.y = t.y, r.width = t.width, r.height = t.height), n = o, t = e.node(n);
  });
}
function U(e) {
  let n = {};
  function t(r) {
    let o = e.node(r);
    if (Object.hasOwn(n, r))
      return o.rank;
    n[r] = true;
    let i = e.outEdges(r), s = i ? i.map((l) => l == null ? Number.POSITIVE_INFINITY : t(l.w) - e.edge(l).minlen) : [], a = R(Math.min, s);
    return a === Number.POSITIVE_INFINITY && (a = 0), o.rank = a;
  }
  e.sources().forEach(t);
}
function V(e, n) {
  return e.node(n.w).rank - e.node(n.v).rank - e.edge(n).minlen;
}
var ne = mt;
function mt(e) {
  let n = new T({ directed: false }), t = e.nodes();
  if (t.length === 0)
    throw new Error("Graph must have at least one node");
  let r = t[0], o = e.nodeCount();
  n.setNode(r, {});
  let i, s;
  for (;Et(n, e) < o && (i = Lt(n, e), !!i); )
    s = n.hasNode(i.v) ? V(e, i) : -V(e, i), yt(n, e, s);
  return n;
}
function Et(e, n) {
  function t(r) {
    let o = n.nodeEdges(r);
    o && o.forEach((i) => {
      let s = i.v, a = r === s ? i.w : s;
      !e.hasNode(a) && !V(n, i) && (e.setNode(a, {}), e.setEdge(r, a, {}), t(a));
    });
  }
  return e.nodes().forEach(t), e.nodeCount();
}
function Lt(e, n) {
  return n.edges().reduce((r, o) => {
    let i = Number.POSITIVE_INFINITY;
    return e.hasNode(o.v) !== e.hasNode(o.w) && (i = V(n, o)), i < r[0] ? [i, o] : r;
  }, [Number.POSITIVE_INFINITY, null])[1];
}
function yt(e, n, t) {
  e.nodes().forEach((r) => n.node(r).rank += t);
}
var { preorder: wt, postorder: Nt } = H;
var en = Y;
Y.initLowLimValues = pe;
Y.initCutValues = ge;
Y.calcCutValue = nn;
Y.leaveEdge = rn;
Y.enterEdge = on;
Y.exchangeEdges = sn;
function Y(e) {
  e = Ye(e), U(e);
  let n = ne(e);
  pe(n), ge(n, e);
  let t, r;
  for (;t = rn(n); )
    r = on(n, e, t), sn(n, e, t, r);
}
function ge(e, n) {
  let t = Nt(e, e.nodes());
  t = t.slice(0, t.length - 1), t.forEach((r) => Gt(e, n, r));
}
function Gt(e, n, t) {
  let o = e.node(t).parent, i = e.edge(t, o);
  i.cutvalue = nn(e, n, t);
}
function nn(e, n, t) {
  let o = e.node(t).parent, i = true, s = n.edge(t, o), a = 0;
  s || (i = false, s = n.edge(o, t)), a = s.weight;
  let l = n.nodeEdges(t);
  return l && l.forEach((u) => {
    let d = u.v === t, c = d ? u.w : u.v;
    if (c !== o) {
      let f = d === i, h = n.edge(u).weight;
      if (a += f ? h : -h, kt(e, t, c)) {
        let E = e.edge(t, c).cutvalue;
        a += f ? -E : E;
      }
    }
  }), a;
}
function pe(e, n) {
  arguments.length < 2 && (n = e.nodes()[0]), tn(e, {}, 1, n);
}
function tn(e, n, t, r, o) {
  let i = t, s = e.node(r);
  n[r] = true;
  let a = e.neighbors(r);
  return a && a.forEach((l) => {
    Object.hasOwn(n, l) || (t = tn(e, n, t, l, r));
  }), s.low = i, s.lim = t++, o ? s.parent = o : delete s.parent, t;
}
function rn(e) {
  return e.edges().find((n) => e.edge(n).cutvalue < 0);
}
function on(e, n, t) {
  let { v: r, w: o } = t;
  n.hasEdge(r, o) || (r = t.w, o = t.v);
  let i = e.node(r), s = e.node(o), a = i, l = false;
  return i.lim > s.lim && (a = s, l = true), n.edges().filter((d) => l === Ze(e, e.node(d.v), a) && l !== Ze(e, e.node(d.w), a)).reduce((d, c) => V(n, c) < V(n, d) ? c : d);
}
function sn(e, n, t, r) {
  let { v: o, w: i } = t;
  e.removeEdge(o, i), e.setEdge(r.v, r.w, {}), pe(e), ge(e, n), vt(e, n);
}
function vt(e, n) {
  let t = e.nodes().find((o) => !e.node(o).parent);
  if (!t)
    return;
  let r = wt(e, [t]);
  r = r.slice(1), r.forEach((o) => {
    let s = e.node(o).parent, a = n.edge(o, s), l = false;
    a || (a = n.edge(s, o), l = true), n.node(o).rank = n.node(s).rank + (l ? a.minlen : -a.minlen);
  });
}
function kt(e, n, t) {
  return e.hasEdge(n, t);
}
function Ze(e, n, t) {
  return t.low <= n.lim && n.lim <= t.lim;
}
var dn = xt;
function xt(e) {
  let n = e.graph().ranker;
  if (typeof n == "function")
    return n(e);
  switch (n) {
    case "network-simplex":
      an(e);
      break;
    case "tight-tree":
      Ot(e);
      break;
    case "longest-path":
      _t(e);
      break;
    case "none":
      break;
    default:
      an(e);
  }
}
var _t = U;
function Ot(e) {
  U(e), ne(e);
}
function an(e) {
  en(e);
}
var ln = Ct;
function Ct(e) {
  let n = jt(e), t = e.graph();
  if (!Array.isArray(t.dummyChains))
    return;
  t.dummyChains.forEach((o) => {
    let i = e.node(o), s = i.edgeObj, a = Tt(e, n, s.v, s.w), { path: l, lca: u } = a, d = 0, c = l[d], f = true;
    for (;o !== s.w; ) {
      if (i = e.node(o), f) {
        for (;(c = l[d]) !== u && e.node(c).maxRank < i.rank; )
          d++;
        c === u && (f = false);
      }
      if (!f) {
        for (;d < l.length - 1 && e.node(l[d + 1]).minRank <= i.rank; )
          d++;
        c = l[d];
      }
      c !== undefined && e.setParent(o, c), o = e.successors(o)[0];
    }
  });
}
function Tt(e, n, t, r) {
  let o = [], i = [], s = Math.min(n[t].low, n[r].low), a = Math.max(n[t].lim, n[r].lim), l;
  l = t;
  do
    l = e.parent(l), o.push(l);
  while (l && (n[l].low > s || a > n[l].lim));
  let u = l, d = r;
  for (;(d = e.parent(d)) !== u; )
    i.push(d);
  return { path: o.concat(i.reverse()), lca: u };
}
function jt(e) {
  let n = {}, t = 0;
  function r(o) {
    let i = t;
    e.children(o).forEach(r), n[o] = { low: i, lim: t++ };
  }
  return e.children(D).forEach(r), n;
}
function un(e) {
  let n = M(e, "root", {}, "_root"), t = Rt(e), r = Object.values(t), o = R(Math.max, r) - 1, i = 2 * o + 1;
  e.graph().nestingRoot = n, e.edges().forEach((a) => e.edge(a).minlen *= i);
  let s = It(e) + 1;
  e.children(D).forEach((a) => {
    cn(e, n, i, s, o, t, a);
  }), e.graph().nodeRankFactor = i;
}
function cn(e, n, t, r, o, i, s) {
  var c;
  let a = e.children(s);
  if (!a.length) {
    s !== n && e.setEdge(n, s, { weight: 0, minlen: t });
    return;
  }
  let l = ae(e, "_bt"), u = ae(e, "_bb"), d = e.node(s);
  e.setParent(l, s), d.borderTop = l, e.setParent(u, s), d.borderBottom = u, a.forEach((f) => {
    var b;
    cn(e, n, t, r, o, i, f);
    let h = e.node(f), p = h.borderTop ? h.borderTop : f, E = h.borderBottom ? h.borderBottom : f, y = h.borderTop ? r : 2 * r, L = p !== E ? 1 : o - ((b = i[s]) != null ? b : 0) + 1;
    e.setEdge(l, p, { weight: y, minlen: L, nestingEdge: true }), e.setEdge(E, u, { weight: y, minlen: L, nestingEdge: true });
  }), e.parent(s) || e.setEdge(n, l, { weight: 0, minlen: o + ((c = i[s]) != null ? c : 0) });
}
function Rt(e) {
  let n = {};
  function t(r, o) {
    let i = e.children(r);
    i && i.length && i.forEach((s) => t(s, o + 1)), n[r] = o;
  }
  return e.children(D).forEach((r) => t(r, 1)), n;
}
function It(e) {
  return e.edges().reduce((n, t) => n + e.edge(t).weight, 0);
}
function fn(e) {
  let n = e.graph();
  e.removeNode(n.nestingRoot), delete n.nestingRoot, e.edges().forEach((t) => {
    e.edge(t).nestingEdge && e.removeEdge(t);
  });
}
var bn = Mt;
function Mt(e) {
  function n(t) {
    let r = e.children(t), o = e.node(t);
    if (r.length && r.forEach(n), o && Object.hasOwn(o, "minRank")) {
      o.borderLeft = [], o.borderRight = [];
      for (let i = o.minRank, s = o.maxRank + 1;i < s; ++i)
        hn(e, "borderLeft", "_bl", t, o, i), hn(e, "borderRight", "_br", t, o, i);
    }
  }
  e.children(D).forEach(n);
}
function hn(e, n, t, r, o, i) {
  let s = { width: 0, height: 0, rank: i, borderType: n }, a = o[n][i - 1], l = M(e, "border", s, t);
  o[n][i] = l, e.setParent(l, r), a && e.setEdge(a, l, { weight: 1 });
}
function pn(e) {
  var t;
  let n = (t = e.graph().rankdir) == null ? undefined : t.toLowerCase();
  (n === "lr" || n === "rl") && En(e);
}
function mn(e) {
  var t;
  let n = (t = e.graph().rankdir) == null ? undefined : t.toLowerCase();
  (n === "bt" || n === "rl") && Pt(e), (n === "lr" || n === "rl") && (Ft(e), En(e));
}
function En(e) {
  e.nodes().forEach((n) => gn(e.node(n))), e.edges().forEach((n) => gn(e.edge(n)));
}
function gn(e) {
  let n = e.width;
  e.width = e.height, e.height = n;
}
function Pt(e) {
  e.nodes().forEach((n) => me(e.node(n))), e.edges().forEach((n) => {
    var r;
    let t = e.edge(n);
    (r = t.points) == null || r.forEach(me), Object.hasOwn(t, "y") && me(t);
  });
}
function me(e) {
  e.y = -e.y;
}
function Ft(e) {
  e.nodes().forEach((n) => Ee(e.node(n))), e.edges().forEach((n) => {
    var r;
    let t = e.edge(n);
    (r = t.points) == null || r.forEach(Ee), Object.hasOwn(t, "x") && Ee(t);
  });
}
function Ee(e) {
  let n = e.x;
  e.x = e.y, e.y = n;
}
function Le(e, n = null) {
  let t = {}, r = e.nodes().filter((d) => !e.children(d).length), o = r.map((d) => e.node(d).rank), i = R(Math.max, o), s = A(i + 1).map(() => []);
  function a(d) {
    if (t[d])
      return;
    t[d] = true;
    let c = e.node(d);
    s[c.rank].push(d);
    let f = e.successors(d);
    f && [...f].sort((p, E) => u(p, E)).forEach(a);
  }
  r.sort((d, c) => e.node(d).rank - e.node(c).rank).forEach(a);
  function u(d, c) {
    let f = e.node(d), h = e.node(c);
    return ee(n, f, h);
  }
  return s;
}
function ye(e, n) {
  let t = 0;
  for (let r = 1;r < n.length; ++r)
    t += Vt(e, n[r - 1], n[r]);
  return t;
}
function Vt(e, n, t) {
  let r = He(t, t.map((u, d) => d)), o = n.flatMap((u) => {
    let d = e.outEdges(u);
    return d ? d.map((c) => ({ pos: r[c.w], weight: e.edge(c).weight })).sort((c, f) => c.pos - f.pos) : [];
  }), i = 1;
  for (;i < t.length; )
    i <<= 1;
  let s = 2 * i - 1;
  i -= 1;
  let a = new Array(s).fill(0), l = 0;
  return o.forEach((u) => {
    let d = u.pos + i;
    a[d] += u.weight;
    let c = 0;
    for (;d > 0; )
      d % 2 && (c += a[d + 1]), d = d - 1 >> 1, a[d] += u.weight;
    l += u.weight * c;
  }), l;
}
function we(e, n = []) {
  return n.map((t) => {
    let r = e.inEdges(t);
    if (!r || !r.length)
      return { v: t };
    {
      let o = r.reduce((i, s) => {
        let a = e.edge(s), l = e.node(s.v);
        return { sum: i.sum + a.weight * l.order, weight: i.weight + a.weight };
      }, { sum: 0, weight: 0 });
      return { v: t, barycenter: o.sum / o.weight, weight: o.weight };
    }
  });
}
function Ne(e, n) {
  let t = {};
  e.forEach((o, i) => {
    let s = { indegree: 0, in: [], out: [], vs: [o.v], i };
    o.barycenter !== undefined && (s.barycenter = o.barycenter, s.weight = o.weight), t[o.v] = s;
  }), n.edges().forEach((o) => {
    let i = t[o.v], s = t[o.w];
    i !== undefined && s !== undefined && (s.indegree++, i.out.push(s));
  });
  let r = Object.values(t).filter((o) => !o.indegree);
  return Dt(r);
}
function Dt(e) {
  let n = [];
  function t(o) {
    return (i) => {
      i.merged || (i.barycenter === undefined || o.barycenter === undefined || i.barycenter >= o.barycenter) && Yt(o, i);
    };
  }
  function r(o) {
    return (i) => {
      i.in.push(o), --i.indegree === 0 && e.push(i);
    };
  }
  for (;e.length; ) {
    let o = e.pop();
    n.push(o), o.in.reverse().forEach(t(o)), o.out.forEach(r(o));
  }
  return n.filter((o) => !o.merged).map((o) => B(o, ["vs", "i", "barycenter", "weight"]));
}
function Yt(e, n) {
  let t = 0, r = 0;
  e.weight && (t += e.barycenter * e.weight, r += e.weight), n.weight && (t += n.barycenter * n.weight, r += n.weight), e.vs = n.vs.concat(e.vs), e.barycenter = t / r, e.weight = r, e.i = Math.min(n.i, e.i), n.merged = true;
}
function Ge(e, n, t, r, o) {
  let i = {}, s = null, a = null, l = o;
  typeof n == "boolean" ? (l = n, i = {}) : n && (i = n, s = t != null ? t : null, a = r != null ? r : null);
  let u = ze(e, (L) => Object.hasOwn(L, "barycenter")), d = u.lhs, c = u.rhs.sort((L, b) => b.i - L.i), f = [], h = 0, p = 0, E = 0;
  d.sort(Wt(a, s, !!l));
  for (let [L, b] of Object.entries(i)) {
    let g = d.findIndex((m) => m.vs[0] === L);
    d.splice(g + 1, 0, b);
  }
  E = Ln(f, c, E), d.forEach((L) => {
    E += L.vs.length, f.push(L.vs), h += L.barycenter * L.weight, p += L.weight, E = Ln(f, c, E);
  });
  let y = { vs: f.flat(1) };
  return p && (y.barycenter = h / p, y.weight = p), y;
}
function Ln(e, n, t) {
  let r;
  for (;n.length && (r = n[n.length - 1]).i <= t; )
    n.pop(), e.push(r.vs), t++;
  return t;
}
function Wt(e, n, t) {
  return (r, o) => {
    if (r.barycenter < o.barycenter)
      return -1;
    if (r.barycenter > o.barycenter)
      return 1;
    if (e && (typeof r.vs[0] == "string" || typeof o.vs[0] == "string")) {
      let i = e.node(r.vs[0]), s = e.node(o.vs[0]), a = ee(n, i, s);
      if (a !== 0)
        return a;
    }
    return t ? o.i - r.i : r.i - o.i;
  };
}
function te(e, n, t, r, o) {
  var L, b, g, m, w, k, _, C, j, I, S;
  let i = null, s = o;
  typeof r == "boolean" ? (s = r, i = null) : r !== undefined && (i = r);
  let a = e.children(n), l = e.node(n), u = l ? l.borderLeft : undefined, d = l ? l.borderRight : undefined, c = {};
  u && (a = a.filter((G) => G !== u && G !== d));
  let f = we(e, a);
  f.forEach((G) => {
    if (e.children(G.v).length) {
      let { result: x } = te(e, G.v, t, i, s);
      c[G.v] = x, Object.hasOwn(x, "barycenter") && Xt(G, x);
    }
  });
  let h = Ne(f, t);
  Bt(h, c);
  let p = {}, E = false;
  for (let G = 0;G < h.length; G++)
    for (let x = G + 1;x < h.length; x++)
      if (!(!h[G] || !h[x] || !((L = h[G]) != null && L.barycenter) || !((b = h[x]) != null && b.barycenter)) && ((g = h[G]) == null ? undefined : g.barycenter) === h[x].barycenter) {
        let v = (w = (m = h[G]) == null ? undefined : m.vs[0]) != null ? w : "", N = (_ = (k = h[x]) == null ? undefined : k.vs[0]) != null ? _ : "", O = e.node(v), W = e.node(N);
        if (O.dummy === "edge" && W.dummy === "edge" && ((C = O.edgeObj) == null ? undefined : C.v) === ((j = W.edgeObj) == null ? undefined : j.v) && ((I = O.edgeObj) == null ? undefined : I.w) === ((S = W.edgeObj) == null ? undefined : S.w))
          if (O.edgeLabel.reversed) {
            p[N] = h[G], h.splice(G, 1), G--;
            break;
          } else
            p[v] = h[x], h.splice(x, 1), x--;
        else
          E = true;
      }
  let y = Ge(h, p, i, e, s);
  if (u && d) {
    y.vs = [u, y.vs, d].flat(1);
    let G = e.predecessors(u);
    if (G && G.length) {
      let x = e.node(G[0]), v = e.predecessors(d), N = e.node(v[0]);
      Object.hasOwn(y, "barycenter") || (y.barycenter = 0, y.weight = 0), y.barycenter = (y.barycenter * y.weight + x.order + N.order) / (y.weight + 2), y.weight += 2;
    }
  }
  return Object.defineProperty(y, "result", { value: y, enumerable: false, configurable: true, writable: true }), Object.defineProperty(y, "usedBias", { value: E, enumerable: false, configurable: true, writable: true }), y;
}
function Bt(e, n) {
  e.forEach((t) => {
    t.vs = t.vs.flatMap((r) => n[r] ? n[r].vs : r);
  });
}
function Xt(e, n) {
  e.barycenter !== undefined ? (e.barycenter = (e.barycenter * e.weight + n.barycenter * n.weight) / (e.weight + n.weight), e.weight += n.weight) : (e.barycenter = n.barycenter, e.weight = n.weight);
}
function ve(e, n, t, r) {
  r || (r = e.nodes());
  let o = zt(e), i = new T({ compound: true }).setGraph({ root: o }).setDefaultNodeLabel((s) => e.node(s));
  return r.forEach((s) => {
    let a = e.node(s), l = e.parent(s);
    if (a.rank === n || a.minRank <= n && n <= a.maxRank) {
      i.setNode(s), i.setParent(s, l || o);
      let u = e[t](s);
      u && u.forEach((d) => {
        let c = d.v === s ? d.w : d.v, f = i.edge(c, s), h = f !== undefined ? f.weight : 0;
        i.setEdge(c, s, { weight: e.edge(d).weight + h });
      }), Object.hasOwn(a, "minRank") && i.setNode(s, { borderLeft: a.borderLeft[n], borderRight: a.borderRight[n] });
    }
  }), i;
}
function zt(e) {
  let n;
  for (;e.hasNode(n = $("_root")); )
    ;
  return n;
}
function ke(e, n, t) {
  let r = {}, o;
  t.forEach((i) => {
    let s = e.parent(i), a, l;
    for (;s; ) {
      if (a = e.parent(s), a ? (l = r[a], r[a] = s) : (l = o, o = s), l && l !== s) {
        n.setEdge(l, s);
        return;
      }
      s = a;
    }
  });
}
function re(e, n = {}, t = null) {
  if (typeof n.customOrder == "function") {
    n.customOrder(e, re);
    return;
  }
  let r = de(e), o = yn(e, A(1, r + 1), "inEdges"), i = yn(e, A(r - 1, -1, -1), "outEdges"), s = Le(e, t);
  if (wn(e, s), n.disableOptimalOrderHeuristic)
    return;
  let a = Number.POSITIVE_INFINITY, l, u = n.constraints || [];
  for (let d = 0, c = 0;c < 4; ++d, ++c) {
    Ht(d % 2 ? o : i, d % 4 >= 2, u, t), s = P(e);
    let f = ye(e, s);
    f < a ? (c = 0, l = Object.assign({}, s), a = f) : f === a && (l = structuredClone(s));
  }
  wn(e, l);
}
function yn(e, n, t) {
  let r = new Map, o = (i, s) => {
    r.has(i) || r.set(i, []), r.get(i).push(s);
  };
  for (let i of e.nodes()) {
    let s = e.node(i);
    if (typeof s.rank == "number" && o(s.rank, i), typeof s.minRank == "number" && typeof s.maxRank == "number")
      for (let a = s.minRank;a <= s.maxRank; a++)
        a !== s.rank && o(a, i);
  }
  return n.map(function(i) {
    return ve(e, i, t, r.get(i) || []);
  });
}
function Ht(e, n, t, r) {
  let o = true, i = new T;
  e.forEach(function(s) {
    t.forEach((d) => i.setEdge(d.left, d.right));
    let a = s.graph().root, { result: l, usedBias: u } = te(s, a, i, r, o);
    n && u && (o = !o), l.vs.forEach((d, c) => s.node(d).order = c), ke(s, i, l.vs);
  });
}
function wn(e, n) {
  Object.values(n).forEach((t) => t.forEach((r, o) => e.node(r).order = o));
}
function qt(e, n) {
  let t = {};
  function r(o, i) {
    let s = 0, a = 0, l = o.length, u = i[i.length - 1];
    return i.forEach((d, c) => {
      let f = Ut(e, d), h = f ? e.node(f).order : l;
      (f || d === u) && (i.slice(a, c + 1).forEach((p) => {
        let E = e.predecessors(p);
        E && E.forEach((y) => {
          let L = e.node(y), b = L.order;
          (b < s || h < b) && !(L.dummy && e.node(p).dummy) && Gn(t, y, p);
        });
      }), a = c + 1, s = h);
    }), i;
  }
  return n.length && n.reduce(r), t;
}
function $t(e, n) {
  let t = {};
  function r(i, s, a, l, u) {
    A(s, a).forEach((d) => {
      let c = i[d];
      if (c !== undefined && e.node(c).dummy) {
        let f = e.predecessors(c);
        f && f.forEach((h) => {
          if (h === undefined)
            return;
          let p = e.node(h);
          p.dummy && (p.order < l || p.order > u) && Gn(t, h, c);
        });
      }
    });
  }
  function o(i, s) {
    let a = -1, l = -1, u = 0;
    return s.forEach((d, c) => {
      if (e.node(d).dummy === "border") {
        let f = e.predecessors(d);
        if (f && f.length) {
          let h = f[0];
          if (h === undefined)
            return;
          l = e.node(h).order, r(s, u, c, a, l), u = c, a = l;
        }
      }
      r(s, u, s.length, l, i.length);
    }), s;
  }
  return n.length && n.reduce(o), t;
}
function Ut(e, n) {
  if (e.node(n).dummy) {
    let t = e.predecessors(n);
    if (t)
      return t.find((r) => e.node(r).dummy);
  }
}
function Gn(e, n, t) {
  if (n > t) {
    let o = n;
    n = t, t = o;
  }
  let r = e[n];
  r || (e[n] = r = {}), r[t] = true;
}
function Jt(e, n, t) {
  if (n > t) {
    let o = n;
    n = t, t = o;
  }
  let r = e[n];
  return r !== undefined && Object.hasOwn(r, t);
}
function Kt(e, n, t, r, o) {
  let i = {}, s = {}, a = {};
  return n.forEach((l) => {
    l.forEach((u, d) => {
      i[u] = u, s[u] = u, a[u] = d;
    });
  }), n.forEach((l) => {
    let u = -1, d = -1, c = false, f = l, h = l.findIndex((p) => (o == null ? undefined : o.includes(p)) || Nn(p, e, o));
    h > 0 && (f = [l[h], ...l.slice(0, h), ...l.slice(h + 1)], c = true), f.forEach((p) => {
      var y;
      let E = r(p);
      if (E && E.length) {
        o != null && o.includes(p) && (E = E.filter((g) => Nn(g, e, o)));
        let L = E.sort((g, m) => {
          let w = a[g], k = a[m];
          return (w !== undefined ? w : 0) - (k !== undefined ? k : 0);
        }), b = (L.length - 1) / 2;
        for (let g = Math.floor(b), m = Math.ceil(b);g <= m; ++g) {
          let w = L[g];
          if (w === undefined)
            continue;
          let k = a[w];
          if (k !== undefined && s[p] === p && u < k && a[w] !== d && !Jt(t, p, w)) {
            let _ = i[w];
            _ !== undefined && (s[w] = p, s[p] = i[p] = _, u = k, c && (u = -1, d = (y = a[w]) != null ? y : -1, c = false));
          }
        }
      }
    });
  }), { root: i, align: s };
}
function Qt(e, n, t, r, o = false) {
  let i = {}, s = Zt(e, n, t, o), a = o ? "borderLeft" : "borderRight";
  function l(h, p) {
    let E = s.nodes().slice(), y = {}, L = E.pop();
    for (;L; ) {
      if (y[L])
        h(L);
      else {
        y[L] = true, E.push(L);
        for (let b of p(L))
          E.push(b);
      }
      L = E.pop();
    }
  }
  function u(h) {
    let p = s.inEdges(h);
    p ? i[h] = p.reduce((E, y) => {
      var g;
      let L = (g = i[y.v]) != null ? g : 0, b = s.edge(y);
      return Math.max(E, L + (b !== undefined ? b : 0));
    }, 0) : i[h] = 0;
  }
  function d(h) {
    let p = s.outEdges(h), E = Number.POSITIVE_INFINITY;
    p && (E = p.reduce((L, b) => {
      let g = i[b.w], m = s.edge(b);
      return Math.min(L, (g !== undefined ? g : 0) - (m !== undefined ? m : 0));
    }, Number.POSITIVE_INFINITY));
    let y = e.node(h);
    E !== Number.POSITIVE_INFINITY && y.borderType !== a && (i[h] = Math.max(i[h] !== undefined ? i[h] : 0, E));
  }
  function c(h) {
    return s.predecessors(h) || [];
  }
  function f(h) {
    return s.successors(h) || [];
  }
  return l(u, c), l(d, f), Object.keys(r).forEach((h) => {
    var E;
    let p = t[h];
    p !== undefined && (i[h] = (E = i[p]) != null ? E : 0);
  }), i;
}
function Zt(e, n, t, r) {
  let o = new T, i = e.graph(), s = rr(i.nodesep, i.edgesep, r);
  return n.forEach((a) => {
    let l;
    a.forEach((u) => {
      let d = t[u];
      if (d !== undefined) {
        if (o.setNode(d), l !== undefined) {
          let c = t[l];
          if (c !== undefined) {
            let f = o.edge(c, d);
            o.setEdge(c, d, Math.max(s(e, u, l), f || 0));
          }
        }
        l = u;
      }
    });
  }), o;
}
function er(e, n) {
  return Object.values(n).reduce((t, r) => {
    let { NEGATIVE_INFINITY: o, POSITIVE_INFINITY: i } = Number;
    Object.entries(r).forEach(([a, l]) => {
      let u = or(e, a) / 2;
      o = Math.max(l + u, o), i = Math.min(l - u, i);
    });
    let s = o - i;
    return s < t[0] && (t = [s, r]), t;
  }, [Number.POSITIVE_INFINITY, null])[1];
}
function nr(e, n) {
  let t = Object.values(n), r = R(Math.min, t), o = R(Math.max, t);
  ["u", "d"].forEach((i) => {
    ["l", "r"].forEach((s) => {
      let a = i + s, l = e[a];
      if (!l || l === n)
        return;
      let u = Object.values(l), d = r - R(Math.min, u);
      s !== "l" && (d = o - R(Math.max, u)), d && (e[a] = X(l, (c) => c + d));
    });
  });
}
function tr(e, n = undefined) {
  let t = e.ul;
  return t ? X(t, (r, o) => {
    var s, a;
    if (n) {
      let l = n.toLowerCase(), u = e[l];
      if (u && u[o] !== undefined)
        return u[o];
    }
    let i = Object.values(e).map((l) => {
      let u = l[o];
      return u !== undefined ? u : 0;
    }).sort((l, u) => l - u);
    return (((s = i[1]) != null ? s : 0) + ((a = i[2]) != null ? a : 0)) / 2;
  }) : {};
}
function vn(e, n) {
  let t = P(e), r = Object.assign(qt(e, t), $t(e, t)), o = {}, i;
  ["u", "d"].forEach((a) => {
    i = a === "u" ? t : Object.values(t).reverse(), ["l", "r"].forEach((l) => {
      l === "r" && (i = i.map((f) => Object.values(f).reverse()));
      let d = Kt(e, i, r, (f) => (a === "u" ? e.predecessors(f) : e.successors(f)) || [], n), c = Qt(e, i, d.root, d.align, l === "r");
      l === "r" && (c = X(c, (f) => -f)), o[a + l] = c;
    });
  });
  let s = er(e, o);
  return nr(o, s), tr(o, e.graph().align);
}
function rr(e, n, t) {
  return (r, o, i) => {
    let s = r.node(o), a = r.node(i), l = 0, u;
    if (l += s.width / 2, Object.hasOwn(s, "labelpos"))
      switch (s.labelpos.toLowerCase()) {
        case "l":
          u = -s.width / 2;
          break;
        case "r":
          u = s.width / 2;
          break;
      }
    if (u && (l += t ? u : -u), u = undefined, l += (s.dummy ? n : e) / 2, l += (a.dummy ? n : e) / 2, l += a.width / 2, Object.hasOwn(a, "labelpos"))
      switch (a.labelpos.toLowerCase()) {
        case "l":
          u = a.width / 2;
          break;
        case "r":
          u = -a.width / 2;
          break;
      }
    return u && (l += t ? u : -u), l;
  };
}
function or(e, n) {
  return e.node(n).width;
}
function Nn(e, n, t) {
  var s;
  if (!t)
    return false;
  let r = (s = n.node(e)) == null ? undefined : s.edgeObj;
  if (!r || n.node(e).edgeLabel.reversed)
    return false;
  let o = t.indexOf(r == null ? undefined : r.v), i = t.indexOf(r == null ? undefined : r.w);
  return o !== -1 && i !== -1 && o === (i + 1) % t.length || o === (i - 1) % t.length;
}
function kn(e, n) {
  e = Z(e), ir(e), Object.entries(vn(e, n)).forEach(([t, r]) => e.node(t).x = r);
}
function ir(e) {
  let n = P(e), t = e.graph(), { ranksep: r, rankalign: o } = t, i = 0;
  n.forEach((s) => {
    let a = s.reduce((l, u) => {
      var c;
      let d = (c = e.node(u).height) != null ? c : 0;
      return l > d ? l : d;
    }, 0);
    s.forEach((l) => {
      let u = e.node(l);
      o === "top" ? u.y = i + u.height / 2 : o === "bottom" ? u.y = i + a - u.height / 2 : u.y = i + a / 2;
    }), i += a + r;
  });
}
var xn = new WeakMap;
function Oe(e, n = {}) {
  return Rn(e, q, n), e;
}
function _n(e, n, t) {
  let r = n;
  for (;r !== undefined; ) {
    let o = e.parent(r);
    if (o === t)
      return r;
    r = o;
  }
}
function Rn(e, n, t) {
  var L;
  let r = e.nodes().filter((b) => e.children(b).length), o = {};
  r.forEach((b) => {
    let g = e.node(b);
    if (g && g.rankdir) {
      let m = new T({ multigraph: true, compound: true });
      m.setGraph({ rankdir: g.rankdir });
      let w = e.children(b);
      w.forEach((v) => {
        let N = { ...e.node(v) };
        m.setNode(v, N);
        let O = e.parent(v);
        O && O !== b && w.includes(O) && m.setParent(v, O);
      });
      let k = new Set;
      e.edges().forEach((v) => {
        let N = _n(e, v.v, b), O = _n(e, v.w, b);
        if (N && O && N !== O) {
          let W = `${N}\x00${O}`;
          k.has(W) || (k.add(W), m.setEdge(N, O, { ...e.edge(v) }));
        }
      }), Rn(m, n, t);
      let _ = jn(m);
      On(_, n, t, null), Cn(m, _);
      let C = 1 / 0, j = 1 / 0, I = -1 / 0, S = -1 / 0;
      m.nodes().forEach((v) => {
        if (v === b)
          return;
        let N = m.node(v);
        N && typeof N.x == "number" && typeof N.y == "number" && typeof N.width == "number" && typeof N.height == "number" && (C = Math.min(C, N.x - N.width / 2), I = Math.max(I, N.x + N.width / 2), j = Math.min(j, N.y - N.height / 2), S = Math.max(S, N.y + N.height / 2));
      }), (!isFinite(C) || !isFinite(j) || !isFinite(I) || !isFinite(S)) && (C = j = 0, I = S = 0);
      let G = I - C, x = S - j;
      o[b] = { minX: C, minY: j, maxX: I, maxY: S, width: G, height: x, offsetX: C, offsetY: j }, g._dagreClusterSubgraph = m;
    }
  });
  let i = [], s = (b) => {
    let g = [], m = (e.children(b) || []).filter((w) => w !== b);
    for (;m.length > 0; ) {
      let w = m.shift();
      g.push(w), (e.children(w) || []).filter((k) => k !== w).forEach((k) => m.push(k));
    }
    return g;
  }, a = new Map;
  r.forEach((b) => {
    let g = e.node(b);
    g && g.rankdir && o[b] && a.set(b, (e.children(b) || []).filter((m) => m !== b));
  });
  let l = new Set([...a.values()].flat()), u = new Map;
  a.forEach((b, g) => {
    l.has(g) || u.set(g, s(g));
  });
  let d = new Set([...u.values()].flat()), c = (b) => {
    for (let [g, m] of u)
      if (m.includes(b))
        return g;
    return b;
  }, f = [];
  e.edges().forEach((b) => {
    (d.has(b.v) || d.has(b.w)) && f.push({ edge: b, label: e.edge(b) });
  });
  let h = new Map;
  d.forEach((b) => {
    let g = e.parent(b);
    h.set(b, typeof g == "string" ? g : undefined);
  }), u.forEach((b, g) => {
    let m = e.node(g), w = [];
    b.forEach((C) => {
      let j = e.node(C);
      j && (w.push({ id: C, node: j, parent: h.get(C) }), e.removeNode(C));
    });
    let k = f.filter(({ edge: C }) => b.includes(C.v) || b.includes(C.w)), _ = o[g];
    m && (i.push({ clusterId: g, subgraph: m._dagreClusterSubgraph, bounds: _, children: b, removedNodes: w, removedEdges: k }), m.width = _.width, m.height = _.height);
  });
  let p = new Set;
  f.forEach(({ edge: b, label: g }) => {
    let m = c(b.v), w = c(b.w);
    if (m !== w && e.hasNode(m) && e.hasNode(w)) {
      let k = `${m}\x00${w}`;
      p.has(k) || (p.add(k), e.setEdge(m, w, { ...g, width: 0, height: 0 }));
    }
  });
  let E = jn(e), y = On(E, n, t, (L = xn.get(e)) != null ? L : null);
  xn.set(e, y), Cn(e, E), p.forEach((b) => {
    let g = b.indexOf("\x00"), m = b.slice(0, g), w = b.slice(g + 1);
    e.hasEdge(m, w) && e.removeEdge(m, w);
  }), i.forEach(({ clusterId: b, subgraph: g, bounds: m, removedNodes: w, removedEdges: k }) => {
    var G, x;
    let _ = e.node(b), C = (G = _ == null ? undefined : _.x) != null ? G : 0, j = (x = _ == null ? undefined : _.y) != null ? x : 0, I = (m.minX + m.maxX) / 2, S = (m.minY + m.maxY) / 2;
    w.forEach(({ id: v, node: N, parent: O }) => {
      e.setNode(v, N), O !== undefined && e.setParent(v, O);
    }), k.forEach(({ edge: v, label: N }) => {
      e.setEdge(v, N);
    }), g.nodes().forEach((v) => {
      if (v === b)
        return;
      let N = g.node(v), O = e.node(v);
      O && N && typeof N.x == "number" && typeof N.y == "number" && (O.x = C + (N.x - I), O.y = j + (N.y - S));
    }), delete _._dagreClusterSubgraph;
  }), r.forEach((b) => {
    var w, k;
    let g = e.node(b), m = o[b];
    if (g && g.rankdir && g._dagreClusterSubgraph && m) {
      let _ = g._dagreClusterSubgraph, C = (w = g.x) != null ? w : 0, j = (k = g.y) != null ? k : 0, I = (m.minX + m.maxX) / 2, S = (m.minY + m.maxY) / 2;
      _.nodes().forEach((G) => {
        if (G === b)
          return;
        let x = _.node(G), v = e.node(G);
        if (v && x && typeof x.x == "number" && typeof x.y == "number") {
          let N = x.x - I, O = x.y - S;
          v.x = C + N, v.y = j + O;
        }
      }), delete g._dagreClusterSubgraph;
    }
  });
}
function On(e, n, t, r = null) {
  var l, u;
  let o = (t == null ? undefined : t.useDynamic) !== false, i = o && (l = r == null ? undefined : r.graph) != null ? l : null, s = o && (u = r == null ? undefined : r.rawNodes) != null ? u : null;
  n("    makeSpaceForEdgeLabels", () => hr(e)), n("    removeSelfEdges", () => Nr(e)), n("    acyclic", () => Ue(e, i)), n("    nestingGraph.run", () => un(e)), n("    rank", () => dn(Z(e))), n("    injectEdgeLabelProxies", () => br(e)), n("    removeEmptyRanks", () => Be(e)), n("    nestingGraph.cleanup", () => fn(e)), n("    normalizeRanks", () => We(e)), n("    assignRankMinMax", () => gr(e)), n("    removeEdgeLabelProxies", () => pr(e)), n("    normalize.run", () => Ke(e)), n("    parentDummyChains", () => ln(e)), n("    addBorderSegments", () => bn(e)), n("    order", () => re(e, t, s)), n("    insertSelfEdges", () => Gr(e)), n("    adjustCoordinateSystem", () => pn(e)), n("    position", () => kn(e, t.corePath)), n("    positionSelfEdges", () => vr(e));
  let a = JSON.parse(JSON.stringify(e._nodes));
  return n("    removeBorderNodes", () => wr(e)), n("    normalize.undo", () => Qe(e)), n("    fixupEdgeLabelCoords", () => Lr(e)), n("    undoCoordinateSystem", () => mn(e)), n("    translateGraph", () => mr(e)), n("    assignNodeIntersects", () => Er(e)), n("    reversePoints", () => yr(e)), n("    acyclic.undo", () => Je(e)), { graph: e, rawNodes: a };
}
function Cn(e, n) {
  e.nodes().forEach((t) => {
    let r = e.node(t), o = n.node(t);
    r && (r.x = o.x, r.y = o.y, r.order = o.order, r.rank = o.rank, n.children(t).length && (r.width = o.width, r.height = o.height));
  }), e.edges().forEach((t) => {
    let r = e.edge(t), o = n.edge(t);
    r.points = o.points, Object.hasOwn(o, "x") && (r.x = o.x, r.y = o.y);
  }), e.graph().width = n.graph().width, e.graph().height = n.graph().height;
}
var sr = ["nodesep", "edgesep", "ranksep", "marginx", "marginy"];
var ar = { ranksep: 50, edgesep: 20, nodesep: 50, rankdir: "TB", rankalign: "center" };
var dr = ["acyclicer", "ranker", "rankdir", "align", "rankalign"];
var lr = ["width", "height", "rank"];
var Tn = { width: 0, height: 0 };
var ur = ["minlen", "weight", "width", "height", "labeloffset"];
var cr = { minlen: 1, weight: 1, width: 0, height: 0, labeloffset: 10, labelpos: "r" };
var fr = ["labelpos"];
function jn(e) {
  let n = new T({ multigraph: true, compound: true }), t = _e(e.graph());
  return n.setGraph(Object.assign({}, ar, xe(t, sr), B(t, dr))), e.nodes().forEach((r) => {
    let o = _e(e.node(r)), i = xe(o, lr);
    Object.keys(Tn).forEach((a) => {
      i[a] === undefined && (i[a] = Tn[a]);
    }), n.setNode(r, i);
    let s = e.parent(r);
    s !== undefined && n.setParent(r, s);
  }), e.edges().forEach((r) => {
    let o = _e(e.edge(r));
    n.setEdge(r, Object.assign({}, cr, xe(o, ur), B(o, fr)));
  }), n;
}
function hr(e) {
  let n = e.graph();
  n.ranksep /= 2, e.edges().forEach((t) => {
    var o;
    let r = e.edge(t);
    r.minlen *= 2, ((o = r.labelpos) != null ? o : "r").toLowerCase() !== "c" && (n.rankdir === "TB" || n.rankdir === "BT" ? r.width += r.labeloffset : r.height += r.labeloffset);
  });
}
function br(e) {
  e.edges().forEach((n) => {
    let t = e.edge(n);
    if (t.width && t.height) {
      let r = e.node(n.v), i = { rank: (e.node(n.w).rank - r.rank) / 2 + r.rank, e: n };
      M(e, "edge-proxy", i, "_ep");
    }
  });
}
function gr(e) {
  let n = 0;
  e.nodes().forEach((t) => {
    let r = e.node(t);
    r.borderTop && (r.minRank = e.node(r.borderTop).rank, r.maxRank = e.node(r.borderBottom).rank, n = Math.max(n, r.maxRank));
  }), e.graph().maxRank = n;
}
function pr(e) {
  e.nodes().forEach((n) => {
    let t = e.node(n);
    if (t.dummy === "edge-proxy") {
      let r = t;
      e.edge(r.e).labelRank = t.rank, e.removeNode(n);
    }
  });
}
function mr(e) {
  let n = Number.POSITIVE_INFINITY, t = 0, r = Number.POSITIVE_INFINITY, o = 0, i = e.graph(), s = i.marginx || 0, a = i.marginy || 0;
  function l(u) {
    let { x: d, y: c, width: f, height: h } = u;
    n = Math.min(n, d - f / 2), t = Math.max(t, d + f / 2), r = Math.min(r, c - h / 2), o = Math.max(o, c + h / 2);
  }
  e.nodes().forEach((u) => l(e.node(u))), e.edges().forEach((u) => {
    let d = e.edge(u);
    Object.hasOwn(d, "x") && l(d);
  }), n -= s, r -= a, e.nodes().forEach((u) => {
    let d = e.node(u);
    d.x -= n, d.y -= r;
  }), e.edges().forEach((u) => {
    let d = e.edge(u);
    d.points.forEach((c) => {
      c.x -= n, c.y -= r;
    }), Object.hasOwn(d, "x") && (d.x -= n), Object.hasOwn(d, "y") && (d.y -= r);
  }), i.width = t - n + s, i.height = o - r + a;
}
function Er(e) {
  e.edges().forEach((n) => {
    if (n.v === n.w)
      return;
    let t = e.edge(n), r = e.node(n.v), o = e.node(n.w), i, s;
    t.points ? (i = t.points[0], s = t.points[t.points.length - 1]) : (t.points = [], i = o, s = r), t.points.unshift(se(r, i)), t.points.push(se(o, s));
  });
}
function Lr(e) {
  e.edges().forEach((n) => {
    let t = e.edge(n);
    if (Object.hasOwn(t, "x"))
      switch ((t.labelpos === "l" || t.labelpos === "r") && (t.width -= t.labeloffset), t.labelpos) {
        case "l":
          t.x -= t.width / 2 + t.labeloffset;
          break;
        case "r":
          t.x += t.width / 2 + t.labeloffset;
          break;
      }
  });
}
function yr(e) {
  e.edges().forEach((n) => {
    let t = e.edge(n);
    t.reversed && t.points.reverse();
  });
}
function wr(e) {
  e.nodes().forEach((n) => {
    if (e.children(n).length) {
      let t = e.node(n), r = e.node(t.borderTop), o = e.node(t.borderBottom), i = e.node(t.borderLeft[t.borderLeft.length - 1]), s = e.node(t.borderRight[t.borderRight.length - 1]);
      t.width = Math.abs(s.x - i.x), t.height = Math.abs(o.y - r.y), t.x = i.x + t.width / 2, t.y = r.y + t.height / 2;
    }
  }), e.nodes().forEach((n) => {
    e.node(n).dummy === "border" && e.removeNode(n);
  });
}
function Nr(e) {
  e.edges().forEach((n) => {
    if (n.v === n.w) {
      let t = e.node(n.v);
      t.selfEdges || (t.selfEdges = []), t.selfEdges.push({ e: n, label: e.edge(n) }), e.removeEdge(n);
    }
  });
}
function Gr(e) {
  P(e).forEach((t) => {
    let r = 0;
    t.forEach((o, i) => {
      let s = e.node(o);
      typeof s.rank != "number" && (s.rank = 0), s.order = i + r, (s.selfEdges || []).forEach((a) => {
        M(e, "selfedge", { width: a.label.width, height: a.label.height, rank: s.rank, order: i + ++r, e: a.e, edgeLabel: a.label }, "_se"), (!Array.isArray(a.label.points) || a.label.points.length !== 7) && (a.label.points = [{ x: 0, y: -10 }, { x: 0, y: -10 }, { x: 0, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }, { x: 0, y: 0 }]);
      }), delete s.selfEdges;
    });
  });
}
function vr(e) {
  e.nodes().forEach((n) => {
    let t = e.node(n), r = (o) => typeof o == "number" && isFinite(o);
    if (t.dummy === "selfedge") {
      let o = t, i = e.node(o.e.v), s = r(i == null ? undefined : i.x) ? i.x : 0, a = r(i == null ? undefined : i.y) ? i.y : 0, l = r(i == null ? undefined : i.width) ? i.width : 0, u = r(i == null ? undefined : i.height) ? i.height : 0, d = r(t.x) ? t.x : s, c = r(t.y) ? t.y : a, f = l / 2, h = u / 2;
      o.edgeLabel.points = [{ x: d + f, y: c - h }, { x: d + f, y: c - h }, { x: d, y: c }, { x: d - f, y: c + h }, { x: d - f, y: c + h }, { x: d, y: c }, { x: d, y: c }], o.edgeLabel.x = d, o.edgeLabel.y = c, e.setEdge(o.e, o.edgeLabel), e.removeNode(n);
    } else
      t && Array.isArray(t.selfEdges) && t.selfEdges.forEach((o) => {
        if (!Array.isArray(o.label.points) || o.label.points.length !== 7) {
          let i = r(t.x) ? t.x : 0, s = r(t.y) ? t.y : 0, a = r(t.width) ? t.width : 0, l = r(t.height) ? t.height : 0, u = a / 2, d = l / 2;
          o.label.points = [{ x: i + u, y: s - d }, { x: i + u, y: s - d }, { x: i, y: s }, { x: i - u, y: s + d }, { x: i - u, y: s + d }, { x: i, y: s }, { x: i, y: s }];
        }
      });
  });
}
function xe(e, n) {
  return X(B(e, n), Number);
}
function _e(e) {
  let n = {};
  return e && Object.entries(e).forEach(([t, r]) => {
    typeof t == "string" && (t = t.toLowerCase()), n[t] = r;
  }), n;
}
/*! For license information please see dagre.esm.js.LEGAL.txt */

// src/diagram/layout.ts
var nodeClearance2 = 24;
function autoLayout(diagram, extra = {}) {
  if (diagram.layout === "architecture")
    return architectureGrid(diagram, 48, extra);
  if (diagram.layout === "sequence")
    return sequenceGrid(diagram);
  return diagram.nodes.some((node) => node.group !== undefined) ? flowGrid(diagram, extra) : layeredLayout(diagram);
}
function backEdgesByOrder(diagram) {
  const order = new Map(diagram.nodes.map((node, index) => [node.id, index]));
  const successors = Map.groupBy(diagram.edges, (edge) => edge.source);
  const reaches = (from, to) => {
    const seen = new Set([from]);
    for (const id of seen) {
      if (id === to)
        return true;
      for (const edge of successors.get(id) ?? [])
        seen.add(edge.target);
    }
    return false;
  };
  return (edge) => (order.get(edge.target) ?? 0) <= (order.get(edge.source) ?? 0) && reaches(edge.target, edge.source);
}
function layeredLayout(diagram) {
  const isBack = backEdgesByOrder(diagram);
  const graph = new ie.Graph({ multigraph: true });
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: layerSeparation });
  for (const node of diagram.nodes)
    graph.setNode(`n${node.id}`, { ...nodeSize });
  const loops = diagram.edges.filter((edge) => edge.source === edge.target);
  const laidOut = diagram.edges.filter((edge) => edge.source !== edge.target).map((edge) => {
    const back = isBack(edge);
    const [from, to] = back ? [edge.target, edge.source] : [edge.source, edge.target];
    graph.setEdge(`n${from}`, `n${to}`, {}, edgeId(edge));
    return { edge, from, to, back };
  });
  Oe(graph, { disableOptimalOrderHeuristic: true });
  const center = (id) => {
    const { x, y } = graph.node(`n${id}`);
    return [x, y];
  };
  const positions = Object.fromEntries(diagram.nodes.map((node) => {
    const [x, y] = center(node.id);
    return [node.id, [x - nodeSize.width / 2, y - nodeSize.height / 2]];
  }));
  const layers = new Set(diagram.nodes.map((node) => center(node.id)[1]));
  const connections = {};
  for (const { edge, from, to, back } of laidOut) {
    const dummies = (graph.edge(`n${from}`, `n${to}`, edgeId(edge))?.points ?? []).slice(1, -1).map(({ x, y }) => [x, y]);
    if (back)
      dummies.reverse();
    const connection = longEdge(center(edge.source), center(edge.target), dummies, layers);
    if (connection) {
      connections[edgeId(edge)] = {
        ...connection,
        source: positions[edge.source],
        target: positions[edge.target]
      };
    }
  }
  for (const edge of loops) {
    const [x, y] = positions[edge.source];
    connections[edgeId(edge)] = {
      ...loop({ x, y, ...nodeSize }, "right", edge.label),
      source: [x, y],
      target: [x, y]
    };
  }
  return { positions, connections, groups: [] };
}
function longEdge([sourceX, sourceY], [targetX, targetY], dummies, layers) {
  const stops = dummies.map(([x, y]) => layers.has(y) ? { layer: x } : { gap: y });
  const passed = stops.flatMap((stop) => ("layer" in stop) ? [stop.layer] : []);
  if (passed.length === 0)
    return;
  const gaps = stops.filter((stop) => ("gap" in stop));
  const labelGap = gaps[Math.floor(gaps.length / 2)];
  const half = nodeSize.height / 2;
  if (targetY < sourceY) {
    const beside = (x, toward) => x + Math.sign(toward - x || 1) * (nodeSize.width / 2 + nodeClearance2);
    stops.unshift({ gap: sourceY + half + layerSeparation / 2 }, { layer: beside(sourceX, passed[0]) });
    stops.push({ layer: beside(targetX, passed.at(-1)) }, { gap: targetY - half - layerSeparation / 2 });
  }
  stops.push({ layer: targetX });
  const points = [[sourceX, sourceY + half]];
  let x = sourceX;
  let bend;
  let label;
  let beforeLabel;
  for (const stop of stops) {
    if ("gap" in stop) {
      bend = stop.gap;
      if (stop === labelGap)
        beforeLabel = x;
      continue;
    }
    if (stop.layer !== x) {
      if (bend === undefined)
        return;
      points.push([x, bend], [stop.layer, bend]);
    }
    if (beforeLabel !== undefined && labelGap && !label)
      label = [(beforeLabel + stop.layer) / 2, labelGap.gap];
    x = stop.layer;
  }
  points.push([targetX, targetY - half]);
  return label && { points: withoutStraightBends(points), label };
}

// src/kinds.ts
var kindStyles = {
  service: {
    name: "Service",
    tag: "",
    description: "Service or step",
    icon: "M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5l8 4.5 8-4.5M12 12v9"
  },
  db: {
    name: "Data",
    tag: "data",
    description: "Database, file or other state",
    icon: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"
  },
  queue: {
    name: "Queue",
    tag: "queue",
    description: "Queue, topic or event bus",
    icon: "M3 7h18v10H3zM9 7v10M15 7v10"
  },
  ui: {
    name: "Entry point",
    tag: "entry",
    description: "User-facing app or command",
    icon: "M3 4h18v13H3zM8 21h8M12 17v4"
  },
  ext: {
    name: "External",
    tag: "external",
    description: "System outside this diagram",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9s1.2-6.5 3.6-9z",
    dashed: true
  }
};

// server/svg.ts
var escape = (text) => Array.from(text).filter((char) => {
  const point = char.codePointAt(0);
  return point === 9 || point === 10 || point === 13 || point >= 32 && point <= 55295 || point >= 57344 && point <= 65533 || point >= 65536;
}).join("").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;"
})[char]);
var colors = { added: "#40c1ac", changed: "#60a5fa", removed: "#f6459d" };
var number = (value) => Number(value.toFixed(2));
function dottedFlow(path, color) {
  return `<path class="dotted-flow" d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="1 8"><animate attributeName="stroke-dashoffset" from="0" to="-18" dur="1.2s" repeatCount="indefinite"/></path>`;
}
function sequenceTrail(path, points, color, index, steps) {
  const length = number(points.slice(1).reduce((total, [x, y], i) => {
    const [previousX, previousY] = points[i];
    return total + Math.hypot(x - previousX, y - previousY);
  }, 0));
  const start = index / steps;
  const end = (index + 1) / steps;
  const timing = [
    { at: 0, offset: 28, visible: start === 0 ? 1 : 0 },
    ...start > 0 ? [{ at: start, offset: 28, visible: 1 }] : [],
    { at: end, offset: -length, visible: 0 },
    ...end < 1 ? [{ at: 1, offset: -length, visible: 0 }] : []
  ];
  const keyTimes = timing.map(({ at }) => Number(at.toFixed(6))).join(";");
  const duration = number(steps * 1.2);
  return `<path class="dotted-flow sequence-trail" d="${path}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 8 1 8 1 8 1 ${length + 36}" stroke-dashoffset="28" opacity="0"><animate attributeName="stroke-dashoffset" values="${timing.map(({ offset }) => offset).join(";")}" keyTimes="${keyTimes}" dur="${duration}s" calcMode="linear" repeatCount="indefinite"/><animate attributeName="opacity" values="${timing.map(({ visible }) => visible).join(";")}" keyTimes="${keyTimes}" dur="${duration}s" calcMode="discrete" repeatCount="indefinite"/></path>`;
}
function renderSvg(current, base) {
  const currentDiagram = parseDiagram(current.source);
  const baseDiagram = base && parseDiagram(base.source);
  const errors = [...currentDiagram.errors, ...baseDiagram?.errors ?? []];
  if (errors.length)
    throw new Error(errors.join(`
`));
  const comparison = baseDiagram && compareVersions({ diagram: baseDiagram, layout: {} }, { diagram: currentDiagram, layout: {} });
  const diagram = comparison ? comparison.union : currentDiagram;
  const changes = comparison ? comparison.changes : new Map;
  const gap = Math.max(48, ...[...diagram.edges.map((edge) => edge.label), ...comparison?.reserved.values() ?? []].map((label) => labelWidth(shortLabel(label)) + 32));
  const laid = scene(diagram, (extra) => comparison && diagram.layout === "architecture" ? architectureGrid(diagram, gap, extra) : autoLayout(diagram, extra), { reserved: comparison?.reserved });
  const auto = laid.layout;
  if (!diagram.nodes.length && !auto.groups.length)
    throw new Error("Cannot export an empty diagram.");
  const sequence = diagram.layout === "sequence";
  const nodeBoxes = diagram.nodes.map((node) => {
    const [x, y] = auto.positions[node.id];
    return { x, y, ...nodeSize };
  });
  const notes = parseNotes(current.notes);
  const title = (id, label) => `<title>${escape([label, ...notes.filter((note) => note.target === id).map((note) => note.text)].join(`
`))}</title>`;
  const boxes = auto.groups.map(({ box }) => box);
  const groups = auto.groups.map(({ id, box }) => {
    const group = diagram.groups.find((candidate) => candidate.id === id);
    const change = changes.get(id);
    return `<g>${title(id, group.label)}<defs><clipPath id="group-label-${id}"><rect x="${box.x + 16}" y="${box.y}" width="${box.width - 32}" height="40"/></clipPath></defs><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="12" fill="#0b1220" stroke="${change ? colors[change] : "#1e293b"}"/><text x="${box.x + 16}" y="${box.y + 26}" class="group-label" clip-path="url(#group-label-${id})">${escape(group.label)}</text></g>`;
  });
  const timelines = diagram.nodes.flatMap((node) => {
    const length = auto.timelines?.[node.id];
    if (!length)
      return [];
    const [x, y] = auto.positions[node.id];
    const bottom = y + nodeSize.height + length;
    boxes.push({ x, y, width: nodeSize.width, height: nodeSize.height + length });
    return [
      `<path d="M${x + nodeSize.width / 2},${y + nodeSize.height} V${bottom}" stroke="#58585f" stroke-dasharray="4 4"/>`
    ];
  });
  const labels = [];
  const activeEdges = laid.edges.filter(({ id }) => changes.get(id) !== "removed");
  const edges = laid.edges.map((drawn, index) => {
    const { id, edge, points, label } = drawn;
    const change = changes.get(id);
    if (label) {
      const {
        text,
        at: [x, y],
        routeY
      } = label;
      const width = number(label.width);
      const box = { x: x - width / 2, y: y - labelHeight2 / 2, width, height: labelHeight2 };
      boxes.push(box);
      const loop = sequence && edge.source === edge.target;
      labels.push(`<g>${title(id, edge.label)}${routeY === y ? "" : `<path d="M${number(x)},${number(routeY)} V${number(y)}" stroke="#334155"/>`}<rect data-label="${escape(id)}" x="${number(box.x)}" y="${number(box.y)}" width="${width}" height="${labelHeight2}" rx="4" fill="${sequence ? "none" : "#020617"}"/><text x="${number(loop ? box.x + 6 : x)}" y="${number(y + 4)}" class="edge-label${loop ? " loop-label" : ""}${change ? ` ${change}` : ""}">${escape(text)}</text></g>`);
    }
    for (const [x, y] of points)
      boxes.push({ x, y, width: 0, height: 0 });
    const animated = (edge.animated === true || diagram.layout === "sequence") && change !== "removed";
    const color = change ? colors[change] : comparison || sequence ? "#64748b" : animated ? "#529aff" : "#64748b";
    const path = roundedPath(points);
    if (sequence) {
      const row = auto.steps?.[id] ?? points[0][1];
      const gutterX = Math.min(...nodeBoxes.map((box) => box.x)) - 22;
      labels.push(`<text data-step="${escape(id)}" x="${gutterX}" y="${row + 4}" class="step-number" fill="${change ? colors[change] : "#64748b"}">${index + 1}</text>`);
      boxes.push({ x: gutterX - 14, y: row - 10, width: 24, height: 20 });
    }
    const flow = animated ? diagram.layout === "sequence" ? sequenceTrail(path, points, comparison ? color : "#93c5fd", activeEdges.indexOf(drawn), activeEdges.length) : dottedFlow(path, color) : "";
    return `<g>${title(id, `${edge.source} → ${edge.target}: ${edge.label}`)}<defs><marker id="arrow-${index}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 Z" fill="${color}"/></marker></defs><path data-edge="${escape(id)}" d="${path}" fill="none" stroke="${color}" stroke-width="1.5" marker-end="url(#arrow-${index})"${animated ? ` class="flow" stroke-opacity="${sequence ? "0.8" : "0.25"}"` : change === "removed" ? ' stroke-dasharray="5 4" opacity="0.6"' : ""}/>${flow}</g>`;
  });
  const nodes = diagram.nodes.map((node) => {
    const [x, y] = auto.positions[node.id];
    boxes.push({ x, y, ...nodeSize });
    const kind = kindStyles[node.kind];
    const change = changes.get(node.id);
    const count = sequence ? 0 : notes.filter((note) => note.target === node.id).length;
    const subtitle = [change, kind.tag, count ? `${count} note${count === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
    return `<g>${title(node.id, node.label)}<defs><clipPath id="node-label-${node.id}"><rect x="${x + 42}" y="${y}" width="${nodeSize.width - 52}" height="${nodeSize.height}"/></clipPath></defs><rect data-node="${node.id}" x="${x}" y="${y}" width="${nodeSize.width}" height="${nodeSize.height}" rx="8" fill="#0f172a" stroke="${change ? colors[change] : "#334155"}"${kind.dashed || change === "removed" ? ' stroke-dasharray="5 4"' : ""}/><svg x="${x + 12}" y="${y + 18}" width="20" height="20" viewBox="0 0 24 24"><path d="${kind.icon}" fill="none" stroke="#9d9d9d" stroke-width="1.5"/></svg><g clip-path="url(#node-label-${node.id})"><text x="${x + 42}" y="${y + (subtitle ? 25 : 33)}" class="node-label"${change === "removed" ? ' text-decoration="line-through"' : ""}>${escape(node.label)}</text>${subtitle ? `<text x="${x + 42}" y="${y + 43}" class="subtitle" fill="${change ? colors[change] : "#9d9d9d"}">${escape(subtitle)}</text>` : ""}</g></g>`;
  });
  const comparisons = [];
  if (comparison) {
    const x = Math.min(...boxes.map((box) => box.x));
    const y = Math.min(...boxes.map((box) => box.y)) - 24;
    const entries = [
      { change: "added", label: "Added", color: colors.added },
      { change: "changed", label: "Changed", color: colors.changed },
      { change: "removed", label: "Removed", color: colors.removed },
      { change: "unchanged", label: "Unchanged", color: "#64748b" }
    ];
    let legendX = x;
    for (const { change, label, color } of entries) {
      comparisons.push(`<path d="M${legendX},${y - 4} h20" stroke="${color}" stroke-width="2"${change === "removed" ? ' stroke-dasharray="5 4"' : ""}/><text x="${legendX + 28}" y="${y}" class="legend-label">${label}</text>`);
      legendX += labelWidth(label) + 56;
    }
    boxes.push({ x, y: y - 14, width: legendX - x, height: 20 });
  }
  const left = Math.min(...boxes.map((box) => box.x)) - 32;
  const top = Math.min(...boxes.map((box) => box.y)) - 32;
  const width = number(Math.max(...boxes.map((box) => box.x + box.width)) + 32 - left);
  const height = number(Math.max(...boxes.map((box) => box.y + box.height)) + 32 - top);
  const name = comparison && base ? `${current.name} compared with ${base.name}` : current.name;
  const diagramTitle = [
    name,
    ...notes.filter((note) => note.target === undefined).map((note) => note.text)
  ].join(`
`);
  const grid = sequence ? '<pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse"><path d="M64,0 H0 V64" fill="none" stroke="#71839e" stroke-opacity="0.14" stroke-width="0.6"/></pattern>' : '<pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="0.7" fill="#1e293b"/></pattern>';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${number(left)} ${number(top)} ${width} ${height}" role="img" aria-labelledby="diagram-title"><title id="diagram-title">${escape(diagramTitle)}</title><desc>Component relationships and ordered operations. Teal indicates additions, blue indicates changes, pink dashed lines indicate removals, and gray indicates unchanged connections. Moving dotted lines trace selected connections.</desc><defs>${grid}</defs><style>text{font-family:system-ui,sans-serif}.node-label{font-size:14px;fill:white}.group-label{font-size:13px;font-weight:600;fill:white}.subtitle{font-size:12px}.edge-label{font-size:11px;text-anchor:middle;fill:#cbd5e1}.edge-label.added{fill:#40c1ac}.edge-label.changed{fill:#93c5fd}.edge-label.removed{fill:#f6459d}.legend-label{font-size:11px;fill:#94a3b8}${diagram.layout === "sequence" ? ".loop-label{text-anchor:start}.step-number{font-size:10px;text-anchor:end}" : ""}@media(prefers-reduced-motion:reduce){.dotted-flow{display:none}.flow{stroke-opacity:1}}</style><rect x="${number(left)}" y="${number(top)}" width="${width}" height="${height}" fill="#020617"/><rect x="${number(left)}" y="${number(top)}" width="${width}" height="${height}" fill="url(#grid)"/>${[...groups, ...timelines, ...edges, ...nodes, ...labels, ...comparisons].join(`
`)}</svg>
`;
}

// server/export.ts
var suffixes = [".txt", ".layout.json", ".notes.md", ".marks"];
async function readDiagrams(dir) {
  const names = partNames(await readdir2(dir).catch(() => []), ".txt").toSorted();
  const diagrams = await Promise.all(names.map(async (name) => {
    const parts = await Promise.all(suffixes.map(async (suffix) => {
      const content = await readFile2(join2(dir, `${name}${suffix}`), "utf8").catch(() => {
        return;
      });
      return [suffix, content];
    }));
    return toDiagramFiles(name, Object.fromEntries(parts));
  }));
  return { names, diagrams };
}
async function exportSvg(dir, name, against) {
  const { diagrams } = await readDiagrams(dir);
  const current = name ? diagrams.find((diagram) => diagram.name === name) : diagrams[0];
  if (!name && diagrams.length > 1)
    throw new Error("SVG export needs --diagram when there are multiple diagrams.");
  if (!current)
    throw new Error(`No diagram found${name ? `: ${name}` : ""}.`);
  const base = against ? diagrams.find((diagram) => diagram.name === against) : undefined;
  if (against && !base)
    throw new Error(`No comparison diagram found: ${against}.`);
  return renderSvg(current, base);
}
async function exportPage(page, dir) {
  const { names, diagrams } = await readDiagrams(dir);
  const data = JSON.stringify(diagrams).replaceAll("<", "\\u003c");
  const script = `<script type="application/json" id="diagram-data">${data}</script>`;
  return { html: page.replace("<head>", () => `<head>${script}`), names };
}

// server/handoff.ts
import { watch as watch2 } from "node:fs";
import { mkdir as mkdir2, readFile as readFile3, readdir as readdir3, rm as rm2 } from "node:fs/promises";
import { join as join3 } from "node:path";
async function takeHandoffs(dir) {
  const handoffs = await Promise.all(partNames(await readdir3(dir), ".handoff").map(async (name) => {
    const path = join3(dir, `${name}.handoff`);
    const content = await readFile3(path, "utf8").catch(() => "");
    if (content === "")
      return;
    await rm2(path, { force: true });
    return { name, text: content.trim() };
  }));
  return handoffs.filter((handoff) => handoff !== undefined);
}
async function waitForHandoffs(dir) {
  await mkdir2(dir, { recursive: true });
  return new Promise((resolve, reject) => {
    let looking = false;
    let changed = false;
    const look = () => {
      if (looking) {
        changed = true;
        return;
      }
      looking = true;
      changed = false;
      takeHandoffs(dir).then((handoffs) => {
        looking = false;
        if (handoffs.length > 0) {
          watcher.close();
          resolve(handoffs);
        } else if (changed)
          look();
      }, (error) => {
        watcher.close();
        reject(error);
      });
    };
    const watcher = watch2(dir, look);
    look();
  });
}

// server/status.ts
import { createHash } from "node:crypto";
import { mkdir as mkdir3, readFile as readFile4, readdir as readdir4, writeFile as writeFile2 } from "node:fs/promises";
import { homedir } from "node:os";
import { join as join4, resolve as resolve2 } from "node:path";
var isSnapshot = (value) => typeof value === "object" && value !== null && Object.values(value).every((seen) => typeof seen === "object" && seen !== null && ("source" in seen) && typeof seen.source === "string" && ("notes" in seen) && typeof seen.notes === "string" && ("marks" in seen) && Array.isArray(seen.marks));
var nodeLine = (node) => `${nodeStatement(node)}${node.group ? ` in [${node.group}]` : ""}`;
var noteKey = (note) => `${note.kind} ${note.forUser ? ">user " : ""}${note.target} ${note.text}`;
function diff(before, after, key, show) {
  const was = new Map(before.map((item) => [key(item), item]));
  const now = new Map(after.map((item) => [key(item), item]));
  const lines = [];
  for (const [id, item] of now) {
    const old = was.get(id);
    if (old === undefined)
      lines.push(`+ ${show(item)}`);
    else if (show(old) !== show(item))
      lines.push(`~ ${show(item)}`);
  }
  for (const [id, item] of was)
    if (!now.has(id))
      lines.push(`- ${show(item)}`);
  return lines;
}
async function diagramStatus(dir, previous) {
  const read = (file) => readFile4(join4(dir, file), "utf8").catch(() => {
    return;
  });
  const listing = await readdir4(dir).catch(() => []);
  const names = partNames(listing, ".txt").toSorted();
  const reports = await Promise.all(names.map(async (name) => {
    const [source, notes, marks] = await Promise.all([".txt", ".notes.md", ".marks"].map((suffix) => read(`${name}${suffix}`)));
    const files = toDiagramFiles(name, { ".txt": source, ".notes.md": notes, ".marks": marks });
    const { nodes, edges, tags, errors } = parseDiagram(files.source);
    const entries = parseNotes(files.notes);
    const tagNames = new Set(tags.map((tag) => tag.name));
    const unknownTags = entries.map((note) => note.tag).filter((tag) => tag !== undefined && !tagNames.has(tag));
    const labels = new Map(nodes.map((node) => [node.id, node.label]));
    const targets = new Set([...labels.keys(), ...edges.map(edgeId)]);
    const describe = (target) => labels.has(target) ? `${target} (${labels.get(target)})` : target;
    const describeNote = (note) => [
      note.kind === "note" ? "note" : note.done ? "✓" : "?",
      note.forUser && ">user",
      note.tag && `#${note.tag}`,
      note.target && `@${describe(note.target)}`,
      note.text,
      note.answer && `→ ${note.answer}`
    ].filter(Boolean).join(" ");
    const questions = entries.filter((note) => note.kind === "question");
    const open = questions.filter((note) => !note.done);
    const forUser = open.filter((note) => note.forUser).length;
    const unknown = [...entries.map((note) => note.target), ...files.marks].filter((target) => target !== undefined && !targets.has(target));
    const seen = previous?.[name];
    let changes = [];
    if (previous && !seen)
      changes = ["+ new diagram"];
    else if (seen) {
      const before = parseDiagram(seen.source);
      changes = [
        ...diff(before.nodes, nodes, (node) => node.id, (node) => `node ${nodeLine(node)}`),
        ...diff(before.edges, edges, edgeId, (edge) => `edge ${edgeStatement(edge)}`),
        ...diff(parseNotes(seen.notes), entries, noteKey, describeNote),
        ...diff(seen.marks, files.marks, String, (mark) => `mark ${describe(mark)}`)
      ];
    }
    const lines = [
      `${name}: ${nodes.length} nodes, ${edges.length} edges, ${open.length} open questions${forUser > 0 ? ` (${forUser} for the user)` : ""}, ${questions.length - open.length} resolved, ${entries.length - questions.length} notes`,
      ...errors.map((error) => `  error: ${error}`),
      ...files.marks.length > 0 ? [`  marked: ${files.marks.map(describe).join(", ")}`] : [],
      ...open.map((note) => `  ${describeNote(note)}`),
      ...[...new Set(unknown)].map((target) => `  unknown target: ${target}`),
      ...[...new Set(unknownTags)].map((tag) => `  unknown tag: ${tag}`),
      ...changes.length > 0 ? ["  changed since the last status:", ...changes.map((change) => `    ${change}`)] : []
    ];
    const snapshot = { source: files.source, notes: files.notes, marks: files.marks };
    return { name, lines, failed: errors.length > 0, snapshot };
  }));
  const removed = Object.keys(previous ?? {}).filter((name) => !names.includes(name)).map((name) => `${name}: removed since the last status`);
  const text = [...reports.flatMap(({ lines }) => lines), ...removed];
  return {
    text: text.length === 0 ? `No diagrams in ${dir} yet.` : text.join(`
`),
    failed: reports.some(({ failed }) => failed),
    snapshot: Object.fromEntries(reports.map(({ name, snapshot }) => [name, snapshot]))
  };
}
var cacheDir = join4(process.env.XDG_CACHE_HOME ?? join4(homedir(), ".cache"), "diagram-canvas");
var snapshotPath = (dir) => join4(cacheDir, `${createHash("sha256").update(resolve2(dir)).digest("hex").slice(0, 16)}.json`);
async function runStatus(dir) {
  const path = snapshotPath(dir);
  const previous = await readFile4(path, "utf8").then(JSON.parse).catch(() => {
    return;
  });
  const status = await diagramStatus(dir, isSnapshot(previous) ? previous : undefined);
  await mkdir3(cacheDir, { recursive: true });
  await writeFile2(path, JSON.stringify(status.snapshot));
  return status;
}

// server/canvas.ts
var { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string", default: "7766" },
    host: { type: "string", default: "127.0.0.1" },
    "allow-host": { type: "string", multiple: true, default: [] },
    out: { type: "string", default: "diagrams.html" },
    diagram: { type: "string" },
    compare: { type: "string" }
  }
});
var [command, dirArgument] = ["status", "wait", "export"].includes(positionals[0] ?? "") ? positionals : ["serve", positionals[0]];
var dir = resolve3(dirArgument ?? "diagrams");
var page = () => brotliDecompressSync(Buffer.from("WwhqdQIn1045B9WNACVVd7uz/1lkNsJ2OwTZ6J4cWctw27QIsf55tw34IajZ1K4HqKqq6clkDO0C2yUIgIKiFtd1/6BUSbVgC2V0pCjyIjURpdoaErdG9H05svVxwEAcwWdDxpnodRE3Tqg8Xg0mhliSs08UVahXQ342Wdy2iSpVBhC2alhERBuKqBMDBLHix5le69Plinygp/OQJous18QiTnF1UYh060uh2mPDcMX05sE1Kg7HPm0QQVJaCLCbUdJYB7uqx/t3d5RQSldXcdwrDB0ZJmevmHXJjlXs8RPMlIFKnwGbq9H1ICK9if0htBB8TlgmlgcBe1LoGAhNcW/fol1eHy/9ioI0/Ixo7Y29iQLiD+mc2P+hgiJWcU/F6frIqz7/OTseqNikXlBxxMbKLJKo5tWz8lXNfJYsFNnZHOZs9KJXDhQ/fA6gIpct3eFQWkmkFaeukCWLJod4ykWTWzbNw1beatJlPuan7/em1n/9jub5gzxuJSwlvc6U+2XrZcuym+0RoSIoISkBbNQt2Q6PL7Pp9NvPC6eMulvWYLf3UkU9jts4rAqCKIfVsQxpxnKArL1p9V+/44Ef4D0ycHp275cFEse5LjunMJCpKpbEuEQqLJYsxWh7zdc8Xbc/gxMO2d/N8oQodDmyRFcrP6NKsnqGmPRrwn9fpvattqKPPw4fcUFK3XMEQ1nDMKuyCywbLtPfJl0UPHQnYrHbtL29zfr6hdndVr1JLfov68Vz3TDHaaE04A5hFmxkmwla2v+bLjtdgeHtOoUJNjAhbJpNNS6VNt6EL7DAosggy7hlDrdL4P/VXqWqVkPwJifcXzfy9auKgeDQ0VuHgCMZo9F+h6auDNGiKukTQLpWAD4d/OYeOx6S7W8lUt3B5jGiUJZlZr3es4dQURmZhPtJMVh7PJ6zP6Igy0NSah+iD5nbBLouU7XXd9M0xmUBb0EjdalF15rMCah29EQ606UqePw+B/+lKzJK97BV/vAYGg0STGvLHSWWfeeunIZ/U7Wqdstt2i1DvtDagi1SGIGjeMR/d5mZ9voys7Vyw+5m4nFOKDDLmVy3vMeUihVARJNiTAEooDUkZ8z9P9ZkWtm1l8dFo9S5Mm9RyTA2ioXECrDDXb6p/tdvMOO3sywhlWCO56GDsleuU0166HkkiFyKeKEAFVjKcrz2+16n//UbXtEZmUhnR1LS1+64g1snC1zjBTyyh3EnoMzp7KwdNJchsPvlT6uvX3yBem2emPFdbtHWhhDMUa4Tu1bNsMlTAxtBqg1SREsKOn1PsR07CcMDZBr8o/rrq9r9Rr74xtPHObgpprQiDcyAGC0xeR9WKbC5Fulsto1QC8urCvUUPyKkgSUHw8R9oRkHrE+dl0bBBGaSbZUlJDMxqvpVbrEsWpK3OlX87kSMGjAO2SZVS7NVrVszXhHyLqnoaf357mMGjSrJDNJaJaJDj3StLL8QBKD8/72V2v8bnhuRpkBRrQIoyjxnJX0/+sOOzMqCKLYjv3FunLHN2YhrmXHDsMJkCmmqmlkGRNmFguE550Ym772RBUVEFtmZWWC/rAJbvwCy3yqA6v4gnyUBQr9l20j63k4GlJ6TvnWzN+vJkK9H1Hd++AfD75OqvisIyB90aeJP00/dsow8eqM3ZPPPBG5aPYkELLPZpqjUMg16opFCKY3p9GR5CrPJm33/a000EsWslHtX0+7MrNw//7sn5phHErSLRCqhmSaItIIvrf2/tkDC9Ttbmi26OvN2TjafgCrcZGaS3AKiKntdLTMltmUWWfIAkiwfY2ga75nk8ck2bDW66r7uzvEGCCEESmmt3jY06zdtk02biTGmCBClCdn39+OdPlNHxmoEPhxwG7412G1Y2qSXbNMnzcwaYz6DEEIPdnI2xFntZqm8BJKaM6f7Ys3v8TsMUErZJYnj2Lcsyb7T/aH6vexek/5lwAyxBMZLiPP/h67/X87TKdcp/yuh9AAhGE42+DZW73W0+52pgCzKIQQkzw3WlzH9jv65koiWVUUEXxy3hW2Jwj1gdUba7p/9uymUJPq6t0zPJKmEQ+bPUGLMme49W/iX2LS3Oe9gzvoRTVJR30bum/eDrbMJbOkUxbvoKgy2VPus2w/ATseQxjVCtkHcHiVYttUjxhlmIg9n9T9kW5Mr+wbRoqDTujy9B8S8q7+Sybbh5j93uCXsbYEuymJMiiP6ETWkli/7urLJCMHhD1G5ILjtMBLrtXO5AZ+Uy8HF2m7BoEWYvNtQUNhva/IMOl36JLfRB/pP8rxXQn6s+4+gsrat2NrBsv/6p8BwtXl0m8WKj2GMrtsysC6aLhW7EXG8AbKt+zEOXhQSMC1omNSy74LRftcXnLItQ8EDX7Bbyb6kDuIzK8afplKnYWqLJQyPmSzafTteFaSPU9c6DjdS7g8HFhjsF03LHSqawExA65O8XCoF+M3rvesI08RA412hfIdwqZaXIs7a8y4QWz9qJieCRuuCBJ7edUeShmIEC8y2LF8CU515ffjqRXjgmyGF/UtCGHatMFDMesa7XwD9pl4VAwU9FnL1V51MVsfAuTlcT4rE66JQDgFGOIB9qA9sOkG/VeEIEyS/3EADaq7aIoD4fXUxfaJ9ZOP1koH/bVH1V7iaNi6QQDZ2VyUg934u5DBE8Hf/ZqBTxBgOnnS75oKiIrx+Sxvd3lT5trz/Rbz//jKYBs6X7n93cXn8vaEqJkL/cID0BkPYhzq7pgckgVBPjXk9ZTVMpJ+cI8d9qG4AXJ8HQwFKP6RzoAxKqioy2OptzVI+Pg2F9uSLxCNc/9U9tUCDPpOOJ2FKXd2kGdbe98CVbA+VgPaN3kKqRzpaP71COecBZnvWtbJneb6BU9PPana5LdWBq7bcieqpv2m5WwrrLlEqyxx3x5esbwNjSVvvgjqlcKc4WIvCwQOQG2Rp4aJJrzOK3qJoHTxJGh4ulX+Y33FQCrYUE+D6Wbn+l/kDGJ1y3/Q+uF/ZVa92M6SR24bIpHLtMwOd/YpMmOEw0Gdbya3/e2u58ayG8J7tP9QekllwuLW+8OSRDldEXvxGJm5nk3YAhUZ43xTkTT1GLdtUdM+AAi33lgQ//g6Dg0JKnplPOfx9gd2WaoR3w1y6bD7YGNYC8OWtDUJPjQ9lgyX+/9mFZ8imhJu5v3gC/SP6rdVuy+duv7kbDvm4/FPyxJVWiH1SOcRS7Ai63bsMbYSKBfprKRL2cS8GjBx5EMRy+m8exz2j6ILi4hGbkmma76+hMfndCfP4Mnrfe87Rc53kj3O+OIz0GSfRCrcpdcOUgq3H75XyQJV5J6sbfOGVcl+ucYJT1bZ2O0gSiq+n0rUqN2bIJPrp4o/uisuM6r3TmROBMW6+hkzSktVG8ZY6E/ZkrUPJI2JAun3+26l1XQTLvxbqH9yvCBR3xiAbVmPXV5/b+6TLK4l0ME38sYfD7rMxitgR6JdoDVe0BYmR+E7aIoM0wR3h5a5WqnxyBLEM6p1OB14RuyPZcmrIBSvE+dt6z0MCGDEryGFT1SO/OqItOMq5gcP+BG/BJCLQYPX2XQlz5RZSuWUU12xQgy3XqlzqmGNF+Ct5M/fnzY9Z9T+42iyQEhoT/Blu7DN1P9Zolp8/gB+5/+mDxaJenvXcZW0O0nXz2uvhdc3quDBb3Oif2RhZvSdmW7Qd3prYIwVOze4K7LvMbggWEWbU7I0x6jXPU/tR6POlOaUGI3dqarsicvPwpnSsA4w++E2Xb2traA0GoGxYEkvu7jQcZI67Xc3iyf+hs2+Pmdb8Cy49uYPw2qg9ykiQgJbeQt8FWOjIQ1U1kiKLLmZZ0HBwaWwF2KIDI4eaNT7ZN50mNOF+Kko/t4lIeM2jLZhPYP/kRdKaqI2wh1nmuFBOMNQsjcyF9p8y8WMyxYZaX1Iy3V0fdtjSuf4yNw214MBS5EaafgfgtR5MPZBncMC9t9eWQJ36pHctvz4DuGJrSrumFvAVwU4BqM4vL7kq7u69Nrjt6Rvzx2PvSgeIuw0CBP6Mjb9hiQ7u9r6JkmqfUou1JoSdTEdoI0Rnqxx00V0VpV0RoEfO/3nypy96zWBKfPyQKB3kNOBlRrB94Ywa5w/JXfCLMO8CiEyny88euvuWHfC4lvmZm4Pddfl2O6gbcPEIewS+i79mX6l16isD6JUaCjUWTc15fwBy4tJFDBjTMEKa5Yp0LVYU994cGOT+HMDmPsAfyT8SuI52mCL4FH4GzZkU7PhWXvsG9RT80tUTjCyy7BYgMZVkh1o0w5ZlTlH33YMDEmyIL7/4pDL7SJkPR8zYildcgtNMmiRDEvZYn0fF0RmsAr4RTR9J9y3gISRS+3WP31gJqYXGAABDlh9YXQJUXaFcm4S1hZOyJhV8hqe0SiQmBKTdAhmkNBQ5bqVCppeAis8bsF4hZ/EurigVyoyR9Uyf4SE/1UFgQ7cGJTt9Bx78otgYXzGB7v2Mz14wd/JOAT4xGIidm6qTwBQ0dk4GZu528baZtb3WKAzx4e2yM6glsWRvsa2LVdYf8quXy/0fvn+hXse4KsQLyYa6nniJ9O2IlpbiGiIx14TBZMPNjSHLTViYfMK1dv9hxruuhIQWTNlstCzeS8d480jZNhiLb/h3RCjYpu91tVuuDTfKri+JSFNR9waZKym/lMm1gO2/39VpuUARx6Zpc/Ar+3547xKc9bzouk1jbb0CyS8Cl2Fbt5sC/a8lNMwe1IYjLtZc3zCAjl5GehzrUDJY7pR2hP6v9CsL3vHr+b4kWP4P7VWvrZwg5yash7c7lW2UgUuCZOS2gW+Sd0GDTECsVpFXK+HRs553Huo9jOmGRuYKM7+UaLS877cuhUanH0Yh0ViYxOSRt/jO+i9e0uTCQtOJO0CXXk7f6Njl+1WRVvW5mZcTobC5T2gsZDuE2l+77vBuWH/LXtERRH7/yzPgYlN7L4rh+fYGrFpLq/tUrEosXVSmdIlRtNspoGc3BgZTh3dTOUX0djgyCAHfJnP1MqeUH16PP7ltWOoiqrXyHHAZUaffqb/iOZuOrZnBqwtzPIZMYfqMwenzyWOWlCH4zDpHOOqu1/FwLJ55Pns243UclxLJcGtbt/AT+s9meMAML4Op/Vi5+f2s8vwj79QL3qnvDK2L6EnW4T6qu7O3FL85JBumvlLCiekVkNh1877y5VtHcBaG/6bK3dLq3eCLXGp1UTeapomHjrRhuG1TtMa5MtpIz1OMamMSgTR8r2OQ2mS/eMujJJnw2vbh/3ltQ84FhVdPzeMRjRtYW5yKVNW88ZwRxBNco2hMpU/ekDQBeLQFgZe2hXd0NOF4wZjBQUUKY8JC/lRLir7OpQouUkGoFxlBABcZALA2a3f1GFFox0yw3p1i9E9W6+XH46SfEh1yAafr9RQCA/oQ3EzomDBpV7RJkp0InpbDAgkWu9xzf9qvDR6C2OiLfKmL5aTp5Z6X3T4unnvmittAY0FhX4Kel0m2R9LBwzJkSN5mROGRaHOhLOC9+KuFH7jK81Uoaru3ymQboh1VIU+/qcVXZcTBszTi3OqGIfvxPKwfhvv68fezRJm8dPHfJYxDob/hKl2LqnltKuLAEssCRRyXBLlfAtHEY5FkX/ioNpiwT6t0UGByVD975RQwQTYdY8Zh50nuFztIRyrqhFIxbaEgBFBgvllwrNm7WikLzGFmZZ5ZUX7ZJrujarYh/jQ/jYBEVl9fZl+u5xHs0QAVzjgacMbIut0NYEWyrGUJ01qr/iXqnVVDB/ucVyM84KWEoNv2aFp4Ur5xlW6PvSuhOyUJPX6IVtJNM5dfzMKKFT9kxVFpREr+IBBPA9bI/pFF7gJ3wTlX0l4cBr5k3uGYRZGK6LVAg03GLPoJ1sVdyHBS+fpU+a47yUzjRq9F9EFsz/egEd1sKopB22mjHhIeZaBJNxFhYlqqWTN4syxTY1lSSyqhiMSq9AZklqMSZqMGbFS7hPfs6o4ZMjPIArkwn2ysnjhj4Phx3znnnIno1Sl3rC4xL7ypreRwwZP+6wbQDpyBI64zfXEXdko7LzQLOpAm1F20TM2dF7HeX7nxRiIhzuYbaifqjuPYyTwnoXXMZcGyahBN+wZf/Xu3l9XML7OKi6RQkRvWF1Ww7fL3GwNHOXheJKd2vk8AWDQLOAWDLtfwiLHGQIF4r7Z6cpn3FwwalcNzTAWG7uniWciSC0MTKzjGXn7cAdyn7S3szufdXjOALc0I+5U++wxLqURpYMePibUHYr8SQXyP4ingbNOUu2gKACndVGytILlZGlCQrLI8EgQpHGagjzUkRmwY51ebSoAgTAa4h3CKwUYszv7ItIhsiT2hJQpf1wrcVHUL+MEz6dFx5EI0hwIEeiM7rPNDcdFmGzVFTH67l5FFnaqqg/AarA5yhZIzsbVpqqn9RaIbgPsFt4msuY8ICFq7DI3MPn2yu9axoUgioK/LZuH+R29Hu8oZX/kQJjmAyKYltKu3L98h276Qc4hNOnk9nvmFrp7HgXT/KdNN5+R/ffkQfAyAjd9TtxpS1B9h3AgsFV4uBVZ5LrAKm5FbPwmPE7Vk4atDX1OPjcKrhiUSGSAIruJyuI1iy3lK5auv9JL+Kos0lV1B9nKD7r4vN8OH/ZtNM8coLEgwnJVzpO2WbKFHOz7LmAq61KNTNGDwe8Xdm81qwL3lcgCDEk3aNoFuEv9JDBUpxjzEoHcWHm1i+1GjXb8eZjyBQSgQcBKQozE4C4ytH0MMRijzduq1NFsn+0TR+AbBC/Rm1V3Z3U9Tn7tNfZYcMo54u0PZuUiKUevSbOoZjbIvOsEeAaG0owIjqUYHiDhO9ivHj7a9jHDZ2BQnhOAk8I0b0KyCUV4pBb3CEZ7IQk+O6yexaiPnqVNJvogUWfWs50ar45HufsTzBVfP+NEB9MAIAHYqsKaSyd/Fo62SeEEoCcIgG+CcvFG3knR6U5zhlwUrxsEdxthl1x8sR3ujKR+j1JIS0Efb7v824SE1us18wuQw01rdxvFJ4ukJSzlIzahcabaSfKvyKCBzCnpD7TmTgVFkaWSZMuKLye1Bipbtpxd0xWUtep7SU6+AqmegOdGjVl5DN0lD/ohD16wBcCIjFx/3l7STxdnbcb7mW53SFyQhFNDwjswvMcAde6kWEczHkgXKO3CWFQ7INdoBLVEDt1ZrGwwAGCdhhd6onWg+Z/kQppjuiNUG0GYOeJ4LNSvLwSaaIYmN0Xr/stccQts2lNI4yHbxjxkRhRL6+5/ga5Vl+auEW4WdB9winw6my2ImmZFcs2sQmDzslfqRj9WCtQVdqHAf/Q8xV3WGqAFGbamgmhhN4P1rZtbZH3m69JyJAH3hGfnUT1jYKSdzrVCSMJjUpYcfA660UNaM1/VjIaCnbHNtHlHfvTLq4LOgQ8SDcmzFq5AcW0/KXE6RA2HXxR9qYjTr/ZfPrIUAqtcKzi3y7pm5EPoY81XcwDpoRokecqlHr/SPbzPFgmxdDFYxDAHiuzlIh4uETLpSx7bKRer/TeMQTlhfGIgT9Ne7WGgWtO1GxZeXyZPsocBrhkE/NlO/ZBylLVdTsTflizTUdOyyspzhxJC1QRWyDE3Et7rDth+2BQ3qrzsSjDeeudneu7UkTVMNrRjAIIxg78aC/+hg7iNn7v+KSM4XGWJimmyts50xTYkkN31YZiJ5y+tSmkg99rfLPoqNho9vu+4lit+lpcz6m1gEA+RWIVvzYyRvhOgdVSFfNjvL42BGMvPw0SCgWQWB8ktpPYHU0Y0C8MDvIy+ev+D/TKq6b7YlaLEVlT3Fp+g0ESzAEa32vI/mXrC4H0BjfT3E/n6vzT6HqE2MiKMn6OovQhHwDQ//BtYgL0mk5IrBc/9W0J97H82o1aGKn95VCT5/uppm0uEj38TG7LCjZqq26Cff8sqAyvvkwFdwxYUWRsionV3YpYHfvhQkUfpWpm9LvfrZR+7xvAjev6NKTFyBl4I4815Kg0CNukB1blR1RxvC/u5CEzFC2QdmJxl1wO47Umjht3/t6KP4ylwd5AIo8a0qpA4uuqaafYxDO37MXesrEmlax0LwpoeK4Qi1sRICJ2MreYUOBi5bm92i36Hg8ScFGeVIvhwlmQHBdTs4aTSrI3jY5Xn+dzOJrcsCNmUJmo3aZXCteQ+jPGPzX7RMWmyqrWSO0viqGSXBIGnEwXa3s76m2rgM97GMvnKzOdHvag2qm2vkfPrN3C7117FQ8QmOEzYTy2oRMHVX3FWirYvoo2gw88wjl+F+JUAkpoVRKn40C/KcPirp18Ob4+22+CqdqKj0k7nApwB1xlaMv6IPZrg6vXarir3miUCL8xoeqf/b2Iza1NKZFskiC7whxdpXlv6gVsGvhShW2qlMf92Zas9uPMUmUWkchrEYOfS2hS1C+4ZgM2M1mJjt71mqaDp2X3ikPACO4TtfgBLrgfqkpLI/yiIkBNn9W7scei+ZcdohItni7cYOQJ5NatoRgVlwp7qbzU61PCjCAZZ1KbDZWuLj6tJQZZaa7vMqnX5l0Av88FSJECLmxrGbw1OlHhnET63yo4ByTvdmSIvkAV2XCCIpYW5B1/LiXTD5Pn5ugAkQT0qpSe36ldlzAj5SnpDCCnLfSXI1rGIwycmlv4qrCsYdXGtVOzjw5YKUQ8jTOQfCN/yiq/UbcQ5f2c/bTIMjM021JncVdb83JpkU7Qk/s6h6jFX8Im0BRwg2It/lRb5VRkI7sornEI96yC02t5KYUlWh8jQASBshfFJx3w6Rmavu3KsQZSWr31IPRHCfyC4VoLnydTG17u0ol0Osi9OMo8yOJkNyqawGJUQuzqV597Ca5l2hrgV9GZ5dG9gqV5XmNNKhglqa40U8BtZIEazrrSMWrdZ0c4Q4B2m6gApaMpFE7zInQHbN8zGDbgiLkkrOVVNMmKU/7R+hkt1OUTB/8U2YHlanG1joYtf9v8YDeLZvd7iPCCAKs1y6mhp2yc+G54Pi4qLOf61W0aJafNhGiW5+rOVFsQ1GDpB2MJFyyyIs5fDEuUDcuqeVBMV3MTFKdsFeVbsOq5RqaY1YlZwGLXO/dGt8nTlWrIl5ekYeSck0NgHoXpHZedVDGOLGSTqrSMz5myEYzxvP+uFT7PJz4eV9uoYE/mC0PAjMxNDsXIjLQYcltzqtKtVuyek57s5W1Gpdc4/R4ipCuzBc7dYUE5e+FkChTWwUnMBkYitOZNnDxH8uyz3U79b7SYsREmCeBuViSlCFV4mPhSfG8vIRPopdDkHqys0HtmcxDxw9tIm0TEgllqNSLtVxzFkbg7Gu4YTZvE37zcil9lI2sOnAPKzkRmwa87X26YUJhlKQrUreJDUYIWVJ6QzVDKrwScPJURYcqs9j5t9HB531cAddpobyFzL3LjhRjdFCnPv/BC/Bc+8N2iq5qJpzRqxdv/x3cv81A+0BNu/ZTiLPvEViH9owAzIJz6Mh/vV49NH5fRuGDw8DjBpFkyR2H3d8krYfP8XSw05cgfmEbKMg+PHgpNFzxBLj3477cLMiApsNcEJ4SUeMwfwCIOXo0VmO+chcGJ4IIFNDWH5J9Wd6THjRzgAT4M52X5xgp6ueD0ABfNRGqmAucAOQgklYB+OO4ZPMWyuj+RztdqohQ9JkuXCVkJKBk+qV2fj+y010WGbH7ADEzWK3q8yCeRu+GIee3UNH2+MGSpO2wulKNjhjbe5BjVXNglcyr94L437zDnB+hBxPVA6UEibTjSg8motYtmqPx/wk0R/CtHwulJJ0aHHqTMb8RTMn2xGTK+6Xuhwida0Utd2qG+0DFgI3ZEC0ReTnXu/3eWWOYDe8gthkgbXCi6QHApmQHBjM32/JZ1KvEYKuVyrbIxlnkF5iMpyBlAwl9xIgX+G1IQGBnfXvUF5wvsHbhnT+e/h0f0nuaYf7zEXD+4Q3ffIuPqfRLq8D6Y66PGQO0ATlcmMzCDQ0p9E51QBrJLTlbXJF5Atz6HwLyhena0nAYHaK1nNdf8CySBS/el69VFb3H5mbqK8U51JWC1Sn56v+O0/fr1/QZyjDn5LZs8nqhc1lrjak/j+cCZ0jt08IglHxeT+5XbaSOe4wSL7DjUbJi+/p2XKfs4HfXesefBsd8rgN2Q9qiZzwqxt/HxPUeZ8DIJdBFvygeXS14OnJUsHReHLwfuS2oK7FFi1CSskcZB/DOrWXjwLTsoK+cQpgorLLxdRfZHhxp9gKvjRk5Xtin0VIhSYHd2ErBD/LtAN1aHtOS3JYhfrk1APRgyTGrwc3Whvc+f48vC7uCN0wXzS6w35x04ybGhF7nBhlIpM5x9QhTIM/Re3a2Ar+zQVP5Eze2SiEkJTMKLC6fpYuKlLeKIjeJp8BhwqNpAe4WcOaH2C+n6RI3YeL23XfqVfqqu+c+p5mCnZVE+KF75OF2mJASwBPiRJ8nORsUdNHaLMbwap7CKKI2TPQGt06lEMkjipA//BuGUcyQgG/M1D02aLLmZOrT1olIuuYht/pIlPKZprIPlP93jmIoNTBLztHjF5tiSBcozZ58xE8H1LgGdt+f+0RmuFK+ZZSZ4gzYPJ82ZchaRnZnCy261/d+KKwb8y+mCyTAIiPGA224CaZTcFm1jEK5nzzMZLdM11Iz0MNudtg4jAEfCHpSSGaTtFqMBTrzDFvdXy5ioKJlFnQAXcY619EdhbeYA1euDNx2/nLaWsmo4zqvm71uzVtE+JpqEj1/Q+LiCJZU83T3ooIPJcggfU8QC7+CzMFuJKmZj7gXeyBweWcmyyOGFBwzGleHly3t0nXBvG3OXXdXrvLT9rvET3xEw1msGcIGUIpTUBje6jOojnBU9pK8dM/N8BBkDPBbWxjENfBFtLEupT5rdjAbYkbyxTUaC5UuAofIDKFVhwXB6f88HghKdP2voUUIc0iOqGHN6VMS1g6wWCitLwsUa6xNGoplJo9C5oFLfIihr89bX4qmjC9DUm/5LIIvP2/8Ho5/j527hgj/2Aq025XtQxJgObyxEZwCN0cZq885IbrHxqm1q8pG436RhMC3XZnk2uMeCdbdMnQLYW4y24Y3h4JRi8gLxGsZU/uKf0ylsqrUrtt4HpIJIVbkoUpSVMjFrnlvWegrg+J9a5UClmgNSgaFhYAh233prqJ1Q05kCY8zTl+BopbYIqERhbEKUHxmmINyXxPeVJ1uwhjgzgWepQegPBpXo9ABZ1Qq4K7rP6VLDNqNVLvUwKtAEEYTG/yeyI6DmKTRObhjLNK0Y70UiYQu3Wbz3VHd9Museqmx69xea3mynfVQwmhKG5hCWQOxAVq1UIFC35WUwODGBZM1KnAeNvoec9F77bH0pNJVMFd1wzeK06qx2bvHqGdC2Hcp4ka9GuXhC3pbZy2ZoxDOdG8sG1j9hlsxAfGT/6RrX3GYzWqFI89oeryHtxH7z94LyblOeAD33P5s4nLb9msBcMO29j/4PhasNnxCuYAmlsLWtT527j7bmqG0prigDit6OIsLOM8qIMwFJmwKmWltYYOMrXW0267z6URSu1Nw10ttyO7renAoEfRascU8iTzb9vC2M+NBDTr8lptylKQ+D5EZFjD8suI0Uyrd6UZGqiHsNNDNaa8eLzvosF2uzzOL9XQjDaOJ+56H4uur3vIkMjYSl4iHd3Y1f4ys+qnoVBertC+yaiFvrZ3Wmbimj8Xpb/z/OS/F4WOyUicatdf68N/9Rmm4ZLovw/t43BiwrKoXRs/Y9Pl4vEfs1k8A0cwdvQGOLpWa+RmspNnLH2A6igkGnu1y7cNwaIxW2xcHn9qEVtcDb2c52jsqyVso3ST6FTXG6BYMarSwkIdFjhfoTdmWBPPgqOuyKD7TD1j7NHbh+r1HK8flUO1wiv/41sca2mznMja251vbZmt6OdNAlMliBCuGXCQlOHyBDHILBeLPovbDmXWx69CkKjH2+1mWI3LVW59eONRhBjZldiwamhujFfeiOI0rzqaku2bJSu81r5eih0KV9Xnr2ZNb6SaSl1exrCx1/jKnvfOvVY1P48b4RoDlklHaiMsRawLoYcGHvkT0a6bLLwY5MM3Cv3u3utrZseQqiNnMAgT3+uYRFPl1pGw8/4BKhwQDXcWlQUSB8KOqZawgk6+PqO3Ua8ts2417UmXJGaK6E3A1J8z8DmvdNomO2Y3kXsLfAQNGOF/WXKBvNTdOCU4PTSdkRXQRlcceZsONI+qbsy/cVeScTTE0khU9WS1xLXXpmmvNUJusf7wDRGNFkn57pT8yGZqPkuwYFiBd6jVL4eUv/26kMzDjA3M3KOt9ZoTCxEI1sI36K2El1p0TfH8cx+Bilwy+OIZiFhJMZrkn9mMhzcwd68eoi/zpjS7Mn878Q465jjGldfNulLGMXZYti4d2jzDIlydxTxvHVo1P/NIYC26bBj1KkmedoePmdqlEGdZUdBhG56iwYyQ9bQyT5gCpGxQa2zjbLfRVlqCwCURsOKY2M0D9G3huzoRhKjXbq9hQg3T13ZDnblav538sTOWhASMGrtqu2Yk+vsvcOHmfGJNrnZEKYaG4zLOweDYlV5uSA8BFFaEBwQBE5ExCMJzpKI+3IGXPs/5afucb/EmbAcvPj5wJh8xobTsKvDb+mHLLDATvldKgNCmEAMRvywRvoiAjVYq+mGaysGQvJ0gYyGOX+ZAmAjcnbT2YJEPanCoXW50TsX/f0Iex0PGmKX/h5D6AxFFPAkjZhNxZ/nyS9ICh1H/eXVgZMxTOE9bm5ovOeefNfDPwD2fGpodXhhdnwWdknZtvWJRx5WepZ5donT/eg4FsK6kDhC8/2rHt4GvTXsLptKyNB3RzaEJrOz2xY9OgE59UVDaEYZjOUnLXVSiVcH6pnJT2GrtC6RC561HcHcxbksWPfkxeZF5uWmSTKvlzBwXNgCnIYIWBsJ5KK1Kig4PFFNSnUq/Cv+iwIafTCD2NuVq7d5FCztHMfqE1Uhfpl9KdUFsrBvgn/hRhX8kcBbxSJdW302XyKjJQOzlzzSti74BFP915lGAt+ZRzmNW6vqXaHakkRJENes9s6TmskyY70QAF/twZ074LLPAPitU5bMLd7AUKSHRMKp9+TwB9A5UmCkSgkaEemBmoEO9Mgsf5P0HDKcf+dc5FpzjJk/8sfG+jYPAMWL1P4wIYFjcACN5/H3uw+epv9PmeO+HeH/UeV396+f/Npvq+yT8kxx5Mt5Jt/tk8SaIH9F30InpNBhvy4lTjFC0UaZVfScxm7p+sd6AQ38jhPZ2GhmDf+HzvnaYwM2ekxLysyRnneYArhToo1iGG+1LE6j4AmsU3Kgtr7/XJ/22zA74KVuK7bMWn8M86pqFNN4pqxRdKk0ha9rknDloCWcmTBEQwfO3EGcI2a4uPyHhzZom624nn9Ld1IFk01fI/XbxUTy5OtvN826X+K6O+CJTeHBJsFf03LRX/UF0fgTuB0gK23EF571Ai1Nx+Jsoi1c6X6LQA584pwmOwYPOAc982ppJ4VdtzCBMJsk5Di+AtkI6E/4xc/TZuNQVOL53zA6joPuN22TSQCo5DrOjJqFh+1x76dDkJWw3zL2U3V7DEysehBg6jZceZL7AWFuW0V7mHm0xBIIEqL9ZoaUdWi375SLwTyMx9+pl5YvFfqOjAs5g5VXOtszAduOYL5Jt6jnbL2BCeVXyR0OAIPKSpXz4AjAGyelpa8TRNhPUkg+DGOmpwFE64n4A/rU521bWLjxADPF+GLctDJsTc33LNvsEsMLm9/gF+3Rsu4HsFY3cTD3dNcxM6jaT2lo7xFvgrzkNLyY/qqqmt07dmpnV0epuusY6tOHHk/uN/L5lGzici9YBXSOmX8ZGXOof+iFGc3QIpjMs0YKdjEFKLZqzgf1hWZcREgwlwg+mKRqTle0J57eBGyqXSG9SsyRVXAsgcX0ENlYPLPE+FJ4USC95MYzhXHNDes6P6dAz1yOqnzL5csBbX3n7X+8rb+pvDmOXggzyb9uADVrCqd/EE9YDNs3nSvpRU2/13tHDBpD98eTmPtsmwUvf0CNgZ2Rg4z7Zb6YfQwxGIMpEgG2eiKd1HU/7UfAwFpkS7yjRMecKpyd8rfm6XleXw5bWxKa8PGLsb1LbNE7m3iRJHBCCJDSjQxApfIMZXRdz/G2zbE8/i3672JaU2Omrbm6oMFU2qr0D1xrQwywvDvA2AOgxPWc+D/Minx9M2FXUz7LcYBAYPepp3jLyNmJzsP9prwco7AicFdCyG3Clos4BSAbtN7LhJei04Tix8BqdzBugS87s2Q+esSnX5lVn8MmC7o6p0MwZEMpzH36TLDgTNq14ARFaoQ2XouwSee8XQLlj6HkZGOtooQdDn2frsDFTQj1uNoznHut6AT+YRHtevJRqv7ZzN0DDtRsgpVl+JXrqXKxoH38UdMdhfTMaUvQMkeu/poQ9LQ5d8gzG054fUzq7GrDY0dYaWwZWefyqvH/Xxt2GI53oXVgohHDjvGHGVLPS8YTorwUI0ljL+Vc7blBRopderuPFzxob6GIH2P40Jjmav8i1zPpd39cRbNu/0Fco+gSLuqx1q8/BpJlTBqr+fp/cUHEcVopEdwGAF8wl6UbYF0JN9QYOaQ7YsRLhSLrftRjJ15fDWi/WKRo99KpFFLVtzCy7lBCSngieiD+/ZaqKTA0pzZ1wC9/4KmEqps8mFMhu9HIhXCwiVeFu5QIcnfFeF818LrN3Adt9Cwy8WB6bRTIyzwptuaT1q0Wlr+eyeqy2+E1A61S63+bLQCi/cmBQpcNvGdJxqA5sz3SbrfbCkt0WFWkBVVDfs5Q/wGreoKA66Ksz/ZdvMZGu33TaQatEvxcfppjtNYSbgvAiNVj6v/owqD3Io+kf+8r0hMe6+5MKkwtz9Ef18Y37Of4r9h7K+rfqGAKguSAI5X/8uslikbwcT92g/sgBPZ4JxECviZ5sNmdjdEGG9dSlN5sI2REWs+nsnQLHHpUddXOQl7TemMRfdGy70i/R+93aOlkHuw3+7xIKPMI6w6py0VgwMQ3s0A4Y3BPZTKsL0j+khLXq6xLaugQVZNv9VnPl7Q2BEqYt2QRsyHsq73CuUZjfUY2JD4J4Ubl2w24iwkP52PwFoO4XT4R+th6+KTEakIwgBU5DQKSDVUUJ16mFkNtP0E5yOX9FkaxArDwK5w1I66/Bgr4iht2fWLD7hEu03uU955bevHAK7ubu8b+57VP5a+74Qtq3uvBZ2CDs3m0Ti+1aGxiX6FfUQjmz7kgAmQ7X48teTmkK9CSwPDgRZRw9O6QhpSFoXwrw0+BpJPU9wHdaakHcj5G8DdoYdWaRuTMs4zufgjh9sUmWxnHcGqgeObQDEvOD3vJN1YGHpQp8ZyUIrWlIjExObsSiJaRUpn+saN+ofjdhAwTC5N2KAad0tPzRZjg31JwRpo27OyxmxJ7Uci2vqi6wp6LS/mNibq6eEJ9rnIGgkSoPs+OguXKDeOajx06Irp/cw7gQhWt6x7bbObNTseBs7+bp2h5sND4+GQs1WCV863G0Gx2iRJK8CtDKtfUnLoNq4CeSejyuL7jskBR+r6/Wcm3HTtZoYbN/+P6AEQ4TIRHXSScTz/CYwI+zHuAw/Oy20Xux/32utov881rgpIuvBXA+N3OZpWta68a4wWXDOnjUuYZuF40V+SHz2IQDUocuMHsUer0fZQydYT2KTq5HKxdPNv7bkiwmHi2YDkyUQeutq6HcXANDsqB0Qzfnf461VYViUfs/TuW5QGxlVwCllb0nsxL5OMPQejX3JDMH+YT83beEVSzf9kQIelowZ3dncYf4At6gV2THCPP3VzlLBdSpFpW8bDYXdzbHosd8uCHFdjO8G1lLE/MxL49UWyv+EGfpeyltjCGenH5QzwWPMiNS85y5BASsO/McV2MRiEd+rgvL5WVzPouT1jA3YTnsr879bV0hGjX9zNQhefhv5x+w6RQDqZAoTblSe1yEn6Lh7EoocO4qPZCaD7r+9vT4dUeT57BP7S1ywB5+Izk+RQU7choS+NexPVvo3pN9R4vr8RVOyBdzm8+tw6+VxaZq+K/HfiqRXZ6Y0ucGYQbQ6Lgy7fuwcgddk9MhRWHviJur629z+9DBqd4A+/wCb/U2THn7CroWp0mENzvFp6bp3u6pA/AD2yum430Xy/afnQvo2pzy24Fx8BteGkw57Mg0InmOAwYGQy+YE3rTkungetg/PPLpcev6Rs+LeC4hZUquBUfxt7ubSsxeNS7owB4NQg0KKMSSTDjj0vf6AXpvA56pLOXqUjY4p+bKVSuYmOt50iXtZynDtb6Ic9ECTkFLsOuMC8PrKUGUR+SgTnQUaV1soDK5oEXDmjIu+wYO6fyNyaFNwyhF54Ufi7Dwt0Vd+N2TJAeBJVTXgiZiA8LX3kIqxRP7Sp4/bQOsspa1T3uAxB7csv7jD1H/ukbCPatHJV+U/UK04CaB7q9QNZ+FQ0UPoqYU/mC1NVc324KMMH1AE+xaueke/ZUvYGvuB4fOn4P8UsM5ofCzPjvSmMgeovFNdrBaXDt73XqS6pigdcGl3hSoLjUB8rokM5haHbDgewUhCojOd4ySGMjeGur42vShKxEIrBobAMH+JgxiRMaiRI5F/TgQQ0rWEixyfQ40kQX6LRUfqzoqRuNZ11ykM92ia7os0hqTruJTK3yZ0yIvCd0Y9tVe5wVynz8PRMWOfh6J0ekcv5tpTRclVDXXFB7ypDK2sNNXRdscSzTq/2KMDfAc19FWLkvnhQqX6JR7ZUdpzXUVXrs10ittGoQKzRRUCGILWYCyaaDFc/opVDkXFIfX4kWPnDd0Cumw7kOGBGHEoIowJA+vjfDJ/Kk5sCeAvcHGCZvrsLn9XHgbGOz+9dNFZbxNgL8J510im12TRur6TGBpeju1hO+Fi1YCiLcd31kYmxG6VYIDZX4+VstTmd9dVwcjQ9Tu4/4kafgauqUesT+mHp8uUXUYX8xJquFDjPJuaOX39fLiwvMtugEmv7suot0GrpigvmLbyzzjdThdO68kX/THdq2lW2SHjmg/pXjIyUsl3NCpXwps8LijPqLJm3Y5ce8XbnfLn9SLUu/3jb0gxwAcfEWB10SFquUMku1TISE10gnLzlBPIPIcUH95XCVOUtZedFbhcDyEUIsr/rkDf7HazEBiWxBPLgN+M+lwnK6j+DBgMITillp5auykDrWlSTrB5VxaSHD7Mk3RyE1StU0zX+ZQe0BuETtr1zn9QqRkbRNMP5Jklq962C5Tqb2JLJ4V+wmp+274f+2iAcr1ZaXycbPxx5ICF2NeZC6xDRc4jImpnrirMivgKGfypZZ4QnYiUNfVVr2pNupZtVTbaq9O1Ur9WV2qT6nlm3oUrF/U0+pKPQ9xv/r8d3Iagcbc8dMRsQhKUv3u1VlamcVTLvsRzmEF+ixBPxP+C237eIDTm6R9B0dsrXyzMoGw4c8EIUKcruyE5tgQd1kNT3nfuH8x2t8Nfr+g/Gu0Q+Wry2OcIDKZSDT5zNfMC7jpfEvmAZbcqK1tvvi5c6+M0Xak2Yi0GzS+NJxaAYsC29r2Yw9v/SaXVOiXOFAp29eF28Yyx5pjYEbGJ2WywCyw393Qf4mgl2bTZhx9lsyR+kJ5lL+RLccoQ8CPKhqdeLosoldo4M3T9O/Giah+aGEG3JFgYyl3klH5JApiJoxe+MSt15VZDrpWNgVEdW11h1gt+HEFCfH5j46Whqvfjft2nHdNL+YbNeSSzsCuFjGQYjQsghPZ0v6/x96j26ZVw75FMjNmQteZbNp0AqcY+47OaZl49gUYL7OmUuY9bJk573+yu+BLSH27m0CEKFPhoqw+qNPQxlJPO+EYQaRYNWeb5E+y7QGM7UP/CiCQKSgFCuihamYDq1BqYmpqaNW2j+IAHpJI7P/T07TKxZCK+rxcHJ1T4ZHMCzdl38W0Bj6c0lhxNBDdHgy2bUEjiEyXBnoDegsV2pAOVGZaB3fR1gGhimnrgJBlqkUsxUzqQEcHyEKmfojVsnJNqMzUgSkdEyTTNBCNibeuDHRwYNIGvkax3Zk45Mzi2G8aa8AWO1lIwTuLeoQgEu6dbzGlGVpcYnH1aQAMN/AKkLz48vIwOt+cV6Yd1D9CIszici3RZDQxtsyq9a+3+z9QcvR3TNV4b5wHj0AKgpP1WBaMAYAdPejJkAbMSZsdvjk+eGu0dz8V17xAITMUt5AEpoNx+X7YqTca7JwijXvChyXoQ+SyON00qsnWhb6O5DuBgC16XKzUE7/wVsTNaz1xYhgjvpn2PwGZtNMWJeNJAb6Bhy5n88sG0U/dPCzw3U5A2VTxR3v5hP1PdBGe2szysQG8yU1BUMe9i2CQ+4VmyKbcMAnbiQP0Zmga3nLIafBbfQV9wsRCuaZaGl1K1S3PRYTemTEVcmYdcQK2PmOg8hQ/tg572VD/9Hxfjva8w42rUpfFsy2lhKUTxA2KhQDIjWgKccl4Tnu1KdaU78qAqQ4Y8EPTBY6MJB/fCKv9JD9Mzogx8Bbi+jR4FUBbVlDUySqWHS3UEPqyunWZ3mT3UOSqMAlOF1UOwWgwWtmD85oBHy3l44KUkwgoKaHCJ2XZDrOuZQQhu60Xe0eYvdAEoPYynoTRIJG4T9pmEEX+c+3cbbph6/n+tp7pxn0dbza2wpWUidx6KECLZDnO/gnGb8GIh94NBag+4z63XLhutSoiLkwitCJLilZl51zz2kumdyf6bHacgbEhA/l6pzyKPDxPUlsiSfX8hM156TA3MJUdAi5n/IDvtg2FJd6vXfCpaSnx75W95OD0NwKaYTh/CE3CzZnfHsk2fGzpVU/UC4unoq1tzQzH3yfacLVVasBkNIKtVFvYMILy2S6yLBYIyfPlZG3JC+1IDeH35W+1EIXYwkybg3XZj2XJQmAv0JXsqNUasStN+30Ld8OeeDsPVLmFZltgUiQMqp5RYLYNZYQdS865OWjyUVT+k5Ce9iyO82T6M72xaJcr0zueoydrxzlBCXLgyKTm2cZd/3BuqIUBFmgKzVUcxTDHsaWTKA8AARovYZHd6rXIWOCNS7Gul7vakpm9LqWZ2WzK3Xy0Ze5ITzey+nmpjN2XjY75ze9lm3v2QqdE/srEpO23YA23fuIqpwrCUQ6XlqRRDNA/v7m4O+3GCklycedy90btnutgdIekzW/N83iGIXZDmuHXYhCSvgdsI89g26XHWlccFrjfSoh1mRvJvEIbnIduDoNNMRE7+JaXGy0M4UowULgppkEocZXjzgBW+lqkr2wJ+q1C59EyGvSdieYKnCHhaBMX/+n7jfLJVCA2QNlbff6U+IDjDRnkH0CYYX40v2/33juNBZ2OUSesapB82drw/c8hqeyAHmsuIMsd2O9Od0ON0BxSljV4YH/FpV6oOpszc3ZZIkZP4tgPWcMtNkhm67LNSRt2aLijoANTiv4chhO5lRaBDTVqD+HIoTz6nIGQrNBNGaXpSky5h5SxpziKVm+onnnMCEvbxQHsyP/JAehImYZW7rLKgWN/TgCRKfr07JvYLFRScWNe/1yfkA+I8QkggpgWidPP7gdxfstVaM5laLZ6rDZ1YOCjWFlOtbzYsq/AOP37x8kr5X2mAHEstybug/ID1YI7KMy8aY93vJGG3Dg9kxoNuC+GItOTsr9YwWKbB7kav4X5GGiquCVMIqeO6d04EsPnM2GjkR8jh2EytNDNIgXtvFFJQ+6+sZ7BlFZGdIuesTuGhaIWo63+/M3okIQZz70/O6rm+t8/nkBLRyMx2s2+KLQDDPGIW4LqxD5DkkHKWG/KXEBeY2ihAbn3KrtlGEhKudyJpgvIkozuB3Eoeq+Bqc9X9ir3ZeGO2wL7k21rRWQ6OXYrhCAem7E7Y+VfK//dhlCA3wHnKn9Lo1eFW0Ci8j2wY0Q5vLB7ByxHWeeTJ8wSf6ZU+0N/OlfqQSkd2zZ7rjDY91sBxBRqd96uuPMJWHhRxVNjGyEMUlUf/b9uGQXidB+Niw6rA77L++4wgESpkUtbfw7DRunMSLwD3fEgPKe3k1jVgp1m7n+uVyS4p8bpDmTteyUC42ZUXsJDTwGUPzxZUPuh2p1TQRWTOAJdV23GW42kiQW94RlW7gqIBoDJrQx+I8j25rk0bd18V7VA97oMijCplLS85JOIzHfQuBlwhDiZexh/JJcyffylngkXmJmtf6SWRcCEtR9svSkYPyuMLbpjIMNKhmZfo99bkEMq6/tM8iEqt2ne5QQuF1W54nTfijKuoeIhqRXNgYZSkOKQG7MbDy+BZYTlqyzHrhXGrI5a16OddV0lu38fQOBTFchI6NK1LEkob3SiHFd62K5Y06X6/YmKWgUckunJRglWLcMFSiskLpwJQ7QymRpOQP4MmcdI1MuI5AJWHlN4Z4VhsoBvYSxqOivQvH5LGH/fXqPNT2j7DQ5owmNIrMw/hZgdkYTfUq2E4yfK9z9JDMBBGbn8tIwtcBjVaN3k0zJhUSwKM51xRlMhpM+A+xCtu/Jy/A7tnR4T3gZ3hACiVcWmsHWRMCoMd8FgunVaoUhBInp/50jhl1tBZJR+3llPtAEulUkHnSSSDwvuRNT/RtB5J3vAQpT+FsmeFkiJjlS2GTEyWHG8FV91lfjCMxCgTFoRJcPws4CEqNVaVJuxFX+oU5GB20WKtPoB5ltct9WE8ZFPyCd3/fuTld3vdYDKIJJdrIQv/NM1NrCI079qruG2BPJQshajhMKgKXc5n/BFEWC+JIchzJQ3ZsoVXwGQwvz77VDVTRHYNFXXlgvG3Em6GJNfhWqcJtgjSm8L2IOJxo46MsIGuGvLGatcs/YD0Byxjxc+qAEfzl3w3GqOMDnNZ1MhTFwSTaIRwl07vBShicqu5yx3eVICZ/FCNG998rlYdonsU3cIz7sq0rlg3R0vXYm8zFzHTS4Z9QS2kEWN6LoCk4/ip25O/UzKMJCqfjRciavnWt6eIUtfVzkRnyMIjvnvoK9qEItf88lKjDRAkVczmaMhLkQUlTUBblRj4jYq1v5XHtYqooT8YTBaEFdfrMVmABUPlxFflSxSJBN1TA6ARfPpsDFEj9aKM98UfsR+qNjMp89jx3abywAqVIYPZTrAzOv2ee0matlTFG3ATZc1mGJXxSsqwNEEutvIpWkpx9H1pZDMNZmSY8zZMH0VeVIHkdH3AXEBiNBe4CBng9S5y0X9O8kazykCftmLDR3NCIddgB/7p8fkAWqVo7zwvidVil7i14HqBVdLuw0tMDUb535qrp53WqrPRlDKy+FIFI8jDTnnveJX8/mmYCSI8he8i/jwix+jfN4zU6uifmav+hP5BLRODVVuPdV8ABSricBU+wxWZynHMrqGL0JZBl6SisOBvIOdxhuQyhC1BZNVDQ3hUZuheQU8T5jqmuLhj+FLWZUCsTwNYP8MmHU/Lph6X/Lr0+7Tqol8AEyoC+4l88SbEQDphfPYj65HYEEOyQrEvypSvciUo3eOyiweAhrgHqbKUxQegKmnYmg3uSGvKk4wJ7kxgIo3g6eLm24/bzN+3Y/6xLPJh7H7qZsVTd/TqryQBhG6m4qT5q33fcOnR9vvFbBtaUsgPUbKHJ1chCkidBA15/ANAnzUlwHtSgLCk0m3byRrURy8K2inE3JYicBb/4SEAvePKoWh57PseegHDhWYo11DXjzmodPkNemumUiYm/Sy+j7ggM/HhmEFD0rOM0xxIEYJKWHsySRadB7WFvB+1sorCnwteEApbFvK8/ZWIwXBBWmzDda3bSvwhYLUT65T8HFGeWiQEqmggacvvWhh4gYcJwl52sxNC56FAh5+5Pv+a+VIbDV1LA5DtZQXo54AqmnLnCrFAb75bBHty3agwxQ/c+IvgMwGC07B8Cyiicc8nHwNbWz+1RLeG79GFruqqv7pi/PUjd/U1uRbsV2RE8g5AIbpkWs5w1dDKzdff8fbDWQPL9+gQi1hZaN6bA4143E51vTZVnQ78gVnFlT+xiO67Ek57PWDjo4jx6gbsPkfsilsF4F0l6z3u2arxj0LulxRbSVNdFHHrKHhrMp7FvOOmZptEZ7OieiuD5wbsMZEjev1VdtogWprjUuwPf8zK7SwuVxc09zNhAQDjDwxQt5dayOMK34U1zXiPNsQlxzj2nchAD2cf7Pe0bS7b6LKGIzggUdR96Ho6YEsNI3gU2eym9G8zTUhsqnQxlmUYr5e9F1juctqS8BShXNXqruM0Z7r2zTp5/B53x8na92aJvq63HZBx+EQlthHxM63bmffUCgmKEOtZ/+VPwnfmOnW+cigKGTYwfxVvcrw77NpP1Ef0Hcx8KMSD+XmLYVZ9m5jwjLflrUHfVzd6ACqqS1QlCAZF8YoFZJqzPdwrmj46blCIgu9WjKX6K2BTq74hFk1xQHGt0wqwTycSRUtv8+XtX47y3b7J7HIVl+xdCDFcC1st4P7SGwxAeSziK/Pt2R1aI/+qJDjsmkMzJD6vnCycYTHlb5FAuKvB01nqeAB4PILHdiyPHdSCZtxcF75zBDMPFknHeDYS3+9Kf9rG9v4PNfsgv35BSEolM1rh30sOInqjSNg++x52AxwDWdrT+g9/f7DxJd/JO8jeSgoF6eLX+roQQvXZHnIHDwfMKRb/YCKv2SXufVELp51T6DC5tt2P9Fwb+tvqPGj68Etqs7AVLc9Sg/+T5hAW+DQ6MFWNOUyjnXkNbXGbGDhWZUIfP3HJAUfs/yBErZFCaDukH0Em76E1vcJgBOkXuslSo+3an3pRqtpwQOCGcJS5vZIuEHLaA/lh32CT/LFf9hv0Fx+KkHMgjPWMnqzdfAcmBARZ9pNhsW/dCyoI3WM1Mz+FBfn6AsMFiT76c8CAkw6Fkj6hbbIpujgpakbzk8xL4ushlQqROcu6Sk+bQfXrApctwMdPuOArUR0giUO7hp6CStTrwNM3nHYslSBByXLtjXlOVr5WLQ7x2FUIa5p7q58iRLvAN1Q9vna8n50XOICB87W5LyaO4RppGMGYHmSBGdleseWfK1X4Xk958PkgGEwXdmcNZc/YXYIajr7f98KfCo4EyNmtZu20lWqRGpPyilu5EbvpwBPt9ASzu9QwSolh9aXxKAq3y85cGMKs7M4G5T/aNwMbMwWzglbkcdOJmftdUMeSWB00Fox/cPhLmMcDFyZTvRxk3VwrHki9mj8bqkRCCDvFb1LZOmQKW8t4oftB8uylV8ndMI6e/NdkGlpUGAMhLv9uiDhxNn21MbDFhRxlfGDX3gvnIa5PPJEMw593baNFptX8iczQs86b0JuF3M8I26gX6wVhXAkMnOYDtQwjzBqJ/NVWcOvdOiLSqVsuNFQ6Mw0C+bhKKX8rCZiZSII89wwT4VGz1/ldcWkV/crsZqo2oYyZaet3Wrn/+LJ85FesCT5pafWN2U/2/WJXXTi6M2PiOIgqh1bpNPppj69cqh+ds343DvrkqsQI+rAFZYoQz9Aase1VQqSbrB6h95/dAz0JGH+IE9pqGFBQfI5EiX4GbE2kyHgWmeKZXEeOoIg1QBFRg9V0RrmzinWT0hj6X0fv+GIPxk9JLyimWvRHAYbIob7aJP2W8Bx+W6qRftAU03zwG8y7KJddNPilw6yBgHaLVHqeAXZbW4qLrHLtfUfkg+J78m6PUj8i+NYnpwFDkMjUT4QHTcPLRH8rLdwbH0xm/6MpsAt9OP9RLSYXeyAOllzSxZz25HcN54Q4miV2EVPmI4mnIIsGKJPx9i62V6rQ4dg2oofGKikzTk4mIwbyY4+ZCMLcYmLYJmBVZJOSIbmg9h+aeBRIDzM3mWjOS1lKAGCkAFDqwbgQBnA2EEIvmKsiIBay16yJPgRkVKEaYWiqX+eNkhClmktgsjModB1Kg0CZnwe7aLA1xMR6oMpvxzoqAUvh6UFF01FnwKpu5/jKKfXsoMzQTZAgqWSwv0gwDsz4SaUTtEk1Dq9wsUoLHqVlXu6KmQz/GrMrr84Ap80qJzkGsqPs07pbCO6+ApOveeunwPsisyXhRvXeOCiJXapu1LnfRpflcGNE4MId/Px0JQmdOXp+pC4SfNOQffrrs58GAmjCl7HM9L5HWjDOul9JiRRn5XGBI46mICBpi61oL+lrXzIzoGBCks26sTvyDKdooGba4Vn4hQqMm8uCyzACXMWA8Nk0qmEx3xSfa/q4UwcLWLADS3mE4lppaKnx6MTScJs3k6CeULgLpw8WL6JFzes7FZsmiI3rBliHR5TbUX/I61tctsN/QLtkQpuSqdxaKhnbdttugLwg23N9tm1iZm0h3zD2LBlrhicFXczg7xYfeeV0afffkRI7gZXfsj/uG8M9R9RKKPPrB5kM44mNXBN+BMONuW+58Pu/1S7wDcUzeEBPhtZIbn4/0WZkVHPOB0VFBZ3QtQPDsNbo9tSXHT2laycK0mmlSi/So6sKkkulSSDfcmMPSr4khkaU6yQ20p3VE8xOdi2EguG73oQNNxc72DdrqT6cBs/3VWiiMUiE652ZBYHC5Hhnc0TvZ6F4LiNj0pF5CVmvczI58cCN/dDLSLeNLNb4KDyn7+KWQbwgb0+XUnLupBY42rGERlLLxGMTEey9b7u6euEp60TVHn/OjEJhACR4orvRGP5/jP4gffva12Q8xK4T2Y5MIcARX4vybnJ7ioUSY/aFPrc0kQExK13bV/9UTz9aUbtUej1m7w6zGA6N9v8ppyPIBa6yunkSEPzHd8diebymJGxon1HUoFdqvuUQuUCf6FKFH5hmZIW1mveFRhUaX6Lr1bdrYZUOrZRpAejmvlgZBOo9oOx9/ePAp4A+7jdRdKciHbiV7+pM6EKKi43glm5UMFq5MeReqFyBPKw6oInwdgOG+0fICjlFGWXpG6r2RhTbVZkIaLAdm56ZC4wA2lUJMfbie1xHIOqzkNIWi2YMENMAtsw2fWwHqh5jNrygRxKoRL3M8geUbb1GTugCBzykvR5vlQmAcj5467S6iTFuowtp8MubbdVbVLvTlxp5I00mobXrkIE3WC52s/ATSiRPs9DiWMKWLAudKwCUgYeZzbGaXhcc7zjMkd0EwGfUasJJZroKjT3sdZuV4mP3lIjHU5Wzw/66fNyviiXQabpFRivWHNhkmVY7eP6qnjJnDTjoMiMNLZjUXfD9iyXyw9ooEYtOdl5HOzw3xjP1yBMgC1oNjEVy5poSg2WFm9OB9+8uw9sR4OKF5TYqZs4eKwbpnNH0bkO01wjd0mCDk7whS8N3jFpWA2MdDwhX42PyzhzCCLs2wXYMiW4nngjyW1OKPXFLtmSmTVnrsHo5ueL8hCnE3gT85kOVakNLJ2BaqUPoIbW618+L/+1MiMjJrfq1+mzlfexVafsotrfl+uDL3TnC/rr1/FJbYUQNSz7rcxmYPEwFp64bvFXpWKgZDEMHSnnELz57pM0wk4xys5LBKem/pMFypHOIvo3RuGvbaWyUWVtqRUTMqg6/IpzDTognoQcEiP6Jex5kNC5xSwa8ZcqD6M6Ks0+mmHot7CSjoVm1fYO0XpdsHv13w8u6nYFx6zgH7NWoLDFa8fYoU0LaP6MVbzCySeHOU3hZ+Uo9WpFTbuCu1t7OJdJ9kpoRLzfx3Yx1oixK3DWN23aXrco2tpyD5kLJrbS0LDyivy1VDPQGK/rSqQftKrog5qQWnHkBKqRSutuNHNTnhk86RakxOW5rTydtWvm8a3ji3OzfbCZOlGaBOVPMzPp1PsxFoHsJxfprj2jM2ohYWFUMGzz+e79t2rDCXD7tHtk/sNGXo7b69Iv4PVlPwBYuVjMy0175Y98oxKmPyBahQ5zKsTJuFyWk7An6Xlyrmcd3aQgJLaOnYCkEIZvSGQGvRwWer+ZHidsbLD/eZIuwrBkQQHjw34cO/U8zqk+A4K4bb1dTcbcs1jGYOZH+IC3xrgbielIpVSCuTCZ3XQU516uYiSpgM1NgaHvvD9HOlV+auJHefKtmrhzydHeoKloswYWt5W5JtlRjRT8ZTgWw2UstKFeWlgpRLkfslTk0skrd3TVfDyduSz+IhNRAZdIgwvRhEncruahVXvW08ZznNTPYYGJpwOpJ5imFqnd2sZuf3RDaTHIT+vMzKXH8yQPFkga4Cn0jj9+CFqTWetWM9t+i4wVGCZfvIKGXkRpClYIgAesg+/ZinyzFPht5pEX6yjbgkTaeDqkP1DTB2HhJ1KKoLQFVnGu+yIxZMywu9UGxrVu1Ex82iq1NXmqzNYMsx4LMqLl7kNG5LKipeNoRJUM7+5I8vOVauTKxMnYyqSb5L9qltTKKon9HzbFXHuTRCq17X2MnkcskvYZ4hUzNFttT2UzWOQnZqMUTjMxft8z7/WpCpp21uDQ/PKhgIOLwcP7XK0+TtWBIChNj2DT+FbAkoObLwWOCQbo673bjpGr6L0U5+G5cdacrOK+X5rzovoAORvAgXVm3iHp0rF1P2TgJ/nEhNE+FU3fsLH9OiQ4ZghO4bKkfPblf8K3G61FNlbwkoPwcqwdLjejlVF4wjGt0+BtVEyUUaM6EewGSQuSXEwvo7+X3JEEb7zsngcpX6CdFjGcGgroFy5I4NycaBcHaOF9EXck4akc6DheeUyrGrgIgbB9JSSMCLsyeSmWEC+IvSP2YDrbAQTMJ8TlFA1MnGxNFJIhpnh6QNJA6xkAB8K/jRjOooSQvpz1Qv2krgtOc1giR2iCwWTssB5sVveyh5mbp3LbjtKr5yMIboTcykJ2Dtj+55GVN8G5NEaVaidPSopv7kzcj8oR/Q6GhAs1DXyCPUNHvdOy1ZP0h7C52XXEDpYnHfFxvSMPDS9T16Xvu6Wno7WQ+telT+rSJdtdkMx/Bt15+0tL734pJrv3jU6dlzopC07GZJWW9FMsXGE1jltOaWIvW71dEg3tpqtxE2mf61XyoqJ2evXJpPqNPW5HxYFVKG21skvaxG6WPwAjAcv1wyGukSelcXg0bbaoC5SIEr8YOvlmOY50ob8aF7jN8jYhmKx8HtCSJMrmCOXV01TmpmaXhm1vubMkKclrFSBVhDjIlE19vczDpq9Cg69viwT6SJBFONjYm3HlVOm/5z1Advo2tlrbpgLCtXGnx8XaHHKcRO+RocvLkM/7WsZsKMtoBqxefwrRMGeN5c1g82pafcSl8FB4vzhVJeDjGpAW87C77iuSsAwsOxOKQbIRymzsuh5MqkueaCxIR0EBVTU4ZSzyjtbql4r2wWRi2AICsHWujLnuIzgD/iNcJITp5vvuizekFOZm/AmoewJqs8DgBEwQYR4WThmUU+pie+CaGS2aY4dlhz+9Nq/TpIcc7U1KId+G+LHq5ZR1xY0MBTsBNl2TT6IYrWDzTsvwO5W8WAe00833+2Wx5cB4HDGzZATgqYb2eN4fogLcV/8nqGjVbVlCbY0OufDVMRXVzfhtDHGNBddeaX1uuEPWzjktM6V/CPXVI5jWawGeb+L81CE1FWjXxhxqmQwpgbeSVMVlpga/8kupciVqeBxO7LRIEWtidK/0Dwc37ZptFlUCBd9zOYAv8Iar33SXWRDLK9XKo7LpElF3jSRLM4AFKI4qCH2iEGo4J2UOpqWXMMhxGwF5IuBOGC0MP0lq2QtVUNCrtgEj0pSQUfoCSYX3VySyBehDWg/4xNRNe1omI0kPk/UBpjMkJU9Jwcsqwk7y3wzD1Iv4OuHecrnXt8hfhExGrUyJcjqZCACwKPRxuhALEvTRKMoqds3JnmHWTdPeweiJ1YxFk9qRrgPnQX5mWphNrptu1XOO5sJK+DyFYmW2oXZQimtF4cuHaxRMsEm2YzR+ddwruKt7thd1MHwMbfi+a4v/4xm2uj+e3WHeN57t4emrJ01X8Qd113smRBS9Ltel1fS01knMOjBZ/NEiVEn+EIGurwtNryC5io/uIiWq+vzholIrHaN5/75fWQZfugL7Dg+OYd2lPkz7Z3bbccuPvE/fr69j37OEE+kzhj4WFHpn38u9gJ59i7zFEWBsyT87mchvrazf2G8dNvEGb67H4UNfKCAibxkfLM8jx+heLMBGGoDqCmagxiJWi2BmH6iJs6URxAlrcmdzVvNWX+pWKtuKBmym6UvRO8tkF2q4vrTZlsQiR1WArqip+1KXAvY/nXJHi6ILsl2MsExUmLZ+WCxLDKVFfnpEPZeBCnAgeq3yQ8SgmWa4zO3LCTVZa1MtoHegjwG56xX4rbqFRIJB9Ybh1b+ebppUSwyjxAmwgfbaps4TAk52kr/0Z+BHF6g5zKYfLB/B43Daprvxt2RofHZtx/zjQ6IkSdY4WX5OhKsFpSa772wR9Y4SIh0Ul8AT9rMue1QYfRnvgEQEgaYekBpdNSDsl2uUjFuarK0flu0WWeXSD3tb+4iK6FVS6F/Lg37pZSl2KJ56IO1SJVJ09/gavsT1xhwYNUiMzrLMTPoXlyC9FbrR5kS7jDBI6vw+zQWUS+LnXUGHzXfEvlf7fnlwt7Fq+JLux11CcdEPOajRefwncNcQjy29+WtzHCF8K9I3mU8BiLHh14ErRb48W1s8A5J84eb41JqfLb8zVrztaRufFoMcDq8hq3P1OLUW1JrfZiP1qgDtcjEe+/Pdertt75tPTh9Pq1Kpu7WbQ7OAXig/jdeSUxgWfgYCzW/jikk5EWWGt3L3AxQR9he9J9hSzXpsq1Yy2xJ8e7xp8REi4z+adz8xGZFBBIFOhhPVWI2LGS8gMC2DhBwphmPuYAQgl2UFsJVWe+8awBTBhBygxYH72Nmipt/C9m43/0lsLjYcoN3iZEOESWy/TehgkmzMMo5tJR7+lOmGcVUuu6a7HAoHEHHoinFDFHf3a4EXCysm6EiLwLDPqwlyLTqyQF6DvGTCXxOBbQYgMMOtYHDZwmu1Z3GcNL4SYjaeCBz7x7GhpmQhsMSJhh5dap5P9kPO9GProW0fPvnvhp97J72fPvWRkl4Kz3mRCWwOAnq3XIGkgq1OZ0vt01XG8YrboemM/qGWe87YNCMxcxv2GTvWNmOas5O9DkdJVIij5IBr2CC5PQ9ov7zlJhJKDaDl9p+96Fr/Sni444G4eQ40blsDYyctzlo1jj2kqlMXZgNcWzV9yi26ynu0xSUFpWfrlckU2mnZGk6mSiYbsOmZJRMhinaqIII2EFoVGejZMqRcAVMq63NQ/mtSlmNZDbsZ89LbiYasciVEAvFNEw2WpPVKWijZWvGsXXaFuabBSGfdtJhTMD81DWd72PBhd+U85+yiD4mbdr08aZEkpucGdSSR+ccq941I0Fu5tmJvrjLs/kJj/175x4NSw0pffRt6/1G/RN8vm/I4fFDAMChpYmCjlQ32e8Fnl8kNJZVmqzFvUmkSRMHIAiZP1Bp4JqtsMva0KbEhn6hScDm77K0muhzKR7ztYi6uqoQnyNj/GuS2h9xA5MhSpxNi+LevF74nXkOU2amLqWuxW8zyY3NuYw5RvxnRQ35pGMVU0pgrkIeo32xR33PLg8rIGksKEQivOBUI67gOlD32yQ7eNkUqHo6Ehl0EXBf6Oi1U6eOw0VIZ98GjmHuTrjAw2u7BaMdpRRPJ2cCLp5F5tVvpP1H4E2r1OvMgstUqBBudbfJJiLyV784TFKSPMF/sSnE2J8E0Wlqc+lCLbKHCAqZPpCoKeE51kRaSVRNab922rt1ctuhNJ3CrgyYL/fXM+c7b1Y9/tOYedjdbjfF83FF8ez5p9T7w531HmVQvdIVQDFCYrK1RFS2YS7m5rvoV5Bstiwhu+hiJO8MFpKXFt7WNtzmxjjpMns0CTL3CAAFKRJjWfbS09S+JZxyhoQZ32yJfQPF+AwJPvYJ1IhLuFhNrro1bhMCnS8MBGccw6QZfeTqQtomPEl+Qho//sDzQpkJgyyZhBbfogTTm0iZbnbI+cgsfolKXPsT0A6R6FDsQCe3cNujqHdStYrPGCMsCI4Vsqd61bU+QF/lgN1u1b3pZi+lGzbeyo7bE43ArHnJqKyOjD1ub7xQ1J0SLQtMEnNhIPADfqQG+idqATqIomP/KeXUMt2PdBBl7XSMR1upIZw6ZnY6z/8DWQIRtlxxomlU+xLg/fbSqXyHx01b15y1qneae+ofs4o+W76/837ru2x9zmwh/hCnBglz5Ikb+6r4vG5lI03s7OEfYWJOgkCcD7wbXL4ayJQI5uT1qAMkLHcpGJdxMzubEgfqS9S3Cl7Lo+1g0W/Vt2g/1QxRsn+LYeg6hTG2mi/MuRTBxrr+T4ENYFsXTeB2nXm+4LgGKGRl+TITRxmUIgEwVaHUzW4knm6w0F0lNKHrrmRnDigbSUEUjj4OvvWIKWz3MO9gOPuWSyQv+i8GHIw43OMicQufc+9BFJFcVxYJhZYspqNo7RWlTiOrbd+wUCxAbkmtTUkHTF6137gxTGdFkSGjyIy8oFaD3eke9DtAXFsstCD+C3Rz0J1DZDjO1YLs5+Ig6rnRPJqla2rpXDMczcqq8FbD+oQVA40zGEq5avb1td3QX6urJOkrbvubzsf4W45IGAEjNRxOTARHW6sKb3Y/E+xAvpaRlM2w768hOUaIrfUTLpvJPn5g2sESwnQ8wy5KO7Ys4MG0IQ7VuGXD9hEdgpeJWnUPXq3TpFMa2+Z3MY9M72wDdgS4elrLxxq5Js3EIY9jyvadJ9EYuPmOzhWmZTKkd3PFR8OUdfEdoRURfAAeqbpP6hVqMdXm+eUbrvggxcFxHAx2iPYK3CFV9XuWRsvZp5GWJkZWdRGhjvoCgNTVp3iBe7ufv9JVTqJvh1ute2C7r9N9/4m5kNWa7uZTVllJveAvXU+dvugzONKauEKAdN+LAhP53Kbt52H+wpcUd5o9AS+TRsI8f9In7qeDGvXFHLl577gPjV5u2aMACf4VVf2j3Kzwwcf9wEMPhVPzAQxf3Dwfz45Nr798KKVdyjdBwj40DgaZvNbtJvlMrv1BpfWHXMGyu40YpmiUjQs70LfnrM99mLjLWm5ZjozTmlWsHe0KZ+TXWfYiRJCBzadQJVBA5U/uhH1ZgjgyD4p9sn9VSrruhTfeNSGcdshd7tSPhcEnegdBY4vYmvWtWvRJ/Rdzx4GfCkv/TChkq4wBPFDE5YikdB4YiOfFpucOX1i6nWeB8PsryvKLu0qFyTnxamkvgbpwfCMw6X5ZeOtpvOhbpgrM5nbY7vzD9UgMou6AC6CLOVHGXef0961qa2x+vk+bjwMZjbeI1h7VAZqMLPsUhijW4am4oNDJIL2LwgRoySyMF5Agjdt0DedcNcwk5eO1ck4fu9YcPex77+59HRvZqCU7gzH/wT3fkq8VpZ//yyUNCJNzVZgVjzKYPw5bzzRyPlut0e7wgc2v/iejS/JylYiwZ86HKSiiGSUZo90Ln4x3qTCZfvJRttHhm55rwW5OvJwOay/1SwT5Qv1n/lC9dCh7ObUdYXY9cbowKxdQMKOhS1ey9IEcmfNfrUwOQXGiTesb9FAfXp/qx2tMqk/zhga4XxCrnOjCviPDYYJmz+z0YalyP3gZfQDtk6+XGg7OX5OvYD2PjTupKw2EzsG3o8bX9z9EjDnTiO2lYccIcv9pHGiuyK9FAPO+vum/WB//uwEtXwBNUBQe8Ek1f5t9YCSGLFpC/jVKZ/rra/NhWNtpqHi2UiZ1LWwmmKCUbWjk+R4A6tGJ1Pmv6X1+QWzf34Uf+X5q3v8enMOrRBN+PqbSqjRRjijIfibOCbFYjzfwjwLPGtjsMkskCwNTceUWj3Y5LAl/leMzWpnyfF+fmYr5GcIJDe7GSMdq9jNljlbWfmFSwA1VxFqGLKyHF9aQ3ueXWbiicijTtWdp7wlVigOwaHVcu6GKIJX3mjRzKZQAzMmlw9N9YrydvnU8KNOphPkwc8Ox6/EZLp5WkW6/NSgeK1Fmb1XyZhNjzo6cLgFLzWafSnvw2Dye8TpAd3Jp4cQJPHtzcX8SnG+qVH5/txZUs90ioakrFi23BuVwv5jXUJSnZxsduyXNBvc1tywGCTJvaiZtqSm98eJAMqTxZ0I6w9SSGb5rCwTwKNBm4l09ctgOPXv43uxDTDz/5dOpFaHgfH4WG8y41126WNsiRc1Li64vcEn3Qcyxau2E9JH0lcXzJGjH6xxC+1fDJJQa+ZpvZTyLZ+nnSk6hp33bsWeHJGkxrrXwxXioXom9f7PIff6e2l+DQzh+65ZGRsO5+c/j2gv6NglP3lnRberAphBP8pCoNHvp18YCl6dFu/XUFTyMCiHS/4WqYuc44PV+jwnTWCcamfq2tgaKnLEUgmwASjfsnP1LRCzaozm9zZlz7lOBCuhRN5PKUYFPr+ZBprsP6xXpMtshTF3TOov0P0RS2cRKIB8OnN/o2GTsmxX3XOvBBfVxSD4suGygqbFFdqu+QAjz4/sZuVivfdcUoTUvRR2ZdTtrXFqCleBV02JTRvMXSk4jZBFNCLdahGq2pp6CpwrTRqUxsbmOi1aXXw2Kk1iAX1HncXPxWA1W308/GKp6EWMehY89Q+Lg80lyq2ZzK+X4E0V7jkNpPHX7mJzapwi2KNWUjbjh/J0qtDSsAzT/j5j7wOWwmZAcTQaVb/KQCzucndPhJ5hm8shZhpV4y1VT6S+Nx//YBoMDspODT7m1jgR9NS6N1FIEgAcMHo/c3GTV6bwD9c+rhjH4i/CNyFHb+EX5kf0YGvUvGDiKKKu00Kr6pD+mLuFy26AWo32Z4a8ZsEsYlRKYXr76ctrcQ1F+2yT/YACTXw62K62ZVJ+s8mOCaDzT7tBgXbAsjkM0b2SeRMXHxvX2+OMUx+OJadiZeRf004K0pXipCj7PP0J7T6ollPINUPV0p9+8Rn+b0wTJJSHsf9TBqvnVtrksDphOuxRAkDpS8kluDBbVkzw42Mgec72a2c14/M7ZivqcRMMe8vpo3uTRlRbO49WHmkgiMEIz+7DJKqmJKPJuY+1rtWB2tOk5ICpsCV+gJZincrL84tOgEnRJpK5ZusVhGjxNzTO8GZsT1BGeCYbq2Y/4qlA7M3CRdf5LZCK8arMFyYI5Of4wtShXWg2z/skeqC34JCuO9qAKfXdYNAHnXxd1PL0ktJDrwXb7QP/W9ibgkKX2M4iiNB0MFKdqkYUsE6JcWln3C2vrFo9U5wf17FhDuWh249bPqvy+VVINww5MTofVHV7pjxxRdwxgYEckl9NLFOzYRU0aAlNGV/U2BtE9C+NaYC+zlz1FLlvW18MdYcxRWQpIqZKqksLEQyINaol1ROsxcQKrdVKnAWNMLlFmN9v2crOS02nckAcJImtU2hR8YXjvmMIt7St2esGarV5NuSGnIVdaZzbs6cK1eUlYmghYus62Le7sqpTzK1jvvoLG9EXPYZvFhW7yNyS8DNsfynp//PKoUuLB9g3QrjCPY0cmXHY22guEeWcRyZeP5r+6ObhbDaUF+26F1AVEV3uJjNPRjHrAbC6SNly/x2gcwiMNfWNnZ1zc/hTKLbtfeKQkN/eOyGFd/I0QwjwrGZ9iOvav6u/29abvte4kdvmWzc3V59EDgUin+1aR/Fq726jbeRxBwCWZgbZoOiF6uec/RyaLORiFy5FkS7iIQ4yk3FiNCpORGbkIEHbqQvbWM8jkspVwPsVPYHvQHBiVTZ9YfaAe+bECGEBbHSixGoLOU8mzO+YJ4pEwKUFn1JWm7d13gS/QGMuQRGYsw346BFHULHjH8hjxnVSZa0BEpGniRW7jRtlx718jz5d5omilJiZjEnMoDA5VyNE/ntlIs2zDtVGT6QRQiXX57CwwuMA6bwjHvRgcOqN610M9Rsf8mF9ZCvz8kdnR9SMnLshCtyDnOrYVt1PnjJGUgq12dHRW/Pe49OB8bqjzelNGHKkCe+rKcCiWK0F1hwuBLjMT/i6036WZEdWJ/L6SmU9plKF+rS7QynsnkfvojvLnp0OafbLiljdRaJG0V5yqDSTOHOLsFyVlHwbXVe3smV0K6S4N967oLLpjYfoY7SDs0N+C6AZPtlns9gl6cNxIEvlrTZjdVNjTZwXcdJPjm6lMEwFlv5bJ26y2tlBh2x2347tDbI4W3B0SS/4AWvlvZjg3HeyACbTosKXLCiw2jeywyusc0cJtDRn9NN9zyEj3j0noY+julvakOewpw+XNepRZRFBzIV9ocouvjHGvm6OLUMcNQoe330ceRwdAF0riaCvK4Xr2ZKr7YNMp1FjokdJfHi1TcK0w9qArbixLgcaxOjw7Vz1grvWnhvuLhlpW0LCnOhOG6H1zvPNijDXO+u8sZYDfQB1KW4owOTaFjR6Jf4CuW64rzhwHFGP4pO+BFZZfNv2be0hppOfvwCNECIaM6hhjRczVP8J0AYQmnpbOHja2qU9GhoqFSUXIkhcVa1Pf4Lm5UV1BfrlG+L0MDon3l4wjSMYZh6tq0mqBC4CXZSu2Th5A1WZOch4gNo7sgUZdUuV94pc6h2Bkz5BafsA+CJbFExP4LegJcXxwmjM989RGfbAzfAkYU7bfnFTuD2MsI1BbEaVyHBfoXFJ4x6MJw3IThu/Zp9RbcOwnVMaeD98rl8j7Z+z92i/cQNMDQW8d1aU4berZfXkbKxULjJYNvmebP2Z+lbPZ3TCmlmMi1f7mqziTv1VrhI3ahGYFbJ1j9T/RivLLrfrCHd8R9lcecFxrYAlMH/LCnUBhGrtaMXXf9ef9h8+aWUbuF/CIV7N6KcibgfC/1kvLytX8m0yG97tiNoYVSpeZirw0JUMxist9xU2qOrhNvKsmTwR8y9A6yEEWQIS31qtfxYMhz79UWOyO2O/b/cyNuj45ufyl/tj6c5sUX2NLlfl/7IdBdIxiXfMo71K2/dOG08fwkLjwUXzrY+MdthWmbzuqSXlXe2/DO6SEmQj7YDYT+vSsgbhof0XBT+MVnW3CdTR3ZA+PYCVzI/ESgaU5FogUhcep0kx2wbJe1i+Qj4LjcRbYRZONnRmKUwwS4EZIQk1vyQx29nI/jrVWR7BT6LMADt9x8E+6HXV6KWlCadJk+vgFzkPW+iKoc0OL60t6uIf6v3glSPmBoPYogJkDxYP2slt7ZVuyHSR/GqmHbhNPFQ8vqUUAwoa2+kjNVxwhEMB80SeCBKt+yLNChnqwlOlvRNi6+uSqAI7TT3O0iCH0nDdMjjWDr5wsr8QmG31iJHDfhQ/ZZTCdD722ClkcVm/+sjpPRNtlmMJNjCughadrf2/mPLIsiNYeHdXm3Yxnq8dpcKSeqkqLcRgOb/lFFjuobqudhXcyz+NhoC9BqcWAXHAk6cG0k7WrEq1DaUTY0jiTzzacnfnMnwdZgzvQzlWpClgjW3QGYOYeyaDZ0IdjpvKQ20Tdz3eLOZAfHtkS+2RhycOUASj3R4UaYeURc7Obz2p9hWG8PQsvuzYTjvHMhMyC9yD/Mz7b+xPY10HltuApPg/4farAyo1D64Du9J+GcOa6jD7JKi0Xy0nNG+SLhIMsMbvI9VKiEwaRLWRLoQNQHYxsUK9JktXET8Dsu/XNfnK9ExMdRFbv7WLu5JI1OWs7eG9IPXbUjtWD49bJKqI/5i9HgL3gMLcLrm7J3QIecVx0gwRaqGS/Eu7XHxk596s6dKWTTW5zIJRzwDkZFshvs1J+wDpvI0iPOj473M4g34+S4mx9K9hGGX+VPgFJT5wWcqPE6xnCcz4v+iKaKu9KBzWDGnhZq7+J6FfaV+PobjWSiHviJm5Pzd6hCDddPocC/v9T2kqq0xPlClzAtDFb6pZtOZ8Z+Qkh6f2KCLE6MosYDpnFJQ0skhfYtPmzzet2briehsNCNrO/FRKtQ9NmSxD58CDEMt9BA0a8DXI9uafGMdm4r8Qp7htSc2Zg/vqHwfOiNQbNSgFUOTSE0uY1ofEO4EQireWPxdAe+7hK48+MoYGSsZe0yyhTxOadsWz0Y8RVQ+1AeukEGJhS6k2tZfSNaO6Y984jN/ULaEKBcBYxoUlnX7yawG+ichXaI9SUJValTJmkYazdabsI1j0qfdd/fyhgnmZd4XXCymcdVbr6/glJsBuBFv+CY8r9YNF85Mr4wjbsbRABEmu9tE5y41rs/duvvIKhN45bg5VZJWwq2FY9fuQoC0NhZwWtP4gbyiObUzUqV9vyeipdEURzKH8LdUKxhV8xdIg+w8vRPgibrX0AXa2QlmEGujQ58N7zo133TOb+4x90FQ1EupDxGd7C3AU53gxkr7gZb/RFDok1PDJ4Fv37D7I1dUXfRJAXs8ATCi4papnfp7fQFl8wKxlxKZo08DG6MiMb6EC1Rw6WXxRGhi5AVaKHLfX2sj0F92whJ8xYBsF+V5xAd2iIi0X/dTbGVoUFm7m8Oc3iMTfdDlXhkSXwLi/8vNIukYgZ1ljmPy350yVbGpiMP1dnGX+moFul14s24SHjo0AlpGZTMapVYmBgMV98IxqJzCRl5CZJsZMOlRzURrIlV5Ibm226maMC0cb29/vcXwDV7/B0kGpZ1qT5SGie/N1Ae0hVig8dLZKin71lGVDEqiHHa4+CX9vCulWI8GCNF5oVtQYI6iNSJNoWqTZq0iHL4dGBsyOyfvnzuWICQ90/hGNJKw2S/HSwW55slMS3l18WMkkirVTH5N/kL881G6w3bS31hRkxRlXG9ioc2/WFeYC9lLOW8kMpvEk0BU3CNqtbrN3DplNCtm0VPAEipWzbKpOhdRQlwRwOzGSiQ3g6ScJHFcOFi2wAl9gYlpHwzRhjKq4dFEQSbiNk9oq0Cmzd2EyKwYli4p9gywXMOK0dJqOjPHQ5i+Fuxk6hsWz0qKxiQm217pX5RrOxzWNBjDqvgd/sqW4YWalK2XWUzLUuhEs2I11H2sfGRLTZUBzcsMKBpYRLQ6nvdSHgevJrbWhqNet5UiT3//VaIjOOkxIs3qkqGGpEd/g4VjxVEnAuAoF/RPIPEPbDVQLYrnSj71TkfMN2izMqF9ToefKCjLhRWu9yJdl38j+4vHK6vwiqFORYvjMp+9cmbSYMRrnUeuM49I/u8yKwJjQDBtVKjsyMy4w8JYjF8EbmSsJ4E0YxRV5MbnRfKNjSkUPxvvZXgD5ssxMqxicNsH8jBbWyEmZG1N+2hEI0MwyFB19LzyzIojtHWhsQZNscGuH6gIfq7CWRx5Iy9K1dCQ2+eWDbGvwbQsa2OlnVBrWnp9nB2LWWu8KWz55NXMiTWCeDLpazXnoVClRFUD7Q87zriywGTFh9F+Tws2m97LCus27a4qF4h/Pzr0fwJUxH1qQnd1dHi8v8budn+8v0ijzd/JaEmkw1X286S+2XMKFtzulRw93nsACxyJ1GMW1O4pG5VBtSlauGrINeHteheso6NWZf/EEUKtIqSxHH4D3lDeblhTmcfpEj7IKn1rovyFP4SNEq/Sc1G67w7V66c2VegN1fusSZpXcUFDjuJItXtXW4+9aFZff77XXxMFBeS+hE1MRk6r1wXrhqYvMGAGX6KBSY8dnkqTAGHWuid1/hsSDdTlYhwB+JqlHjn5iUYxVTh7XbaJvzxhHgVzk33N5effnf273vqWld+0QmeNFfdkzPxT5EoXhOrbFIBm6P5DaO33oFznfIF63Ah69F1zF1cTqZFBUV6qtsfvo8CEsVg2nemnhI3nVPThlLsOpLTPb6M69HG3fwO7Jmk6Xq0nmZYbFLmubFFGVxMZCq3bUNq5nOqY/fRKG4VAfHibiJRHAhMWuixwy12OByo6OwkgKEAh8U/A+lvZJnl9si+3NhhvckvT3PrcY2sDf1uUROa98Mspcn99smrpme4GJ1hg8Yw8sg9Jt3spNJms/ru7N61kNvRTSdTsD5yU+Rs0VCkDuerp1fa5eBtwSCA8fVNi3pR03fKYqp1MtPsJvw1CLyixwcNXEcS9CrxhcjctEi6qL+i2ceQnIEFdJvBO181n4EXCW9ttj28S0TxAQQ3ZpzXslw1pRKeyod1e+Vn6DUXAHppYGEpojNW2Pu0OWFwPj8uybIb/fYuViFbPc/ALlpFG7bXPT+f6zx4aurdZp+9Ypnz4IEHymIea3+INvK5Xypr06br4v8cwG8Yab9xGlym6VR8PfM2qlxq8h/nFaSB8xXT+7qbNUB99GcRztdKJR1LwyVXRH8sl+mvQ10HWE7ZiBbPrgdzeuGlbTPPVV/RGzIID7mbnk5Xfh0vctLLK6uLlCD7i5bhz1zK6PZY1jBaToAyn+0b+P4sAXe4tDIEeXSG7MvvZgosA+f0L1uKaxDnXojCz2vN+f1ZQoSqdm1pmcrioW3Dz6tbXTwbQMjgriDN4f2QnECh1sG/eRwc+RFKuKScBeLfIolaO8+Nm2v/PWwZldCqyYbfgVfcK/FRET07Y2UJhUwq+BvOgIw/s/TeZmU7FrLe/zT2veFOgpwHi3pPB2H4DysFA8e1Wtre6r4CJR+HnJvtFH/E1PdnHtaWKu8uWfWkjIseqUxjnQ5MXqPoDvnuW0v6nQ+dJQwZDjWaKYv09v8B9PxqQ/T8pv+0wYFNZKtI4Ptyvsb81yegf0mE77TTzG3wW7OwAvOvuY1+XYZ6gLcr6BenwYat43qL3S8yDQtsT1BSxvhhX3KOdZ2xvr0dBBUgP+oCoMxAKo3wojT4o5tFV8dUuX6JuAnr1efatiRxHP5DHqTpN71O92WSVivMUASt/CnvhrT/wTkbTsD0JX2RcEiugtEYQS1ZLBlxieHM2E1UctGhYFHrMIm2/DseruFS4EkIrYyd+cfvpwGTSYr6HdyCZyshEZpQmL4xCJq0neNHrUZXC8WUNnFeKOeeg5ooLY/uv+jMnOlPJqUavAZ4o+iKAutTOM1WHKOFzjiKevv98ZqnUWk3IFKWVneOlBXH674uwp8PURjLglfNb4T/F1WvnDw7guySa038LFGJZV8VoTpuTLyF3aBILKQUwN2AetLeARi9bi2Yc8TZPe8Iu0wMK8JKojfH7IYUZmQqm6tPgjJXXKS/kKZIC88RPmuMY5q4o7RH2sChyqYjNzItYzf96H3odfYFI/YRA3zAmWXbRlOLKZoIymzTHqmq+Rc1ty62luef/y9e7+C5XDfU31isWTi+Q6n7d9X0//rf9Htt8m2ai1fdZbzCkLv+D/q/L1Ldv+N9/v/r4Y+sDzf/b7GOjsApaWF2BolS5JSrujX8Mi0+lhn+4zroEwILSLE58LyleC4aymZoTE29tBdCZ+bKRQkYCbsgHxQRhzKAUif+f16ND01ud+MyaAciwMw2DKRvShK8t6iJEnvBs9zs61whI5LePqmmtM32lUsx8qz+im15APwtYqor66UUNsSx6lE6Fq5ej0KGdyDgges3yGF18cWPMMs4Hdf8pFzpBkLmqqPoUTKsI3uJdYMGIB0/Az9jqNe1D2UaI9HS8vKRv0JoU3hCDOP3hNLb5vioqYJ2QS6XzqL6QHEbDesvQlkhaDPUvT/YbrM1vOp+2LyFWWhg6Di41Iw095xC5/6RB33F+u/p458uLS4DIX/xvCHWIQwoq/tavxpyy7Duw87M90K/KQVtXQc9hl0+DkW9LSFfh5ijf4i0pqS7juCs13VQMdpdHy76QmeK93/kH0LYP7o7VBkLIorxUYH5xtB44e+LKKTKymiVPIr+DaP1qLmoYazU9ninu1+Q7V8bN9DlfyGEz8BT9J3WC21+2z5q2zeJUJVYr8ZQQo5Rv3eaPa/9HVRqpsBuXxphuTq3Y54m4ENBO9Y+2Il1JF9bw+GrzYitzz3fxHgNDwf/60yywPNra/bilEZts+q5dB1Oh0PRCXIDYo3J2tiXqhPXoU0GnWrCBSZUMHm9Zf/yO6/dwI/BjtwTBVGUAEO/K18x71LpxKb1dt09sZNWsIBWu3wOER++waX3lyaIVbdJvmIXZmsaophbOuXrg4m/Q76/swapQyZFm+66/hqoyrXbRtoCBWlmRlx8i74Ylep50EjZ7ShH1yiaQarkMD817wjozy1e5FqFRdpwdRUKYvEjKs+RRpEe5201VjUvsKKfniRzRdY6c+nBLAbdBXPfeZ9Lcmo4Up/+r3TfeSAUrgRFYy86IP504x5UaNSakjqjRtRyo7izIZKBOsysbzl3Z393t+ToKj4e72IEpYqH2k0C3ejRGTV84nXrYDA8QWNJ0/FUWCPNLrqs6sS3FmWRFq1dFHFsJOY418ts4Ca0mWaJo8jJUVf4ucwjahaP50x1G3aqg5jwkRNliWNFHKYL6m+DJAY0StoSjqS0imv55yov90rZ1iOA35yGyOJm55ahyelTPBmwWbPJg2u6GhTs4UtkonkDNZqIT1A2E33igzY5JDw6D7lhKMRr755cYvNmzZZBLSIYgHfQUzAMNB8ZhZtfUEyhvhyy1jfuSEhEHeLBZCzalChiC8P9uIuXoJhwnk0UpYAZ1AycpC6hfF5BxWvfDgUIKGaKrQPV/h9m9ZVTWhRlJIFKnIMzCIgKyEnGulNglCBhKiBjt5wlppG3bVRSzEHaQhqC4ORWJ49IHm8zxKiRUj3tdXC80tuo8tBFV4+bNsBd7/N4cnQn7TaDVistPd6tk03yNQFvGRxxNFPlJnqJhaA4gguSn6CMjJiIKYIaQ9CeWkXD02dtHHA3vNUG4samXmPr/d463i3WHcewD4/EiutBcUIZpyRdMEGEmRvcwgc+YYoM42yAVo2cmthLrFJSgC+CLFNjayyB4KjQpZcdYJZ9aPu2sTr8aNSp4Qarn0IRNJGfFxh+zyEC3wF+hEQwvvi2Htqo3saxfdmxuOktB13w2LdFDmjDR4cMjrkMn3Y7YjIaZeLWsG69dExTB1pj3KRdTsQPKJBsnpMLQym8Sxh0jpAwn7Rdai+qdhS1JFaPx4orPCCpQY3FM5Yjy06yd+Y32dB6uNyYLIoujVvsTOp6U/fPsQMMfR4DnOvczdUHil6yW7wDHsV2zLrJbjHfGzMUvpBMlmWs5vJg5f7xYO/kyWvrybq02u2X7G4Dt82qSd7U++Zx4mA7vA5PjwjmSFl4ghMtrXQoSjJlHpp16HcYOVzS8fjWYTUWQnKmfGNGpx3MunjNeRQUeZ143rI6vQNE5OFCYWKMl2DWnThpQbVn45wzMe+HGR3/8r/Ezzxw8OSzx1RkhSFGyvBOAZYM917XKH57SwhwW8EyykQZ0yXCDZVHE0dplNsaAdIAvLoUW3BRScOwyV1cNr4JMKxd9knLpQHi5hG2zGmzveXg45jOZiyG1cR5Kmgkg7dkvtMn+TVw4fX7NIycJLCxym4ePhpj0ybpMaeuuxt3CmyOXWT5XTYzir77HYKULHCtOEyNzas02Qj4sY8v5aEvNT6G4ViGu5c53tBVxWC1Ey2Rv/WM1+ltb5hwNGxyexe378MhNm6jMPLGLVJkzOD4e+cTmCYKTEsSvte9eAAngWJUsgQdNb7Wsw5x2oKSt7C8A79DhGo+CjUp0nl1jMkxDzflY43rYt22wNkqXHQtONfkQzIAjCvqKNrU88TfeRgEmt7cHJ/U5/oh03Z/yDTWMsAjDEptsE+8sXzkD3x6wocuXOUvy1ddr2h0EXW7JmWt3loU4NXzqOi8kiwAXPC6KHAeTVh7lFTN8HS1IHo3wW4MqXbmcKqi+1mtAMRnTMsKxJDF2yPCGo65leaodFPQwXEdjF3qSiV7LHynUeB5G8nR8oX7KAS95N5/xzsCaWnn1CEnI7ZbuefxkjMenSaV5wSoyJx3bad2VDB37XSv2XzugWWyK+3JQNk3iz7Svlczfnbh+bOACt0OXCrnbAMR8uV5yDmlqSxvlc7ohuiO/VMwqKeJNTW3NskIaZyBebo7cdgt4jXUi2xuUohI9UU7kr07Dzt3reX1P1o4qqH/pV9Gzvb6k5cx8Fr+suRCoXBV90x+uyZlqHIrPCDfyFP4RUoU2T96nZLp2rMx2p6ejUQsfmXyP1+o+uxOnu0u5SDc6xez1NL44vLA0lru4/X8HCGYgSbnNRqdr8h12l4pom4iKHB8MxTe2yccLGshVu4ltOe1pYypfz3WuuGPdTZsOKQDluggrOzqrbwjW842u5JmjnbYELXkHHHY7ZgJGF+iwr7wzACEv8NrpRbSpTJEAppRBIdTFzHrgyCAuUZKaZmdxcfh8oiF8WVxVBrAYK2JADj62CHSM37tjrIbqicoczOMYqsuNBUU8TmzWv3h4HBAtJNPZo/HW4b1jdDZ30yDaI2H1ia32nQ5TXBH9Axdre77eItYdb1x6oLsT7GIPhty0RdvLBeNlL6uLmQnon2Xir0o5aG0Kj3xyDyP6hsRvh7dTQQ1JstRE6F2C85IwxUhkWwtFPSZq3jyxjXNBsThMhKob4MnItEvFiXlLFe3Joo5vt/iHH2yQbyivsvdGWC6//dOYOWD6PIXURA+X7loEKWwX583mLwNlRTy4p/9wkG2+1cAXs3Pgrn5Ill+BGpx+Jf4RS8N9ZyVM+DbGbNb5FIV3H+oIdKf14MqZEB9bZl/I5HthG8eysPancLN5BCwyhaTkro/Xnyxfble7EdO8c+D/Y16Zks2hf6TpH+esjvX0MefmFcsqpJ9LI0vyCAzR87WOwntP9lulysPFNnsLJFsu0lqLmUo51+3rSidsLa/dKFv7nAdK85gOsJOaApcioUzLYOG8baAIN52tr2JYZs8QE2ImS1nHVc+Qj1GpntoHWTjsu089iugvdqNnhvOEJdnfQPrCw3HfieBXqhIBK9ty+cW/4sQC2gdJnIdRbFTMCzGFu3+IAWTtxVtRMIYY0l5U8m1MQDJDyPvie0lqcLhDzIABBMRxXZT0qalCEfXJNRuHFLMIwj8fpwf2/d6lFfuxEdRZCE1tPVOSLmG/AAxoeSfPZ53CTeq/OefAPLPBlsB07tyWAr5R5SuQPIpdeKmAcEMXW8qQWJlOCSOtf5uf8FlJ5E8J29o4czNX45ADiEgEZMpU9RFRo1l6RfQMd/dFMUMXIFLgYhqSkyXDkHn8kwhIEHWkXrkw7WOcx2ZsVPiGD1evGcPdErnNO/ePvoQxm8SaspgR2tPy3TcHYP0pcbh86+FbndGaUd9Gu4gWjfUJQPlGUGNcQA99P4KkAfKF6WDw28ts8Xry9Bww/4I9fPvpRPAKSuaxvrlPgkQ/IZfPbzb8TB4vLmuMHmz5v/kEy3CYNoW2xW+KOz8XhveJIjh5jsoZd0z1ifOQpFFQ5z5Zrd61LSN0cZI78x8HB0Uy9C8NmnUgQQRzZ2CQP5e1kw2VCRDnGjfpQWXoQ5x/AU/gFq3gkMvnd/bHII4DTg+UV64ssulEN61466ISKAKcFrvW3R7+dPO9CWBmQL3ZQetVV/VqsOA13FPIoQjtUsaVTYXsQrh8CE2YdMQWJaRiVW5JAgu7qF+jNC4p20I9sLfxlo/QPjQkejPTjvknGJFPcKcVryRD3FZQQHdAWs70a3d5I261A6um0sW7zEdyajC+EZe/wBttYCwoSh7GC7QPjz0z9QGuAEWMTJi75e0lYCHk4VYLN4db04+Q21AUHQg0Y1OyTnRusUnnUkeloRAnnYUzd4utCoHRiClhbA1xTlKzoffl2j48MUXpYmfiYz+ccnQ3CSicbd6rGVG2yQ/WXOB0hT2e4wKQpXV9qriiNVm2oa02PKxkk5mi3a1t61NhxAux0P+dLdevxJ5q4YMD2SnFLmbgZ04PI9QsosmMqNM40EuibLFw/hHCUdndiWQFbeTk3qHjzI/njMzaCXxiQ6yRuMrHDKJ57pHH4g5NUqQzu8pCWNDXnA7HEeuL4RHtfypKwCjh5Upxyhdl9TufUS6MDbDnm7SM8EwGfpsy9AQT3ffEEJopa/4e/Q0N5ufEkNN8VMr1gNfe7lNzjmv7oZ5MJ4ayRvMdy4coaJ3NI54JqsS6KK483PE5vXFeoiK6z49G60+C6IUWpG/w3Zf7NOSPSPsKQyM4iMFM/spT2TFXgewlvEyil2eTQme9QHNm/JiXOBsRSG5rjPpLK6vFKQuH2ffRi88lAiBx32xh3EhYeFmOSFKl1zlLcN5vey0HfVky7r523cI59I6hC6qfO809zxlpbJFs2hgDU+q2WP+LrFpIzd8KUmRTioAW02gxeLQcmENubtH3PawASuc8fI19P23T8H/ST2pVJspbujgZbMaAdfy0Uo31CAy5ZMSHA1+JZvBjvIJpl8EI2FSWOEbL0SXTjqNp9PYV3//+b9BlGP6Wh8HwCDBOHPgpDMtrVpiQ/3WMVg8ywlu5EyOPQXdpkoUvww2O7rsyw2w5abIamydspPVT9KeyvnO2qApywIWDdxPUtxpTe3TMe4EoJ528PKbxe1WqxATa4NQ5JDJd5RWs/EF/f+cl2z+rdN+uUZoGK+0iM61K4LfsSwoqjM2OIEsNGrGmPBSE0CT/3MCAQd4dLcGzZB1QJFih2HcLxCH6ZBbV6MZsRBoA5BoauDso1CexYmlXk5eikIuVrL7SPwRoBtfhRQm6QBnlIUf9hqsqHhhxT4JdDkYQdjpDsptbK+lC1N22xKRZvV+puyz5PMyKbgYoe+0x7qyvHG//SSEG5E1B2teftqQ2URv70CRDTPX0kOabFu2BKtfsGYoAXVeDeZJHjzy2kzt35nXpYqJ4UJFEfLrcU5JQA6E20HD8zL4e8jWWAtWSuDFObkiKldpwnonwC3HcPb5T1T1m9FJcdZhFE3LjYV0eF0zghd16AqpwTZnyIXv3XqSq/uE+0S9SJnjP/La7raU/8+UwgaUv6N05zS9o8/9u6Zvtixpg7/edaIchJ50lH5/n0b9UUbxpOg6vuPsTYPj56coUI0EPULdeUD3RpZWNg4qN2J+kX3F8onY3Y9uQeXOtDc2du+wcMUXHeVuXsBzEuu4sAYjDGTEvb6IVxk/CySOfXlSF7rnE8/Up7KeCw7tI1Di7MCkOcw20PgwbSYJc3w0r3y6PzMUTZFM0tec4GFpkM/ug24lPCAk+d8sTHdNd1mjkKZxV0NIBTe5UF9F6O9qXPecMaaBqh3HPbVIjo+aGQhm3vj0BeSUsOrI8a9SWvlgoOhGH6wAKpPEsGSPBVbERyrbTs6mxblh1S+atU7QTUup42WdNZMPpwB0B1+/2ehq0nc8iMIGmXznReTl7K1fUOiIdkQ57S+QrB9eXvMj2Me2cD5xfWUNvI8Vmrg9YaqiGv0y0V3tGlsrfvDRAW3W3Nu/By59K1mEET0ANJnMailU7Q9lWPcetLoEZvC9+gWiDxIUyHsp9AqLzhNFHy8YZH3dno5zqUwfs5qFxMcM1z+bbR2EXrsMZy3IkkT3Gpz5/A04oHvuKoejrXciIqDszhJWKgY2CQnYg3kmhvuqsw3SSW2DqYVtfCKsglAP0U9hyFe7Ir/qMaa1v1O/Pfh1wOFTmkDAk5GWry3HjcuNb7WUFzNI2NaxiLjbAzTOc32QextiKOFf9ey8nppz1e8BHf5A3/7X7a9CxILN0Qgh4e8ndZD3B7ctOXYw48OUqT75RZSlt5Rax0kLALTG3fsL0za6TVNmxJ2zjCN+99v0N4RYHyEb39a3ZfwsccAbQ/8yW6j+NKkdMTBwnl9FeSfRMqZR6re1307Z7105gGIj+r2Zxx2nlxJR7J8yErMk/noed1av4xkPQXGLge/DjjFM+pHLWaSnbc6DqPVaLY+qoMM1CF3Dnd0oMv0EIkR/BNac4T1mc1IGs9t0nGG8pWctW8oLiU6XHsq5asjFsc0pHKsazHrSQnwa9VbZS9VydqrlQTMWRjeLoT4FTDDvYlbx7vtpyh04H5+dJNWro6h2gU1ti2JS57NNYj5dL7ylgn439QvsAXFmfktzFu6WFlVGtQtp4E8GWxFjgqcqtal4mXIR7Q1J6kbn1ktXbweQ2OEqfw3zopgXleehF6E2IpmmoNqDeQw9/5d8xeKc86YoVzYXE6PdCpEn+Q4Zr3lhRJTrE+Pt4syrSJWk1Wt8MH89Xz8yH3DhQHkFa6WOx/aYWOCLJniCD9477XvCJGbDLv/ZldLR0zF6l7dPj/m83BTHK2451O11ePuvwfanOA2AJ7alkV/hjn09LeqgLE/zMbd+izKjHQ2swj+qCOR+i9mF3VMrm0/eB7ZkW0ZibWT28A23dseZbUdMFx/gO24hXffzkZwUKpiFH2iRNlrP0yLtgRCM4qbsVMEN6HBwsry71q+EyudbmYMUX2AxYbeg0O6lKCCIkMKlEkM3RuyoRb/cmgbS47QvKV00an0UXQKVNrd2gxd4G6mNHKs+FUinRxhb0yLKZTsn/EI/QniYMOYSzDtgVKTfuUuAxF2SBddiqhKUi0rKZTTZKCgroMYLs489aLHZtz1oPZPrcVlk9ghbekdG4P00i0YABfVwpWBWVkouCt9t+/vouP0xhu84L3nWbBvh5mze51jE5NdPx/J64Y/9P61NNNTE11G8IBh1GkVfosK/NKT/edQl7uSY+Ibe44SVmZp0E1Cu6y0vse/jfES4pmZ/LBQKwDOJbr6msBWPKnT7uX2CuH4krqSccmWe21F1qX6uISgfqorOm8+Vj2csSrlqP718M0+A0iWXEfHuJis5l8Z3whllYQyPc1G9R6BUdjfcHaPOuZjZLNBNOh9kiRMK0BlgKI3mrQQXOeB1Bsbi9NXo3q/QvQRI95fzU3aZLNmK/B4t0EkjaYGpTcyqfxUXPSe3zTV+NPSb9CVlViHk3q1J5cywWojlHGVveMe2IhUCz0O/yROtQjmE/fHz8hEW9HDpungrIzPzKcXljZAlpBzkIyUKLt2TPts5xNfr8eg9lNh50/sy1LNnl3bS1fZlwOfh2eZwKLcyYwwwQkFP7BHRKFAba/ZYoj9YrHk20O/ZoLJEq8pG4bLU7Jo6SSEYPl9iHFKc2Bhg6T5vsRrRIWsGKnNGw5Fl4GxtrfJtn0KXoWq9WkTabeHZ4NmIKHqbs0lrHYNpkp7e2ZVlnlWCoFBa0S+8Gd3SkIxChgxDEwUjhhdsjcKOKEX+dnBryzMlNroyNuFJbpbw5ZI62X5tZTrvIxv4YGaUZXxZl8FrsnHF0e/DPV36pvxs7Fkoi8OwPC7LT/SLNgmwJTG0RVs6NHRNjc1kcI419Bdgrc9AIq+ZiKtpM48zqyBGcXLKQKKnPlbxZVix0VGZk51ov5ABaTiMEps2tVrt9tOhVjKrYc4flcx9PuUOL167pxYTxhHLNNjWBXZnqJlFOPJrF3IACXEzDQhdyrGw5Mv3s4tMJVSTbg8V+dezjGsGXAuzTNVM0qFhB8fzuFuIEReTjEIFm3mcSVibEO5nay8piSxDPMrtNT5MzuV9scyiJyLMLgLLNk7dbNLRSqf2Gx20iTYvPoVsZ9OLEDOAaQW/os6z2hMEnb8HGcNqWKKRElZYjHLAOfuDDcH0ILMQ+o2Vzbz0T1OvuIqK0/aZSR7pV8Ci1EaGPUEI+hQwg4Qc/Gl0N5lfEluk5ERTDm+MqyLk7PCuzu/e4vap6hnTqgUFGRdBEmaVSiaYMw/8BJwrWXPefhR86FSWiJQxlV6ydALbxIBS23Mfo7fn/tgqO8ebpb9ZbyNgEoou7K8V38th9tfP0lYUdX89m8cr+l19O9e96G58LXxaZA/SeuWsUgKzzsGZwXzqdtxeeerTk9Jm0cgkn9DWLLs4gkDolGWSdmgW52cbZMlf6kwQ/CiVa5U8zuseR6mBtSEzUoW1VRotJnXmjgs3CGl0I66jThys5NVfZLyET8AyNuQPoJ/3ge6j8lnbrpUns7zBJIVT4Txl+6hzfy95VXaig0nPpDLlpq1WcWxUh9l+32Yc0AFftJqr/uiri1Hqu98SX0cnlr+3ZxQhLLI025dMa0QEWXUg9/M6bQZsJrM4Kimt2NQ73/9WuRVbyqM28SrVlrke221rPTPLx0ZH02yjIFK36241aKd5foJwZiw7Cg9lRtGMLWPdLAsjkfVhxK4FYMAb5DaZ5MHR4TuEFkUVeXr0u81sPS/TJbraOikM03FljYDYYHLMor695UflUGws3HkdMgZd9Z8T1irPaqEmk77+OSy9Ksv4+7N2m5MaWiTyYV8JXOvDJhzuE86dxRNbktwIis1xE/AX2uewuMlGuZhkTGktlfgNl/qQxDrlEwPnMS8o36mu7Oqd6DxxOQ1VZ4xc6rMkiT+tKZ7rRB96B/PZveTqj58unpOdpKgWcpAecpuvC7FahbOoBFpeTClVwd5q8e9T19M8pEoGmm6WGgba3lEuapbmusDjEeRIqCZmlZWirWliaZGiNSqru0kVQtNm3pwzTRTcT/zxxljAgVTpPe4Er7/lVj3X633qyc31ZpP2q/U+GbRSSNvOGzPMvmiQqU8S2P6xgmChR0mayN7W+3y6UK2v18e5e+SHSx5l3HuyQv0Tv6EQRKL/L3p4MZMLOpQ3i0gVjA0/6YvySr2rF2JEfklSCq/asZQww5Ewk3cgfzZf6bPtvnAlbm7bh5YVhB8/iV6PjvMVO3F/fM2dEV0rULuk7pNsXB31O4hDp7j7uqVLje7v+DQNtP1s/ffuzSXeDNUnvNTp1Df0EGzp5JLi2tKLTKhopZC1ijUuMjfdu0HPN/NB+/yWlh1eb2zq65Mvbbn+1eUqnFPvQBbfTW+XsA+d9Jlrb909CT8M1D1zOV1JtVaTI72/HDKJ94+HS5+ufztcf3Pth2FIGupsWIrWdTO4lf73k7BTTxeT3A89HfQ8mBHloVdP9FIP0Mfn7CQcs+k8gP7jlYovjYJ0W7ub16i+RnQTXZkkATsQcpsKcp06ysSZTSZFBHcU7vXD7PDztsTz0s2yEmzf8qAr793SwcxhqQQTzWjpM6lb0VUnlVuYMQ3TyK1N1i8FP84p0ySJ7WFQoU/oD2WbGxEPhZeWoQqQ0zuJdo0X18NCV3WdlpDGw0cXq3hnigbe7E+TQA2ciDo+hYEkOoZpzJedDSrLS7KKKA5Ga6j0QKZyHFJP4pxu6vjJ+ducp4EzRbRIVT+zQ2QR1Tbl42s3LodlOYlj6SA0Z+RXr781hPYuOr6+FYWHwGzXPK6CcY48t4Zwdl3W4TPuVHU/JEJEcUmnsD75KCI44m/4D2qjRXjtxrmlxx0vYtpnSnPTeh3Sf/Hn8L55lDtZbZloMlhncg2P8S06dGRScdi05moYsQWSFg036sS7W8y2D1JUWsG9jOTR+2SFJFvb+IE55sHZvAfdB0bdzfSz+CY+Alo8TuNWHISTzEP2V2B8Dq2wiWkbqB+99/PjSuwUBo3nEW7ErakXrxE3O/LXSpUyu2Hx0ygGyxC0lT2eycoa006hlP3XYC5hOP/KuCY59cE2U43n1cQihiTWfgp8Vd1nXbSgysRxe5rfhxRDNd6sRTHXDzJbObGW7axjuvQ/maSBQy8c+0T/po7+0BgDPTg3jbVVf+ACcHEqU1oSM/ogUU0mitTnnZeRVuSc82HSsPw+LzWNhU87L2LD41/nBfEg+rxkYTyvlHiJz8sl/vW8Yly++Lm7IP9HVPyoenlYmnke1ZIhcNpnfNltJScBmOafVAwPqz0JNlr2h1n7KVO5ST1xgaNm1G4IVJUN6/8Bant302OIY48BxcSQ0ZjHyH67LvOwilHb9eMi2/iYzMR/O7hZuis1kd/KaabpdiZrN1N1M5MGDWWbv2KQoqU3IUGwKX4/hJuaOupuQ1RBCPYxGIkPJWLqoErK/w89nNMqlM98fQxkFv59utR5/uincHgExR5K97HoVo8Qil9aziWLQh0uiwCed7MXHF+Tm+cxmja0Ov/GdHvTQ8f/FhSYd7o0bhwPreYT4NHATkfpnJwrMyGgCGkusEDqezsBygyN/sqzGJmp86dbejnavqZnpenSSrBGCAcgdhAqUSBmw0mfCVllkVOXUduwPIytN5hMUa5AHacyWVDGr9ado5DZQg7j43Zc9cDsPOy8Zih5fYymyVyhM4lhOjRnNQiQwuRCJ9Dj8EhqK3Fah8kJFukSokXvESQOXNcZNpPYa9ThzmkwjnSdOCeu/fqWbENe2oeZ/sgacs6k+bCZMc7JQmsrzZVhJ+iyilcVu253DJNfHJPbZEQJ2IBPh9ZlK/1eL9kidC926gQrWfPrqCALrghrV453+buZorzH5/zENun+zaNQgeGKsL379KIS9tthvr/TGfldEg10bNmcaUVzkGZP6PEyCxPcQ062CRuwiDWGLYS4M3axYl84NGgnZWwYDtRU/rwOKs6BireSoBVLEir2pk4OIT8UngsVLeJRDeLCa5yc4LZrtYwsCXEx5xx20oYaID+RpTUr6WaBkNO1xOBui4NFlKUAEDdA8hxAaLVXwOk6XyUOkgQQlHtobvNluz/etvsDvXBz2CMt8A8wUMEFMGncH4Xk38iND4iFHm8EWYvAfqN6xkoxCDBshCXxlt4r5QUsxQoF/KwYQ2cfPuenFcY8CSSWfdB5pd5aqZen2QhOjnCbgxBaM6AyQBELB7qfdPfBft9hVMM6J2woJth6/3s8flxOGJGEJgyxVgznuV4kj+nTSo5qEmuLMIVducl1liOmlrJmik1SrwZGFiW9nlorlkXU8le895lT9bA/U96rD//bpO3l/nxxXXbkBkbHt3oreQF/bOZzWdLlO4V17BTTAvxNO2NUXs+qHP7j0Tz5Dei+vxC07aenTds62N9h7icY/rNsOBU8WWhWlt/41yqO+8sdZ6r2ZLnJZRk75zS2r8l5puUmmfrbl1q1H5XpPv5snxJd9Vj3sK/K/e9Ghaax49NFnE4Q/BmaxTbkNfEUGSBEEn+LX5MpXk7SeKn6wJW9p+KPGdqsqQs2VnyHnP7v6c4capfewazxHyMVUyCyUj9lqSCzVrespjDQlp10ekLmdownBl3tDqZYKvHvKI+Gqn2Grsc9E3pzw67EGUOb78O7HVcqHCMwu6VV4qLkPblyKh/XO3pU8mCNiFeaCUZW45UP0o87TwsgSiW66GXjD5Z2pZDa3Qi1x9lApcUGLpjciiCsKQIovyj/EJ7lPT8sklAiMlEJLwhFE1LVX6mg3/QkYEQfcLvI1fNX4UsIFDkLylxnATzCdEBOoRZd5QZE1dTgJ2d6fvoQA6nfgflYKpI3FwT0BAIZ5OBC5p5/RwkmrMZZBwfCrx8/wQ6c/xDRIWxeis4ZG0wxU1HXsmcj+GbMeE2XDjKjm0wgjoQI7dcAtCaWQWrjmv4W7NcK/ND1dmWpgQqUIjy3ZoYIeT7zHR7xQUF56sHyG99DEjRSXevqUIzBckLUkMyg5CYpuw7waE0d9pkmHKtPOtw6WazvHo40Yy9d+SzeBzwf++issAM2FIHmQdGKoymsg+Ezvj3dHRRuUfyznv6rXx0ABGI34oyPY8UNK+MptM4Dahu4e5R+ocSysPX4IUjrHRlrp2PSSbLit8faCAhXQ5EgZNrvv4DyvYczIrrSHDViV+vFb4y8TemPpSC7CDKfLkV1S0WOw81t39rYvqTiJGqSszLGkgtll66XZ84Xk+SW127ypSCRkIO8LelpuKAy55DREIdXiYrVLM/e+SKXCuJSa108qVSgxdT8jfK9jdA4QcvEKYIhUCGdKRZ3z5K/tDKK1AAUNXxNXnSipFIW8XaEv4IYohlaiWYEZenOgorB0NK39zLrUMi2oXK4G/9MHlyzC56tCVjurIlrxlIqPtY1kjmJn9PYLdnsaTOagg5NzZmfCqZ26N6I+zPsQ/iU/B980tNNSL5K6V6dzjALtSvCQ7wTwyC6VpE+0c+qko24EAm+9CTqbaQAVyk2Nu3tqeWxwvsnbH7+pS9iNdPTkzK++Z/zBe/5Nojgi35z2z7XzFJs/sTdwIDcKJcq+WTyvxy805T8TLHlvmWkuxZgDQ0TSoVf/OW93X+zsYJdOHyZQBNXRBXw8+SsbazgCvCnMMmdlYIqyHvePeCRxoufIq3wPo7/auBU2jyOYPguUv2IyTN2nJOu8jF2DcabziqnY6PjC3R/2AGUD9I12CiyQEp76XkV2JES2ziTLeQuFLzQfUaF9yUTOMjz6HYqfLFyfD99ooJ3vpca5FQ9rXz7q5zOqc9Od7YMzRew+oqKIJ21MPtzoReoouFhHV1dYMYEktBMWX7Rm+318oBznC/jTewiZjUVt4HrKvCCpSeSqSFC5k8908PzhC9YE77YwMHOIEYNFshEMBBwBKwkOk/8wm+GgtAD2a7hlYdz/tuPbJUeL7ebfkUQgE5PseGrp4CHdMdYKyJ4qgj0XqN0r34JgM3e4kapy8FMJskftBavdXr6leFoPB4//BVn207nn1FB3Kl2qMm5No+Nw9etfPwfYCJe1FUMdxvmelq7OZp5d1n0/YvPaONldwwi/9jyNV0+6Mlp7tnwRje8MgCAXqZb361dTD68/ApcIBcwVHMv7gv/XGuXPXrFi/xMlQ+XA8xASwqsr9xi8eCEpW1Lg7L0WEX7ESTcQjJGX7sSkkptd+NRJ2zQeE4EIQoPw9yvLnj/Nf4cTCZ4Xw5JUPOX2PH2n2La49/wR6lP4wqB+LFGZrtqflfPnxYMof89Xvhu/Fb2kdY6m64L/rk0yc5NnZzR23zV3tQQF/4ZPQr2VWDSEryjxi4iKE2U6lWnUqgyYLcraO+ui9Z2gwG2MQ0WS4ZRu1e6Hg5uig//SltO9x6MgKjdnLDrn3gzY3WPO+4F/CEHm/MS0GE1N+ywHNhn8/mhjCOaLrbvI/w3dJg3h+TWjj0loIUFBFDZT4bWmD2igmAeSPt+wBDa95EiUHFsDZmtnb3n16m/h4SKJWogWg98Lgew6AnEF8VOjPr0jHf3bSAyJ+YoVQl8tM4j3F0DjE+JRXeytOk17fSg0y2dE3WqzrGyatDR+ql2ntr7isv8mrnjy+l+t4Gv6ZSnt9Pvr/1ddaoPfygptRRenC9aM2+S/iDbcKNAVs9+NpaIenvEGszXOvFyAaqJzyB3gLamKlOPNvxRKpkrbtn7EaHpw9jxHsOmtZcLWM/Xc9R5W7CguknY6ERMBk0MldeS96Xvhbf6qvbD+zCvNe9wD086vCIllwZLqrL8OLBzn0HQOWyebkQbwceLcTNgU3aI6kNPj+DMnMgjIjtdBXjQGpqFkJ8Z7lNGdh9JfjFapioTKI1iQPxD3DTGpPDIBygpPsNv7oi2TMNyPICPw9zynukHOBYa4IYB6JjmW0CmsZUXhPlyZjyEHttqw9kTPQ2r84J4V5bJ/JK4pZofTflWGCNYwDk29iis8Y8F7VBue9U+hCaBac+fjYlP7/BCsk/8ZrPTGROCdEAfVBdPjDf2BXb+Lrdx4WtQdZ5WrUtCPaVpA1C+sKkvlYcVr/ye3NOpIfPY1Z9baMJSgF8b1RN22VAHx+aJs80z7nxd7TN4uPYrPiJ1Ng33euHM9z+2vH9nku03JktK43WBbghRueCbDqKDIMzEu9K9VxV/JKx/HNA+GbTFafFYSfx7mFbqCgVTePzBH/tbTew3VCQSawDLLdM/tdsK4fmh0wZax1S+JxdhWFcPlMoDabHer6dKDbVr/3sT+sMtYMMkbZbg6VzpfNu0gsfYnBbkXs/RXHm7RAXRhu7CECqvaotuJ8ZdsWmy0bgYgqStOV6feGuju8wfjzqGGPCRU3UVhUsv9lyJSeNln/j60+OvD/AjnSS1dDJS/A4bY5b/MJ+PkTi8XTGWCKdtNsyJAU964NAz9cg+etiWl1FqAhcvV85eE+lXBA/fWLChOmNDXSEvGp5defCKP1HQuoFA7wMkCqySpEeQzsfq48KDvfB5y6u50WPcxAd9Wwur5REzrdM1a9tPdXaGNXdXT3GtXu3rz6p8vtzD9bHJfrU3OJgPqTyb4S/NK7kXPVhxlVh+/XPexfNHOK8NqtvM1v2j7LcVVJ2q51xVZ0WH/xyifDIb7G2Wf2jOaIvlEBS6W9EdVyFRnsy0aP3Arl5ZgmrFfhbA/UyVcHh+Jqch3p/ZLAzoDaG5D9Ax7edhE/cEFBXZZZyqgzq0AYru4tCOzpr8cdem4BHcXHvz6DV4/rOxW3xbSb5svhgXYSWVel1xxYET7OtssK4JEHAQ/LE3Pm9DOk9383YdiT/NWrtxhKMTkJtQqEfTv0P3BTB2Uq1CP8HN8Bu08r6363plMpD1oFX4mOo+kdbef3lfVpTeVdOKbc5+oZHOhue6UFBbwOsV2TIDJp8ZUpWp/EQw+lWWo4rNi5/fZdBV6Pra5vmkc7VB3t3sQifzXGx0ODjaUu9/GuO+BuQ55Kdczl13sLvBBg73ldsuMvqyF57zIyfXJdkFyZrUGzxGzF5amJfTk8UXDh1pCnS3cK0tzIRU6z8PdH766/wvSLBfdJe/M4L5DXaQzy2pD3PKhGymtNSqWF7juRXHNG98B4sSUGMIB2ykR1FdccHF/onmHwKwQWPAwLx2zoDgLeR8+iZ49v4GzvguAHlePdjLNrjXqpmucVBIveYpyA2rDTK7swOxpt/eD1axuLYSa1lrsVl054rmJBA6d1icelA0qCkeMLc5vur8R+fJ6t8JLy9y24PBQmf28fSq+QcsS3XO67TEEh6VczOw7PPeIZnn7LNUgNynizbtzCrvr1aubNkchX2uxv6T59jt4efnZoaVOz+yqWkPifyMGfy8nRVyObfzUqNG6kaNnrzb2/NShX5ud6lyEKX1NnKFvfc22OfTzqzWcs6ab14QdGDd6va/KZCkHimivZnEI/zdHNC9z6SysVvn2kIcpH0udo+fCJKmpcClzsIGujQQaEmk73J/cG+/0H1tx0QqWc9GuXiwEuUXTGlwqeVn/XuJ8kf/WVfMelY17eqrBTvoFWuZVpqaoN4AWc2uZrZuXjPswgtwFWn5mQU0u7B6gqnWTVrCODUCLDFsKrtL24294a5YpVyqZYaE2vvmPmZ7Kify+jA2ySdmoNqUlOY5p/+MLPjlyuAgix+hcguqoNSHS1PN6kq683UdsAiqATd5/DBdPOmQ5S0e91LYxU1r0oF3tDGlKnuHst+iwhOXn5sRNrVdxLLobpE5LTtdxyOXL8V40qyyGmfDBLNgfU+md5uLF9G1cbVGoS6G94d+LgCH8w0dXqZoaJh/0NTuVt1AXwEQkq9tihuNVAUJeKasaURT+4YJAgk6nbwGH5x2PEBwqsjGxwySkB2YkB/nOJLOk997PR0+9pbtXetglegKUiFO3AJZt8sloykN0WXKh8BGdpUVypWLiXmsYGsqC5yuosEOlLXNoJ61sTu6oIMVlJbJJvgyF91NqfZfk1DSOdpyRC2w18Bgb40MMFfM0Y5lNA+0g2nLolrPHv2YNpXSiV4IfEwOnDSgTRvXSqz5BaraOAz8dgNnji0FKweAamKZAgxVYHtkfc6ZtWwoMIjisoL0sODUPaCJjHlPHzokEcDnH0dUclFRoYpY7/mpGWn6SlB0JE8MmD3we0Cx+s5yJ2QsMY/nEEiZq1hCFbALG3yVA6ZXIjItYeUCHyaQlWLscdNm99frshHwZ/poq9LvD/JnOxYNgVEOPt7y497YaHDs8EZ929Fh/xGqvjy8zYQxXqXn8BqEGSHMoxSZMN/grT5tglMGgbibwWLA2vC9Nk7Ea9Lsbj5UvavG4eh6VxqdnsUUAu8xQqMEXZDbEyWhwB/oSPCb1ZaiuKu3NJV6XpaOX1k0jteuSsTYCKLNF+kLMpSpedByxnnGvUC6e7RelnmZHpZQ+wkql4VlOQw32psx3sta6V+bIW1Q31wPMt2w6r44oTzLS9ljFKVZp2d9Pui+jiDNZPhEWsKTfJkeZbK4HZ+rCA6o/X/HfqScC4liWJVl+rUYMK9LQntr+6lI12bp+8INhT9AQeD+5yommwJVrnKOl/9ehRGf7Lb/FH0M5aTyukxVppD8dbp9mRqSGR/CTBpahlQRWZ9StPseKhfD9LIYqzimZStQvJQ2W8427qW/9hwB7+9UH6tvV13vv3Tj4vn02U/U8HBD/W0Nc1DY5nChN6zzYFBPwhL7N/KBIh/Y/7+I36wZzktEk+BDyPrpsqYj8tnO7iocE01uoaFUL+Hr7pstdoWX7hZ8SDMOAfxZ1vQHYc1OrDsb6ygsvYQWwMxwnB3mdtygIDtTpHeGyYKECctNxA00Fm08O3q5geP9XaefhoGK554ssucD9P1Y3S+7/vbEQmnEI752Pfmva/7hrpA3TRvQmQYfa+n29O7eaBXzHOo3tiX8UmHeFrHj9Igjz6KJSPgk8jb2q5xW7JdGzWKFDE129Gs7LZUxrE8bSzSc1SBfSdlpGB5QwidJUZkzF/V497eO5lRonsxteTDZUSC76g46IXEbBJ4pYPtcHhyBwMxoovwz8S7uTPqTvfLQYSQkio8JsXOmcIdmQ15Q6SCNj+4VDhCdq4du4lA1rsX0zZw6UP49Sx85uhgsG8mLImLBf8JEj75SgqrfpgcffzfHJGt45FbCVli0BVDNkYygWOD3hkhGzlBKbNh2GZ6QiAX9e0qGwlCjH9k6irzsh/ky73zPKXlT6vGcrydIdY8wUOpbZ9AbLxRj4WaeXHGsOV0oPw47rgqPPMWbBpWg14UyxNErU/wozdSFDAImky4a0c+NHCCUSPQUBSQE9Sluacp57xKGKvsKFpDcr611g3Z6BUHdcv6bdnmJMFjoG6gNi84zSe8DxRfZ8TNP5TIvHdK9dandXimqXko1yqRI/gru4WLTd9Tv3Bzf+AsoGyIv65dBxoJWhjfiG9zgQzV+WKJqno/jmssADUcZzfHN5j3Vm52wq/sej3rAssOK+nSz3G/SDtlMNKtGKzObhaFaJC8RANPo1xBXBS+pTc9JLJ6Jkmey5HfmldwxKHtkpzH3NuShy+9N83D4Lk/N9U9abANql7Fjth0XX9KRUe4p3qWBKVtFYTuPqDznpQ65ZoT7X+AMStvUPHvO2VI+YoebJeeQ96Dfu+Bzc240lqFec/vD5q++sWFTeKNGzjOnfHr0CcOtRTgcXeA86tb+O27LB5sdhri7QcmnxFyX7BbDxkFXbvFqV+3WfbeXm9Tc+nVtuf/OfVhctv9Bn0YcsDH/vVpziun2X2+uL9Ee9BiV/X404Bxy3O7khnttO/hLAdeE5ua4u0mplF6emFDTWvmjP/hblqa2ymPiobo9pDoPhSI/CupZEv5p0JcVUJHv+or3AHR9fADioMYB5NsLFdUkxSIr1EW+ycokSWfQryXaOBsy6M3qAhVTK/szi0bml1/sJfnNhtNPcNU2Fog08+3p4akECvXynfi/3zmKa3HV1O+cKmO1xAkrg83Tdt7X2IUr0M0HMV+L4yfgaOMKgKUAierVmBAZf/0hhvPTfuBGAvFjgWRNiQHRHD7gcZgvJaSVYbSVB+HsA2i0oZ2w1OJ5j1XjbaRpL8CGIaxsPTgbnkkS2nw7+74kMyPnc5ludju+r1ZjtK1SIw4ekDkRvi5syKKEoOFfPA++viRl+SKVTv44ALYoEdMH4OBWbYp6MtGm83KUa5j/hjJZa+Ut9NkyoXgQ1tqJwn096rvFtb8nBXhMwvdfVrwc0szp72OynA2/I2VCAmgiS40+79Xdno5zetKYn8Rlg1xxHwOTJU6ig2V7AQpeYLP5uvXg/rUxR9Eycgqjk4MJAjVacAjj0agGBsuYBgBQedxn2es26jb7mIu0mvkpuG7ydbPihvSwQlyEHwoYEv33iKFHM4e8XkhU+6uigXE1b8c3W5nQeHPeiqs9qaC3ifWatveeWPF5ZVhOJztdCaTH2a7ITCTehsRdNhtmQcqe8/M0babZi6BAEIjigsjNR5YVtAIH0ezv4nVbZnRYmfiBPuro/3QEjJ22/3IGYua9KkCHjf3R3qkK87bLOAEjMLbceJPp9/0VwPaVzrYKXxCpN73MXCLP69P7+YP4QoWc+WbMaMNOor4jo3uzKU7gydnXBbLgV+ZX1LtHkGhKj1gyS+rcevCFGs8tB+qjjoG2GQsBCTnP86isHEX30JtpFs2ZL1A95IyQ5g7unGf7x46lC8cJyv3jXdyQN9JmTk3bwmjQK1OxYaEHJHfUX+NRWAHwueLznShjW0hD3tmasDe3XpvWLPJ5Vzuuw/D++TlhqaafX+3mGLxH9QdGg0r7i4dfY0e7oayHoOgdyEZ5PMaqIAu8Rv5PeTw/xtfXaxtIPZcBNKZ019bW/sz3fBfowwUCqdgljCY/JztUJN83suYIPnXvFEs5l9p6V8x5lvtWCUac6nuPX0MA72jJOCSw+smyJnnzj65tFzLcxQ+nIfvkBCNVl03SkX0TogTjPwVgvfgwyGefTJnzKy2Hx02S8RLuN6QuI5x2/P9vW/E8wVKpuN3JN8kDllT+DfYmebZX4lBsRo0LJ8t8b1theXt/NYrH+/58Ir+r1tbgchfQDkJjudWDvy5im1K+/JymmPIiu7zmfub47wEGqxXYaiWyWoWu9oW42leoHNbEgbWMFpdgY/AFgU8AsGOHsCJbs/rCOEPAALajptWDKAuMnPTtl4mt6YeVpO6t6WVw3fchNZRuxJ2nOoB/x8x+gSFvbpJP2Qco8WiTrUEPpeblWkQ0JWsZf5hEaLRbPET95KDKpMePOGcozYiuoBUj0MwYHynNvidF/kTmleETk/2+xGW6CtCh9ltARSsWKWYMziDEekC2OtUoYcr1A1uUsfP4fWuy8FvtpxXkjskMWxVgo6/bs6MYSWoMzeqwLFyzpU3svHibx4sdWinfZC+J4yZOeoLuHcrGs6P4QM/0eQtnY8JpAvB4GtV/Tv1mTYoo+1GsmHw6YvK9G7oGuduycrKPMHWsnZaR1MzQd0Sz51Rv6amiru6jvxfepEPM/lGXnU8zBtBFAvo+/cAcylPv1gHo8mptkxM7s3V1qeXLa0ogKcWBFRYT4qfrMa8LahghZLalyq+CruPfGtGEFWRV+0GewGFrbTzOSK2meJLX7jL5M2SU0Y1AdAW8+rycl5jkogUcY7tCFlwXMLfZBmZFOr0Q0rvJkuIJvMk4UayBYy7Z+pqvDCJFaF6Eyp8jlZZTNpZzSIXuUALor4ja4e14Cm3RuGEhqno3fNsyKp7nIhYchfMOBzowIXbAjJuEG8pHK+SUhR2zPygbAoqWglajJ64drUZ+ztWCguPQnWktYfuxp77S7bKMJw6ySSkh8wBNGJr35RwNExjTJ74iGAAUns+YZsIe+TFZJ9yz6qcsEM62F6fpcrukqLANIb5fswAapIY/TxTKE9bAh0mJT965GRD7pI2e6RM8xLpNmU/Y6YgpJi2LZj4Y07p0kNZ6S+BTDPJM+e1C45jMKhadmSD/J2QOmHnRb5D2T5OawKgdxaLpI9hyyBSo7BTlweK1olo3mVFN/xVVaraxh/kRf05aB6h0cc8Lkj07DRtd+kWWyMmmhTI06vzFu8Oq87qBxBK+j2ni+47/UrcMfTBJTNC51l2+TlPm0rTCKHOknZyicJiTNC2XOvU3mOBeUrOpZLoWu6lFZjuKyUYbXMxrmbAg5s9I2aci/1PfryqWjkGpiTLCg1BYaQof9uSxZoXZFSFGQaehdWv6FiYCwbE5kX8BK42zLba/Bll2GNEMWy6op7JOPIPFhaCRpkIf38AMq4Mg0XCuTf0BOgvc7qZGSDb68SJNj/p9+50NX9syo8r9YlpOLZzTr/MpLDcba7xje9h0v86guDv8ni5fcDMAkTnubIyzof/dq6abdeg+IBJ/gDCsr+VkzQwgOUqdKtuuTFjtoluFbHxW2WW3xs6e1t8exdqGxeuyVizbIUZVvGwZ1cvOmGL5EedE52IFqBFBHoTvLVEH5n1MJLTkQU58YV56CH2faf9s3Cy5T3DzUeZ5Y2wf6ndweq2bVOogaGBzHor1tqQH3mkmSFZqGIiFYKsM9dqN+zv1zHvqelvJdqNtlqKhDNT92DmErTluHSpaLX2zlc3jMetznZ9bovLRp8sdZY7cn1j1UWvC766ESwQTGO8HuwXEYpEM0p5/V3yXrbL9O//wR1+9W+FfYgjjPTqzwD74wZHhhvlM23Y/C5f381OzA2ljvKubfZ/mfz8S/07b1Wr1yVBrpehO6K7/0QARx8Ar/w/B90r80ydtb+Z8+bGGgFVnqYHqs2V3Zf2MDdBRAZDwds6BYRMfIz00qGGZ0TGDyBGqktZDOeJr8IIKfUYNQw3KjIKJ26BBR82QOr50ItV5WWS6oOumP9b5DWBv/afMrhFAQT1cYHv2rPpCT9SMNnu+Xr1cFPf3KJP1zpk1O69ncgkoUJmZ9TTmIo2Z8u6CHfj64qplTajHFMaQ8JedpfkSa1ekXTQZRFvbpoY+Du0s7rmftaYZX2NKrrYvrYZLzsKo+sWd9/ReR0I2GRNI2+QmogSrDAaaykfOw5/5Y5OjRPZU2sbrJztv6dIK1vjAI1v9Hq9Yb+o6iwyGvIbXvlBdt4z+mODzFEu/pqoYhR6+39cT5fnvz1A1lbBwvN6eDnNSw99TKXVaGD+luv4rmVy8XDPW1rO5TrujaYWO+UD8e5idVlSrhL2WpSkrBTZfJLA+S/vN/gpTEH5aTqouiImnZAp84VGlf0Il1XEpzxkfYDkYnUgmYmi8hgMdNVNp1NOHeX/XqPXMVA+ZsuVWzDBsHPrwKG8zvD0J2zqxKgGasxNEN33VJmHNL1/Mwd7K2gh4kw2wGpEqo5K3XMP9WYrvPjE/D9xQbZJDuviUK0CMll/1SCkVHTztJ3leIe/Wt/r4otG28ro+FoCIufe3mOO8p26dpOBAZ+mNocfWWkT3CcyvlwoDzJdPxBuX4IeDljdcS7aBLr+ea+lcrJR3RboYuNKlRfxU1temJacPR7viyGUDI7das9xg3/NpVauuhxslR18XzJJvku61PsNuxZlULFtSFGAsPbrpjNElGej/N1yKGzQEUrIPHC/yErIU886sAg968GeoOHKab2nYMabS3Ms3hVBjQUKscfkEGE4HOrBTb2OWXMxw+eVPpjezolcwwV6KEDzwRPnTAqFRFdXPBa+BGioj1xVIsjPvoTRhiVf8/NOz55lqTPmNThzDTgr2meqQP365Iej3SmVILillm5i4nzJeZ4TX4w2emKSiV4WUGLwwmsHRnud2Y/Fqer4C3r3Idiy6IbtUWOzB13nqqcLTiqvuNpdAl6R93Kew3csatGTlbD+2EJagglpeGS+PZw+fhrMFd+XNZrNWimoRz1M5UA9IgokoCquK8XJwp/Gyc7zeeea5u9OKZMhJTZwM75uXpj3V2i/ndIc33ZYHBSe0a+ezXK3Wr+BemT0uciKzE26VV1cMK68pCpCeoP+5Yex0K3O6x8jmGWQGxkznut5J22aAHKwXfuCopgvjvcdrJVotQyygueZJyP51nZEbjFdmmgy4apKEpUbb/t3AdiCf0wfy4wZDsQlDUcJxquN0o52Wzb32RFOAmYXuGr1PmL8CcYnwXVIL6fGuo6qtZOpz+3Ok/gOd9k40wCde95/79e1T63vtIiBAZIiopieg/f2NXIBPPOlT751lhKm//wAgUBPBAGCCG/ipn3wkHPgCNREQACa44TPf4QzqmygPfe4UBYSLG0bsQ73v5AW07L5Bu1p0pyogTH/TDpV5+vmt8077arffQszE57fX1kMPKuHl33zxy63pE/S1HgcNd2ICZtd38SBLxgclFWSBUWWEzsGPZvpNXVzm8y3juB4nnibYIiQvjdSyZ+kfrekaLqFwL+3XimO8YY9DErTzF4ac1GqJffO2shmQ4g0z1XYEfgpM/4ppFFsqqWO1tt33EQrVb+0OcGbVLvO7nO64dE8Fgli3bYU1A008bOM37jWA2rfbu3urKmNso0MGziouq4yUVPWE6oyVf7hpvnAy5D49xCr78xuXsotEUEu0wqT8Fs8YNBbq/PqQtu/Rn7d68F/9RF4CjVwLgGCGMQiNtFnI/DaBHKNgFHoWMDbwWZWlJr+VmA4xYuOYwmnpLQqrp4YbyZEZbBVeJrSpiozf2dTxxdLPs1Ug1QhjJ7P5zbU6DIWdXeuJ+bBAXFXKNOAs8I8+YKVtDakuDjyC3Tm2p/9HigT87zCHqMJBVdhw6Ca0K+J3EMVFi5+9+5W0I9MvYQ9FwD6ovdWbik5x1eudoAFf4X0MoxbsAYMwSfiU78KHGVhMpOTtmDpzPANr8Ep9GZ3Mi41iwQ8+xqznf51IhsOfuiUnT+lFjGnuLTYC4UUUgy8ZM99P33PccrHWCGysoSlI3BRdpMSL7MMcfoPXRNSKxVEspIfd2GTRc0neDCo6ZbgMIjCtx3QBxN9VZUXfMXdHcrQavEYXLduxy3Gs+U9oTItEd/QwIKG2dtaVHfX0Ir+xFt2Edurospkd3j/HrcEv0SPU08t2c/FeY/y1OQuO2X3eEoz5IeW8v9CkF6Dstigj5uCNTJWqz4GGsDENSVgI1bAIYXv0QlChKLf5QM9GiDBC7w0yXgr6DAcGL2Ke2KFYZFDz3ysCMh4KkkXJy8CUoNux4Xvf7ylpek6y/qxTvUySPhXOX+443KsS+rV+HaUcCPnFN5xBcgKB8x2dbr8zdnsBGuDeL1zx0WOneZ2vtgrNCuBPCDamkC8yJVCkTrq9F61RUAxr8WO4IG0fZaLIgCSGu139/tOHaaD50bWFUIPlhaSVrm+0q2T5gw/7RlL/TPBCiUHujwF2SqyTtowNMDJhqvdxJrANwBQsWM75lOdstNnf0tdlNfivB6jv2EInRXunRvXZRayjlDL2zND+vQNtygYbDZJyeJLDvlqty/uRo2nynYlkfjHrOaOBStIMn/g26l5VpmOYppAgM4oG9WUab4dJkksJdrWu2eQhjWLUq0QnwhZIEGokJZbqSpIxxcVfc7pNp0SMINEBpCAhAhAE14hD7B0Qor5pYxNv7aNpX0fC5r6AA0SyWA2X/TId+c8M031p+lfmREthJS4H7jT5hCD0U0Xiu8qBPOmfF5SYAeIDLV7zB6/2QSvykfcpCCqrBMHV9EuiFp8iLfFOQNPO8eUyAM/mZUKZmYjpFpsuBjvehToT48vGpnqNhFVCNUjhMSq+pRP4jRy6gEcHKeqFKsvROqc4fKd/8MFi7uGuZtdiqAQzfZMM51qGCf+wYou9YtFF4ahKUDHefrEKXA8KCkLVtQPG4bYnJiUS3WGDGKcSExTrkHw67rtElHvoaskOynLQKVNmnxAWqLaHnE5CsWpAsF7Ei4NOHDDaUi4EDW5ndkppxINJXnrCP8za9TGDsNcbske7Ya6HPhY0aRodaWAyTxbxmtrxtJmOWZ+eMqbHY3+jrwQvHEWeo8IZiKIGR+UeHJE/bW3kyBYEULLo6ABmUjZx8bz38vHk4efZaMqTYd4ynYhZ+GKOZkIXK4/pqIpJ4Xe6ptG6fL+AA31Bdqb05C2gRglfYwX26DFmgbJlUmIwlNjJgAH5SjLw+rdBEotxoQM4HZWSc0zf8SnAxG0YaCJ7ofC2A97C2tXupiZEoUR0qgoK0E1225/mj/NzhZuVbBY3NmRWh/lOgVl/PQAfB2h/ErfwOu73lgV0S/0j9Dg8g3EW4aATMjtdKluity6i9djrUfbTbDnuMkiX35EiydrSaVKjhFJFFzsJT6EBzivWQVY1inMKfRUQY86YEJ1C0UXaB49R1z8iLuZcLz8k7W4RWXkmPS8tkSWZkLVvo5M8E1RaScw9cyEIzbxML7uQjPe1qN0awEa0kr77t6aYFWN+pV2syCXTVyq8U1Hp0bgupFio50sihlW2hsHpjWztEMFxIAt1CrKaxJyyCYxdIx9oXRZ9bVtaG+rvzxGX8RXuHLjKvuLpXT5OIgHPwWJw9dPKSfURJA+dTZsNRZmBP8YiPof2VboU59QpKe0tBOf8WBa6+1aLlDVUY3CGyUQ/px1kSZoHG2gUT2FxVp+Ju+KDM6jV+dSJ2p7PkpFmnVtTTuPTdgDEIQznLFLwS8BVIcUVzoPr1sJi9rrE1wywFgtYusnd0bYKsaVhUrfnOGUGHvRHeSHo2FkucrgyJwSnLAiCRBJaFQ1kcI4cqX761KJMnFNlu2HZ8x+yi85IqYzhwc4fbBGQoOX5cLwOTJqXypwceiMMUIBTX3tDT0eFHUO7zJwJSbI7P1G4uUcKHaUU+RRTBZgEmROYBhtzwhQLgW4I0xLiya9brTR160xAfpLgemifQwGsAGcRzdMGYtiNoFzUqsWb3YZtNrJb37WUHcuEFE1HtkedItsE9e5vMaxKzfA8DthWBaIeuEybTXtbEPP2RgLQgzoo9Fou88wycYWjXCMWZgfRkI8NuorHEM1CHwcJPaXMd/VsgedpeUk0jZNLgFRhAT4Ju1W3kXv91VsZhw1LwHt1g9Hf8STHJloWWXnSi1YTBBEVFjp/Y7/QVjbXNWoOmkVvr9/SZjSxSqiEz7BmPbPXsTqoPZwqoRJ6Z6cqyxiGdOvQ7eEvw4bEH8721REvcG5vjcypTAuHyjR/kPXna9tMy3NrLskF549WpHgYZdAN3fYYUAxrvH5JbB7qnLy82iG/QwnEissCGUxqWklIpnBgV51zlXnCvm5pWGKcQtWyusr+bmlYao4j/c3J+M0pzWN8jU1KGQ9PxKiJvKiQhaTymuI3BkqiKCqFcUfPYnz3rezNGfk361+9QgCSkSoR37041H6PleOUxM4slsbz3Hag3PtON6kKy1QVXm5wX0wqi56v7jiXavkDUNKu9NHqXi1f15IipJUIqV0ljzjw7MPPStHp+zKhmFKgZsV8IVRDULVPrND49frGDD4xTtShCdAe3gBkpyDxQi2w3D8NPJMP+FSiBecCWY1lzYf5oI3T6U0NgURin/ylkrsw/Fnpx0A4lM9B+Oydk0D78egXnT+pxA3qmhdHBO2DCmHS23PZ1EPV5JXkZ3LZPOtlzWFJ6R38kpXs40CXMtrbh1djrT31QOdD/q/y9PTwGWtIi+umWMTFuDK+IDsN0PNkY6QZcGHFaCl6Ud7TNCUNVk8AHHMaZnObdGxbcOWz2TfrFSo9Xwdd7xaJucaRcUfXzpA8vFgzIOxz4Pnh75Z/EHFBm0pAd6lqGECTr8Yz41HoAoUKmkJ1QelFYMsPDDxol1rqgUAyr85cCc/mKg5w/COQfhEM70S65MNPA4BpgvR5UPGGK1/i+Ci+e6m1f0FbLFBrAV+GiQndYFRyC2qgL2ryShNPOZW0hmSht4eWf8b/t4BvCnEHjMC/a6EKvtiE8jsNSFZD3rkAEP7CzvqgwXdLtXfByTsVUo5iTEPwXGwOnU2SK8DoCUll+kS0RcU5fKe7IdUwtdhYQAMfwF93j3hjVYJjtNN4GYvYSkP96S5mq2VwzbrF7ORWwDRXID3RuVqUA2dkppRtBoNu5Zp/AAtbUIZAItYnXquLAQKlvcs+o5ptDz6KQT5Ym1H00WKyNlauVzPNvoEz+wWAYCMAydKPnYWcgUQRBsRCBNcw8FaGCgHbyj+YYz94tQ6LnxXn4D/Xz8NYI4IfK542qgZ7FyBFyOhKhJEAQQmsSV8h1LMZB2URzZ6M7TEbiKeGFvMaYXG0gGhD1n/ggoTQPYLZPANgkJC+tfnvz3yNdzACemwXjkUgWw6BGqq0AMIyk6sDGaPdgdGxpRFTKrrlMNtPC5vO6K+34f5/RB0BHMcyuGc7PGiPR1UNS2ao7YVsy+mijBpOPLhAloJnMjUDMVWxtzT0i+RIYRn4xIIxSrDpU2Hsilbi6Cm/v/wSRTIj3kHdES9f3RuTc02UB6uNqWNnDa4aeqUv6nLpXTcxFjZweVjHfmm2dfUmdCkunGXm9w6Zr3GN0byhgcczWGLgKW/DQPQj0q/E/Ykb7uVvvnAvd61jMsBjumAHynsG2ENgI7Rf9Q3s7iK5KpnWVcwbH0ZaWmgOX0TR40ArslNRzifn+fDdpFM5beLJpJjAaShgxnZdiDbxX6DeKC6my4DlmQjVWINMn60FXL91NO3p/TW2xWEoBiHUTL2yecYRGfr8+HVUGiyQKlF4iJgaoqZvGajHgrE30gnRqlntyertHPE1c+1HguLRVn7btljo51SFGYJkOtBB0BZ4nsiiPwQz8+v83U3N/AwUnfMvSPeStknBmr8yu8qqXCvdaqPhF9p2rwc2FxFUwXjwg9cd3RWE+TU5LgNQ8G1dk6YMhD6qlmZ2i8yUWcDmebE2/oZGG9V9magcWKmdkgKDH3yzxGAUJID41aGl1uWOLZLmvHZ2sWaNZj4x2wuV1MSud5VhaOKMWfr+W1ODmglWs6RkYM+CG3UpPfidlTbs/EaJOjSOoE2hYJ/rBE5yQNNZaaEGoQVc5b1E0QdOwliX95v3fWKsFMmI0bjWjqO7tIX+ZqNIZtBi3B5gquNbBQAnP6VB3Xzg7oX6DYOMN4woLwjQU/hZe0PM9pgnEtQQ0wxbpjQ5Ud4DdQCeJUdl02HvPZAt7zqEvDOD4IiCpJv5gB/rtLP45DaQ348OM/HwKPTcPEeuz3WwwpRlZrIoLeR1X5ucu84pnDAdi+qg/zo4oy0CPQKwpwbUYt2BGNXOMR+qwbQzFDb/Ojg25CenAUXv7QfGeP9d4BB7Fz2Op7JQsBjW53xp9cEKDdVDU1zc/W7hgdIseINL2ATKVCHr4HtQufpmxwqA0MnNUMJMcY8mYEcagODYf7k2XtSW8qg7kGLvHRjh23PsjekpGU8qAHwPLYC7YJbK1ZutAJ8yn61r1+m15lw+9iM192+gABN/6jHvu1CKMfVCRhvRs7ORCQZHCQc5mmBsJnwtJmmoOaMEioSmZNb4Tnj5/8FMHl2C8PzyGV4Cwf/LanhpSJNpUPv5X4jfPv7Hzwbeuwck8NYNMwaBWTMPfQTo5BpZxKCANxY3Ps7x7xuWCJaPgNDSxth3ymtSnpDYzb7D6YZGXxFBE9Oxa7SkZ/M2b19T4JtRiQRqEb238d0O/K9buApSBXh08+ezgUMK3sBHzB2pQ1z8zvyCGPPLBUW9QXn7BLr1GwVUg0pT4jZiiPThTZ2LicrmznPclxyVOr5B5r+PUNMNhQJLDdBZR8TN7C1Y1v1COmKxmeJbKzMBEhZGmTyBR+fik0nSE586spn+NWvHN83mNiuokmlIA+jdzmaZ9K8ukPF/7ufF59bHcsjLNscNONhSgSpTiMnDkJXRhBwsTH4cKQRJkcvkusjGLaZhoJfCZi54Saj1Zr25evL/aQsF81XzY2/elQ2B1ZblTUxUHfTLLQY0ZaYnIKVHirjH9E6VaP31xKGnXPObY7lOsAu2bhuyGeeWGIgPyxQDw9DYkpwDCAh+KlI2J2gh451t3QWZIw+eAYtnzJtzzc8X5nNzNWdEwQDyvOP2x5xWe6KSTw6C4tGtwllRrg5Yq8BMjf0rl2f8sCzxjl7kk8PQPmbISw0FJ1NUFXKF+aMquch6t0fsMVhSYzrNVmh1HAF1vVWxVW6gsHSWpKbHFde0/Z9zqKcKSSnTKAyGE2NsxN1TUopMh7/lpMbrVQfXgryXbHOe2Ekjr09bAfpKYMdoD12IFFPC4+GXB/Gfbc6BIirw5kfVBOfgkRsKtlz89yTnwBJlJNp2caJOzGX22g8+Gt6uRm12x77zMcg6SjNRQ8EvjC3JN2vavEJW/CEqgItQEnjtPBc2AfcO7367WNyuaj/lvXwuJzCb+6MQY260wFT/h2dGacQaqnMfVj4u/MXGdwQHYyU0W4Gh0ZLWnkPdfrKSvOa7cl8efbqdd16tOAqG6Yv48rmmtNY+lppuPPb3i6NSi9seKPG22F4L4/JVcJSSOjUruULBHt/S5Vii0T/UPNYzCUTNP0OHk++d6Uk/LlDn3XkHNXIxNRUKvt7ULIV2kb07JuF41U9iuSdvGsLrBVRa2mN1NLay8cMrKp2lJpEUrqDNteH+YXWEwxXVwGqCHzt1eZL/EqwmuV/xO9nVig9brSqYU9FWRwkJDlsN6kVVJFe5dFPr8LLPz0uxttW7ZzrXXAyCxDZRUDHn5nI1sUOhgZ6wFHY2OYnI49kZdYUARnvkUHc+F10se/KY5boti9Om1tTKv+loE//voiKHD2ocPyhzeFHl+KJE10NjeReqJYsaK27Cb28S3A4BdKA3V6qJKs8+zZ2P8JaeTTKcp9U9XyjJsn579ox4sLa0PorP0pTUC3VYuoqfL2pEN5kjgurEy+53/tIf7f4V0T2peettXaGrAbkKV3CpKXmMIjOrrkBFK1TBBQvGrOUramuE1EVdlpZNy7plo8o6pDWHd3JgwHYonht6ftGqtCqVXKkVvyht1DY2W+/vUwQTCvZKSO6p08Ch3w9IBy7BfM/uKWqedmfZi/GvTR1QksVePZIolcjXkWfIV/Y3/YGpRgFSREG+r9uWKuLWD0xmsSx65jAndzdiQjnD0bLWUSaQAcUKIlYxRwAQBF8YNFSsYNoOJK06QaHNt+yWrFNQI9re1SDkFNpNpMYKeFQ4LZZeo/O5kGLk90/AkxU15llD3T1Ob4N+YAFzeOBkRcU4OHsqUX6vTvcNTs4ItqB04hstItVW7lRgeqakNJKwcneSJ16h4tTK21Fo65Ucyu5ZjxW9Rrb3eL7zeK474nVt9+Uj2xRKxRZBI/z+J97F9vZjszl/1J3Gaaq0bFizrKjL99PftPjqryOrGvGhE3pBZI2fTugFEaWOYoSZTNc2nYM9SzFQmwjNBcMifGlVPDc5Zw1r06cMuhBZpxTXYQ5sln0HtUw9SnjypNXWBUB4eGiG69jsl5te+Fex3Zj2cr9i8kE8vvygvkT5dqV6q2LZzlyeF6m3/nqEeySlUkx6ie5KREc/mgIKOkfp0M8h3X8+9tTHVVbtaaHFXgI3KiY/N011CA4V4teHSKU7YwWFL3ADOMMt7m80uI1X/xYGPITHGw61SX0vV6m1JypGJn9YIUb7SjCJDShh6lXLRnabt6/0Va3sA/dnXs3nxSs+QXgXbzNhEcuaVTXhzgFM4FzxvSB7F4yg2rENHOvRZtEY7bxcPXnZOyVe/SSQuzKG/HD8IQkSNbcP1G3MOMfSQi6+6BXAd+w2+JEsBk7SvcnalYcHOWklwwpWUyzIIObZZsccxNWrV64OTGSsBkfteLJl6nRdE+ip/cwp/z/s4Lc+VwkXGxZLQAX44ElMh+Jsbqii1DtgW8JX8EYaElyPngH5iAJM3QdpUuL8HFnonjoBfs4sjE9NVF3/7bM0HFz1yjDOTEp1yOecBcPmOqq85JrxAzM0aWz0OvOZG5D8b41oUu51Rj+1EfxJ0tbWx1IeoUkUIWxNybS5bJbzfmC3qBkRneFFz5wfruWOvs5OQAqiKRB/OGd5RNTG/lvPuofNMS5zmk2NjE1qG902ZkuBK08VOW3JloCzl5TTdnF97TZRS+4Kxoix2njqaNHGzpKqDakzr92/zD73z+fdTFx8Niw2Ttu0TgNKmhin2cUYQxjN29DFHg7mtkY4xDNuY/cxKbSw/Px24L7uf6sWQfl5Fm1YExBL6b6Z2tyeWFdAJyklRb5Nstj17N0Glrs6D5K/i6Lz46ENaKUM98ylrZQiakRrdynEbT4pIwiZH9FlVibpM7Y+HYtle5sTfa/I7hr+i/GiluCfxeRiFWpPTAbThbaqMwKVg7uhhmOcslsiI6eB88Gu1xpnfJ3ztJc8RCRcnw3AUuthJYQghm7jaTOTsmu+QAi1opiZepq+pYZ2gAJLXwO2q8GbAYjVO7i8T4a2QTm3FR3x4r0yxRjNpMqFYd37XarKbx1KwyTPzLrz8Tfrnf0WZsdLP8cnwhIV31lVQ82fU5XsqLwogAsU4rWgJdq3LqoenCsRxJ4HMGAsF42priiJZiOjAu6cLUbvk5Y6ixyIMOc/STaDOuC/65xpITI8yoJYQ5jA3GcQuyV6ICaFdbhNL3lg3H8bwg7UFb8ysQjwqu+AIoKg79/ZcxNovQeB2zTQKceWV0Nrso7qzZBsEPWNNhLyONDZ1q6EV5yp+9cDa/WYmu0kSMNIQ50xRvgXVoksgn8ui2fNQ7U4eedGgTzClefp+osH61fjTB+wqnLNl2x2TKCdyKxUOFFyRYOIkNVziqCXHwes8WLY8gJYV9WTzcdOP+hYhVKq3vDgcDFJePvlqwbFdqLpqka4fmRXNAzNuzTMagKJGI1IIxYzSnjIvniCpGgf0sImPeqHZP0AFQ/dh6smF5vTneg631HkNxBh2pexUeChHinsvrRs3zgWNkBE7eKoFreR89sVJ/tuyuO4/PA05PCeruqhtE0YXFEoLQIT/DHMfWXRYQlOANwxohiGTO/KTZABd2G3XWn9RhHWO3ul7iXYSQ6tZbSnv2XnlefQZo+AY9S+v+W/HeLWz7ZoGLGgSWYfkYrZ6yAkOkgH4fYsQXFe2gNDZxHjwk0/ViC+rpy4qoJDshciP1gr02LRsjwvi0gU9yaBNyzqJpMAPMgKE8VJlXshtQ5SF7pCv8yLfq9SeO5v5fUNo04niOVv4heiQJbvDzYzpuIXCknlWmI6ScKJZ0ClBhrJ4Jo5ph+SlDXDk0f4NPaUemy1FmKoTHL+YxSyM++NHPHYAmmeJ3ET1YHq69GKdK6fQOXLG5Rwa0nuwPoUtvCPgEmaM34bWy4an01nWQqawVnjRavBowZwyJkqeLCIhNrwhqfC9x/Mk/oepEqhhFpTkYfuYCnPxJUPPsNlbAnYDvDhdEh0a4Zjeu8pL+1WJLFk4hRtFof91XFi5PHVukejudTDPJD91+EQu9UlALa1MKlEXQD1kP4QtSswSGljZWbEVVstST71EF+JJdaUwpvid+Bzqzpk+JhtAnhjXMU5hX6xwch/BAa/75MlBp5Du+BmUZZ2pLtyc88ZklejID9owSOVFudoZEyCBFA4YulVTv/5Pd94r1L5LJ1snKU3GBsIpD7wDJIy/SH/pb1BPWijeXWcmwmibnNN0TXz7Dr4xo0kxI2d4SkrnE7UgP2gXfVAC2fIQgKe+HEvY8Bdp38G6U3KJRRyMZQo5LAt6or9Bsz1+7l9xG0QJzFTsQnn5NDpmnyTovfY6pHkg16l6cdhrf31ek8oCefcl+YUeGOnAtbeVbQFbg+J5LZ6ZYiBV19E/0+MU3wZ7IaXsE4JHf3zcPMBL/vkXvfadhNIlacpm/ptDCQ/JATHQEUvQmTM8zo4ZPQSr/v+4bGtXu07SpuD4lPK95+xLZ2aZvpDbHLkkxsg7GVrSGMDmPGuN94PmbQjhq1290vpUv9fGCqvDqWGlkiY7PSr8uboTtrEIgAGejfrTxH1EWoBOsFNeRSQi+fk0dWU+fJIokv5Al9yTG72eswwl4wwI8+mUaNLaJyYYqGz7bAxLpe+0cVWyq90z/5KI7nSL2y6D+zVwb6EXCkpM4hH7DIlNq9vHil6wRjfq52eqPUBk0NAG3QLuKox5Dznw4B2xGSA+bLNtMlezKPmHurFQ2rOn/Ni36Sobl/acD/XEFGpLfMFgKwfjHvnb2HLjqQKtEJ/H8wtC9sWSpsb0K1+AAomJ+eBF7aVx2N1A8/sW32UrARAup50yEEvCvhpaBRkQWhQB+ZMRvRRYg0JG9wB9HgG+4oarD7UHgUPOZJItHXToYBtVEH4/7CraxQChfHxrzZQOw3ZnBhamhVLqw3TbKKVwkG4YWBUHr8b2go5jnauIeE/RfaAkpHim2EpxV/VRkS9T4DN8uKuvB81S3bqhA+/NyTlmiWwbLFaOfI/gDBZiK3r7L0iCHS/Ddc4wi167IK6cI3VSQY1JLbwsDe1cQFnd/DePrtwdHafsV7Uma648bkyHrtemcZSRjiRoHVGtGjWPHIbHa2XksCUljW92igpauQaUyxbPwK1svMj8Iz/8LcatCU52H415s+1WfCRV6Zzez2PX3ZjIuHS/P6YSNichQQnyQLiEwBL3VD8RAc56fv3j+VvGEsuGBpvP4E62YYoLAtLd4TjD31wxJJLgpNBsAnTtRBTx5a640exbEIiOWQMygYYhiRqkq5pHeFwVE49OqUkYGMEgCejCeg5eSbu+Tvz+DofgvGFAsnF/rflMiMzoGwryiLhRvAttjDgcQicugaMQaeMEgnGNd1QNCiZZ3UOsLjZKzWSG6NLqE/cZJW2P0V+gV6s3XvJnpvrcl3RbDbeBAvalTx+99dGG22tbXZKXo/oNs47IuPmkcgxRupk5QOVcX2Fmocvc6qfCB3ld8F8018ShsPZ/tE0V9+siysKdu4zF70bNyIjbRm5wlpGEUw6hRNvlTV11E0959gKWjrw7enEvrFyLKD4FceHjPIKEUtmfuWRK+e5/XCXRe/n9FN2MhUsZYwY6pC2EplcJfC6naCBVvdlkgpb9Cj4rX5rgNKOZ57kiGOtmBLjLLk9ZVYY3nmd5RNvUUiIGXl2L6pDzqG0Ra7dOaFmGw7q+lYNPRYJrSnH31na90n1yRAb9VGx+dsfO9+kh5VPqwJeqLOcv7xkSFUeX7mH9IaLw+YVPTOENiZm7rGd6w8Mbdaa5eGvF+R6yw4nv+XZ07PxTzEC09D0BE53uJ9HbT89tfXF3wckv5f+wtlvPXXFYSncQgpTAGF+VzQNSZ8YtmUB4o7U5as5s+ec6H5hPkQl2SSJs/nPb9DfY1wtD7kpUKsjpGXDR7T5XkwvcBM+3RbWc5M7RQbnKD/pDSM53QU5rxHx6T3dllLtuiaVxRMaDP53db3yOFGTMUlNw7A7F2w0jblHEC+5eDk8iLZ4fU7aXaCiU+kaXbu/HP3+XX1sLbH7A4XyP0wYU5Ctj6uLfy9Pf+hYP4k2lojsDcHycLQZfDGV7X/l+wmj4rvCCaN87aw+MPB6tsAfpLYfz5zMPwJm+8NRv6Xv/pt/ff/rt2WbrVvD4vvnhlpfTTmLk2U8kyAPVbV1x/Pt12c5IR+gJDAoC84NMI7ott4ji22OrWUdewTXGc92KGknau38RzCPyJDcgqCqIjrGSM2WWehv0v6+0Y7vCJOxedI3nXKXnlqxXeMWNSIHVPHq58RK/eGphUQpymVy3AzOgW+OS88+2yVlR+fh/8kyCaQaJOLqpHa5EiBnudaEWFD/qhjB+zFAFGk6sOjST1mKbb6830tHuqZPSqMYaiF5jJF3b6wzUea7gfhCm3qTDHo99VJqhabXcvzS56vN1h/pcvW+FagFeD6CLcat4k7zLF6e8QnFrh/a8nn6wKf5Fla1FTJyn0mCq7Ie1SOxLwV1/LtVBRQ4zX8V+bK2hMAEKWY+pZv6+VDuah/Mrji//qh9msmv73SMOnzQttyTbcIAA/8cljm4ON3OEmPZv/J39F/7NftXgoedECxrS3gZraEAonhVFtI4N/mx8jdjvsosyuCL4KOYmrytDraQtg+0P3tpDgG0bjZuDio5GWz6q/86glkNbYuYwQqxn4G6bHt8MMcYA7W918Xt27CxXCKYIGPQmeCmM4+JyAGazKHbQb/LWJRxCZR2ScWMPNBRTcwmJsfYuzIeav+6CNG5SHSDqg5MNp9uESFAgi/s6niNYAZdQzcl2euCrqKid515nilIDAulfYouZgTlV8e5bdVbfPCiPRGBceKaetWBj6fFxIzvR+3ky0T/ojvKxD51oT5NIZdijvUFilnrIkpVMvfBSa4NyLUZx0TLxSTKtAgzaK8ACJApVOh1wsy6+hru5Tag0bFCOHfup5evc+TqUJlkfWam0simh227RnpNoh61JLe5WKwzxr/ilIq3A2pwOzub0eicq5BrssXNMFQqXJyeGHnutDkWyYf94dxBY+bDgCmPfevWRjyu4Z5AER5huu/6YLVMBsmlKd8kN9qhIwA8qExgx3NJ2oT3E9QZMEP8mITSGSEkXNbFKyKc7DPEkDLvZDjBN0v5kvNz3Zo/0LLJ+oUZ/LbynKfctDfc5/Zgwc0AJL8shO8DS1gIYS/I8P8gKK6JEWwo1lO65hgNNnJMhAukSmWdAALTB89tIc3mToLcFu3MqDiWS4oTcvNw7sZZPg5zGPM/yErrJumYWyajocCDJma8HDQ3H2DZ6I5hZkuXi+23Q8pN5v3GMf27O15RhdnPMb9Gb0DXlc/ROysGkvPEJwVn77qpNj+kI3lIH0TDtnKz/o89iSUT0hORdVM/m+cJdQA2dDfXDwXwJyuvAWDnhfD20Fwor6BvB+UAu7/02rhgro335BJs+YDb6Ws2vkp8T8q7oKXmcxwgWJnkbxsvpv8e7ppt2cUSM41spo2ycefpEGFhmTfhaLf4dwxv72iSw2Zd8p78hvvQ3kZCjSzelgV5PZAoDuHJX91sdlemzAV7WtypErh2CCI7j1v8lnCakRrBKnD7jTEp6D4sh2QSWZa5AiMJmIbM66P0bTBwGQqHDu+0UPWBTMaLBn0VW4qQGR73Dby0ZuG0h9Wj7A2167qQogiVsq2CGAbZoreo0SMnaz9LCCWN758Db3EYsAmKTogcMqFLQxolJq7NTlXkY3RSJH1RMKSfFF6840cRL3ZXZLLC0JO63pDxiA+LNE3ltc0Uh4Y5dVsRBf7HwEQYoUEjhuVc2lva4+UH95wUM79ljs2kaDWM5n2WRIYQ7pFq7l8gJq/cNdt5LLhpLMZl3cddsNO8I2pLwAqIQAwRloNGBX5+JGadab4RJCm9n+FdnQu348hq+y3EGRatO6sh2jubvhLyPP46S8LOyLoCKggggga+6MVA1Zmm1qFZGq+Wd5CDN2Pvh8M4Rn/EY5AAi/jVwtAs6BmqwPMpkcayJnurVIQMl2NHs+PMHZ2DPRXd8P5Scls5+DshcWfz6dOc00xGvyvLZeQ3IsMbOnXQnWzMzXD0RF8Ze3/SnVDKaagk2dNoGRKb5UH9aXlNnDJiJ7kZPYCimSypMYySYsUc1WqEzQ3YtWvwgUN+fpNM6tsYnL4FIkoyBVbM2xZJCjH7SU+uKOeYVdMsQV7BzXVtlqmER4Gxvh12QV2PzusKRLGWecAop8ez+Nqr5thsYM/SMd1eak3IKxXDQlI1Faag/3nrIIrDjRy9SkhXtIZDjBAeMudPweDDbBdtg4DaMefTkOhPCNxwKGBhwf6Wl4FjdgDHKZQxybVnBHPQwxP8k/CyAlQYjIXrUMJtp9MBVHVCAKfM1FhbDWXZrAME/jsQ0zzw82XMDpFnGMAWNcEQipNsuiEkj0qF4+d6OEwzl46MVy+3us771V8Nu/Gd42VYnwph+uzDVTOs2Yb+8+oclpCkEmjkMWno2d6lkB+p40Ibk5InPQcvVzF2BhG1k8/4i9xrFGDew28cBv7yne2QQGstMABpJzUOsByyyAQ0mZczHkmNelLj14Kw3cMHJkGluJayVo4b4sT61XjjN9mszM5oGhoB4dmLHPxXga5bqS7WEmHLme+FOXKe+Ct+3Tg+PefFF6dD8iF9FI0SAufX21700bbh8DoPZ2rIMsB6Sl+jalSKjkaSCS3gL1eIH8umMkBdklgUHRxUB+k4HAPIkX3dcYU9ir1l21Re2bK22RJDeaS1ZZkoA4B1/6V1Lq/da5H9SwyjlvKaoTHOekV+4zeVF367i0g78mv1237eyvyjF+qqBRzMFAAKJRL+jkkhdOTwnw+I3gerSgXCKClSlDBJR+dJAFrPcDClSyp1Ju70MSshRxcyg2jOpPDGspHY2fHONhblspiSXIW61FVJN7enXm6rOC1vx0PeHxI2JFmwR6Exi/H1PiUAFuwoX9veL+pIxEefxGJbHbA8aIKteBPjOoXhU49VTUWAtaZZqgomrsBFOxIDlCLcnOVVv15AOL8F2n39gzQdTyPxqGaV6NJTctbVDX3O49taT/JdjSYng99GW9FOlR2dtNH6E2wF9VQX1UNMAbvQd/KdNfGesXVfGr+sxt87z/b1iAU67mO0UHwEqMynN7bHAjgjlXEGi4znKKqoUVueIr3yjC07hx8T8A/FMhot6ePYcWPceV8VcTfO1fNo38Eq5hy3SFPcB2Z0OnaX1PWzjkXoPyOc6Ac4uhejHjlyXM31qYO81V2J5ZEPgPX9XnFeXwen5qNjRA6fnfo1OH39wmCeIy7FhfbeO3uxX5bta2UZUOl1MTTTcqVqZntbM/4yTEbxgNMzfc+ynnHLUN2tI3+WXpPHOzy9zptpunu1TTbzsqObWJaasl2gqIsMoqX58oD7M3mM5Ouy0xP3zNEeXZ+Q+J37xSYzMoy8wqGwUqPTP9tKzvbdtmscJRByh18ZTpB8+ygeG1ItbSj4mmlUEci/ua5lx1wcZ48ea9s8fo8Qa3yxGmaizaVTUqEro/ci5Se6qKdoC+1axZlTMUx5YoJy8LCc0lYGc+5/6LPEanimdZdEl563B7FbTHffZ5yxvMWtKRSUXarClEtK8WPq4BhxE3yEILkgejTWl1YWQo0dua2Nm984DuOOAUvtbJfD1HE2BS8rs9P3UTwrRI29/nGq5wdu9/gTfrLs+kebrOAsSKrA6mZldCTHnayaxWplvdhPjgxo8AY0MLwBNQcUqWpB4IT6la3T1M5/7rPp+rLsoepK0zfXjl1RLlyNgHhj4GsubOh0f3nt05Xm6ZP6rFH2v6PfpcbL37xIJaCG58PNCs4Nz1jEuefS6MAYWMseYsybLuoJ+N9+TjQyc/smoWqW/2eh+Og8+FlxkHTfb+q7D6kIpEfiEa9wFyKtmDWNnBGhg0VmNS5NcGj4c2IB/NoEQXDz0m2guUrR4QLyMx9B10BiKQ8XbtmB2iSvb3dbDwM8zZxJXmG0WF/A//uvzItBiSvobaPFK3zxjrkX0ww2Z10igLqdEmIzUuBFYXp6lGQVr7tTzuZv7rb3N09fj/KhlX2Zu+kyMWp7pztGQKWOChe2f0bNt9JoStN052ARlskLA+cL1U49UOutjbGsvTbHvCene28eanN7KXeXEdtcVVPWMHXmQLiI8ook4/OT3VwadUfHAu94D3TSUl7tkXOfE6FquKJpX6b5fwl+sz4DKrZAFlH35slOFD98V9Ez2f/AFkWnC2zO2wJH1anzhWHe4oBrh5NZW5zAuUQ6wefNVlpmambYijPkbeORcbK132zY2CtEwhxGx10jaDK2nsWjF/IwUAMdmacM6mV17dWKq+Qb7e4FnfbO7TX8jzxTR0s8ISMXfc5XTdOd+3TbdhqpuvUWfLDuHRIrW88up2e7iZ5uxACa194Y8gAU/TYxlDoE9t6AkMKZa1K483+JHBj2VVr1q9xW+gD1ydYw69mJ3SITFKKTHQS294ZRxw6WstnfcxsOLG/Y4p0eNBhiOLzABFZ6nMO2rMBgson+/6UlvAMC++jm2R8VHtxRY+gFfdfUggm44dEOZEdHULfYUvEUJ14v7/IeSIywSVEFIli1KjguPk+gkT5Ou/u17G8Zw3oYZfuWxvk8h4TWHbyaABKJz9rBFCTJrTdI84iilw6jT02zUGDArK69HH5uvoj/2xYDGj1xsuHTfpqF+fPltVBc8qf+e+rEc/CNPZDMqKxBiITp2gieNe5ZxL2zGhLDLe1AoCocx7X7ryx5tNJeTVxM6+im6+LLwh/szxTYfxbBGPouNEQP+ekiQmN4yBJcv5HqdCloNJNLJ9EVGkdWlov4zm6ilifmuO0MPYPmbWmblw+wafTLf5pGc/6Vox16kdMTUldApvh9OrbteOOIUJ5merzOQbgxGftE2NGKOw8pESgNfwJ/0ESxBESY7yzcv4JsTcMt0uHndVhWe3GR5M6nS7HFvkkAjBNoDU9le6XddwXuQXUN0q9WY8PQdF7F9ZkC7e3bvEi8dXvY2ghTeRcZlI7GmxNZG73h2CHFn+FXO3cIVGI7orOnN+QdJywmMLQh1UUzkT6BaIjazNn5gNT6bsXx9RiL04U2vKondUNOhoSNxFM0cUoljP/KhbGZgAigWQwXEDOXoEOYULKcZJy5gXoF66WcPXGE6OXXOPDo3or3h/ZUimclrDE8NOgn0AdHcRaBXqC4eXIQQjFObtjl0Bin4SU5IjBjhfUm3kYfP7Gz0wVjhxdu//TTJaaU4+WQVJ27p6Vh6ntAzzAnMI/RvnG3Lpbjq//arziy4aVRRE5cS6q0VtK0yWYeIxO2/wjoxKOMcHaCevOxKCblbmw06FFTkGbgxTGlkIs84pKKGJtvpli+TdbVMrm4Rhri8on13XyuVK62AQZJWF7vY8K6MOxYvi9T7T7EU4nKPSiT05FStttJWuUmiVhZQqpzCR4BwbjHPwwyeNqczW4uWYJ6dYpwXj/WnLgHOphImn7h2op9y8aL/jo9jJfrFYLnIDrGZot+u9aDz5oys0xrrTqRFAUXNDslmyXvSfLH+7a7G9D/CU5QMECTgvow/6PlaSduY4M8Erl6RyiqEeF544luvVXCwtHfz4lBUc31sQ01rUm8p0hShGWdFtovCI+JG/Rh1CRAj4GCMSMG/uj4A6ipHRaNcGjFot3QIqwdArADYdjKvWiWIkAgULy8SYoOSCFoJVu6nhDQ1JgTA3eDieTkYorLhYTMi9zIZddgiQE2z4r1SPqwuGEVPGbf9d6+N1DUppMrhdNEE9MJekquWQWSaVXinkycYBtlwqC4DRmdsMKTrq1gzhY4EpimrfVKiJNi/TXMUQSy0QBP1EATcqZ4Cas017iKW5FHtB1PwCS+CP+W43/3hb2XkgVTatvKxHSTAu+AhNQzlHTlvYZL0160k5KAzfR8VVvNk2bmDjtck7WvkmxOlIKO2lkcpNUrqOAkgYqTnc/4hImpkzgLTFJiybJ39h08TvnqWuSZ16Anj6Ig0ovwXj1wtvhj6Isr/MhrUOYNCUcQ6GcQCvZYL+5EMxp42zxp1XxRfOQFmRFRp4CT5Bke6IXWWJoBfXIROEtPvN0JUnMn0Fcu/gD3JDiHD9MO+AFSDFUh+xoS4+nF1iH7kmckghQ1WsDIdYFDWgnJ7vg3wYTvmX+P2ktiXdeAULvNA0bOU70X36mXiczMO6voKjWW3i4pk3co3mEfJG1HMfMAivLRA/p/+gEcfkxyaRtfVMHFitKGAv2gcf9nMzyoHO/Afd5mrdMJFnbUP83QTp3ks5NoAvdoIWDRD+3iiwLM+oYbN4Y2NKHy31rpkUoSlLtg12eYFmrRLWedkGP9NDNtmg8T6hYvmlp8wgTauQks4IzXj+cOIQ1stg8E6i/nYUS1eIwpYjOcQrBwk+IrO/sTUpqOVRnhlA5py9JEsl1nm83TqP7a4kvNDhwSNIXG+EoZjLsJNXZ1GadaoZJ2s8cLNTw7ur/omhGvJOywfjkN+AExH8OAXTOE+wIpcGLThwZ5anC3A3QzVs8xAfxBg2JGyMVc6y9m301DE2shVTeJjGbCRTMFdIMHCnswkATQWc8YdSlnjUoAYmzaqHr5HLZZ8htD5U4x2aBHnltIEHqtlfw2B1l3LWnPCHKQyKFWqvuiky1evAg8boXDieoLjdlVOE0plz47hiM+3Y6rF6RpPJZAM9lLdZj/cjRUQToiBLrh1IIzG8bOKwKHHC12ypEbfW3j8EycHf61zJ8SaIi7A3vcLPAQINjAsQBDREwQPCZaQDK7GYpfCanJgtGyNm3y+qn4kRKKpBKUKZf3M/9o/hEre6K6rL2MNlbRh1ICvSVQCNrSui5OJuYjrtja+ZB/u92RXYku5F6Vtwwr6PFgJVQDq1GCcB95XqFOb4ooskRUQjUQmO4KogBtoeGLp6StBuJLz4BG/gjFW8XK7ptTyerPs58vgavC6lUcw0MxCqOUmC5gr4lHhK2f0XPe0H3Kdth8BfqDYy6wyTUFL5jeKhb73h6opAt6q8sneAEEM5Tk6Ap1sENwA+hjqafWdM2XPjwd7ZKorLlCjICEnnS/YGaC88E7IvQyUv7/iXrdFrvnYt9kPUG/ow/CwyG7AJ7Pw0SIEiTgMsOrjB3fHERiKA0m0CufgUHkWAiHzKotw54qr94iAKAan7irvmKGBPPUp6E4maeoEaHW7irN54H/2aICpGnWu8pBjp2c57yZT8AH9BN606rndS1tz4v3i+tJZQ6A3rSkivK77/cNM6vinDIVXsA0HFx7CgbVUHcdRfFGeqqqn9YTtNBfPbYl+tFFkse2rBi8UU0lczZW5++6+BHeyVR3COo3QXYnnQJaxJYnxnMdEak3YBH35Vjbx5QKPusJtzsWn5gTfEFH9AxEPuRjYS89Nx9uXPUIlIQ8jocFbv04k2gRKkE0hSCi5fSYW8wgk2/4UzCJm5nXsvqdVfmc+YUXrwyi1iX1ZgziYD9xztPwalKD5Am3wjY3kbgU91EAETPOoiAO+AVtgfzF8zYTYAN+MUmLe3HrmABXowPyKTv3+jlQiqYG5DMrG84xBErF7eMn/TouyCcwbPkl++7l43J6vk3wW/YAf3fN54PM0ISLbJM7rSZk0yo1G8jWY4hh3MJFrdxg5ZjmeCOCKeCIZSI3OsXVVF0hLwBeGKXJYiuISrxLIrnvpe2p1AvQ/WFx9c1/78kjLLTCNebjmBo8NkRwiltkpHkvttv+1W5sdm5o3IEaE89ef4W55xM6aIT8InshJJwtnSh0BdrkU/jFzHSej0ll7Sx3Tx1KdygKi09/Q11DWAyIvjGQRFUD9APkHEHNAPIBu2amz2iJdTrciMX5KYZ90bdAns7221BRKO6AKythxs0qfYHDRNSu7JR28RKdBs93YYSy2V/hFScFdYv3ZGx8TTxBv1GhbGPpd7BC0nt4MJtSSTZ8xMCOmwEb08lhNbQJrwQLXZ0u/B8G9vpMEcyqdcmkMdYxAQx7JzmDSQJaFVvIvg5J81tFvtGfx4pzNBOrW1EaxThF1ehddFJUlm0iNnxJs+yC+5zONeS0dzSDLa1IVHOu0/aPNTbNRdVU8sjyqMc9HmhyW5ItOJzqo/eHn+FsTM/vtOcLtlrd8h5c1XFaVZVyEl1RrD4JuuGUC/Trd8WscfI6TElpFalCO43A2JTakwKc1aYBmXm70uk4kTSitRSglUaT3ky1ZwW4WUiRk0CYnnrh87wzXo46wHc9+Py22/ixVTlQ8AOTmRiEQpfNvhAAQAk8mT8xb/Em+j/BlLthQP/UWn1kSAB7GG0B5qX2D7sbxPenUTnODEpNJzfvfZvVaLYtVSargKRPU0uLtvMBFxDsD/hE4y1agFbPrCNnnUqnJ61HEVMFqZEQT074RJ/aJSV2hVTDNbG+3GfRZTRNlVFECwkJAywLQ+iQSC7mja22qa3SyzqmLdz/2/I3jgCJQ5BjYsF6Q50nKc6hChOMk5ochu2pDbcj4RqVs9ZWwkQEtIK1syJIAs0MDaG1a21ERdMToAt/0T8BwkTci16AGIXGEDOo2aVuLRLNnXrkq4dKAjdfZFDt+HDi+4ILeBgb5SEt4bRHGIwOHlnE7cj7OptrQxcqS0iXYLxQ5GrgRnlww7FAmZsS40FvSbttlotU/s1xp9ttcTJX9azs7qgvA3U2ln6q1984yywsJog+SWLthN0aK8yiNgV3UGFqFSmBtnAoZAMSIohFAGMwBva/q9LkwARhi0VaO9kIQ9km7yngy43cWyHZlJiXa5zmHFH6pCD2KrF47qwOYJ0xnhZiMbBG8oFdjRiPnA+/h4rIOC84A2euLhOl935Ur2BUIcPsIj8+yXtECBbbxn9yfEgttpGTFAhUHUkpNSynIeOtvG+IrMA4IzjsU0grpCTLFUAfuoE5z7D8vVmuBJ3uiRQCtvnxkB8D8vOhtaXkHR62qymE1mIJqsz570xnY8pqCRZX5FrwZ7dPxpxrB9HmMiyUxISk2+Rs7KfbeQSPLq3dTzzsqqK/SHhFAeGw7cHJOixcpizXaViOPVAKNb81sg5gOozrWvgJiqDIDOWwFoWxeJ1eo0WYgYUa2+oNqoVcDPVsjGFTosyp2kzJo1sJ9vkhSMkoLsDjLWqUjdzhKtcORDPTBlQuxuW/FBO8oxiNvKNKxBYKinzIu87jiFKDpv8GLtaY8AoQRB/WYqqW4YU582FZTZQfu7X0HQsq1ymtnxX/k6ANAoafIsmDlh5Zf7HjPKwYlhlvjbCeVU58IPU0+IfsN2ARJPRGbNVhhSH8Wn67iV7YwemH/GcP2oXEkWrARfKwCSf5ko9q6m93JN/5Z621vPl7JewuY5BRODLK2zDWHMfKLp8tAAGwq/ubvg9YG56I6Bd3e+eVMQFid3pEwd6TzXt4RapQ2hqV9l5om829QqjwcqlH9kX7ctr9Jt6x1T3U1BHuWFtD250+Ni3tF3oqLC8yraNhD94p9rz08Iaj0EAh4tGD5j4ke+VwnxXKoqwTNYpFFqSe2dggP5GTdR4/THB60Q5q15OrcORRUvv4gyMenB342PohpEmowYmtzGzw3jgHL6uVZAkgLUxOf7TsSeIvDOX0LqKDQ+CGQdn40ZAb+KF1Yisi1+pBtPs3a3TJSnoyFOzodlOcNKdGPtWJHTJxQJY7hDMQVfyeStaKFvAsXuWbGv/zcs/SIkPNR3nMMKHBCmBJlHC5vjBZ5+btEWwWtLKeQ8ZgFHntoKbbce4jlIe6SMXbxtFMdFlPD620RZw4u5PHbe/v3mUXO8xBcZUEfGBjWQHXnGM4NjtsWzbVSsEeP+cfp+LFvEIaOUzTcYz+ryYCU3s24rnq3ynMjEvMv6rGeO54jqjCxEN7zXUJq/1ICuQY+hs9V1kyA/1VDjQZMRHW4TceOTZldcjRQxqNTmnj+yRS3Sw6lM7h/WEQdsOwXWNUODoqh1rENJ/sC1VHi13j+aN52DsUsrKijWj83YJcmEIIz143a670kxzoaVV+jHV2qR92JzgZVI3zIRSeMbGT/UX+jhK9sr7Q58PM7IedNm664aK43yxNEXQihHjMx+ZzUed8yppWcDUj6ExsMcUcMTE+2MV1ZPrdannH3bT50D6rPNDHhYCVpO+PcsnZb9nrJd25vXuxNkkyeYn8nGrtBQzb13A6DVIaOdyhyLijmhlTIUrC7xKa3b6jVqjy7EP63jeMOlU9t1lq+FywDyu1MoBWIqfVqWiVkOj2K7tNRKGBYjntYFvHDfMU9+ItuNkI4O3/5ySrIGJ3hEKbntu/gBWFDdamuuYLUqKSCPOOlRkLBa8JaJRRUUbwOu1KwDwXOhDfeDf8t8eu58z13keyoTQa+cok/p467G0+7cH9x4DdNxbWOt4g+8mBCekQKNovJPXwLIYswePaRPIRTyvhQsXVLBpLii/mL7oGnHPeBANyNp3r3azfpd4UeeXoEMbtjUuiJ8d75jazsikbV8tkW8CrHoBAqpHMjK2LnvmvDHQ6d57CYyaXrkhkloU6LpTZjXbd++Zwn9NQn0tl9ut7G9jqg9ZHTkMriTUjdGOz2iqT0yFpxkcGOC4MVzI9CBGYqUlzphghLq6X9bDtx0iDlyigKSdabwZVeMw1AmQA1Uyor1+wGdVZCg6midvIznUYb6UUDqB5Xo5PrBd+A/PrmzgOb9Y09eysUt0cPdPk5rDtgIor2A1p0V9261nq61yf9snF/iyzNhTD4Qbd2dw4gE4wMzBWeT8VfdbfowF4snVP8F+Wtt5PSB4zY0ALR97KXe1zjV4mgmdRtYW1LsaZN1eq7mBBFLa7o79dpdERmJFbEoWwTyhRsABMteTH9iXksY1tyfwafU9NNOwEheNrOaOq8SmCUQ+5h0apzmx+XubS6UEam3P9iSAptMTwxY72MSjQR9jPmEMMdmyI9Bh2XgkRhnniAsIwU0DMQP4iKbtdH27xlgdxEq2f1gfS6aPApHizDXcZkWpmQtxIGPZ4MAO8pZfcgNrtiJHfkK+4q4rVXzRNWvdwmmWt9QDe5OO7goAtg4ugB+r7tXkKW+Cqwe31DtJ+EhCJm2VU7kbm0ofGrx6pklLiTn2B8jQ+6r7kVJ9YIJW4kl+JvRxzi53ZkHaONDVOq8E3g5iWhbP0n9VGjcHDXCBdkcS2T2fgJvTGWH21CpJob1LqsfKCYyAin1VH5KtKyMFXDTvqxp4LvPHDch1Y5BtdHyqH1waBH/zO3yaEduPNe6W82yODmFF04agB9cixbL3T5uTGZJ74uQpXdmwjhPj/lJjGm3cBGuLNLlQAP8fF0+QcjZrlQUtXU/xf5VOT0VDsTDy0tuo/CLxMiYiwIryn0k3xWTfd9dLQhsCmfoPWfcF/310SMsEoMwEpxrzOFOd3iTc1Zknk08V4PAAv+CBUfyJ4dfKko+rw+A+TZq7cBQ6MhSnxH2ERdg6lud8512VhNPWnBPrMVprWJqFcj7shd/rVekTY0iWIUbMsFapNUFoy37bJuTCJTzcNfZESn4BSkERrFW+1K8hSvWhRUYE8cDOtBOdg2KyeKKs1MSqEhkrwfYfPPmcqaIFaTXYa9W37FjslmYeH2WihzQaWWLzdgMAZEqsvG9ZEgzKM3D1BIT/x1Gnb2d5QnFBD6uybT5CHqI0hkXoBF09xE6MghupaLViMRInB1cw90+f2WfhPnCTBcRoB+g0xPB1ytjkgTHMiWvbFhZrODYccXhqAGQ/bkPZTYpeh8BtZX5PmUOhEtmNke+qERm0mm3LtZD0rQbIR1MdtFb+qLwboW8Sp5r1eJx/nZFwTwEppNS2LjVFUpksWYT47aBjpzWaYrqyEs43KtXgzXLwapAhp0QZuQJDrYyq97Z/0puCmmZymI7KrIIs9tDyWwzVJIWjM2QCSKM/L50hwFESXMioYjtatU6GWqTB2jgtBOUEEbUMKCX1Ndie8FKi7g+ii5nvmI7ELSeWrhMTmcisGGYdjy9aeSWE9iupdBi4gTjAcPUIq1ONOkIYsIHyKAqa26MqfECFPR/l8EvSRBvE6i9T+aWZzsJzqTie1OEdgqE8T5UbizGxCQTvFtN2KFe/WikrsOoqcKpvyThA6haE4INook9620OLjhhjF+ME/CUTpCZ9+rEgu8bhNFtcnVb5MOSZL/L2fj49JqRLIyPm/gspdoKw527Zp1baifc9mIWu7qz6o3f46gNa2tNR8QCmtpCsCXtIShG1udzxq9n8I/S6Ski4prCMv4kgtd+VVLaSLrtHW4hRk/y0hd/YZXCbs8EngJSXfOIXw3dFIpWvepVwZ3cTaFIomHNyb3NDG0UtPAntJAznUvOQ0crgbxaQM4rQ/BalgAOdLN6wVAVvo1YEd3HDUUc6e6wYzKP0jqlRfxdJNQE/8NnYX75aG8FQCMJMSCsXp86tk0I/afR4AIjeCBd+savFH4MRM0CucpnMQFruiA0X3OKxoGeRJKmttMOg2YLg2obS7zc/58C6YBrTEHZeKvgcPbynh+44bpzTJ8qheU3P+inDLbvgItlZ1feN8vdXcDbOBor/xxn00vUcOMTw/WkNswCbgvynu53E+JM9YWH226anR4n5amh0Et8iw/wzaJelD/gODU6Gtb0SS4WKN/J3imfPaY79H0xpLSEDWZHH1inzeMWCd0Oxy/1nVa9Sn3FDjpGb4WmSHxvScSdJp37WIyQZC7bYNS9lh3nImACPX9CKbjCkQSsCQS6QtvSr4GkZHHjNrqc1zBuHAHZQVcm8T94rOjJt29vzs/ttaWZ0Dqws2yehCsNPbJZo7vbYwYBJBw8i9/qnHHyjGVf18N2buZ8zGXWh2oYpO6Hf7aSqLuuXL3ClfBMyp162NcY4n96970NVXsWmVbwuboyWwBgHzaa4ESjXGYYLmDuTEOwTsQ4GPOvgGeI91dJZ/I7at8lwcbDQaSDZbrZReL5PGI/GjU4WjtDgXmQGHaObtMlpw0z69huFMjfrdmCU3KfEeHHBoiupDFsJ9VDSHdcyUj/UZUCFE8/MZUPHyZhbWZ5T0KeeW8IDak7I2hEd8ZzRHqUwABLZZl1T9E3QQ6aDA8LaaZrCXcXgV8kgot7Q1XpSnztFeLO6UPr/z8wX/2SGwFu7g3yHnUX9UA02ukbAS/sdfX1kHKJ6hPI7sNIDc+IzbvRi/cA36ZnSI8JwXc6+V0kFREx6TrzZlA87q0zpRlGCi+ClvfWhXdqp5WYuTUkO3TIRSQtc+gyXkPlId6uYdiENtrpevlttELYxMSGbgJEwGH3I5A9JZ+h9pzsA9kvEgx8Ia2RjsMhP77fBeyzvs/2QrkIUcRo9NdPW/Lxztqx5/p0pWY5axq4N6vzKeT/Ap4CxoZQChkb35vJFqhWyCRWMLY9qiW1baTwQALj+LsSbJAif8PqefE65jDEsxesiC3czmsnk50Hw7L2Z/BoOKu9jQ0Vgrz0f8Ly+orNfwCq0aFH9/L37VzWhzSSNPeja21ETZ5sgtaejoKb2AoB5IfpADQCjFqBcYShBucS/i6sBkwK8MxlVir406s7Y/Shj086ziZYO5G3ppv0t8oKY4XtzGmXt2ypqoOyPBpTntEQHS2b5swlteQ6zu2BQGN8nr8UoBHzZ7XOtxhnQtmplzVy2CWUNgILlqDn2vUDcdByV39Hjf0CMXuaAkDkgzNnTiji9Mi0u6oAW796geG4uR7+mJwq48W7f+2LNrJrNy7atMOepalnQfX5AjKb/OAl4AOwPh94Ba+daTugymk20sJtjRbbUxddkmg5aj3jjBHWgxk+ExKzUzO770OCvxKV1mVeTB97C/bmN+94lQtZC7NIEFg6AsyBGXNJ4A+mP2vpy3v/TCm21S+227yCY7V2VaP3Ccfihek5Tymh+z/KDD6GYKAg1fkxeMc3g0NbzVXuMOkVXB44qA1JovFZ8tWsFb3q7AIeKJFgHUtSFhT7VWLLdJI0zAYGTxrK8fWgHG2Svptl38AZM0SjoTGQ0x5hgdXEdxicyLjK6va9BKa3exywGoi5yDija0LgCI+qQ2hRZhF6dcsnyaUPsZCUQYi68Px/TEhFfpwqSyqTdhg/TqeC/ZzMqyN3IIVNp9tsU4IbXM/JKJGSgSnBbvoMkUvNPU+eBM1dX7aBaiQ7WaFY1L0XdyjG68lW9D3lIfVPztaaTiYLr+k3ATiOCWKB7DiBPWRzUU/TTFbFObFPGPAYfHPGlOMWygnaoXHMJf9Dw6MiZJbIJUclkQbomIf2rrvaQwiCzWBDyYsUqBhY3haf924ZWEqDfmnpiJhfexfq9kk+tMOqZXJMWvNyBGj6cx0OEyBUQVkV+NNakBEviTzJDCZ2NBQTUoPDpfxEtrHjlrRIV1Bk00vw8PWvbvwfEuqwMGEf5NdrS3cTlwZYcj1kO34Q082/KOi3ArsvMwyo4j9cs2rGUE9VAlHUJi3+7IIfakM/GgjWV8YRH3WrwnH6M4AGWgG2TqhagQRORHxGt8Ks6hD+coRNFkBZF6ZTXUg2onVvccPWwWWkvWcvXTa/blblRtSC3KXktTnn7r95SuGdPvPUg6j/YN2/wCmkBDxCGX1MMihl59hQY44WnZYgOWBeKJYcZ5sIebMFmL9xpP/db7JNcl/0MCY8/7xyCi+TuCPg4n0cHPwtdFVG2Zf3c2dK4UNC/LiKrr+UeP10Cv8iyvrud8QIpUv8mrRhYWmcfHQJK6+i7o7QMLSBG4RyTSFvOTjW6GhUCtWuN9Vxud+qbA3W6warGAfw38W6wYGyviHGKlhQ+36bq1K9M2yUFQBp4ZqoCRXGPLmpDK4mynHM5GtthNMRXW6eftMb+Li8wHNmpm1axdYZ28sq5s9V5osUoTuHgsYFIF2uglSnfp0VVaXOAF3aSWPKgAPINR7Mly/hGKNZJCMRFm2afCMxzzq95f/+9//ZW+193+FTfbIkG+2EZdbz1XrdRUw0e8FaoHCu2khPTs2iovLeMPAen+Pmb528ApZ9dVkZHae7PqSsrjBbJg0QsGVPNZ94xulL+oposTr/5MY2araQ/gDs2+31KkyL6uVkezoRxcH5Ub0eoXlDcok/R46SY2l/GhqxzzolQYit6ikr/CWtQ4MNc6UbkiYuTIANN5LZ0TlpPEtTFIOo0YSMZhmcQDWReoQsORKbeZLZNMhovPTfOMbbTrd6lNseIr/ZbFCkmeff61BR4y9OlCKKDpDdnNP1xoDTDWWHduwR8mxVJiFelpJQkceUNIrMwZ5SACWiHJiRL8OGDotW9LCUC4xNn5fOI762TpFWyyVGMiE7npScVDrDsx3MZE32J2l97wBFgyWN4d/luPt9jUxDAgA6gWAzNRs3mWjcxxsDkxVxAYxsXJlB/eKPwHOQwIhTGLAd3OYSr3QO4lIqzj2NjJwiEVHFuEvCI9zC8uYBxUuqX/Abrgt8W9pnGi5m1tlpbPcFkREM/UWLCwIpfOb9PVG+XAsYdIsb7DKfY2byXhdVlfu40ao/IpE5i8YBN1i3Xf5rhKKit7IAUTTgcdRDxpMabBPvSZx8g4WIC8rlbRwEay3sp0THX74VjDkDrh2xnIc3q8teaunhqgZAf+IWu1wWsYVsZdyIQ6V5Ks3cOzffGGROan61Da7yE5coHQ6Vwc/Sw/ekyF6Dq1aL6IUm2ia2metYykm3t4vOTDAjO9wqWqrFY5iJpjbta/6FvJk6xFu2E7byxRyjTkzBPHSOSgl2idKZ8qrsDQhN4JmE8XfUnCDeR5CO3IQp83NTEYJLGNXTbgRHCsKSO89TL2Hlm4HGdOqtKAezO4MSmyw5yJCGPKOsCAQxE3EKUp2aDsJKdq9utA3ib1uBPKWBNoDzMfwzyHSo8dNvmC72zQUniSE6Lq01QlvE8a439lKZuPHacY/XdaTUHECRhYszS60qGYMmRdRjmjAMcIrgBxTT9COa6HPz8bBczxf281eBloi7jxfs2cVKB/Wpc87aMM8GGzf1gYEoBUwOM4RyI0N5oxsIiVGoE1MwrIjoxxBHX5CDhuhGAJ7owuGQ7fn8ngzM+ALmbuv/jDfHHXW5I/di+pVDdWm7JhitmD6dQGLGbd/0azPOjRlnNhFXP5MXBEoUeZY1Qm9bRJiZqQb8vGQaMnZK/ytqi8fIP2QrFo737iGxDBLk7dilM660lxXpJ1+W1zzGXmRQ/Q8zRXh06GsZDHC2cn89tg5jsmaQDE21txgRZNdIPJHWi3y/zvV8w0yfuXER2mEIUxn0WtU8dGygqOjUTIsULenDPFU5dEbSgiLVOZbdL2wJkaaZee2YvYvhsjVe1Rv59iFYwv7TknFMNUNGV9NwoBmAP94NhNyq8oVoI+eXpDS23q9wji/y+b6KQ71ykdX0TAR3YQCfSi8DtXCh2xi8y0dV7g11IVZfMjObR3pTBhyuTVFhX6D8Vj2C/9gMLLdGh+KwRWLuPP2VFuNXBRwbIV9a4AEpJD6W2eWRj415cLhrnBTm9mqq1Jw/w0ZYoSXktRkZIcmdqpryHNpm4YfkAE18hdFS4chHeO2/RdHKjiu2RLS5sgOSeNtoLwv++i4uSGat9us3jMwaMvxPxLtCqoZMiB7/HKv8ik3kza+fy+ZEYKiK3IP8ltu0d7mjpSlLL+AhiUIjrq5yhMaOMgxDwrZfRsMdPR6R4suUQWEqnRWTthm7Ojc3ZdhGWpHZml2iFAaw9LvoMnXeX827HaIS10MWrfWyDC6psOhzj0xMZsu8Ce/oJO0oeU43lD8StVHBY3bM0/P0Di1rG8/c/vsNId92ReFTDGHTplGDqJYZSpKt3aVk21KBbUgu8ZJYhlPlZyKmn5xF4Dl+YxjfH7UJQIYgfqk9MWoioRPyIUtB9D7XXrx/Yzv6gAtSEqxKEY+YdTIdPiOIKLf7toIJ/99YdsTurHLtgZ4kx9jBgcDTxYgj7rJAFNlS7ehriqyt+PfsN88HgYD7oeZXVskoDojpneHqJ74UxXGRUpE5Pq0TKkY1h3OCq5XX2ahwYoRsT15Ekr88BOsrLV1J8H/ZNkvLN0WqZr1m+FxfTlzocDTyb3P99W6bwUdfkT4evZ5ODTOVKl6EA7OBxsbePze6OWI3J1/PrF/xpTWQZ/ojP7iPtDfFcziwa7f/RI2foa1h8s4a7r5U5Zbp8+/e9wXvpI+JDH0fjRXaConPTb/lsUhyIWvcQ44tOmXKfSJUrRANrLpEX7RTjEMocaaEe7LiDAu4HSHtZT3A1acRY7AIOrO5xPy2EDGsIZoGwPqymZQwuW47fYkTeDJe4SNmFyi76oGhbFnzU3oXSYk94BhmxhcI9TqSWfG2zmvors5eHe5KVuZfzAtI9PSL18MFBUAZCyZ35q65ft6aPRlB/yms2V0OQ0WyRRWa4osXiWxQz8LcyCblnRjHUwl7Bl/A4813RbNZv/EOb9Fk61k+iV8Q6t1ojWOM8+I0GzW99RL57tYWCYGBFbksBnilsneWQB8bBiGPpaQnCnceZKJV1noklmdgDSgc4+/qWBYwvAhcLgjCD3xS3WgDXUw6ZnuZI2FpXf+iO/+T3rfBK4yN0YxKzwbENhO58uBdCjPcNhkx5a5YlyA1XS8G1SF9TGAuZXAgkvUA8T+sxllxGBSxriESAimDvx6ci8gTwRDQ1/kLcGdp1rh0cd6FBPgFTMl+119yVilGibhw6iRIRtvzwYcSpbR1Ejb9vjT2Kdf+UHf84NrpSTgHAC2kEHk/Bpr6HXa/WZt4Z05qSdkGcXdA6vdKiJ5vYXgzng09ZSiaaoxvbwCxicHQUmvNElUGisdti24WHJBcdr86KMbLfTmtxg5XD4FvE5sgYwgKmOW/TkZAIAiZ3q3DOByxmzS/EVIfpSekWKOY64Qc0Xl74ISPUN4C8n3rs2gi7J7lFXPZf+GYvcxOBpt2mWuXb6H7uBRtogbRGSnDAHgI/ZJ/p2eB/dNg+8/+h0kOA9+rc5EM/dd5fFSBvnNpKELDXaGqJ+hqOnzTs4rSSW0b1j5o5N00wOLUt6C/Es2mYWQlRWTJcc0HLWBg1YhiM1xS41w8yUIU9Mh2fSKr4LC+boxLq6dHyOYVSrTelZzvjVJTkyjoUqGJeaFuvj2xiLJGq87z+43clB0akuNuKxw4lGBFVXpuFKvI2QmeZeO0Ms3mmPWU/KfAU4HaOdFdOmVi+0KlKCJJ4NM6wZum8JCmTMV4QCI2wdkqJ2zTwvyyUzsrCoi1a2Mwpz3hNyt0oTAANFF4x+EUV7vwASsi8iicrM6+g+QvnKDDlGy8yF2Z6Wr/E98ZhEf0S0fg5RvETO2sSBxZJ9Y8fZvjbcDPb3tMD5auAmEIY7Wo8IlSKmxydB3isC4M1CMr91a8DKfZbw8DmvdyMaZOJJymOWxuY1vpnHoVXfyZ//hZiILsJEx8/05CyG5vAoq0tBHtkykqAFMCzDx2SxerT8PYAxvQTA6ax2rVnj0aB9deeoxwWIKcq041eVSjyH2QDuJwD9q5j1SI4PMaj+6VXZGMi7cfzooKJEj8b3K59qK/nQFWoIJCR7OS0NQrhTanObCHZRRCWqTEwmkcqx0l42rZbHPXPgmzLss5R9iD9uuKbezP3zfdPn+2/DraQvbwK2QRyRfkS/gdkx2qXvcf7eMG8aGLFRR/cfAHDvOIX9aCg3fD+C+CREgeaYN+dgRSVrhBftiiiZnpFH2tZtBs8Dn4Lipc8VZxUWptH0FqQfpVzBcDrPUfzmcUeYo9w9CtZBKATNYpVTwHtiGKCh5S9+nj/EAHHF6G+HUHah0jDWNoQaBZuuICExN8jHPSR6f4BW3nMh6H4FaRnPIdPdGHNalW1aGwAtKauPhv3mawcu77gHl0QXtAlM9pnzRzjCCPqR/aJo9ZM65Xw4KS5TnZUlNPPc1OooIIvQMSX/ZrKYp811tIb1He6k/PMhfmxOIqpXZcfPN0S5ItH+awI8x4eGxZR5h0F+cUzjbnH2T9OOzDgTkydgxg7fOTPN+5Twqp0J5XrVUmKm91f5w4rljsXNeTwp/WituQ+cwNSXa+PV1WXg2sIKMwZ+XeS4YH1mcK7clA/KGrWZvIZGk/8KjBuYNV7EYNkRY9kSmiw8g0NbYobDUuqfMluZpzVA3QVPE4R0XN+UOBWN9E4PwMQX9B+OYYd5eViBy7EeT2kvjL4Bc9jmXxlet3ijC4QP+bd2fe5iD/JJy9DQAwN7cRGL1rplH3VmF6ImlnBPi4A8RA1MPc1SECtoK+Bql1JQrb7k+FtYAtsqBJAyukJjiMDg0lTw5a3ldGbAKC6Q68jFqDi3ThFcLghSb7xfcXTHyTCLw+cH/7ZyZ9PZuQ0vYo4P6juDM79QVL33snH7+zR2rX3W/Nh/o/v/1MewqjmaQjOqv7/b9BbW9U+X47FVqn59XvrjJD/kO/Vwa/bSreWPgmcuXyYOd68cU3+ZVgceYrJBKX6QWcH5iExaJ9ZN6vOL8BQbOMffLuVSN2CWvyFJuCRKEij9b2ODR8r+4esjvVvpj0R3a8kcaa9KVugq/07vdpY76MySJA7WT9FcAuPLpHLuGz7R3bXjuC5pjwsBfOV8C3+XXoSLC0AZRA1ysZlLS3meNSRAS/0BnfL3FJm6BEb4sywKTdUMSWOHh5iVrXHxodASPQfBpo56u14/JQJuqPV96M8DuGHHpLIbiDCTQXHy45YT4Ghz6ZKERg1dh1kRVm6U+k1LJE4ohxaCc5yMUIphTaUqVuEoMcXfqBWgx2hWDKMWjcYpoFQ8Zo3Om8VRBiiTTQ/BUB/bQJuWruqBkTS5Kviw7KGGxDVGGwox2pPAsCFcz0wg2T+1YbYyS8j2c4hzQ6IuvhfUsLlvOJIXlDKX9up7ag+NSOBlp7a+ttp3C3DDJIbWfJNZ2LTGcIyNSmRjFfXTxyZK1lIL27x4GNaDpn84lUk9rFRmO42+WKFt9fKH2T2MGllyCy4Es8MPjloy7Htg2h5GuWvc7GZKHhoO1/U2mp02nCAffyZ8XgJEzWyNMYmmZk/YSq5NI81njrERR8fpmvpKtKAaOtKDUsa3+AaXsOhfiF9czWWfd/m3TdDhzbAxNpcjaA/r2v4Wjm77GGBOB6z3OzaXfH8JnZBLBtfYYM329B9R2Y458pZXohUETHKDcLRvjU5UGiz0BsxtnexBU60VTY1oDMVxG2K5XJn+8hZX4/pXH8Pg231cfcCZj6gl2/CZHXUNfrihSrhIoJf5/+BUNhvY0WggONNNW4llwHMNUiPvMoRJ7LOszFXqCGKDmYHhUWyR/z0mktIZ2VY/gsoGTNC5rBAxPZ/n5eIEJmipt6rkrfHKtxjvQnYgEdPGeBwkPjJvQRwECvpngnxDiL1SiFwL3ufEx6P4d6Md53he/vXZf3nuV8Rt0xfqTTMxDip6rlkRkAYQ9QjxtJGOqjtFprz8zumsNMcdjRsKdQ1whIJJrrmOX2dZ5w1j/bA8eNGoWaAXnEqCCez2jAOxMQQestme071gZkrhZwfO2o/s6Bkc+72JXpQ55lGq+EbE1gJpoBVElBS+9+21/6kZlFJLStqQkuf6OJ4TcgMz4D/1FpFfaGcimDXHpqMqic79OKsox9Xu1qGZi0qkDCIGvVho6jvN0jFzZjIRdSgKkE9DIovucqE9ohQksGNVr1usPddqzcfLFfFx01nBMdYN7sXyPvHCu+wn0BQ0psay0UCpECoo9w7mvJeTo2QF5Mw8fstuGAzhiFvyimTJp0/1qKXpHvXgKWozaKgfxpi0p5wYUR140It9oFmZNQhfqP+gtL3xXGM4V25BJ7mINfnbkIuU4n3A0whQxJfCR1MEnPxXiZt8myuiMtF3cyPhR7nwCU8VeR+peUyK+mp9xZoDOb6PDx7FnQLOv8uz8gb/kXj+LENN9ebf6MkBV6Al6Phosd+HxnHoqXkJxf3luyytFHiH7s/hK2qRWVBBfDm7/CRuiPTyfEg5xb8bCwgqp+r6F+X5Q9xHcagdzg/mjW8AT+mKqamgCeJFjJSqSLPpUt6fF0DOs4jETz50xbOl5TX26WwryG9fEgjvoW9nswTe5Kdcx/Gb2ZJfGm5gxVDJUPVRjPyw5iqi0ZLhqf7q9xxRN+HBd8TZHlSwFz8oqOj2Ma0U2r+zCmTnJlkeAEC44AfOick4uYWeNUv2mHfCDWWbzQxti2YNPajOdI4IAgSEcE66u5cG8h/nNUr6jsNR/zSF512lOOnGjhtuNTnYFXfZXcKLEewc4jRk3B6iBSU2pzCWqsDsiIk5riy3L0ORHivv7IFOBp/cA9ZDAW4RVuXf0mZymCN9JbVWr+Bqm3GSvIVeERQaHP/32aBghoQEyO4zDW0x4ZgYQAO7qjviOeRHfCGb6kiS4TwMdxiecFLPikVvAoCpdCU09TPdq0Cxxtpn2klLiJYa0SxOn3NxQvi8gnOrzrQ2Pjba6JfZK79m6IIRPq0uFJ3MGGJ1ssOXoDmT1YgfHrRU3luQtVMokegBFWk+VRiblllP7hoE8LiUspBIDLuu321s2ApI5W/fLPTl1024SnIAx85R5xqrgAK5DE0+TxX5+fGOxqjxB8A2NrYYxhY2zJ8t50JMkoSbpS3Z7ny7Vvmkh6MATjqapSSCl0cTAIxdo6zgXBQR2n2Qsrvjt3V4KPyPWZv0ZZgq18E6NIm0qnOhNLN2bFbcUeMZ9k7yDKSK1dh+r13/PCZdT/yQffpsz3iUnst4ugxsNlF6T2+PXJ/h+x18r/vz8PG7wdyCY9qamKlsLwo55c5oF3PIMih5ZMSXY8pFay5SdAlVWpZhzyCHo4nyPso7N2tKLXJXNPwg7Wi/w4cUNKB1pJTbn+Vvzhf72fI08cOV17rIlm5bnkTblBuhF+aCsjEeFgddlui9zgmoicZtkWPNuu9jEfgdKB8mJBLDx+UeFezjrQp1ctKp5VQD+8H0fCzZ4K1E5Th2WDlI+jJXp9VZbOz98cjow5X82mPKKQqNLjFQvwf93p+Fa6k1lGQ7xS+QNvEoogQG82PcGRTWVKl834N/c84UWSOyyiqxYZnLdnBv/gyvL2js+jGPE20JTJ/dfGPYGcX9PlLg48BX/ibhVfwGKRH0jvspvPeyMBZZNBz/6YeoAvfWnR/m2Un7UC/Ktxbb2yJZNFEitbGUnQkPsfX+tN7+748B+yH8knJ7JrHCAwjlbmLMogpzolP/+WzCPYSLrKtBDg6cM4znihuH7W2u4BCwZdiWUO8RrVxDZK1ByA74BfdcitU6Dwm6O8dR1KXx+Q3Euch535Z3tmvIJlkHy9EL//adjU8s2cJP8P1LfgCe2Q2A45UV2KnaWVPnpqrJgXyHtDbjYX2Cem+bWgLYlrnIH+KBLXZKhOrAaOqA0/nuM6JH45zjjsVDOsO8aReNE2UHY/uYS/r92fqey+y0FQeiKFUJrdfnUX1xqdwFBBYUvWKSbMq0+g9MFUs+4dnUSiUATp/OMKsO+qu/5NvGfgL/532kr9NEjBFZpwv/Q25o2kWcY3fGBaUwZPlqkevu3k6Ufa8YcdiWD5r73+wWrYPTGUIA9Osam+mWUwRMS5I0a5KJQsN55nhhhYOzBgMbuA3Rqo5RKGtpZskSOiV3g0fjLaapetujbD6llkvhVENRI+ehZHZkAiQGHuzgIfBe5ewxqDXhC+vB0xEa04/ZSuqA1mC5ZddBKSxEoA95j9riai3yWx2brcBCpNxKI3iEcQkTldQT7q82pwaD4EAmu1TlenVfzJbTRVSzVuVwb3PzoQlmznOUGJ8YJLorUz1ZUswPSoRqhvZZ+bFNtmRPdsBDZE8DMK2InjUIyLJpxowBlCzdzSUa9h95FqMIOw9dkVoHhGzBk4oUMjox0PknOEzUHtRmeMyNF0plLoYf9Zm5dDx6TRen7zJs8iVMQ0gTkuRj4dIkgg+4IWl8oqGaqN807o8fJ6A1bEtsRQnn18u1OyzUC5jwFdCnpknIj+Us8s92CRZaK6FaMQs56Rtv2FbbP/ari95RRFZdudPaH1cgo3hqiNzWXLhGvNeW+i87xIZIZyMHXo3roaS9vTe0Hu+31xV+6Iqo2U3bld2ylFmdrpvjtwjR20hc5u94J6DBMIcedkb4MTwOZ7KiCqnfrfmnM38yNHnuUjIbY3HCPoZiYPvMF+GXXvLcwtjtG4NCOzjFnn9z9z7xk/9f0vGVP9cga6fUkT0S02A2ZkjdZHSf9CgqbmWvgAgHLZqt2YqOfOwUoVdD3OvQ2+8k3rHJxaxInOZAsuqKLqWNoy+j47UfLLxQKCB654qkiJnr4AMqZ1yh71WlZxlz7Cx8h5whdT9zw09OkOKWAeE6OHFhDzx1yQVKSLwMSk6wdV2MYHhKx2XmFhCTgLx9yje7KBn1HZ01PzbA6vIlNJjRr1hL64TngqEcG69xS96cFbkrNsEpfy9+WvjG4nf8TylkHhSScR3c7nFe83LDmMV/SliadsiTtcsEbo4bxofHiTESXWe9OGIMeK5SjFmTwSKs44KNqygeOyLynhNS3tgTQOQTKmvCD13nzsnbJU5c9Xu8M0hM8WGiEVvyj5N1kvP2OI9nY7j9sYFsVgitf3P0ox9X9ceVbK8vm3q5eyxnfY33+4WQvAUkuO6ruKMVLyxhOngPNT/TRGVvKyKXes9znYDaZChLvZiNM8y+3QmkWYTn8I9eWK5JkIXAC9pKacG+3JCo/x7bYNBXjKX29jQqgS8R481kFp52zmw+FPqPBk/uEWtwPUEFbVGxIwk6JGIOf1m3+vqMIcQGKsge3n0MP/nKjG+yamo0/YpFT/85y52CI9GdiqkkkRANIv3ZCqht1+WSInCf0i0hCRKQqy/m6JpnDmv7zJTVMkfzVKWNWeHDpmPV5CyFBeJ9Yw55CIaMtvvAAX31SniBufretWhEyb8iC+IRA2biyGTQj0juEjtqvxsFa0Ox7UWjwrftPJBXrhp08xJUje4Ej8gVDmyWNBfJkLntLnX+IuNF69UWmu1SiTpqsIfYsbW048wiY2qwQgxDij62B+SAWnpWgwroGE6Q+t/5eEVDqf9po6bOdYLc7KTaLwYu6mfgfzYvYd8pa6Q2kxulYhJCUOoJb6JQbAhCtmWEf/s5Uybaa/Ik543AQzfXo4DOmA7NS2xBRa5Y7pBEhb/QcaQXoGjXY6N6M21bJtjyZY+E8zJlH+e2td5xS/e1CKKuxlQEUEJGs6EWJ1h6CsfxJvVOBt1DZeS9unrY9B8FPtnuXKDzLCs92mlb2WizJkkLQ1loYdXkCxfHbGUzL45vQ52R7fPlpoyJsc7TbGsjr/xOWSg5y3dOsSaTbESnYNh+dsaVriYT5AmHMa4tyT8c6XiSGJaYuOjOINIKMKQlJ2tjXUFXsx51heNdJPLFXBF32hSOV30PBVvQvC74vD5RAGJdWd5cvZusClbspNzGkFJFkY7geAN2NEFICLMeqrN3gnTMb+owwToVh2/ToxaMdwwK8KGuBh+iqSnQS1YoKF0z826Y+N0wPFYdozAPLT1gttdPY8VcHG+oBsIAy87FbquMkJTqY/KlcXxkkXmM4rUCg0MvcBEYVguJMnkJ5CaOte5rZCzaToJ+qqXbkUQy6D7r7gXi1Kkp/0w032LtJW9Ck3cT+L7k7ZkSCTB8DYpR7ZBsvZGCMw61gWHz00wnVIV2B0VfvfpW5/z8Lvxi2yWf6FNOlNktfKsD/L/ivyayhLXpmRWotNx7G1oGpD4iDWZaGJ2hnVm445o5ghC0Hj1Jg0CE2khQyZLOObqycSfGYn0U9HGdS8icga8Ma7Evpn2EtqBInN7rLuSk7NgeC2enhxjsiZkuQOPpnMxZnSZ1zwf1n4XvOX6Fshvtnvba28APnt2Davv8s2N556Hh9bH3qv3tt9P0NrXpMYiLi6BSO/79e8Y2pVSd9F0zS5Z/1OYdVA32sDiARBwQCM15eLnt7wwyMCdHR2Nmy+4p499lby9MH1etYt6askOjhT3G9t1ETPGUXGlokdn08ikqkS6+N39TatnvpOBxLjuTsuyb4K+m25O/mBydbUp4nu6OVQUAWWkorS/DS2zDw8BHN92qa0RxHyEZbd9X0Jtfy4jz5mmQIFwnzjyT7wphkNB8XopdkcB218VZUTGlVcDxd7JovUzTevIhadvqpNecmUo36RlcnRMsGnZTTKzAR+OeMRLKsETUZorpCdXDw8sdgdyCR5yt1JywxWZ2TKWSyRNWcMMaOSmiQDfMk1zRl+INCYKxvE0j9Xf5PpjGUkuJ9jo0mSByvddKHRzq94ys0lIJNswcnpNPO63PBYv384IFC7LCKZSkT3BQzahHE4YBGYYVCGoEy0UR+iGkK9jqjlJCVGZJwrDSrAZl9xEx7uNlRqsppdOLzoOVLFM5Lxhi9lX7n2FpmD2XS7O6neqJeq6SDUAfF1M8AdJ7mjKuAHpri/Ai5fizeRneaUGFtp3EKz1oX1uUFeXHT18h0SJ9lwkK8MPVDG9GCwXsAIDW6+LaS5r53oJswU6PRLZrzi9WSIVHpa3rLRf1vXTn/BOH4wi6SmvBPtP8oIlwGPjjM01UBJf+bcrBaf+EfheAHBU6ldIgRS9B6Jpd1mCg8Pif8K2aGLq7PnHzHJubQKwJMw24ER3vln8m2jY7AXxLNlIxvzOb2y8VwKe1Dr3pIlQ78Olxt4+gIF4haNFaQIRmkoDxcCCnw0WtPuGJvIVwlIDezqXvWoaAZvIFipS9b09sJpJkGRDXlukLq2iljESoaO96MIzPfgYKQltfAROrioZSLyHeQusCUcXOh81poRZDNYtpZnWGQns3ajhdbmwfxfIqI5CXlzkUIC3TRpotcpaXG6ymaCowjtIV4itdejKfk4vzlBk+Vacb7bRZRW20R/kuZEn6dhnqhAjmpAW6f45B1TeEgvBlER/5PuB/35OQckLz+HjgCkHwkoyRO2XVCBLPT5Ck9bcPUzY47gEwmslzPbny6E00VcJmFcq3c24P0pbUOgpjIVbASFCZl+KH8mffcDWh27PY1gvdaFUbsWk+c5zlhUpADEpBNN7/C8n5+6AaSyKIeeKMz+dXQxm1S8JKUJ0ca8vdwk3Ix+C5J3GVi0Ju3OLASF1ztv7EzSZG49w6/5S45GkIZ88eYQMGyJns667tKqb2P4ePclpaskkl4VN3dAvZLC6DbiRmIWu9w/O57nUQbV4utFhGw0UDaZZZxETonWwzy+O09j4T9x17821udjhN8h7vHFVfDcFZXuhsskV1ieLAUZibShayJPP3RHaI5BWXHpm6Ihd9vIiRq+TD37fR4om/JeGlzirOMvw20rTZqI+MxDgVPyI1s+N0ZewQefTjyWM8G1r7aJcCzmiISoyz/tWenPGN/ehDpkXs6RypK1GVNnvJwYSkEQDXciXKd2gA9wCdmWYcnAK3bxnDp/sP8Z9yFj7N0n2yAVWB36rozpGLVDPPWuDq2GNAoMSRZJZnFXy9dWQUD5xrr6a1zALAqjIfzuOfu/0pan5FsitnWZVsNltBvejsA2LmiylAz22dtJBoiL+uxkJNnCwOcd56f8U+Gtg8m58qlnjvIh2JTrcq4zZ2+D3WV+UrN0jpxzKd3mPKZAghRK5Anws/7yfTFVgQsbrLWraabmwz4ZVb5AtiJ+G30Cl5gFt31HB3B2/hFbPKhZQtQcvZZC+UMC5f/E8xFAI0Gmz5iMOQwgRgev5CjMP0cyyfcNSSp18JbHudz2T9JLvflc8H4IopPhaAFzZfq5fZLKvrXwipDmGDzxInfsCSunijIbS4yP8sLNoxPycNHAsjqul8/8/Ks2PSttYbBQWelU3k0V92gXvYv/1YzR6Hq1QcVuIFWDsmrXtEpf9A/qT0c76rnJf9WnyxkjXlp+IpXIC+XRFezOCRFOKTI8mdX/ljyb9HcP8IPNRNaPC6BTWVCxe7Sd5V4JswSBrpTyTlUmf8blGFzYVvmp4uugjig7G7PWvLFo2nekrD+4eY7LYpL4I4fnGxbDsIcda5VmYwK3eROu7Cp+qt8d5zhOIzHiDfsTl7wVosAbfpFO17tYxmxBu4gcRZK7n/ONRt/8QcfYeBVplaxHt7CIXYlmkIum71ipQLIaWbs2BaMnNspEPTsSqUlnh1iKxkxjLXf749zP9N0dfLN5swGj9YuH1xWiUdfAsj4cDAjunyStvr3/F7fuTK5VKx9JZRl2LOzf9g/bXB/K8sv82gNIP090oAsKhufr294fSc237iOjThKNmlY8lJlRrPt9CizYZ8lYTh3qDi6gS75oB4ii2ssEGEbvTk2IvK74taeJ0qKZf57bV1RXZMBPVzcmo8/4SHDW8o6iqra/4+FE2+Ql840ecYktnlM9gOe8zCgu6qYH6wyOOfD83vNIceWlwhv0U56H9p0WI+YWgCQ012WXnmsYIJjKlEscC+wJIeD2+IRbczirVIsznN20VdCtAagCl2oQzpkqbgeuLXG1KSdjMCRAIrPq39ur/+iqWn1bCKJny/Do+pc+u+chnhUC0Xt6a2Ix28RlUar5OactAil1zXHxlzNw4WQSNMWpc+ZoTJYyn+XKi+VM5EbGwzl6BwnhKLlFbPwxUQq/dXXAqStQ2UjURae4bM/99LMZx+Rb3xH/VGq3WA3EQx5vQsuQqQcbqhteuhsMIyr3h9+CjVHFnRTlqCWl4E3scpDTgakwKG04L9XdQu8TK+aa3J2WyGG3aAm7AX6OS4d4JFd7lb5PT042knOSNHZcLWdjEJ9NOXGV3Xh+d2aT9C39IIpNbNp+4gOuCUIhs+t+ftc3Ef6X212xHG1hzu+vFDo+WDO3W06mjUjSz29/RyoFA4UR3UxC4X132HYJv52ncPBcA3d6LEB+z4+8oAaDIn/t/9U30YmOjZgBw89A5m80dm1o3cMFnZgToHUtPmKb00PPzKcvqloYFzuVAePywCKexdwd8/dwfWp4+gZjtwxPoUx5nlXZU4C/RrtCVD1POf+oQyh4Fr5UFsJVyx+EHHE6wEeDsA/sRGOHI7yZkh8lzbarHBJxhWaW1P7rH9K6WjYtUW7MVyxNo3L7FunsVuJ63qjW9Tfbin8F5FeWs2FCyfJGUfQtAZvmg5bTnFTYtFHutF7nks6NpEkwXAWk2WOSmva6AOwzFJdMun31W5gR9Dm7KcibGeAWVrwqXTVqCXUxHepk7IXi01HYuOuw0knP/J6uxrC3NB5j5ayt39bkLs6k6n2GHAdgf051ygyQglbP4+cGyn3zE9pwM7v9G84zAouXrcUTg8zEp6TpkZLMDjreOKQxnSq56nPSQZJVqB96ZDrDM8q9GlETwXS3SKZ5h7NcCNosm5YRPCGoQu1VGoocim5854VR5/lbjMQ3n7awtYJguyBFaOmM1Mxs+t/SRV8TNpbp4lzmmwyqp4rVZUMY2bALz297kRff7HjKShPgqczq4fTzCgnSq6Xj9SPWSoYR5zZzhLnAnGkxVy7Pxszjn03aV6an4Cjn135uIULjm5xocWwZPFrnf0Yazq7MO24Hj9bFUBxG5V/ucN2eHhjVr86toNpSK7wsptnPir14p/Wv+YJf39yjlybZ1vLIXMXzC/kr82uvL27JX5ng1rbjhykSL4othuyyTMeOgXRT0Hi9UtDqi592zYdDrwUAHA/AIuoMTOGN9EwOMrEGxDdihI9ic85Dqm4j2TMkQm34XhjvkD6pwNAAx6Umr61KQqc2Gw+NbVkHHb+hptNIqkwMcJpJoph0TSi9ABeAWJ6eyBp/CSSMyE8rQ+R8PuHpFGvHxHBaFF73CXl/gyYnpVF+g4zgdmTGEXnRx70SEPWyCGooK0GzKmBHWeOGsrno1LeNsqdiXSK29IbuB5JkOiGVHmLdZ8qMPCNx2nPfCNfUDIg5XJ8ShnOQsr8TFRiSYWHipnVzxE3wt4m52Vcp6A3cF9aC5IEV2kjojwyC/ygqwKE0V1zBd8I/46zLOqlwcaOyGS3EMHrH8HpEQiwRLmz2SL4NsV1n+MIptFotgOvxVseSf6Pa3sfEULwth9YwiMN29zQH5cigV0fNNHwz/gZj0++TU1MJJE9PCLe9+aNby0iuCF09s/9JMivpU7kdOQp6Fr2wiMc7zmnEHvs2m46W1aR9RNIbv3MGDm9v9Cmr3b+FdKnMj419/ahmgVxsw+mGZQdU3TywDkbQs63S1s6qNZ9SpRqLLKeFCeajhQFqTu8slaFGT20C/HG64g8RvoI04d6IAqkF84NT5KB1Rmoo0/7YmIoRDDHDyRlg/7LxFCIHk7+9s4/klOZ3M1W8vZlzzPUTgWVwTSKF0NwkWkg41ByypYUcJh0n2EzJ/mWyKi6IuYHDlgPtxzOVkFjdQkdOKxudTN25OuSZu0mouPyISIO8WxbUsTcCwFsME0hmFXnlLgFxeQEK7dOGcuHEMphiQBnWFrsppmqVVyZpMX7nG+himr52x0nYX5McwSLpif0Zq7mZynKzNirKkG/TUN6qUw/R8VNc3nK2q5ydQrv3xoPraAejvkjnjckF+AnpFlRJUOYDukC/6dvrFZ0nnm+9ZQd7cEc6LfdUK7f586IYyJ+kQqeNqvBok7V0lnS+dSip4d6+DRhIUXAxjjoZYMsTHqeZLUo6h3QcY3OFoJvruSd6UovcxNYYndXFro5vaZhgZvdrZn03kGFjt+SUJIRssZAxQ5wdYvcq5Z6/jCoCGpHU27HUVvY0v6gO54iWpXXnQpriEqzu63Sg9qc7KYhJEsUM8jOR2vaX0ZyPiV6lKZy6YOi7CuZVnBXhuywgTqlMIaXwaJObAI99xpjb7fCtQKR860Ll5x8bduYQl/Db2mBpO7d78kzOx0szPRX1Be2gO84yBBUV7KxZTEhZtagKXdDtj2Y6WEKA3NHUz4jvj8qOBbr+xt4AngAaeOJTdhb5FVx8RPsEWD6Xg9SAwD1KmGLmHonwratz1FI/bFk8VRJdc8HpAKTnoHGwuaoeAVgRfNjxRXQ006S05hRJZKg5FpZBBzxXKmoW31fUgD+s5Qm9eda8Jv2HdOI9o2Oi9CSWqjNfDNSTV5Tu76h7OEUwg1SqmFlz2liii7dyJAjXRT4mzO4wDOaJ2/d9QQumhH6BOIPL8/h6okheXxSfHd2InRdQDb2D0AbZW26eDYzkZINqW+UvKKvLNzredbR3qclfmID8eRXX1KChdMseF5MUL3ggv2Y4PEZOa4KFkgZW0j6D8nOINZwylIUZlgBEKM5C52je5VHU2UfTpJaU3t5SItKTE6pOIUxUdJGOZwVwHh8q6WtkLRSCZB2Owb7EyNzgtXekKg8pshzEQORmLRmHmW+gLGUh9Q1XOfubw/9R325uxTZTGonGC34rvoz4x+Ez7xFNXxuJSPLVrGPeYfuBdprL41ddFlUpkzgqtmmGsLF8YF+cOHf09cyB5FCtVT+ckHcbKlg1YZoG1E1O84R0q3vAGXCVK2Cp67GWP3buyM++nI9D1u5Tz5mwGkjcn7qQoKxHOKGtHZF6Q+1oxCciMFgRaLdk0bksb0bkGSv4mtLbYRjAl1cpF38gKKHjdzHFTe5ekGrrOJ8TiExZRDz0V3yqnlcPc0xRSCm6sBxzVL7+hpdLE0KXqP6egsZXms++iNewAzbieMTdAT+PsEufuKJfTp1No0nvPVzd78u1Z5P8wfeug/rvEXqxlvqk0JYaYgPesFrjxC5dJ824+WOdWo8lDGx7dektNJMGRIfigjo9q2k8SiyFU2eGroFNpb4yRlWqnau5zNKU7/7nwt9Td01DkurarWT+KKxWCru11l33ocZj1FQXoidzWariYQNpgtPscKTmZZZ5pJxpDuChqpgbO4HlU32AHpKVsmR8yyb0JdzMJxFJjW21aRf45UsDVfK8PCPXsRYcSYPrkNEyeDUOzH4C489dV7mFbUb0zG4ZCplmUw+MI5+Rt4C160GtxAc5nxe2HYGVD2QXxMP0Ot/zGWFFFJE4WrzU9UVEnNgZByY7UYlkihxOXt6lEcPuyKxMlEgkaS1XRxqnJTSDdM8hx5z/LG24owBwzmg9yI1gq0daM8deEGw1god1LH0n6HW9WjqvrCR5NZy2rlOPKTtTywCdiAi360mr2yK27LuToeNQQonE/cdFfvXr4cpKj+nOV8y8HKI1kf1pGkSwf55C/UkJkVP5Q0ZsmWYn/Zi7VWckHHhZ6m27coRzPparZMG4SOeW3Ty4qKJbS3uJs8MFgnKXI/n/Hc2VA0+tWSl2n/4mjpqLqANaCrY+Mac7dygIOMrNjKMKmpAUee26HFOYjJK6QQOTIPfiPZJo/n02LbbNJBdtQqbJPGUDka00P1rV4KT97pJKsbhbEB0kf2DRdT+dATRh1lB9vJML7VIeCtt0LRakwM/Pex/tXW73iJSTdgBzBNX1sBnmauGxd6txw3simbrJOSk8foUj5VaAFLP8ghczbD7igPTHOPjC3je4sydqzodJ2xUrb48VUFpWvS7Y2lSFQy6fOiIz9JZvEo2CBQKVCEpCYSjCx/fzEzZvXlSTfL5WS1J/lI2iKcFf2WwoZGLieJ7K+VOojGe7xkiECvt2xtE7hAZdPfq5GNTa8S1t7zNqb2u09j5cmQRuMxvwgSol54/ktw/3ch8gW7Tv753dSGh+TDf+QwzM8g0z0C/1MYINOg+zzcpWw3bjtHibfDMrbQrOAFUxWE8Zcj54TC1eyj5MeszymsS+YfZnaPOWg/Ik7QsT/Z18bceK43KswRo8jNn/7soDZCnS4D1Vyoo9ZcGHcsmfw5+zYrI8hdn+nYZrBzndvMY39zSb1kOX6H3c52z7bb/92n826HpO2OZ3J88hiOgh/aqt/fpUPp0p/2l+kfTIT+86m8GNLu8l6AI7lOKaHN5tMhaoizw56RQhz+k9u+8NwaHEHrvJx7ldR2UDKEeGbx2hOUDi2MXO4RtPvjEDr0S/CsOmHu9eHeFeP2ztjfTLPb09xhiLz6Pl5e0IrkUz1E0/UnLMi/NJ8rNkcKljGokhVdi5Ki9gyBzchcjR7I4jhKENRqqtKwmEy9fTWlDngO/cWntHveDEhY8Umn7THVIuzQM5y1LsQ+azWE5KYmSsdZqpHibOqb6T3B2vPYL7k2fFvMkIqe01GpzkI9TTt5YGJqGWt+Nm40Nmsn4K5FWkLCyttIigiTh4P9QGy7+Lr7UPeNLe4aAJ5LqzK7BavS76/DrLaLmxu5UbpKzlo2zSets1xb8p0YocuWJ7QbezC6jRTZSLJqoaMyQJFABe2RcSqCWmrRq8cKqkeFRZ73MTx25jlh3oNK6nMQe3q1tN/8Ikxr5uA6WOnU+9jrG4QP4ggVCkyMDbsx5+WZx1E6j/W7Mu25zBFX9kuu9SqhK1lWXoNYLbfEbXQZUeTkvakgtPFrbeJ0lbEVqbBlc/etqTaAVlKU98+1Xtt1Ul22bwj8okWGfO4HL3lgALuGR3c/VvZgX/1kFP0aOUevE2uzQSgl1YIV6yPxcf14ghiWEg2X5YUSsQAabA1i+MnkNOOsEjMPID6xTho9WjFrgXVEMAcIcnZLQH6OIgpTamjNA0Ef50rndG4jntNl9UcVUbqQlVLyPEnf59YlKtUZ1o//DWQDT4xdzklQJOcEFrkb9krYwqWprb2cx2nuazqmCv1xXKd5EqazBRx3NxA4CPVZYckjcq3advAg/0YuFerr6SbQ6b+qu9Ej5Hao1Spy4eNggd741vIhuPSLxSM7gKinLXhTiN068NR/Ebelv3KbvbQY2/TNJT+8IzdmXrZrvQaeUx8OkoCPot/+Hzlkr42f5hj+RJ+A/u141Mq4n3SLo5ge6sLwPXgqZbaOeCgFEt/iu7oSLMCbsi19QYV/wOWWXyT8QosNZOoqW//qx0w1DWsqfv6PYrDc163FEMfi9zrfct5/ta2FJ4wGflv6DDnRwvbx0N6XaeOPKpzFxZf5xfcIAzMGij1he5N4F79RTR8/K/1V39+tXcx8oA4ZXF0qV3+j/JoFd0LnKPfVx4QiJT22A5CdYGig34N8Zvc7OfjIy76/0I/LNTkjGp3/Lf0c5BjBYpZ+JEeDiP6QeB3y88F3YfV37+60FS2OdenHTBLDtcKyp7F/t00ze5WfReF4ByOgsJXJRDKla19sXyUctEZMyek8qRJijdLykiRf3DaEFS7L+hkGRDjesmSejGQLLVugM+bbsUuAtw35V45KHh6QW5MTWw8Mp6+Eu5l+OL1l3BHpXurUrmDWj1axzluAEnqh/+uqF5dXrbbDOHjvq6V7KoFBqyQMj/ZoytAL4H8VIRW2NXDl9ypmBETDOkcsG00/XvE4dqXtXoftF3NaT1KG2FedoCYZBquaqN5IP4ohEViOARElm8bsN9sO/eD9gT+qRQSNK4Y8/mhr0QnWnvYhoRVXOxfsRYIZpNY9E92+FtQ0PTN+5lpP3Hyq/4vaONA5gPF0aBlXQNE8mERrqtdAUGLj7y3YB/MJ6RmTwxuapzZnoitsldirsP2xl8/lJul51ER3a/lXRJG0K0wrf9qWF8uxMKr6jyqqZxm6ToOEiGu4NcnEnOD9Z6GIM9ObVt511/V0acPMJ0IeaYy0/08/w+LPyioGGtvTMZaZ6SW57jx5KwUQPTTRnitd5H9d+xw6Il7PlZ54vpRFUfwsPkX9Ys7VfAf0TUeeCkGF2dzoQQ6ap9u4u7n+CkiPy9sMS3cXtsL8xVn40rsB8yfcFTXBjzAwsy/znVIUEO5ue7O1P/FnHlrYjMOKCHwlMLMiVZ+zlYVkMmfburmlNIU/PJpOzSnPCB3vPPHipJ7YxVnzijRjknGGP4e5QWKYZTAPGzFJkpN3afM60SMAW51V6xbdRndR/TI5h7zyJinFTtsafU7xasy537/baWlVI89Jq8TxWaAljxSv7L12O/rXeU1XYZyMRmy+Wk+6QEhLVRO0bX9Cg/LGk3ZgZZmH1X29gwOSgpvnkfAAijXLy/ylGplEwHrcb0tdDKTH45LaGJVZZMAFm3uYzaIVdr/tdQ9ZEGECcVE7XCkMZ/eiAdI2mmIyPvSGKbB81Bo1P8D/5yp1wA75H5fNnxj5BGEvkvvg92GhAQA+i9dZNUVmtbuNvqEepro4XFHqVcPQ47lWqJzDvzEN7mvOxvpZXI+y58XR+4qiDQBer69cG8Y9ukqVJzsXoSzHX4G3bElieWTQbqQZGcDZVnJiw+MpaKfIeVkOZv2Zxo4QyS/LxTom8vI0bgo439HjDuj8ZDc2sV6bx9PxQXT5dXWblH/AoZy+D1FYUhpuJvhZSsF06/X1eG+wmZ31uuY0msWvlX4eRz3NkPleipo7K1HVN+QQyKhiNi8AEi6dQFRBSIeP6RJOs19iP3ai09tbYsNG8rIqjrgJIwFHnutaulXPmDX6J++0g/+RljmKN6AoFa+NJvNxPiOjuRM+FsSXM9FK0KXLPrgZHcVOOdrrgTvp22c5oKv7+7j+IKtsG4/x4c16yVcKq1lsDq651+kDVbkv/CuDIFOopYzPyLkQwqtpyybNaLntO8kDlelAsTn6YXKrTG+sOtqAPQ/oesIrjDzyP3iTKbFGXr5a6jVPG0df71WDlX7emH68SaecaSsea/nChRo3/eyY/mVQ4JEeg8RT0bqzJeVuqtK744Mq7eiocUZMPWtJuGeOyQHD4wh6RoSGT5PiLA7g3BUxHUH2X+mSnJfxqKTlwvBqmDpUBfawxcaTRO9rmn4SZag/Z94hA+PDBcTYz0paZVDgkR6DxFPRurMl5W5GzUhQeCw0hm39hs9eQlpkNsXVNPMI0j7spJp9lWJWczy2bbOFRwGLS8WF7K77skpkp3G2EhTcmTaXQtIq0jhBx7h3kgYG1HzdjhlMUPbP0MBgBC83XMWiZg6eG9wvZ385yuPmM/Ljl5dniOF71O/CDFc1YTI/fia33Ykz8+CutheHLbLGF2iOpzbGGkOZR+f4jDUwrSB6vjhyeDjRbHSqFY2Ia7nPEoW/WXEN/cU4y6WxMnmoJFWtWnlmkpf2Qw9v+POr+LZWqZ3BaMiyPTT4i/ojLQg19TJFIyp2oca8UUSEaz+wSzyH2vAlHQ3YJ3upnOmw1nb3TimgzckgXYGGDPjdo+3ljstMYhgsrVcXX57bxMOfbjPlz7K5DrwsPW4oyDIPSgabw7pmdr0uj/Xfwta67zFhndu4W4uEdoehnh9BGo8u1mM9otiaFXnoKDppmDs070I0yqfGzG0HqWDOJ/KA9X8bqdGMDjsP5fRs4vksXiF1xSGwUXIQ7tTAF2OTaQMuNnNKZqRYchQKgSll2SBMBVB02OvxRHs+UxnvxZnNrp06FBNVWWDgPxDqE0O7uM9E+FIykbDnE8Z9I8YrMkHeWlUZlwhkV31EbLdKr2GF63nYsl+SGz9EkdWoEoxStHaoQZWGhw4MPS4bMwrQE+XMKLs1bpdkCUIwzdfF/KJkRzq7uTCjERyhB+t+QfARlTlYwMl/wj1SmUB4vmOd5sJtopyu1K1xF2/1ynXdksCsistQtoZwlTIa7L4SC37S0y7NUIp3dRyESeCmadxpCDDinfXGDiu4GZcNJ3j+pTgDLeKNmHwKDppWS4XdF2vJAlr5vCxxOA7Kbf3EueEf9fio8mm+dXim6cJb4ai+OURJhJwH/b9Si0kMWZRc2/0SpaddE2/I9doRi0dct/ljaFOQWXGEgOd3wWTiLPZ8PaPADf+2ioqgxVkQbG2tJ7RKtYL0LeZ5gng9ZH03nYQqbGDeeOzY29Bq8iTUv7JGLo+CUJSWyhp/mU2M843Oh9OEp7JjEp7uKEsERiWflhSGlOJrcgaqfOG8cPZYjGHUKlHFlY7ZjOpty4VoqFlXTDj3AgPVMZ2ckzECye60j3Tm4ZSHUaRsAW+c90+2LAI4vU5cgVgfEhyc+gTppO5pIKlpiuZLS/OMhbAOzUjauilJWOb8LZEBj0Zc+84wWy47wpnG2aqXqn4RP1/n2r+wdfVvnuU1pawLcpREGdLAEci5tscfFeQBD6L5qrH5aKYuVNZwjL/EyB3mKG+n2xWpc5Q4usAH2/fZcoVXjrRbkXG2lqTTILxGikF2mJYOK0DLy1RondNqIB5XFBnSWHA6cqTVYcYctQesPG02gwwEToQMVClX+id6kRiMI3ruWlbnwKNAYAYNA38w15FJr/klhO8AvYPKO9RLG0Vx0v5qg+qE3HWozpP1GEENYjDviKBMxjzlE5fQEEqzdu02dAEailB3Hjs6gl8MHtzAwEbpDca02PvrmFnsCWHFPhPpuWngY+SCg4HjpMLOy5K/Et7dSPpcM8p6fKapMskkXCGWgxEnNVhpmYqM/WFU2V8Wdu6TbFJDW2CWHny1VQwyvmN7UBQk6i4PSPoJS8l6C5qlNTZvqr/QcjlPrSyqoAe7rNoUBvfgUepzOc7omTGPB4eqf2L8IIt4ar/yW/2U53K+ytlnINvRnfIi8EAE0EmwGwNaNbHVq4NQmY9oQgeS/NcgIQGGA8ox3HoYSRDM2NAYScxkDqQDXGut270+CEyjEZ0jyo4xelnnPD//+cdDVb+3zvgdj7OO7jzHFfk7X37ejdQHt9FSoFSW2jTMAmnwEmNFSJsW2thvde/zaosFHRzAhMlUwwIwxDo9fwIRENu6Bkn8MXg7oxYLCTV1RCIIm4otaIsQWPtubBMLnG+hoQgCTCvl/elo0gQ6rOggmtwg2/TSiJuPesmvdIELvrrFExRVjfIQR5KeIbB6AIV4HXvoRrsiGFs7FUscPd4AwJHaWY2QVWccYr4CXveBNfuLfFoRTyvxg+k758zydYY/NZwnd+VhaQmvFckY5IFFBLm8WIH5KviuNRdH+DqqNyjrwyGBEiSqfrLTPJ2bdj5ljRIcRkPyKQ4Y/VXxVnjyF+ub+h1jg5FA0mQSLJjmgvAnDOsln8px0Y4mms+D07ZPIU+UIZERFzbSRKwRx1C8T1pwr8erd9tAy6QDkLzitLBkwEz9a3y6TvYzxCYFxpOE9ONsyHICdrnXuK20xBDIFVvxKyJWbZBCalglDwfO4zvlihLWEVnWKOcwpoeda0HMJnYzts+Hcm/oUJzYOoop3SwXvKkiGkNRYw5gbquscWWZjfhMHv77ggJFhp6n9vqvrWZ/1Vjx7qCgiYN+X/GDOobsixm/VL0bLKCJzwtd8EKIc6J8LBR1VM+q0d/gQNoZWS7abCPuvRufmR/+97M2zOIh6/ZWJ8+fq2LjJWON7dGwpz9jaeftDQQoeRSMs+ZOSwVU4iPCnvRghgX/7z3Tggu2vZ2d3fKOuH2BRGT4338pdgTtE9BPr3H707irn58cqI2oy0jltCJR6Um1s5wbrLPd5p5KJc9LiZacVtSZn62oqxb7CBZPTw9f3eEaE/kEZLzc9IcnNgBSt7sd4EUcXBxXrwV7yq+ootmKd3egIPNPZH5Xuol7TF89bh1uGt5KX/UiPDx5XR1786S8aSv1xBk8Z8Domqqy1ymKj6qVQ+ls+npynl2UKkQRC2SuLpXySCMPCwn8W4wzv1WSYbDz2HuXTPniVOdOIx0stAmBS2XJBW4qK/IgI//r5ZMqB2lFvfE3I8ODX5eWcSo0R1eJf/HmrEW95oLWX6CuFlKySyKmZY7LbEsfin8xTFcsHLRGPZ3fHahtwk1xc/aXKZPWZfxcq4ydySk8BjXcI4ZW/UwUQsmT1uije+qxYx91HqOVWAc5Lxsr65wmThlYyThDMKxAMzV2HsbBTKN6XGK7/oEmQfkgqjGUvs9R0B/Lnc+jXLmyomXN7HwXK16tfHpwTZPVe/YqOAFQUI5N+M+GVYuhM9gM2nm3AoH2AwjsupCHncF+eu8RkiSxNwPBKMNXMY6k4diVJlcNrMfEsPvo+IybbUmxT3wIOM5MKzp3bTyFosFymoYGCKvCMG8wBB0uxnnC5ABYgWY7vihHGQiangdgdZrMuC+1V79ljk9mPSv9nIC12akGfrXmtGV4+Br8H9tDnn6h370n/HI5ooHVWdQjBaixZp7LqKSJstC5lJnPuyx8GHPsd+cW+/9C6xdg/gz5GV2u2+d1GHd2o2zlgn8uFHrbPp3OkwhOYKDNATOIPMkc/FPhc7/+P8tY0CprzhM9QZ11Z6Mv6VgOSLtdbybH0y9iDQ5+uCaH3vvZEi93ZKLwloZFEHVV9UKvL144MgRVr3nJu9TPYGACa2YEgqasWA09e4ujD6rpr4l2m38iW2GObFqn9McJ35x29tX93TXHtAdW3R574ejmB+bnPjny6CkwCGR84t0ZaU33XZV/VadrWa2JVyVbQ1rg+Ugd6ORT1CTEXyaXmVuHy4ctXsAynz89bR1NXbopHJzKpVmZuJlsGelkR5XlibtMfUHdpfgn2C8kvxDc2CwVHn+AjajvbO2F5PdmzVHE93iej5ZbbvEIVXnDHKftEgeDkOLkA/BlaSZpgYLY95lvMG/+9jJNSxcIdBmUaOMouUWYHlTFh9PSlHgHRZLuHjpCKfK+ogPH/7L4wESPCeLwfm2ju4bD+olGZGG+Ul05Y8DayuiDX6NnxthQBGXerenJw30qABD9Nnvp2empLd/S0etTe2sZRr0I0uwkc5KS3eqCuU1Gdt/rYeHUYTCSDqQBLtBJuCXxAq2l15soevCXluYk+UKMycAxbEkFfPW3vkizmhYhdo5ofRH6XeNoOlwfpd/F2f0tXs3BnjrtPXagtka2fzfLYPyLdCxfUmE0g4twtRGa1JtxCf2wwTDNy63FZ1iTvklb23cKWPY82eCT9QEuR4/8EsmvPXdYgne9mgdoh349YqQLhDn4WaWWWNPbDWR2bWBi32a197NLWEyn55P7R4evqL3RpgOpXH3LeTks+089SuuDPMAkyWCBazxEa4SN2QltBGFbxiDe8hp3nWnxNnE2f+DSH4g2AJ+MxX+IQ8GlzPhQvXLjby/biBVl27HqKM3RfbVsHGn/BQapT/YA0fJNjs8uPgssiSG9RKeJRDpi62Z4F/UqPZxXihsF519sN8v0sTlYbwCIa26lz7QUN0/O6IZFlJeSysbr2N9Vn/Cndn4RY5Nip36o0e5qM4OmPJnjjDyZw3K8bP4CMU55pfUsqidLnTUxmqz6akW1IAremOsqCFjwJbzLwvHYHq4bSPGCKm1AwilW/WBKBuow6xZ7MfalF18vAiZpLGj4T6VcGlZbImcsO9O66pfIoaEQ/U9qPjNsiOPILy6GZkZWn3+x8lJd48GKSAUS/XN/KaZWV4sWVhc/COy97J4cv167sFj/9iV8JPqTyNK9NEdCx0zdjHjuSR775wIPLM0T71R21UqY0R9CV0y27JpoTMgqs0aaiMkksRFLZPE0+tW9cZmxonFrPjnuMjdBil5z03OtDrmeRcwi67giubq2qCNi5TW8DUp8OMf3G1G9Y/WievpHwJ6EHTkStwMOuDzIZjlxIztZokUwkSC/+K5N3Cr2gL5dQjWxtInOR0weh/FmiVu5taBbYnhmjFwf9f9EAuN6F2Yz8XqpbBW29FXLoRIn7+setFzVHXq93GjrOQ3sLt2p1dgAPPmO356ffYPY8SC5agiWifH7PrV0AIaixFafpotW75PbzOJj2wVauOerpDCE/X6npibXvrmXXVoRfQIrAP7BsVusmd+IRsn2nPjkmjPWrtAREoFAkAz9vC8DJ1WFBLVAZBJ8xJqK6l5nJ5hnahKxD73JYQ+ujTRcjO+HmaGmNQ0T0J7twBqTBKd7oVW2jTpLi9Csa61qJn4xSlmbPeatpyyaIpODJ59xW+cOZyboK3P1r5iuDE5cQV54Mv6VB8JMqo2CfVSY/UnbNiMM9oCTVRpPHXtNN5T16OXJ021twTYY2K/qrDISQc+9+FaLB+Zac3bMnMKTzphIUBw4NHWgNF+oEkXPKSHLYcOfGFWWEbCqDb4of/qjrnSgH1mydlHTLeXcqf3wq1GvJtBp/XNUQhcS128wWsCocayDuiKz3YiuIsfKS8o/m42MiLQCOu43UdhgGRSvmeEsKVYZWhXzeO86xX2NWLcpM7WyJLD1NItFYi0PVVXtOA38e/BW3egzyIWWGoQSiMr08vHX0mhWOpjKBzXhv4pvuiIhAeWcYDG2iJRqohNxYFl1o94M5KPKsrhJgxBV3FJr8A7X89qGUzxAl1wbSptAwKs9ZMrlI0q7XBfxzhmijNi7sVrWDhNwZwi62EcrkPvgua+ddo/cNBp3lPV495l3pqS6IeRbFLG7fmWUQ4x30ZP5kclq+79XXBts+gKcEjgJP1lyOrK+stkIq5Lqx3BT/PiBE0EKuKXC6XHAwwXoV540j/S8/NCyOFlsp5CQ5YGmn23YW9c0sm6iodeUn+6MGI1Z/y8GQLCyozGErrEBa9wzqOyt2rq/sZhAs3K3BCCAp79HtHF0d1qfhGu/4K4I7r/KSelQOTt0MJVD4WR4g/2ZgklxNVnEW/m1s7ucuPYXJZHyyrFrCY+U/wgwGTa/riY2zYRbuywQXgb+R8ECPvzRyLzzhuGSX0KhvA7JTjC7WoWf3E1ObJR+Z8kxrUw/G7wpvfrd3a7+8qGbmTrj4Bn2ZXeaSgi2CgGTbTi1a9TidV3BBFstQOkMrEl/vJjYlSTvM/8liKe8yeVv/Q1MRaqy0WvdDY8Fnuqaxo8yxMLxXP184lI1e+0SqXJh5/q/RPaiqZzCfVEXO/LX6ZcDHLNKcDX20tHusd7fNf91cPuYGGXVY9IFLpp2L+PjLQlSm9ZikIgyWnKbqkFMQaWUUIwrL0dpFZuWQQEsDXS+HSrzi7+HDPyiZJCWSI/z5HvgoGTtexOERR42Grot+gX0eD18dOrxo5S38EBPmBQl3DiuEKMnxKDsBlZ4QnTb4XKUUKdfLXp51PNEVg4R9PtsrNS2xJriOc+Hudps6nqJCwhpjCYbt09TDRc6+sxIZU9SsJcYpIg06V/D0ZJkmeMvRymBltrjeOP1vk7a4mLJysiuOOxkmx5MXFpv2fvAivbfCjMKm0SIE0da52SR/Y9PcQnuwUkao9rKlEhpaUN98vSkkkygeNJzucSMnhgy2AdkyTXhLT6A5DYBzp480tpo8/lM9OutD1aQZhqO0cgc1xkp57goppLQWArx2gHgEn9YAPTgt2x3JR4ExXu4EADv6w3/0YWwcg8Xgrr9altPrkE0flxrmJHKXL8Z7cxQglsm+axsUz0ucRSaGbE3GIlocMtwtDxaTICC0lGvtn959Sub9rZXB9H+wqn3ek2Mla12LR1YYc7yiFNBSLcKZGB1KdzFkVF1s+gO1mmqwmWrYjRX8omvDhk5ScGn7YDM4wWHwX/PZmgJvLqukAXc/fExciqJmX27eUI/JNow2LHXhlQcY3AhtgulcQeS5km+6Y++uaXA9CixW1Yv1SkSpMoMMRrjGgHthL8+AOgbO3dP/nrUjHJELQWO2X/lW+nazc4yc9rz/YwZij75vPg7G9/rgjo4/0ihWnpd/kBnCX0J22uwowHfC2x34NxJb8jL95CDpitJP0uraYQr6cljo/vjzNE0ys/YpObRr37K4mFQaqAeEHcFaTMSqexaPjwdt0iDyutdZqNGKeSU6sT8Suk4+uONnMYL1/kl15BwUxNXrv7KwMyeGlbIdDAWGExHwhg21muQs14/Ek/atMn3uHmzIREMniIolIvG7fm4tzVkigx4A66e8l1fhpV0d5LpuvcdyR207HR6GqUXEKAIvklfILa02sgqVM7ZfNlgWuxTnXaaMhSkcmjtQHZW3ZsG7Z2RRQ7a4PZFLRCsQQtMkXlm7sgLY60zpTPr+SiymFrhaVJwURykbyF6HFMTPDZ528uxrX2qcRSTcPlZi/Kx8II+NQ/tpfmxrQtlRM2azNkOjouAIXX70x/ZT9efZxFaNo/d360/reZCqEahgWg+afhrG98kTYkA7URd82TyS+k2JGAzwTvHPU4uGVN0oUWZbefF44/+Uohy/EMRmuini1mPIgO7oFCIEXbzkXwrKiWkCnYWo2Vw75/yBWgZAg5xHBfEhO2yghIOU99RYMB8rCkDjEgTaMZjXoxQEIaRoKNkOyLwXh5Dgb0MWx10/gm3nDiKzkLGhzDtfj8xAHa5lBQ+FEdDxd4jQwWLE5u0KXnRFqQBJ01Ob9kLkkeUZ/FxbiFRmzfEWygMTT05TYWzEIrRrc0oLbxp8jPG6mwNYPtcUppja8GH6QiOp4cnIK2e6Gh5hj7NfRcIq9NliVpWttS6wJsXXfbFrV+L+EEmz58hTMooAqd+1lzEPMRybIt4nVGp3EZ4uoGid8oibtENRBBxvcN24ZXWRrb/MwRP5WE3obuFj4wdkxIISQrc3JSDkQnlwffqtswZVCL7lPfXU44F4yrLK5Q5s2gL5s/04VaYyIJX/HZTHJZXRjXaLTRAKYLZO9A52ZMXQTMtY7WGnP1Rn7zlJCXlIdiikKSP5tmXJq+VhaB2TqQT3arcEpL+RhUJWjXzVIDiVTvWdQ8ofEMZRJy1llZyhSX1W1HZRa1dwVL2xUPkWHRwFCvW3M4tfB0k5yAznqfGYkyDQdNWYVtPK0b/ozfJEQ1I6IDpjoeiqlAZm+g2HHHLXbHq+GdGnCiGkMiR18tUzkGxPb3rMXiwocEsQsZsKchMGWAktYElWsfjlgzncoSvJYvLNbYKLNjdgvakI1vSLjW8rwyZ2rSJ4Ou1MPeM4CJLhunJ7Y3XHFTEGjeWkWOZEr/MHSPIBAJhlUiLbanUs0mGUIA3JEk31fswNUnYGaZoNW5ZJLdm2SChIJsGbAKUqJiKqi/ByzrHfX62m74Lz1XEWdPqax4Oivvn/uyF2BM821ikMQSE2Akk3jeMADsYUMUCSybn2u8M47YQXwjGmlSD07tMixxDcpxlR3Bj8MgX3GYUElctt2ntnn44cgQjJEP8tswQ/IRhyTg12Chmom6LtNGJ3xGaNBXziWCBB/F5V+KhJuopDQz5QUEUUUuA62rp0V0B2grmhmz2aN03pLD9BYsq4GtVecMxYOKUkJXTWSNycHJlGZwZheOqpharSzGrsVDNMmkmwjFkdmG9ojUnKIEyCv3lggd6MhqNuZoAXtEXCg3kKlTYQzrn2iuQcr3eJ8J1NaV2jfE/U7+eQ7uN+RDdC/uRsuaj1iXHCSaHyk0gPyTDOAWemohaoOGe4mhyBruh6ciGdaGbosGq9GhF6Twb+xkOEbOag/ySI6TMMLZypwzLpYed/FPJSurA8pO89tYoIqZHuPnou30mBFP06h0Ku5CTESNFrV8ORyNmC/9Tu8YPFQbjZza36r2uM+FKilINV62yjKMUaNPdn8nQxqwNQzWts9rRib4ONpMerqSv8bYISieN/GeewS30Ffc3MgUrZvP2Feyx6Mf2QrgzEUxxDQ5W91jf9x1xUEKp51MYulisbtHqiqpXPc64kYOFlffRfY4B2uxaYhOZ5PJAq4fzzv+u0Tox4g5oUWA1eSqOCpVQEF7LXyU5qkfUN/K+cJI0Y/pUlgoRTyyin9BeRfSzsLPbLZgiHg8jvP8G4dgCT1OvXpcyPTPmHzQuNyCBxF1x1iX2/BdvmbB+X71kA6+KvBzd+uva0zeVy9CPAjjyoCFbQpSpWb9RPSzq5Zy6cf+AMWBGMNrUc40k4HnisWgL8bRkm0OAA+P2mM40NS1fjn/89/6/GomMtBYBeyJXOpudpLEvaSkS2ARqWW2h3FwL6G5fEgLOZ0wuROoqP8SRNcEEYzlRz+UEv00qQg2Y4UwqZTm6ZWjpkJpWdZOETTv7R+8lbG8foGCXTUwSgQg0D0iGGJYiTKBLMMrwRY15c4nokg8lYTHz7kCqIo6HEqP+Z1xeOAzewfcldgg1loEPY1bbX6FS9f83o6F2GfpyO+xPPO6CWaOIL5GjBpSbd6KXV1cbDQwc8xgKz1bbZ4aXVnY7PviPxDFXU1yytOBWVDTMsln7EjmDVgJyWgniHmyt1fzycN7qC1hWUEWTRCkdRZ1QKz0rHm1li2LqTYNGU4JFW17Zn8ool38oBCUD4ZLLeFvAGC8kwN2JQySc98nb7ihYiATOzX5H/oUkBE3BWODH2MKiFet0d7dZ9pY/aiRFcjUnIdmlyXedsGEQEBpbzPnfO9Z/7fO0LihORaTpK6kvrzQ+zaYLXVYzghFJo2WYJ30HeZ80LepYZD0mKP2R3HP3wQ6X8fngMXhC9HzxUsLfgt5H/cgTmlBRtWU/Z9L+UaNLu6jpydpj/gch08Z2OpmlKTvSVPK9gIFNX99D5zIWYc8k9U04SODE6kywmQ9SuvPpSJ4k+aZd/7EpMnp3CxuSpazbuPA+pn5aNlZYMlaa1NDy8r1bmL5QVpwIqc3DBoJ0Sz3l/Mw+CON52DvP0tejAxGGq/XWayxZcJ+Nea6/KxHRZcEd+IZrEi1Osgk8daNgVAyAVQl42f8EQ1Yc+TiIxhU9AhppFD2eZzm/RSUv07I7qStQZQTGfBr+BfeUdtSQSPzv20Sr6ChOOnQzwA5wLhe6//O5BvWqRYOtMUK86Le+DKBXnAkTPYsK3MlkCEviRwWkGnf2XCZldCWeye5KxunMR08lfhn+M6nHcePpk8Lz2VE8N1MiVu6YSnzD5i3dbSZmLu/PN8/WD0Q56MRLInatQPzH36UXQkTfmgdUtpdxIuGYQjR7CbDCNWa67+KxDqUowGEiktYk9mKaXMriuGwUtSpC6CELMWjsElq29MyMGT0dDcdwxjVTyi0Zh5H/oDbGFRso5+Kbgw1jLfMvEH5cCnH+GbccffFE4OpWPQXqq1AVKl6fXfWYSc4Ex301IEemv8HF/+HEYCEgRTknW7v0t9zfq5euhM9FkODCTZPT+W6X0L+7qONixCDk9z5Fh9JHPE2KCPbcSe0l9ZTGC4O1CD6VelMqtEUOcIcfpZHNWvYNvwrjVdQZwZdhOyBbIXAjji2De4hqyc4WAF0HRQXKJG6dP1wGa11O6WRT1ct1fIL7TOLxola7htbgOf72D1ua0uQ4GP5PdfeBbcEKF+YvAZpqR6zEkVjcAYQXwyRwkoQkLIruR2mRsJSEcUSJyhoOwaPTxmDjOt5wbBi0KhuHTKdxr3phvQ2VtImTVdN3odRZHV5avzvg6bJdT6SgMEqa48rzsxDr+FUZ4GsbiXMAc9btjJizYo6JufPt9DXpZBU6lk11ONiqVJWcketgkupfu84m73l3iminddk5pc30EHsnjm4nBb1X5Sg5U1v8ObIzQRUABHH/wvt4brYgll9oDuMV2uvaVhmmzXIR3BV8p2xjFIwzozte7Dq8Qm9jLZZstjrDBxzForXxwg079bloONhCebkyrE5Aq/zqysJAdBJxGWftJEhwo7yLJ32UGL4Uh/m4pc16wVgBRB5+GGDiBHfzaYtNcuHSnvBR1XntH1DIbH61qVCjd01NJC1L2HbcySKEY7oyPJDawmcV8ev1bEioeOHrVXxEMfATzXWCg2ei7i6KN6d4WGn2QvXyBR+XVus+6skuS14WkCv5sUH6PN3B9Xdt2TVcN4vkBi4y9/MSWAY5fbqQok1uHC6LdhidZoo1mIDN3XBcYytjfwKYkozRJ8psABJcQW1XVXQ42gvsgMuF+kfCNY//h87zGzWmcKy1mm+8SXsOVWVmyBpMRXDkItFX4W4Ba1H5xMLJEQ83sFt6AeIGS/0eoQWeybodmAeMbVTQ/kdfGbyLUR+mC6tqF6DRabo8bhUIJu0/aOP9sinBYfzIVxAJHcpslVhw0RlyKqw7FhLvP1i7LpH7PorXnywKJQ9eCRh+cs3GDkf2+vJ0gzV8Qb2J4wR2zOwAy5Sxm8fYrPNzT3JOMZ9K32X3GWaNADwb72SRPd8E+4MFnaqMQEbbQNjpxqb6EbQz5wsSsyoAb3gHg9RahbZ5x4nuuifqwKMTfwS1JFAKXholHbSrDwjb83tkhAaNHcBWLVstuiCsqBCyHiRLXagU21WTMEr5HYsLVkgvG9DlvjtSq6UPctXAp4spyWE4IlDsea5W6ce1cnF5VzMf5JySlnZAkzACaX6PrPGyovPFd4TRVXQzcqPWnLb2A/6D073BrRO5l5l37j1GBlUTNzYa20nIfHZ0VdcPLaTStCR3yW+O6xZv5UMWYfVu7JyFeHC/8ouyW7i6vzvcFpyGsXZh3NzRL5VAv/zONwfbA3RbfaAjElr+GBV0lGYyVwevxDdO1SRFk4Z3/24frTtTzfohsXwH8z6Yj3jBZnyxHgUrtdPvc3I+33S/EV/Rgx4gaSvXl7SQYlBFqV/gi2KBTy6k+8XtkyzBkxXLMou6e6dZeLsF2eTJAWtjOgkaYc0Qpuz4MDQc6BnUZkA3aRqwFcVxiai82hAd+quphZKsNvVsi3Ful708Nnw70AuSczHBMIACpA0lMBQxE8BGbVteL+DcMVvxw9XsXYXhPKuvyHgCnEx7ubdLxFZ/tYFw1PHUW3cVVsaoorKRRLi6K2tfIye2q1dhM+YseAdLC/BV6uB34BltWNphHevcsUawN4a8+Uux+fLDIrQ23oQbDLoqF6lCkoT6EeG0Z3PqzpdjwhewdbaLpl8XfBB0KJ8PjplDdRd8hLc+6nS0nyAmb/YtjMMbFLhHFIhrqEKV+ryGcRy3nAXCHp1xyD5uCnzyGAZUGCXGObXkZsaGh9iMAZM07JAZQeikEnXoZ2vXVPRO3nJ+6AeO3g5UCxO5WcQYhUcWuvEM+D+UzAvh0b/aBcN7Zb84s/+JV5zzYqn8fv7KkSCM1MXtp27BfABgiPCwzBDHwMJCqQoERc2VEaWuBuZo4TDFEuGGRZARpZhFy0k1o7StzM/izoaMZPXRPIHWdEzltWRBwRuGYVrJHMwZ2NjzQIYPFNzTidQ1ui+W87I9MzjEwuA/T8JCqJVMnPumTZlGTI35eqMp/7W1ym5f1LLRJ7XVWWMiwyb4UKKhs71wP4qdFrch6WvACxmuoo1Zprn2Ba+z2lXx/lE9vjAM0InsTEHyTjuwn1gH2AyMV5HNrSUjH22zX9C9n58r/V/fRfxjl+VkFr7/IT2+rWiLUXAPEd3KZrzHnyM5BuLHCYieOJ5C1Fvc03CmmLPjvbczqRt/VLrEp2FxkT2KaKwhuVo2jYGyiDQlk6zCGH4V2KYfZ04M6sA7k8+OVm4isHv6RIZ+cX5ZFR75/PoUaK7Vvx8WD7Zhrp/Yj/cOU7hM7PzQ5pQitj30QwNod0ncwByHk30jve1G+j8RLpMSHIN67JWM8LM5qii7AihUw7+vQGGPObQB5f5iucxH9UyveSCclAfAHG61LxlCLcViYVwzF0NMwRZejwhCc95/4CVyagvu/MWwtY05wbb9OZI1rsiti+UalUG1dqGJ3qzHW7q5GjP3f1M/aguRHuj+Gfs/GWzkY640ttm9iF0Jm8/LfMkQvccRU1TkowSQHEp9VRnwF6knK9q52ma6/tzKko53zSFcOGMha9QUldqHk7ZdArVNu0ma2ZsCindidmYZ9ZyWKMv66sLDLfbpdf0B3+1sUmINGvD8zrSJ+UZ68U1eNOQ/29qWsmz+7lWVs+aeCcPbwlO2EjMcci3elUH7hr/Yo7P4056PXL2I/r9veay7iWa+AU8YZWgXbZYKsy1C3M+ylF3rPLepVWUXcf4M461cwgUSKvcpe7QaaWFSsQguvmncK9QoCBYsntjog3rRtOPfVidQyLzGVIEoqVBQq9boc+6CHPnWzqoiTmColPP6F7el4v92ld5cbnFBzLmVP/x6TLdBp7LUvnjApk3Drph2TZjGoTMi0LRxdRq1qWO52fILuWY0cpx79Yfe9VdnI29Y52+Be7zLhMJpJIq1snzuW2oSMaRVTmGH6YNi2sFLmDy3ptV9nzWL7E8DxEFE/e2GhhGZyYZK1yTpFLNdf+67qTQ7+RYGb9gDP3Kcmc9ZTrS7nqKVRxu93ePe9eFdW88IvyWeLHSorhGqPDdu7A/zCtCsiGSRjsV6DlBWcvY4h++bzKfGkj1QNzLLRx8QQlySuEP7u3PNcdjrnKlcMrndOVcCCY3VNck0HtHH1zmVCjex5OCeURKkdFYImRDiVNnvrh5/Yz0Q20IksQGktCmBv+jspSeHzJCbZQFn6JhFmY8qw8j9cPE6WWLJRQ/xR8/ymjHj6EcvQB1YtIpsBwPjFkkqD4l0e9qMsFbJjy3Zd6yi1x9TxR6qzzdzlP+IbFBg21gzt5S1WZdk8KNt32U7M2vD6ZSlP5s9wJptBY0eQGM5d15pLxiyXdD/fQ3hzd7C59Wfg77vXkB4VQg2D3tn3XEG+mPRz1sZrP77IOA8qAfq6sysfm68Og0yKAdl7PQRv2WZjvKXba6F4yU0GwE3yyx+wINkFgEKTJ+2XK/Se9OKKSd58iTHebTgqKL7GVJTyClseaaFA+kpurZ4OjbgG/B/fTAM0cuDG3jPctJCXmXUPK+NIUbr2oe4U4zryvTE0mnnqhPgt2+20NBE+Q4wWXbBfdv500qEbSFILgKyIcg1+Z+tJ3X1Orp3Ay/2y2WQxRFUgplntcgi7pnsXn6ewvtoUeOYQFve5lzRwDY7jl5jqqBHDDXOHUzJe6afmiDCAzTGSz+BlJOI2AZOs1gv/zeainfxeqzcPsyZ2Q7ApT5TDrI7f154sAjfU2maXjzKebzRWwse7CwzY+r39YUQKg6IZpYFGvTlUkVpbcDHXRAa1wv8gz96C2GsTz4QD6MA/9GtUHS8WHNeCpN+TsebFDFTiv00SCwx6vMVsgPI2ofEeaSYxTZFIdRzwnQwmz4eQsi7GPdxu4CSLZ2a/fB4Q/fdViVLPhdcOSfEeRnSIcZoBteB3MRzhmoarRLyx5H1wHP8I4WE1lODQEKo3jSs6cwhkqVKJYknChKlEmRc2zCPlwFqDcW5EOeqfniNj8OXeLGlmFCsAjF84gZEvzZjX7HqWO2UpPb+4+AX91swkLPXzcHA+5W/NT21Wmmgtlqmj0XyZ1z44hdbDAsQKK13+u2/QIj68MEcgSKUyKUYeJJDHQvLxu6W0rn61VgkHtuEsIRYeK9ub7s7uuU7okeobuD8elZ+ibhFN76KrqAjrx/8x0qSW4qgiNuy1w1dA9mOpb7Cq1jLJ3yvj1AkPCuSXWQYCBt164awkjcGolCWBLDF0vl3NeiKkWzznt1AEk8moStVY7iXTVDMRUhkMU1t4+lo6UA4zVodDLY8ATW3tZFQ7u9tdX1R5ChAjdphNLq3dQ1hxUh6GXq6TKmNrNGp0eS3E91xbhUsqcrPNfDw2JFcHDLyZVZLJVPbKV8N8yjgczNShJKeT8w48/XSHeeoMrCnoXL7IIpFnlpW+2X0cxHO+LJvtdBWndLpSGKgm0QB0WW6HLEl1IhCmtlEpS1r6xfqDp9/HX9rQbDh8RC5WqgN3HiKErEx4+mBZexcZfKVb5B1dBM2zCix8iiUG4xrNmRDUGaJPWF8jX+PN/pmzKTfn0yko62SnURaw43M4F9tdSJF5foOG5KQCfAQo7RJDpgZoAqtz+YuhniGn4lm9G71vn3fhki/xKFfZHCYIsK/D9dFHMZQ4uQKNuTdESh57uZ2/TBe88jZzO4NWrb2rZjfKkRkzZBEGPORQp/c0NxDSP/A3P8dbON3U3eGH55v6W+v8mMP6/3Jd6X27q8Ttjf+1y7tk7PhoV24lmNns8mQB3vJOZii44a8mV1uu3bckA+N4f6smzCLueLxTAM30nt4ErIjGjofJbnKKdaKgGJcT/wGyD0nyenvxfWmGgzfmsZoH8y9aNSJo2eTOiut7pB3qUO2174SR76ajrGtXqQco2lcjB1dRfK+LKQUsIakX7LKp1KacCvwpKLqPEZ26NOFTtu3l9eUOFQx82iASaS6NWulIhf6MlbbyrtY4jZ8lVSlHRB1bqNJEREdWUrXckMjSBFYt3J7RyugLlEQVgaRElZLi9MiFNgIZxs4OpmFW4XnD/vuRCUjlFMpey5Q3jrLSr6eTpuBsd70d1ckg5cWhNdS47EhWIYBLeBaDkt+qXVY5ksF3N9Vi8OqvhTA8w8y6WGDv4yBJXtNSSzTao1E33ySqtr2h+qhmqblsTzReyc6pgf59TIYV9npP7TqOSgN9AoJNiF9WNIqGy/Dz+IaYc1mvb7eiChtxJR2Q2awF3hmoNSthiePNCUf4e2Jq41gs36+PmivvaHiBoPnXVWvUQzOPIXbLRYRRjtgzCrUc0einiLgtQgHID6cZIrIuskulNQeeIM6r7KxyROKQTvoJSP895CpEmL1B7gjXfL2Foc8EHO8mF8WYzMw1FvbToWV4aau6/WWxp6eZYli8ExLzAlIFtuQZ+Dqi8kYPA98lC6VcBBc+qYIK8XRDDYuNbwafbYp/xE0ucohew2gDThGCt7QwVBlt4f04diQyC5tFEYTWFqMzcGGu4hEmDfQj2CN6Ah43c2UyHQ9m9t7zs3LCGOwANUMpSPrSewF2IZ3ND+XOLJTqVqqUDvWfUV2bTMtjTVfw0rhspoN9bRi8myOJYmurXaFoeTPPIEXr9UFtDcKeI67ytbDBOX+AujfaeQAcNkmv7IFCNt+BQZv4UnHRrebAZ4qXSJxMJ60SVXl9Zod/3yMvZG2/nlEvj4f0OasGLSyUPKl+GBqG4z0DPIdVtqJcKpekw4cq7eAfGgYAcDqbTg9sgGNWWxHH1IDiZE0i6kHdhcZP5Yr+oW3YIGxs5h259WekYS9m8UrOvIxWhAMPYsBzU4u0hVVh4apttTbSBvqvbLoaNzbvCkNJuCYPt/X8wzi0n4Be1pe5AYMoS/mwdyXwPMQEtOj1s/mlA9uP5hyI/17qQjcB2liMwIA0LUxt3gTV0/tXQEwiuj+7ut5GpQRXnnXiAmd9jEYMAw9WLk99zSuH0cY24aR+tTPijF/CEB4fuJizmCgnPjYP8CgjDNKWjzdOA6wrkBA4F/FSZbuV3tvuZnH3HYmk13bbK513AcJITO0F2HRKKjTzHeb7+TRJpQBXWlIHlhyVR+0jZCaqwRyhksG4qi0N1WdeptuV1lFONjsDoiIgAsFJcpNGLoNzjGAs9ZfwaM7hHtzoVen2Xi3AOIcrKF9FwBOze29udRPkW9D9XAfZMFpEm/MKtFAaD9G9RK6A8g0V8gIcnA1wBlb2sddPQ9TS7WehpCsbbEwxkZiqML2ReroUU2x1uLHeMSrloaLDMsCcQG52sSQrPQUx2CP2byWNkm5qFZGP6IW7ctu2GikC+Jj9AGyxujI1KEig1X0BUtPEHkPvO5vCiZJP052la4hZSltYcXYZLCOA9IAdRqmevvvdwDmKW3smi6WLV/ViRSdLG2mXTWRTBby4q7wZaGAvTTpPgiHBz9inZOLgVzWJ7IwdB+e406ibDNNiInksWHLQ/ujcjjapJsh30Jx8RXhoK5sh6+qaniRJYL4lBrGKlzjsyJYZx30bOoeaQDHwMFneBSOCEGmLCTq4hzuSuCNY3t7B33TzYJzZ7I5E2RIc8szyA/pxqDT557bv9eFo4rHhSdPZO+VIojA89sWNIFI7UdffS1xRDd713K9oclQ2haZm+wIOhhrs2HiQdN4Krsm9mMojdMUqtLi1i3tLk3gtq9FzQZD6bnQkkzUCK58KnEaJDxErc1qo3vrDFzeuU9T5T06pclU8viHAUkbndAw6CQD2UI0XGcjiNTyRzR2L3TsbnKtZkLDWHEt74vB+s17rK9hLI7eMYmLJUa76B0wIyctqjX/WcVH4DgyfrOAz5Zr07sJ4Rxz+2DQHK1HFKSAJqGSttmEjcMdu5XwKKqkJQZc9Kp7DUmacI0dCt14WD7ogjuv9iHMrvTIlb5MtfbvvlZHMn6+3qUmFEZboCjZ3LLMvWrpovBC9nEV9Zh5lhBEwnIOpkmYB1mQ6Ec2t2COD7JBNPcdb5hdu+WTBjOgVSiFZcH04aiCacTkm0toBBTpoXWn3RMTUhXpXWbg0SZgqq5bbzrBZyvbxK2pFMa1yx5HL1nhLQwKmz5pAi4GekUVpGJhDHSmqTx7EsLZEFN96VDzwnEP0ztbxRzFbd2V4/FNLytvWZpo2pV6uaa4g7SIllcuLrshNAMnopTFCdLhVNob607/R96stenEY7CPEwgR0DSiI0158ewChRmhRUZculnkU48zxHiHgTkHGbS5cdlKQXDLnP4h5YABmFofD7zHwD8NJuKYiby4aMXjXiBCWjEWKnleRMpKQpYvuYGgMmPXDb2Cu2M21aN6D7sjsSO99plxRwCUzYfNG1zieTEA+qFw6UlfzDW0IX2AEooh9mhOoJyucURD6BeJ7QOCwSBTZJsZcdVByC5GOsmLvaqYe3xKRWYWmHCgGd0lO/F0AbIt+KQzTnTUalMx1qJ6p8lXDTEek0+18C4CmgpNIXPAgEkcaVAmQUAzZXyxSQ/+2qpHpBNW+gGFK7n1cshUu7kDLMUxGy8CAlGIy4BoEfOCpkK3xGLRxEBSlaeYJnlyOzgKUdjsG9cHxNhYTPWo39L5VdZCZsJv/FgVA0eklLE4wVraogDaC1UxjZuObECpcICu/6No5R4Hp2pVT3210YLIg7n0Qi4KRxlXNFKA+ff2PgEQw4SOEmCuD0AcYhMKSnxylRrZR4UEyyWA+aNWG4qiHBdpozHTZfg2uK963P7QfGqDW3FsVugWXD45oLHvoVdGaQspYZNCFdOf3BTwYhvKy46J4Oyb2K1uJ6q00UAo1+17z5sXLokmhk23v/OBVqGe7cUjLVpU1XNW4k6+VgB7GdqTuhz41mg7MFbYXUfvGIY8sB5IM6TxokiERu+GZpBz9tqJoioHgBTH+vMAonTRBi64fL1SNMXBBJzG5w0SPx14tZq0SccT6soBHNBJpCw8FTJzsvkV5QY4xZGcskScAHYGRGUlrEvNpiqzHfhrPpi0fvQX2tpiDOb7APYa/Vdl8RK0kK/d5h+uVd4xinyCO0qyNaZyAAoucSX43B91Lp9imHswMT5asfzW5N8C6ui2ym+rKVg5ptSVznCX51S5NgWCapjrlIu57EdWGvyEspObNTwHOLGCTJQOD7lG/42DwSLO8M7NGt6HoRp7c3FCjQ/JaNnOP9w+I6V3wJI4AM1fkw8u7mWxvg6EbXmL/lcuWlwvCxS8EgXsrYln3i5906VV9uIwVXw6WfJ42KLJru7iBZPtcPIxwwezb7guBdW+Wcnkcp5OeCDdjly1UVBTQvKocYlGduQI8wyLyF0NpwyZw+RZZNLtm5UssRIR7ZrUt6I7ctT6QbxYElP9kpXEkswnXkkuqdo9RxkP0c3fcJ0+glAfBXXDWKiNzEkn0rKiY7hLaYOO6S7LWb6plDMpGVLGT2Uhedml3ZeDS7TmGaMnofGtI+gX5b9BhT9lBNdGSeUgg5PFgW0agazw7+mDHvQz4gCRoJyHZTJ7cZPwfNs8k64mNCpsCi8EFG8X/iObYnzBj5Bcm9j6c38f550Myqwe0mKiyhxXxF5XApQsMxiZ2nBW1lxOlWvpAkl8kqr4KGSaLrnYvd210wPfzK5OwQLgW7b9meV0nM5c1cXY0KiI0MeHy3GDccgoboevAw76UxP+8/o1+jt3SdsbPgTx9vrz8HnxefHDd8JuDgQVps5QPMsoDnsNbpCjG2gZX4zh/pM1+G6ubSa70sFLu6AB35xADHiI4RwbY7crwzQMj6nVyQqbyseFNMadYyMdKyJ19OOcDYbkL7nBuM34aD/zwyAL6ctvd5kuDzbrq3jwP9utU6rY+V7soWFrLyxdVUb3HC8yLdysrF3LtB68c7opbrf21pHbK1H/ZXs5C292psah/l4DRHazj14TxLfHkLzbS41QNnqoPw1GAIPDgzCiNCgVXXbrySdlnem6bJ8Zedn9d7icJJ656nKhHsXN7uNj2fX4SR3PPmna80869OKTbvn7iuetFM8my0E3QuO0DDlLeFy2nD8txi+kU3koZ7NNqt7uqpRFGLY3e1189sXxEjjihMXEsIQ9mopB8bL0dOZJUNzggoZSDsv8ZaZNe8fsHtUlUGYcIA+IAOWAAsiTCUHETB7kyowFlAPGAMYADlf0XVSrow9owjJcZU+kjxo9E053NuoHiDPvX86CHU2dLadFUw6WC5QPfQBoCvIE8faMakc76BUEZpI7hWwFgUZfBa+/QH48tk0wfZ6mAbl5qAfqofo6/432BJRKszRSGtufoAErf5Sq2h+eUWgDDb/SrWjlVIBrW+1eow9pzz+pu6ac02pbRm/ZpWcP1YtFflAZIAREgAQwBlACSAB7v3yAJtntiwuepNUeQNQI28/xeqcD/glLns306N3VYTmvW8qZNP1UcUxdjqfwKJUZQ1iWQUeNRHTTOgnmhhUnadO6OUHumzH+aj7ibXLQiSNBdszQMvdZ30k3wxmKD6QEUMhxRLkyoFFA1KcNlRoSSF8jEY83UZs2kiujbd8U8RNLVG9dxiL4xd93O0+YTnjlcH1agEglCfXwr3O8DJg8DPgYPUd8NjH4q0WArHIz4suJPT7HPaf5/ELy2xJXDbQlLeOnJ8tiI7YmF1HOEuKDOqMz7M2EXxFl5rZjDGbxzmyolDWywM2eSISpaURlssgRYoK5dNxUYsARumAHvtvRMsy/0dmdQI5O1zQpEMiUzSZBTLnYSldhkpWE7aMm/PC+9WO2j4jNMInOM78qicbFL6lModVcXgevu/9M1H7Jk/tNdL6Ed1dQ+hryKJoLCsPRreZoHL5UxgLzbpU8hjJ2Sc4jxkU1Q8lv8affgHbjAiRU8bvJnfDFI8DFQfVSM5nZ54bKhO2UsQE6Rq1vNrAuPQkNM0Mpf3IIxV5THbK026198HQxXjjMGQ7kgJSiDtmeJfEhw41LD1QOO+2XJIQ9Hh5vx0jrhyRc2EToERaeCpLZigQKMLUYcd0rdMsum3DvbZRl2cZmeXknV279M0uWNst3yJ42y78Q12y2pr0L0zSq/u44j37ky79FsrNtoh297M0koQtfH/NTwZ2yuCOXI1FK3soTPwEChEUmsJQS8yM4w8LdLXPynjiWKwRR83PV4gOU9CQizZXZOYeOQ0hc945BhcikinUf7clVNt8J1GaRidP8Xf97IgvcNpEs7Xyd1ASPW8GH3Hu2rdZcTEEZqd618DhVdMF6JcrqVVQoOx3eTMmTrQNJHgTqqjgKN5tlVRzbT6DSNCDqFvkDVNbbil++8hUrOcRGfeBkN4MCygCvKhk1/XlalwC053oWbibj4xrJMtPMR+4KaNI1yYyWvrhxczVnz3pbELZOYYOnsjf9BYQ9Jw0NTbD9Tz5I4i1yx7xJa+jhCdlASDBSBzrX/NQr6t//cjLpKHc6tE94ipoxQ//HxXeXLHku5jb2q5QfLtGSPZvZ8hmRTNTcC9K4hB7TQoA+sZibscrrTpe7Tp/ypvdBH1+fOgKPusF8XHiTPuHUzxgEcn1mq4tWuQUSij3Mbylz8+777EAjCVdl5OHU6pG8Bzcu8tna11IZgqrtd/ENjX1m0+KZos2ZeQMPTMpVqzsLg7+hiPHTKVF95BUWT6K95/6+WNzeJu0NXTAmGLG3zN156i85GM/CY6wNeEYjrSgfzqWZ/1u5xMeYZ8fd88ytz09oZ/+IJj/1Jxc3/AGracTHT5Io8XHjs84C+sSKzb7iVn3KXSTtdBIDfDu4nTusWQ+5D6UtRcLlPZZ7UwhI3RjV3NdcjcZPXl/suWtrdktzl2O8Qnt/WPLWVrjM3S3wHqB/SN9k75DwKFDv6COM7amiH3EzXYTda+XH/ocdKO91SpNqzV/mLTS/WysHsDlmN46Z1kH0R49qonRQ2b4QuJBGZqJy6uG8rVFHbLey4hGRuuj/zInX+Rt7Q5i3IrtMBPDpIpD5ySiLZwP4dhBTkwgB0/I7WqLm6byQ+9P3ulCBW7u2mCDeQ2mZrF37mWFP2dZXBGnJ9T3hQXdbRy63qadtRRRASyv76Q/9R/PN6ZyJxy6nvquLjCZXdgq/C0y/Wcd+MYn6oX1H+v3KZlrX92Z7z5t9n/DvTHIqGBN7l1LdWmY4RP0eaQdk1fjIwp/IMvpuGN8A7S8n50k/qSZp/iZILgKC0hGNxRAyQYGCP/CXhBwfzB9/P2b1hFpgoBMdiEUFInGh1CZ0ayRQS5MPVGOjF9LH3PzYrzGQ3cq+df4sYtneL//xtb/ozW+y9MVTLh1g0NZXegM2BbT4Tcek4VBvktSPHK5AYCCgOxQoRwQNMCBc+TPQcKU3E5KkP3sE6iKbnHpkR6pmCQhKkDf/0z7GpyQ8+LVQNVNAUAJdKT/bVTdcRx7mtdSWL7U+diriM1yTIn2i0l8qAD4/bFzdKwByAzSHVwGQG1AiTgVAboBmyyoAcgG/ZZxFcAHLPIvG15SYCpg0WJ0g5HbCe2maXCHhdeXpgXdsP72vmD0OF3GO+39ov7gC4DN1HaoCrADIFNB8bQVApkBJXRUAmQIqn60AyBRQCG0FQKaAKo4rALJDVtrw59bHCf1sCQ5+C0rDcVeaED6lzITJIUumY8VEzmPCZG7vS7pIGbRGw3L8mj6xQFCZjMA+4MSk6mVqT+Ssbt76F/YzxqPEQyv27PRIjKbL523n7Vr78+ZwnWRsJtvlbHQFfWu9R8Zb3WvUbY62bWqe6Q8Q48Oy+5T6T/DFT0tIoJzWDszs34hXoqn/wDHi+3AXUvYXIyWT8g/nPXxj/Jjz+NYbLM8L3/aQOsv/7cFZec5dQmANzv3YzkB56IyEit8pmxylsP/FKB0xcSbJ3KvuQ265TuXG54s7NzEHPQ52Ps458H8F07bb89Q5nieq0s0hNzquj2tk0zCaE8B5Pl7J5k1xY0+w9/R5ADW+DmuJufK1O+/9NqDb7t6xp0b9c7812SfwZQGqo73e4AiXe9d9yO35o6LczvU9DDAhJZ4FVARXxp5Ol0Y3Oe5hsMBLER1V+uPsK8ncG/fUd5lftdEY/lhUEgs2kHUGuylBEcFHyKiqK6jEccn+w+3J3IJdqZ3DiuLLn3ExnHn2uegtfTsW5/ZtFnuRls8j3ZxKf1yyt5TmsxiXZa3HPH7HsKlJwSdebFgXwjmvyOYpV6STtN8lfIA9LGrhE2yvNbLvXeICewFI6ed7S0/x4bj1ALsNEIBVT5SxVNxrbzsM8C2uW5c8XLTOt855yGsdsVpjXZ+aoAxOI3abYDpikR0O9kqYe4TVDXqA3RxYH6wHyBxYHawHyBwoSb0eIHtsTPd6gMwgSwhimLiERM0gPkm6pZcQND5j2d2YSNTnMgFSQY5xy54GqlKvB9hdPYXWVusBcgVCx/QAuYInYoASnsAaZT3A7gsEBeoBcgVC0vQAOYHLNGM6XJKoHzDKS17PZnnOUZDipxps18AEmSp5Zu7F1rq7SahIck+XueJAYCm/XE3qB6ojSZa1ZpfniBCKpNgF+8Me4/3H+LCv+f7XvHXuMKeKVtAjuRK8WFLt9ELqdfwquwYtXKDik4X9Wv3G/YBOSh09Qx0XhkT0cV/IE6iovQ0gYgZoI78NQBbg2SjhgeEM2DNivOPg4dhpJdnDiZAWz4oZsxaJEPKw2VDKkSn6Qui5vw0g4uIhh6PrAfIB1EffBiAXcLwbPUC2kKWl2nCkHkM3Jv9vo/HIPzGVj5zpS9vziWK6mCiny4lqwpoopA4UjMz1wBimb6vXyaSRJKq+TyqTyKR4xtH2ZeFka/2CrB67n+iqm7tH6HZU/LAQFPk8vC5WaPx+R7YOgos7Muf1YJEhxJx3z+OY4yqsD5rsn551rigVwRPts/lZihmLasVvVif+LyGBJ2fbyZOEr3x/kgpfbhyEVd1XUrDT4NnwHlT2Mcwe3EuwWanO8zx0kSvFvA7Kv/leqc8HQl6p3R7QBBZ1npxvCKV9o7TLtYINnzV9ClhMCAVK8veWofnq+2WQ5HlKwvSNuCUPm1Z9lNI/UhMsvnZwUiXZovI9wY0GIC8FKmEN9REj52p1fvCgXbwH3t5TmDjMwWnupU3cZuV2Pl7wyuN8ZmFWnuezC7vyOp+bP1rBMkJxHQbC0HfsreMj973QNoQ5H1/lXgwaqn9HTd/DRrbCe3jA54lKOxw+bPr1kXYkiDfN1XVfeTQ303BDauaMIiN3vK50/MQ+ErP1lpBwpA1KGQH+/veRLU5K/ktT/9AlH/7ETJ5ywnDsaRju/TqlIeE92Bji4f4hjy2l5HnEivaW2KSCg+zVMe7BrQvzsJfkhOT20M/qOONwSyhl5Gr7SLOoJI8lIIxYJ55w+dDEllCTvDCpIIQe4zPPjaAC08JxGocoZf3JbpTfWsqgTgrom18fApSYLZx3HWwAFESeFFQ/WMIa0w1uRzhNDVSpZf9J8PVyOdseZoewPaP2fTkEutkmA8SDwe0KeLH/Dy/W6SmY6Z1OUBe47vdMT15U5H9f6p9DS5LPHWn5HmMEQLxIgihDbMkd1ibOpVsrhLiEfxmWnHi04zOTz3GrvcOBVCWdCpH76Qb/nSdDjjhPkYjLQPM+2xiWfpZHo9cd+3qQXuM+6UiUvbWVfVLO0dS2bZ9Qs+20u4MFSi0848W9HafdyXnfbN6piqN52MvXY5HdKsAkQgiJgMI2i4xsiRROyjZ8N7KRgkfZhu+cxj6JGcT14bkjbRzprCPZKPGUs8hn0CrHY8QBlOIG2YZF9sVCKUqQbfhuX4zMtc82fLfaLGxEIUt5IlkKhTq0gWiLacaEAAePhYCIORHE6QpA58P9X3sr16zx0If7P/YofR7wBHM/KUUTXCxED/E8Ytd83KUfeF96NynZlesiVw5PiFT9gPtSvZWKLCfmj1dGd+PxbPeTRuDgi94dEONjknhUTMKKS9mGblka/2EJoxMz9FjkqrtEeSjsN/2ZgfQpT7KIamA05YRKE+jMXG4wkRTrfGJuGP3VEnDbG1yiNQUI9yb+HyDWaFVqUNUaVn1idyeFCvD/ORpeZgEh8ZvTnjhNSKorCfmrccMC/z/8WBmbGBQfWreHA0efbU2tR1idfbpNNBnDn9reJFtvfGR7WBdootcl+Zbm7WxwD23rc5rll0ApuPcLPEQ2ecxaA6+wUFhE/rvZ8m+9MbYL7Q7ShfVlobKQDzcSDfKaXIpJ9NaGofHMltpz9f+CXe5L7+Q4QHYgwEBwDg8X8eHsjNytdLsKDaSCA0KDHBhUoUE5JNQE8fHvc5a7YGJNe+wD/lk2PlyFh1Nw9CUIHN2MakCgPx5IY4LSG32oKIvGhwXjw8QHj0HRL5wFjj2EenQgNhx4HA6k4UAaDqSxQaOMDdJ4QH5EOI2PbLTh8e9Ku/RzByC76cD/vuvr80gzff8ysRvrZl8/8F93uq0V1m8UNntFgazYmb2s703mer1j+81UiHMTpXeHUbkeUu8Ih8Tf62Fy+BPO8xRx1DTwt+IcUBGBNzMN9Ry8Xj8oReUJ63N2RKFdmueZCm0BhFFrUbQjKvBnWeE3+GMrYAKpPItVKq5uhYv7x8BdjfYoz8Mc8gSVXUzp+0C9nf4B1IPzwYUz/Q65avVvIAgSJsVawktJ1hDji5JDOMczinT1CZNdjy+SArZnV0+3ccJAhV3W+dIGG9qz2hnFv9UMK/OGvFWJbxOIqORKOKISOCiUdkeWmSMP/cbLXfO8ZksIUGgOn4uwhNb5tUkocuqerriQhkbxZEtDa6/4FjecpK9DuKRbO509NYevcv6ZZbmtUJ3TkyXorxxouBO5s9wIsKVqd0KHi/gHq3rGcspI4jtufHCXIhmB9UIXPtkijwfNv2gz9jEsoKeii6R6Wxw5sSvOTs+lZfOuYyVLBIjkIZtCLjGzJFS1rUrd5z06qqGQwvmehI74x8ew16YBZN5ioq0FflRMywYP7RMOJYjiBFwjjTB7TwD+Bi4UIZWBjMLDxeVyQwgn99NWC9DKyReAMeBS/fnKf4+/auUAd+8ljL5DeJk223SQE1IpnMm3mCSo3Wy/EQIx69XJjFU1by9kXPhW6ZZL4t93n3gQPobtVmrhVmWiLQ==", "base64")).toString();
if (command === "status" || command === "wait") {
  const handoffs = command === "wait" ? await waitForHandoffs(dir) : [];
  const { text, failed } = await runStatus(dir);
  for (const { name, text: message } of handoffs) {
    console.log(`${name}: handed over by the user${message ? `: ${message}` : ""}`);
  }
  console.log(text);
  process.exitCode = command === "status" && failed ? 1 : 0;
} else if (command === "export") {
  const out = resolve3(values.out);
  if (out.endsWith(".svg")) {
    const svg = await exportSvg(dir, values.diagram, values.compare);
    await mkdir4(dirname(out), { recursive: true });
    await writeFile3(out, svg);
    console.log(`Exported SVG to ${out}`);
  } else {
    const { html, names } = await exportPage(page(), dir);
    if (names.length === 0) {
      console.error(`No diagrams in ${dir}, nothing exported.`);
      process.exitCode = 1;
    } else {
      await mkdir4(dirname(out), { recursive: true });
      await writeFile3(out, html);
      console.log(`Exported ${names.join(", ")} to ${out}`);
    }
  }
} else {
  const service = createDiagramsService(dir, values["allow-host"]);
  const html = page();
  createServer((request, response) => {
    const url = request.url ?? "/";
    if (url.startsWith("/__events"))
      return service.events(request, response);
    if (url.startsWith("/__diagrams")) {
      return void service.api(request, response, url.slice("/__diagrams".length)).catch(() => {
        response.statusCode = 500;
        response.end();
      });
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(html);
  }).listen(Number(values.port), values.host, () => {
    console.log(`Diagram canvas on http://${values.host}:${values.port}/ for ${service.root}`);
  });
}
