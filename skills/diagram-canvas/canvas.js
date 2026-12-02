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
var answerPattern = /^\s*→\s*(.+)$/u;
var trailingNewline = /\n$/u;
var notePattern = /^- (?:\[([ x])\] (?:(>user) )?(?:#([\w-]+) )?)?(?:@([\w-]+(?:->[\w-]+(?:#\d+)?)?) )?(.+)$/u;
function parseLine(text) {
  const match = notePattern.exec(text.trim());
  const [, box, forUser, tag, target, body] = match ?? [];
  if (body === undefined) {
    return { type: "other", text };
  }
  const note = {
    kind: box === undefined ? "note" : "question",
    text: body,
    done: box === "x"
  };
  if (tag !== undefined) {
    note.tag = tag;
  }
  if (target !== undefined) {
    note.target = target;
  }
  if (forUser !== undefined && note.kind === "question") {
    note.forUser = true;
  }
  return { type: "note", note };
}
function serializeLine(line) {
  if (line.type === "other") {
    return line.text;
  }
  const { kind, target, tag, forUser, text, answer, done } = line.note;
  const box = kind === "question" ? `[${done ? "x" : " "}] ${forUser === true ? ">user " : ""}` : "";
  const answerLine = answer !== undefined && answer !== "" ? `
  → ${answer}` : "";
  const tagPart = tag !== undefined && tag !== "" ? `#${tag} ` : "";
  const targetPart = target !== undefined && target !== "" ? `@${target} ` : "";
  return `- ${box}${tagPart}${targetPart}${text}${answerLine}`;
}
function parseLines(source) {
  const lines = [];
  for (const text of source === "" ? [] : source.replace(trailingNewline, "").split(`
`)) {
    const previous = lines.at(-1);
    const answer = answerPattern.exec(text)?.[1]?.trim();
    if (answer !== undefined && answer !== "" && previous?.type === "note" && previous.note.kind === "question" && previous.note.answer === undefined) {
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
  return lines.length === 0 ? "" : `${lines.map((line) => serializeLine(line)).join(`
`)}
`;
}

// src/diagram/format.ts
var kinds = ["service", "db", "queue", "ext", "ui"];
var layoutKinds = ["flow", "architecture", "sequence"];
var partPattern = /^([\w-]+)(\.txt|\.layout\.json|\.notes\.md|\.marks|\.handoff)$/u;
var partNames = (files, suffix) => files.flatMap((file) => {
  const [, name, partSuffix] = partPattern.exec(file) ?? [];
  return name !== undefined && partSuffix === suffix ? [name] : [];
});
var idPattern = String.raw`[\w-]+`;
var edgePattern = new RegExp(String.raw`^(${idPattern})\s*(->|=>)\s*(${idPattern})\s*(?::\s*(.*))?$`, "u");
var nodePattern = new RegExp(String.raw`^(${idPattern})\s*:\s*(.*?)\s*(?:\[(\w+)\])?$`, "u");
var groupPattern = new RegExp(String.raw`^\[\s*(${idPattern})\s*(?::\s*(.*?))?\s*\]$`, "u");
var outerGroupPattern = new RegExp(String.raw`^\[\[\s*(${idPattern})\s*(?::\s*(.*?))?\s*\]\]$`, "u");
var tagPattern = /^# tag: ([\w-]+) (#[\da-fA-F]{6})$/u;
var layoutPattern = new RegExp(`^# layout: (${layoutKinds.join("|")})$`, "u");
var trailingNewline2 = /\n$/u;
var lineBreak = /[\r\n]/u;
var edgeId = ({
  source,
  target,
  ordinal
}) => `${source}->${target}${ordinal !== undefined && ordinal > 1 ? `#${ordinal}` : ""}`;
var nodeStatement = ({ id, label, kind }) => `${id}: ${label}${kind === "service" ? "" : ` [${kind}]`}`;
var edgeStatement = ({ source, target, label, animated }) => `${source} ${animated === true ? "=>" : "->"} ${target}${label ? `: ${label}` : ""}`;
var kindNames = kinds;
function isKind(value) {
  return kindNames.includes(value);
}
var labelOr = (label, id) => label === undefined || label === "" ? id : label;
function parseLine2(text, lineNumber, errors) {
  const trimmed = text.trim();
  if (trimmed.startsWith("# tag:") && !tagPattern.test(trimmed)) {
    errors.push(`line ${lineNumber}: invalid tag definition`);
  }
  if (trimmed.startsWith("# layout:") && !layoutPattern.test(trimmed)) {
    errors.push(`line ${lineNumber}: unknown layout, use flow, architecture or sequence`);
  }
  if (trimmed === "" || trimmed.startsWith("#")) {
    return { type: "other", text };
  }
  const [, source, arrow, target, label = ""] = edgePattern.exec(trimmed) ?? [];
  if (source !== undefined && target !== undefined) {
    return {
      type: "edge",
      edge: { source, target, label, ...arrow === "=>" && { animated: true } }
    };
  }
  const [, outerId, outerLabel] = outerGroupPattern.exec(trimmed) ?? [];
  if (outerId !== undefined) {
    return {
      type: "group",
      group: { id: outerId, label: labelOr(outerLabel, outerId), outer: true }
    };
  }
  const [, groupId, groupLabel] = groupPattern.exec(trimmed) ?? [];
  if (groupId !== undefined) {
    return { type: "group", group: { id: groupId, label: labelOr(groupLabel, groupId) } };
  }
  const [, nodeId, nodeLabel, nodeKind] = nodePattern.exec(trimmed) ?? [];
  if (nodeId !== undefined) {
    const kind = nodeKind ?? "service";
    if (!isKind(kind)) {
      errors.push(`line ${lineNumber}: unknown kind "${kind}"`);
    }
    return {
      type: "node",
      node: {
        id: nodeId,
        label: labelOr(nodeLabel, nodeId),
        kind: isKind(kind) ? kind : "service"
      }
    };
  }
  errors.push(`line ${lineNumber}: cannot parse "${trimmed}"`);
  return { type: "other", text };
}
function parseLines2(source, errors = []) {
  return source.replace(trailingNewline2, "").split(`
`).map((text, index) => parseLine2(text, index + 1, errors));
}
function serializeLine2(line) {
  if (line.type === "other") {
    return line.text;
  }
  if (line.type === "edge") {
    return edgeStatement(line.edge);
  }
  if (line.type === "node") {
    return nodeStatement(line.node);
  }
  const { id, label, outer } = line.group;
  const inside = label === id ? id : `${id}: ${label}`;
  return outer === true ? `[[${inside}]]` : `[${inside}]`;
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
      if (groups.has(id)) {
        errors.push(`duplicate group "${id}"`);
      }
      if (line.group.outer === true) {
        outer = id;
      }
      groups.set(id, line.group.outer === true || outer === undefined ? line.group : { ...line.group, parent: outer });
      group = id;
    } else if (line.type === "node") {
      if (nodes.has(line.node.id)) {
        errors.push(`duplicate node "${line.node.id}"`);
      }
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
      if (known) {
        layout = known;
      }
      const [, name, color] = tagPattern.exec(line.text.trim()) ?? [];
      if (name === undefined || color === undefined) {
        continue;
      }
      if (tags.has(name)) {
        errors.push(`duplicate tag "${name}"`);
      }
      tags.set(name, { name, color });
    }
  }
  for (const id of groups.keys()) {
    if (nodes.has(id)) {
      errors.push(`"${id}" is both a node and a group`);
    }
  }
  for (const edge of edges.values()) {
    for (const id of [edge.source, edge.target]) {
      if (!nodes.has(id) && !groups.has(id)) {
        nodes.set(id, { id, label: id, kind: "service" });
      }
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
var isId = (value) => typeof value === "string" && new RegExp(`^${idPattern}$`, "u").test(value);
var isTarget = (value) => typeof value === "string" && new RegExp(`^${idPattern}(?:->${idPattern}(?:#\\d+)?)?$`, "u").test(value);
var isOrdinal = (value) => value === undefined || typeof value === "number" && Number.isInteger(value) && value >= 1;
var isText = (value) => typeof value === "string" && !lineBreak.test(value);
var isPosition = (value) => Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number");
var isLayout = (value) => isRecord(value) && Object.values(value).every((position) => isPosition(position));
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
  if (!isRecord(value) || value.kind !== "note" && value.kind !== "question") {
    return false;
  }
  const question = value.kind === "question";
  return (value.target === undefined || isTarget(value.target)) && isEntryText(value.text) && (value.tag === undefined || question && isId(value.tag)) && (value.forUser === undefined || question && value.forUser === true) && (value.answer === undefined || question && isEntryText(value.answer)) && typeof value.done === "boolean";
};
function isOp(value) {
  if (!isRecord(value)) {
    return false;
  }
  const { node, edge } = value;
  switch (value.type) {
    case "upsert-node": {
      return isRecord(node) && isId(node.id) && isText(node.label) && typeof node.kind === "string" && isKind(node.kind) && (node.group === undefined || isId(node.group)) && (value.position === undefined || isPosition(value.position));
    }
    case "upsert-edge": {
      return isRecord(edge) && isId(edge.source) && isId(edge.target) && isText(edge.label) && (edge.animated === undefined || typeof edge.animated === "boolean") && isOrdinal(edge.ordinal);
    }
    case "remove-node": {
      return isId(value.id);
    }
    case "remove-edge": {
      return isId(value.source) && isId(value.target) && isOrdinal(value.ordinal);
    }
    case "move": {
      return isId(value.id) && isPosition(value.position);
    }
    case "reset-layout":
    case "clear-marks": {
      return true;
    }
    case "mark": {
      return isTarget(value.target) && typeof value.marked === "boolean";
    }
    case "handoff": {
      return value.text === undefined || isText(value.text);
    }
    case "add-note":
    case "remove-note": {
      return isNote(value.note);
    }
    case "update-note": {
      return isNote(value.note) && isNote(value.next);
    }
    default: {
      return false;
    }
  }
}
var isOps = (value) => Array.isArray(value) && value.every((op) => isOp(op));
function applyOps(state, ops) {
  let lines = parseLines2(state.source);
  const nextLayout = new Map(Object.entries(state.layout));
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
    for (const line of lines.slice(0, index)) {
      if (line.type === "group") {
        group = line.group.id;
      }
    }
    return group;
  };
  const insertNode = (node) => {
    let group;
    let at;
    for (const [index, line] of lines.entries()) {
      if (line.type === "group") {
        group = line.group.id;
      }
      if (line.type !== "other" && line.type !== "edge" && group === node.group) {
        at = index + 1;
      }
    }
    if (at === undefined && node.group === undefined) {
      const first = lines.findIndex((line) => line.type === "group");
      at = first === -1 ? lines.length : first;
    } else if (at === undefined && node.group !== undefined) {
      const last = lines.at(-1);
      if (!(last?.type === "other" && last.text === "")) {
        lines.push({ type: "other", text: "" });
      }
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
          nextLayout.delete(op.node.id);
        }
        insertNode(op.node);
      }
      if (op.position) {
        nextLayout.set(op.node.id, op.position);
      }
    } else if (op.type === "remove-node") {
      const touches = (edge) => edge.source === op.id || edge.target === op.id;
      for (const line of lines) {
        if (line.type === "edge" && touches(line.edge)) {
          marks.delete(edgeId(line.edge));
        }
      }
      lines = lines.filter((line) => !(line.type === "node" && line.node.id === op.id) && !(line.type === "edge" && touches(line.edge)));
      nextLayout.delete(op.id);
      marks.delete(op.id);
    } else if (op.type === "upsert-edge") {
      const { ordinal, ...edge } = op.edge;
      const index = edgeLine({ ...edge, ordinal });
      if (index === -1) {
        insertAfterLast("edge", { type: "edge", edge });
      } else {
        lines[index] = { type: "edge", edge };
      }
    } else if (op.type === "remove-edge") {
      const index = edgeLine(op);
      if (index !== -1) {
        lines.splice(index, 1);
      }
      marks.delete(edgeId(op));
    } else if (op.type === "move") {
      nextLayout.set(op.id, op.position);
    } else if (op.type === "reset-layout") {
      nextLayout.clear();
    } else if (op.type === "mark") {
      if (op.marked) {
        marks.add(op.target);
      } else {
        marks.delete(op.target);
      }
    } else if (op.type === "clear-marks") {
      marks = new Set;
    } else if (op.type === "handoff") {
      handoff = op.text?.trim();
    } else {
      notes = applyNoteOp(notes, op);
    }
  }
  return {
    source: `${lines.map((line) => serializeLine2(line)).join(`
`)}
`,
    layout: Object.fromEntries(nextLayout),
    notes,
    marks: [...marks],
    ...handoff !== undefined && { handoff }
  };
}

// server/versions.ts
import { execFile } from "node:child_process";
var run = async (file, args, options) => await new Promise((resolve, reject) => {
  execFile(file, args, { ...options, encoding: "utf8" }, (error, stdout) => {
    if (error === null) {
      resolve({ stdout });
    } else {
      reject(new Error(`${file} ${args.join(" ")} failed`, { cause: error }));
    }
  });
});
var refPattern = /^(?:[0-9a-f]{4,40}|HEAD(?:~\d{1,4})?)$/u;
var isRef = (value) => refPattern.test(value);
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
var namePattern = /^[\w-]+$/u;
var bracketedHost = /^\[(.*)\]$/u;
var leadingSlash = /^\//u;
var hostName = (host) => {
  try {
    return new URL(`http://${host}`).hostname.replace(bracketedHost, "$1");
  } catch {
    return;
  }
};
function isAllowedRequest(request, allowedHosts) {
  const listed = (name) => allowedHosts !== true && allowedHosts.some((allowed) => allowed.startsWith(".") ? `.${name}`.endsWith(allowed) : name === allowed);
  const { host, origin } = request.headers;
  const name = host !== undefined && host !== "" ? hostName(host) : undefined;
  if (name === undefined || name === "") {
    return false;
  }
  const hostAllowed = allowedHosts === true || isIP(name) !== 0 || name === "localhost" || name.endsWith(".localhost") || listed(name);
  if (!hostAllowed) {
    return false;
  }
  if (origin === undefined) {
    return true;
  }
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
    if (isAllowedRequest(request, allowedHosts)) {
      return false;
    }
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
      if (content === serialize(current)) {
        return;
      }
      if (content === "" && suffix !== ".txt") {
        await rm(path(name, suffix), { force: true });
      } else {
        await writeFile(path(name, suffix), content);
      }
    }));
    return { name, ...next, version: nextVersion() };
  };
  const broadcast = async (name) => {
    if (clients.size === 0) {
      return;
    }
    const event = JSON.stringify({ names: await list(), diagram: await load(name) });
    for (const client of clients) {
      client.write(`data: ${event}

`);
    }
  };
  const startWatching = async () => {
    await mkdir(root, { recursive: true });
    watcher = watch(root, (_event, file) => {
      const name = file !== null && file !== "" ? partPattern.exec(file)?.[1] : undefined;
      if (name !== undefined) {
        broadcast(name);
      }
    });
  };
  startWatching();
  return {
    root,
    close: () => watcher?.close(),
    events(request, response) {
      if (reject(request, response)) {
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      });
      response.write(`: connected

`);
      clients.add(response);
      request.on("close", () => {
        clients.delete(response);
      });
    },
    async api(request, response, url) {
      if (reject(request, response)) {
        return;
      }
      const queryStart = url.indexOf("?");
      const [name = "", action, ref] = (queryStart === -1 ? url : url.slice(0, queryStart)).replace(leadingSlash, "").split("/").map((part) => decodeURIComponent(part));
      const send = (status, body) => {
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(body));
      };
      if (name === "") {
        send(200, await list());
        return;
      }
      if (!namePattern.test(name)) {
        send(400, { error: "invalid diagram name" });
        return;
      }
      if (action === "versions") {
        send(200, await listVersions(root, name));
        return;
      }
      if (action === "at") {
        if (ref === undefined || !isRef(ref)) {
          send(400, { error: "invalid version" });
          return;
        }
        send(200, await readVersion(root, name, ref));
        return;
      }
      if (action !== undefined) {
        send(404, { error: "not found" });
        return;
      }
      if (request.method !== "POST") {
        send(200, await load(name));
        return;
      }
      const ops = JSON.parse(await text(request));
      if (isOps(ops)) {
        send(200, await save(name, ops));
      } else {
        send(400, { error: "invalid ops" });
      }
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
    const currentKeys = new Set(currentItems.map((item) => key(item)));
    for (const item of currentItems) {
      const before = baseByKey.get(key(item));
      if (before === undefined) {
        changes.set(key(item), "added");
      } else if (differs(before, item)) {
        changes.set(key(item), "changed");
      }
    }
    const merged = [...currentItems];
    for (const [index, item] of baseItems.entries()) {
      if (currentKeys.has(key(item))) {
        continue;
      }
      changes.set(key(item), "removed");
      const previous = baseItems[index - 1];
      const at = previous === undefined ? 0 : merged.findIndex((other) => key(other) === key(previous)) + 1;
      merged.splice(at, 0, item);
    }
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
var cornerOf = ({ box: { x, y } }) => [x, y];
function gridConnections(edges, grid) {
  const loops = edges.flatMap((edge) => {
    const terminal = edge.source === edge.target ? grid.terminals.get(edge.source) : undefined;
    return terminal === undefined ? [] : [{ edge, terminal }];
  });
  const blocked = ({ points }) => crossesNode(points, grid.obstacles);
  let drawn = drawAll(edges, grid, new Set);
  const retry = drawn.filter((connection) => blocked(connection)).map(({ id }) => id);
  if (retry.length > 0) {
    drawn = drawAll(edges, grid, new Set(retry));
  }
  drawn = drawn.filter((connection) => !blocked(connection));
  const connections = Object.fromEntries(placeLabels(drawn, grid).map(({ id, from, to, points, label }) => [
    id,
    { points, label, source: cornerOf(from), target: cornerOf(to) }
  ]));
  for (const { edge, terminal } of loops) {
    connections[edgeId(edge)] = {
      ...loop(terminal.box, terminal.slot === "left" ? "left" : "right", edge.label),
      source: cornerOf(terminal),
      target: cornerOf(terminal)
    };
  }
  return connections;
}
var loopReach = 36;
var loopSpan = 20;
var labelWidth = (label) => Math.max(label.length, 1) * labelCharWidth + labelPadding;
var loopAt = (x, out, y, labelX) => ({
  points: [
    [x, y - loopSpan / 2],
    [out, y - loopSpan / 2],
    [out, y + loopSpan / 2],
    [x, y + loopSpan / 2]
  ],
  label: [Math.round(labelX), y]
});
function loop(box, side, label) {
  const x = side === "right" ? box.x + box.width : box.x;
  const out = side === "right" ? x + loopReach : x - loopReach;
  const y = Math.round(box.y + box.height / 2);
  const beside = out + Math.sign(out - x) * (6 + labelWidth(label) / 2);
  return loopAt(x, out, y, beside);
}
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
function channel(grid, ref) {
  const found = "horizontal" in ref ? grid.horizontal[ref.horizontal] : grid.vertical[ref.vertical];
  if (found === undefined) {
    throw new Error("a path runs only in channels of its grid");
  }
  return found;
}
function drawAll(edges, grid, viaChannel) {
  const paths = edges.flatMap((edge) => {
    const path = planPath(edge, grid, viaChannel.has(edgeId(edge)));
    return path ? [path] : [];
  });
  const routes = placePorts(paths);
  const tracks = assignTracks(routes, (route) => walk(route, (ref) => channel(grid, ref).at), grid);
  return routes.map((route) => ({
    id: route.path.id,
    edge: route.path.edge,
    from: route.path.from,
    to: route.path.to,
    points: withoutStraightBends(walk(route, (ref, index) => tracks.get(trackKey(route.path, ref, index)) ?? channel(grid, ref).at))
  }));
}
var bottomOf = (box) => box.y + box.height;
var encloses = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y && inner.x + inner.width <= outer.x + outer.width && bottomOf(inner) <= bottomOf(outer);
function planPath(edge, grid, viaChannel) {
  const { source, target } = edge;
  const from = grid.terminals.get(source);
  const to = grid.terminals.get(target);
  if (!from || !to || source === target) {
    return;
  }
  if (encloses(from.box, to.box) || encloses(to.box, from.box)) {
    return;
  }
  const id = edgeId(edge);
  const fromX = from.box.x + from.box.width / 2;
  const toX = to.box.x + to.box.width / 2;
  const toY = to.box.y + to.box.height / 2;
  const path = (sourceSide, targetSide, bends, targetToward = ([x]) => x) => ({ edge, id, from, to, sourceSide, targetSide, bends, targetToward });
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
    if (leaving === entering) {
      return path(sourceSide, targetSide, [{ horizontal: entering }, { target: true }]);
    }
    if (!viaChannel && passes(fromX, top, bottom)) {
      return path(sourceSide, targetSide, [{ horizontal: entering }, { target: true }]);
    }
    if (!viaChannel && passes(inLine, top, bottom)) {
      return path(sourceSide, targetSide, [{ horizontal: leaving }, { target: true }]);
    }
    const detour = byDetour.find((candidate) => passes(candidate.at, top, bottom)) ?? byDetour[0];
    if (detour === undefined) {
      throw new Error("a grid has vertical channels");
    }
    const { at, index } = detour;
    return path(sourceSide, targetSide, [{ horizontal: leaving }, { vertical: index }, { horizontal: entering }, { target: true }], () => at);
  };
  if (to.rows[0] > from.rows[1]) {
    return across("bottom", "top", from.rows[1] + 1, to.rows[0], [bottomOf(from.box), to.box.y]);
  }
  if (to.rows[1] < from.rows[0] && !grid.flow) {
    return across("top", "bottom", from.rows[0], to.rows[1] + 1, [bottomOf(to.box), from.box.y]);
  }
  if (to.rows[1] < from.rows[0]) {
    const facingSource = fromX < toX ? "left" : "right";
    const side = to.slot === "single" ? facingSource : to.slot;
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
var along = (side) => side === "top" || side === "bottom" ? 0 : 1;
function walk({ path, start, end }, at) {
  const points = [start];
  let [x, y] = start;
  let vertical = along(path.sourceSide) === 0;
  for (const [index, bend] of path.bends.entries()) {
    let value;
    if ("target" in bend) {
      value = end[vertical ? 1 : 0];
    } else if ("midway" in bend) {
      value = Math.round((start[0] + end[0]) / 2);
    } else {
      value = at(bend, index);
    }
    if (vertical) {
      y = value;
    } else {
      x = value;
    }
    points.push([x, y]);
    vertical = !vertical;
  }
  points.push(end);
  return points;
}
function sideSpan(box, side) {
  return along(side) === 0 ? [box.x + portInset, box.x + box.width - portInset] : [box.y + sidePortInset, bottomOf(box) - sidePortInset];
}
function onSide(box, side, position) {
  if (side === "top") {
    return [position, box.y];
  }
  if (side === "bottom") {
    return [position, bottomOf(box)];
  }
  if (side === "left") {
    return [box.x, position];
  }
  return [box.x + box.width, position];
}
var fansOut = (path) => along(path.sourceSide) === 0 && (path.edge.ordinal ?? 1) === 1;
function placePorts(paths) {
  const sourceSlot = (path) => fansOut(path) ? `${path.edge.source} ${path.sourceSide}` : `${path.id} source`;
  const sourceDemands = (toward) => paths.map((path, order) => ({
    slot: sourceSlot(path),
    terminal: path.edge.source,
    box: path.from.box,
    side: path.sourceSide,
    toward: toward(path),
    order
  }));
  const middle = (path) => {
    const [low, high] = sideSpan(path.from.box, path.sourceSide);
    return path.sourceToward ?? (low + high) / 2;
  };
  const sources = spreadPorts(sourceDemands(middle));
  const sourcePort = (path) => onSide(path.from.box, path.sourceSide, sources(sourceSlot(path)));
  const placed = spreadPorts([
    ...sourceDemands((path) => sources(sourceSlot(path))),
    ...paths.map((path, order) => ({
      slot: `${path.id} target`,
      terminal: path.edge.target,
      box: path.to.box,
      side: path.targetSide,
      toward: path.targetToward(sourcePort(path)),
      order
    }))
  ]);
  return paths.map((path) => ({
    path,
    start: onSide(path.from.box, path.sourceSide, placed(sourceSlot(path))),
    end: onSide(path.to.box, path.targetSide, placed(`${path.id} target`))
  }));
}
function spreadPorts(demands) {
  const positions = new Map;
  const bySide = new Map;
  for (const demand of demands) {
    const key = `${demand.terminal} ${demand.side}`;
    const onThisSide = bySide.get(key) ?? { box: demand.box, side: demand.side, slots: new Map };
    onThisSide.slots.set(demand.slot, demand);
    bySide.set(key, onThisSide);
  }
  for (const { box, side, slots: bySlot } of bySide.values()) {
    const slots = [...bySlot.values()].toSorted((a, b) => a.toward - b.toward || a.order - b.order);
    const [low, high] = sideSpan(box, side);
    const pitch = along(side) === 0 ? portPitch : sidePortPitch;
    const spacing = slots.length > 1 ? Math.min(pitch, (high - low) / (slots.length - 1)) : 0;
    let previous;
    const forward = slots.map(({ slot, toward }) => {
      const clamped = Math.min(Math.max(toward, low), high);
      previous = previous === undefined ? clamped : Math.max(clamped, previous + spacing);
      return { slot, position: previous };
    });
    let next;
    for (const { slot, position } of forward.toReversed()) {
      next = next === undefined ? Math.min(position, high) : Math.min(position, next - spacing);
      positions.set(slot, Math.round(next));
    }
  }
  return (slot) => {
    const position = positions.get(slot);
    if (position === undefined) {
      throw new Error(`no port demand for slot ${slot}`);
    }
    return position;
  };
}
function trackKey(path, ref, index) {
  const name = "horizontal" in ref ? `horizontal ${ref.horizontal}` : `vertical ${ref.vertical}`;
  const shared = index === 0 && fansOut(path);
  return `${name} ${shared ? `${path.edge.source} ${path.sourceSide}` : `${path.id} ${index}`}`;
}
function assignTracks(routes, centers, grid) {
  const legs = new Map;
  for (const [order, route] of routes.entries()) {
    const { path } = route;
    const points = centers(route);
    for (const [index, bend] of path.bends.entries()) {
      if ("target" in bend || "midway" in bend) {
        continue;
      }
      const axis = "horizontal" in bend ? 0 : 1;
      const legStart = points[index + 1];
      const legEnd = points[index + 2];
      if (legStart === undefined || legEnd === undefined) {
        throw new Error("a walk has a point after every bend and the end");
      }
      const [a, b] = [legStart[axis], legEnd[axis]];
      if (Math.abs(a - b) < 1) {
        continue;
      }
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
    }
  }
  const tracks = new Map;
  for (const [name, inChannel] of legs) {
    const [kind, index] = name.split(" ");
    const { at, room } = channel(grid, kind === "horizontal" ? { horizontal: Number(index) } : { vertical: Number(index) });
    const ends = [];
    const trackOf = new Map;
    for (const [key, leg] of [...inChannel].toSorted(([, a], [, b]) => a.low - b.low || a.order - b.order)) {
      let track = ends.findIndex((end) => end + trackGap <= leg.low);
      if (track === -1) {
        track = ends.push(leg.high) - 1;
      } else {
        ends[track] = leg.high;
      }
      trackOf.set(key, track);
    }
    const count = ends.length;
    const pitch = count > 1 ? Math.min(trackPitch, Math.max(0, room) / (count - 1)) : 0;
    for (const [key, track] of trackOf) {
      tracks.set(key, Math.round(at + (track - (count - 1) / 2) * pitch));
    }
  }
  return tracks;
}
function pairs(points) {
  const result = [];
  let previous;
  for (const point of points) {
    if (previous !== undefined) {
      result.push([previous, point]);
    }
    previous = point;
  }
  return result;
}
function crossesNode(points, obstacles) {
  return pairs(points).some(([[x1, y1], [x2, y2]]) => {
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
    if (start > from) {
      pieces.push([from, Math.min(start, high)]);
    }
    from = Math.max(from, end);
  }
  if (from < high) {
    pieces.push([from, high]);
  }
  return pieces.filter(([start, end]) => end - start > 1);
}
var intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < bottomOf(b) && b.y < bottomOf(a);
function placeLabels(drawn, grid) {
  const segments = drawn.flatMap(({ id, points }) => pairs(points).map(([from, to]) => ({ id, from, to })));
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
  const labeled = [];
  for (const connection of drawn) {
    const { id, edge } = connection;
    const width = labelWidth(edge.label);
    const around = ([x, y]) => ({
      x: x - width / 2,
      y: y - labelHeight / 2,
      width,
      height: labelHeight
    });
    const candidates = segments.filter((segment) => segment.id === id).flatMap((segment) => {
      const axis = axisOf(segment);
      const cross = axis === 1 ? 0 : 1;
      const line = segment.from[cross];
      const at = (value) => axis === 1 ? [line, Math.round(value)] : [Math.round(value), line];
      const covered = segments.filter((other) => other.id !== id && axisOf(other) === axis && other.from[cross] === line).map((other) => extent(other, axis));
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
    const best = apart ?? free[0] ?? candidates[0];
    if (best === undefined) {
      throw new Error(`connection ${id} has no segment for its label`);
    }
    const label = best.middle;
    labeled.push({ ...connection, label });
    taken.push(around(label));
  }
  return labeled;
}
function withoutStraightBends(points) {
  const kept = [];
  for (const point of points) {
    const last = kept.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1]) {
      continue;
    }
    const before = kept.at(-2);
    const straight = before !== undefined && last !== undefined && (before[0] === last[0] && last[0] === point[0] || before[1] === last[1] && last[1] === point[1]);
    if (straight) {
      kept.pop();
    }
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
function entry(values, index) {
  const value = values[index];
  if (value === undefined) {
    throw new Error(`index ${index} is outside the table`);
  }
  return value;
}
var covers = ([first, last], index) => first <= index && index <= last;
var across = (axis) => axis === "columns" ? "rows" : "columns";
var within = (outer, inner) => outer.columns[0] <= inner.columns[0] && inner.columns[1] <= outer.columns[1] && outer.rows[0] <= inner.rows[0] && inner.rows[1] <= outer.rows[1];
var contains = (outer, inner) => within(outer, inner) && (inner.parent === outer.id || !within(inner, outer));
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
    const width = columnWidths[gap];
    if (width !== undefined) {
      columnX.push(x);
      x += width;
    }
  }
  const horizontal = [];
  const rowY = [];
  let y = 0;
  for (let gap = 0;gap <= rowCount; gap++) {
    let height = channels.horizontal;
    if (gap === 0) {
      height = 0;
    } else if (gap === rowCount) {
      height = channels.bottom;
    }
    const channel = height + (extra.horizontal?.[gap] ?? 0);
    y += stacked(ending("rows", gap), "rows", columnWidths.length) * groupPadding;
    horizontal.push({ at: y + channel / 2, room: channel - 2 * trackClearance });
    y += channel + stacked(starting("rows", gap), "rows", columnWidths.length) * (groupHeader + headerGap);
    const rowHeight = rowHeights[gap];
    if (rowHeight !== undefined) {
      rowY.push(y);
      y += rowHeight;
    }
  }
  const groups = spans.map((span) => {
    const [first, last] = span.columns;
    const [top, bottom] = span.rows;
    const left = entry(columnX, first) - depth(span, starting("columns", first)) * groupPadding;
    const right = entry(columnX, last) + entry(columnWidths, last) + depth(span, ending("columns", last + 1)) * groupPadding;
    const upper = entry(rowY, top) - depth(span, starting("rows", top)) * (groupHeader + headerGap);
    const lower = entry(rowY, bottom) + entry(rowHeights, bottom) + depth(span, ending("rows", bottom + 1)) * groupPadding;
    return { span, box: { x: left, y: upper, width: right - left, height: lower - upper } };
  });
  return { columnX, rowY, groups, vertical, horizontal };
}
function outermostFirst(groups) {
  const ancestors = (span) => groups.filter((other) => other.span !== span && contains(other.span, span)).length;
  return groups.toSorted((a, b) => ancestors(a.span) - ancestors(b.span)).map(({ span, box }) => ({ id: span.id, box }));
}
function connect(diagram, cells, grid, flow) {
  const terminals = new Map;
  const obstacles = [];
  for (const [id, { row, column, slot, box }] of cells) {
    terminals.set(id, { box, rows: [row, row], columns: [column, column], slot });
    obstacles.push(box);
  }
  for (const { span, box } of grid.groups) {
    terminals.set(span.id, { box, rows: span.rows, columns: span.columns, slot: "single" });
  }
  const headers = new Map(grid.groups.map(({ span, box: { x, y, width } }) => [
    span.id,
    { x, y, width, height: groupHeader }
  ]));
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
var inGroup = (groups, group, outer) => group === outer.id || groups.some(({ id, parent }) => id === group && parent === outer.id);
function backEdges(diagram) {
  const successors = Map.groupBy(diagram.edges, (edge) => edge.source);
  const back = new Set;
  const onPath = new Set;
  const done = new Set;
  const visit = (id) => {
    onPath.add(id);
    for (const edge of successors.get(id) ?? []) {
      if (onPath.has(edge.target)) {
        back.add(edge);
      } else if (!done.has(edge.target)) {
        visit(edge.target);
      }
    }
    onPath.delete(id);
    done.add(id);
  };
  for (const node of diagram.nodes) {
    if (!done.has(node.id)) {
      visit(node.id);
    }
  }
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
  const rowOfLayer = (layer) => usedLayers.indexOf(layer);
  const columns = [undefined, ...diagram.groups.map((group) => group.id)].map((id) => ({
    id,
    members: diagram.nodes.flatMap((node, index) => node.group === id ? [{ id: node.id, index, layer: layerOf(node.id) }] : [])
  })).filter(({ members }) => members.length > 0);
  const columnOf = new Map(columns.flatMap(({ members }, column) => members.map(({ id }) => [id, column])));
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
  for (const [column, { members }] of columns.entries()) {
    const rows = [];
    const byLayer = members.toSorted((a, b) => rowOfLayer(a.layer) - rowOfLayer(b.layer) || a.index - b.index);
    for (const member of byLayer) {
      const { layer } = member;
      const open = rows.at(-1);
      if (open?.inRow.length === 1 && open.layer === layer) {
        open.inRow.push(member);
      } else {
        const row = Math.max((open?.row ?? -1) + 1, rowOfLayer(layer));
        rows.push({ row, layer, inRow: [member] });
      }
    }
    for (const { row, inRow } of rows) {
      rowCount = Math.max(rowCount, row + 1);
      const pair = inRow.toSorted((a, b) => barycenter(a.id) - barycenter(b.id) || a.index - b.index);
      for (const [index, { id }] of pair.entries()) {
        let slot = "single";
        if (pair.length !== 1) {
          slot = index === 0 ? "left" : "right";
        }
        seats.push({ id, row, column, slot });
      }
    }
  }
  const allRows = [0, rowCount - 1];
  const spans = diagram.groups.flatMap((group) => {
    const held = columns.flatMap(({ id }, column) => inGroup(diagram.groups, id, group) ? [column] : []);
    const [first] = held;
    const last = held.at(-1);
    return first === undefined || last === undefined ? [] : [{ id: group.id, parent: group.parent, columns: [first, last], rows: allRows }];
  });
  const grid = table(columns.map(() => columnWidth), Array.from({ length: rowCount }, () => nodeSize.height), spans, { vertical: 48, horizontal: layerSeparation, bottom: 32 }, extra);
  const cells = new Map(seats.map(({ id, row, column, slot }) => [
    id,
    {
      row,
      column,
      slot,
      box: {
        x: entry(grid.columnX, column) + slotX[slot],
        y: entry(grid.rowY, row),
        ...nodeSize
      }
    }
  ]));
  return {
    positions: positionsOf(cells),
    connections: connect(diagram, cells, grid, true),
    groups: outermostFirst(grid.groups),
    channels: { vertical: grid.vertical, horizontal: grid.horizontal }
  };
}
var blockWidth = 3;
function architectureGrid(diagram, gap = 48, extra = {}) {
  const nodesIn = (group) => diagram.nodes.filter((node) => node.group === group);
  const bands = [
    {
      id: undefined,
      groups: diagram.groups.filter((group) => group.outer !== true && group.parent === undefined)
    },
    ...diagram.groups.filter((group) => group.outer === true).map(({ id }) => ({ id, groups: diagram.groups.filter((group) => group.parent === id) }))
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
    if (blocks.length === 0 && band.id === undefined) {
      continue;
    }
    let column = 0;
    let height = 1;
    for (const { id, nodes } of blocks) {
      const width = Math.max(1, Math.min(nodes.length, blockWidth));
      const rows = Math.max(1, Math.ceil(nodes.length / blockWidth));
      for (const [index, node] of nodes.entries()) {
        seats.push({
          id: node.id,
          row: rowCount + Math.floor(index / blockWidth),
          column: column + index % blockWidth
        });
      }
      if (id !== undefined) {
        spans.push({
          id,
          parent: band.id,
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
  if (rowCount === 0) {
    return { positions: {}, connections: {}, groups: [] };
  }
  const grid = table(Array.from({ length: columnCount }, () => nodeSize.width), Array.from({ length: rowCount }, () => nodeSize.height), spans, { vertical: gap, horizontal: 64, bottom: 32 }, extra);
  const cells = new Map(seats.map(({ id, row, column }) => [
    id,
    {
      row,
      column,
      slot: "single",
      box: { x: entry(grid.columnX, column), y: entry(grid.rowY, row), ...nodeSize }
    }
  ]));
  return {
    positions: positionsOf(cells),
    connections: connect(diagram, cells, grid, false),
    groups: outermostFirst(grid.groups),
    channels: { vertical: grid.vertical, horizontal: grid.horizontal }
  };
}
var stepHeight = 40;
function sequenceGrid(diagram) {
  const columnOf = new Map(diagram.nodes.map((node, column) => [node.id, column]));
  const steps = diagram.edges.flatMap((edge) => {
    const from = columnOf.get(edge.source);
    const to = columnOf.get(edge.target);
    return from === undefined || to === undefined ? [] : [{ edge, from, to }];
  });
  const rowCount = 1 + steps.length;
  const spans = diagram.groups.flatMap((group) => {
    const held = diagram.nodes.flatMap((node, column) => inGroup(diagram.groups, node.group, group) ? [column] : []);
    const [first] = held;
    const last = held.at(-1);
    return first === undefined || last === undefined ? [] : [{ id: group.id, parent: group.parent, columns: [first, last], rows: [0, rowCount - 1] }];
  });
  const grid = table(diagram.nodes.map(() => nodeSize.width), [nodeSize.height, ...steps.map(() => stepHeight)], spans, { vertical: 48, horizontal: 0, bottom: 16 });
  const top = entry(grid.rowY, 0);
  const corner = (column) => [entry(grid.columnX, column), top];
  const positions = Object.fromEntries(diagram.nodes.map((node, column) => [node.id, corner(column)]));
  const timeline = rowCount === 1 ? 0 : entry(grid.rowY, rowCount - 1) + stepHeight - top - nodeSize.height;
  const middle = (column) => entry(grid.columnX, column) + nodeSize.width / 2;
  const rows = steps.map(({ edge, from, to }, index) => ({
    edge,
    from,
    to,
    y: entry(grid.rowY, index + 1) + stepHeight / 2
  }));
  return {
    positions,
    connections: Object.fromEntries(rows.map(({ edge, from, to, y }) => [
      edgeId(edge),
      {
        ...step(middle(from), middle(to), y, edge.label, edge.source === edge.target),
        source: corner(from),
        target: corner(to)
      }
    ])),
    groups: outermostFirst(grid.groups),
    steps: Object.fromEntries(rows.map(({ edge, y }) => [edgeId(edge), y])),
    timelines: Object.fromEntries(diagram.nodes.map((node) => [node.id, timeline]))
  };
}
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
    if (!previous || !next) {
      return `${index === 0 ? "M" : "L"}${round(x)},${round(y)}`;
    }
    const r = Math.min(radius, Math.hypot(x - previous[0], y - previous[1]) / 2, Math.hypot(next[0] - x, next[1] - y) / 2);
    const before = [x - Math.sign(x - previous[0]) * r, y - Math.sign(y - previous[1]) * r];
    const after = [x + Math.sign(next[0] - x) * r, y + Math.sign(next[1] - y) * r];
    const rounded = (point) => point.map((value) => round(value)).join(",");
    return `L${rounded(before)} Q${round(x)},${round(y)} ${rounded(after)}`;
  }).join(" ");
}
function compareVersions(base, current) {
  const comparison = compare(base, current);
  if (comparison.changes.size === 0) {
    return;
  }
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
function arrowOf([[x1, y1], [x2, y2]], size) {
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
  if (routeY > bottom) {
    return { x, y: bottom, width: 0, height: routeY - bottom };
  }
  if (routeY < box.y) {
    return { x, y: routeY, width: 0, height: box.y - routeY };
  }
  return;
}
var fineStep = 4;
function stops(low, high, size) {
  const middle = (low + high) / 2;
  const fits = high - low > size;
  const from = fits ? low + size / 2 : low + fineStep;
  const to = fits ? high - size / 2 : high - fineStep;
  if (to <= from) {
    return [middle];
  }
  const count = Math.min(fits ? 8 : 16, Math.ceil((to - from) / (fits ? step2 : fineStep)));
  return [
    middle,
    ...Array.from({ length: count + 1 }, (_, index) => from + (to - from) * index / count)
  ].toSorted((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
}
function ownPieces(segment, others) {
  const axis = segment[0][1] === segment[1][1] ? 0 : 1;
  const extent = ([a, b]) => a[axis] < b[axis] ? [a[axis], b[axis]] : [b[axis], a[axis]];
  const covered = others.filter(([a, b]) => a[1 - axis] === segment[0][1 - axis] && b[1 - axis] === a[1 - axis]).map((other) => extent(other)).toSorted((a, b) => a[0] - b[0]);
  const [low, high] = extent(segment);
  const pieces = [];
  let from = low;
  for (const [start, end] of covered) {
    if (start > from) {
      pieces.push([from, Math.min(start, high)]);
    }
    from = Math.max(from, end);
  }
  if (from < high) {
    pieces.push([from, high]);
  }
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
  const [best, ...rest] = [...across(-1, false), ...beside, ...across(-1, true)];
  const [x, y] = route[0]?.[0] ?? [0, 0];
  const preferred = best === undefined ? [
    place(route[0] ?? [
      [x, y],
      [x, y]
    ], x, y, y)
  ] : [best, ...rest];
  return {
    preferred,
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
  if (x1 !== x2 && inChannel) {
    return { channel };
  }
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
    if (!source || !target) {
      return [];
    }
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
    return [{ id, edge, points, route: pairs(points) }];
  });
  const lines = routed.flatMap(({ route }) => route);
  const blocked = [
    ...nodeBoxes.map((box) => widened(box, nodeClearance)),
    ...headers,
    ...routed.flatMap(({ route }) => {
      const last = route.at(-1);
      return last === undefined ? [] : [arrowOf(last, settings.arrowSize)];
    })
  ];
  const clear = (placement) => {
    const leader = leaderOf(placement);
    return (leader ? [placement.box, leader] : [placement.box]).every((part) => !blocked.some((box) => intersects2(part, box)) && !lines.some((line) => line !== placement.anchor && intersects2(part, widened(spanOf(line), lineClearance2))));
  };
  const crowded = new Map;
  const edges = routed.map(({ id, edge, points, route }) => {
    if (!edge.label) {
      return { id, edge, points };
    }
    const text = shortLabel(edge.label, settings.limit);
    const reserved = settings.reserved.get(id);
    const width = Math.max(settings.measure(text), reserved === undefined ? 0 : settings.measure(shortLabel(reserved, settings.limit)));
    if (sequence) {
      const anchor = auto.connections[id]?.label ?? points[0];
      if (anchor === undefined) {
        throw new Error(`edge ${id} has no route`);
      }
      const [x, y] = anchor;
      const at = edge.source === edge.target ? [Math.max(...points.map(([px]) => px)) + 14 + width / 2, y] : [x, y - sequenceLift];
      return { id, edge, points, label: { text, at, width, routeY: at[1] } };
    }
    const { preferred, fallback } = candidates(route, lines.filter((line) => !route.includes(line)), width, [...nodeBoxes, ...headers], below === true || below.has(id));
    let placement = preferred.find((candidate) => clear(candidate)) ?? fallback.find((candidate) => clear(candidate));
    if (!placement) {
      placement = preferred[0];
      crowded.set(id, auto.channels && roomFor(placement.anchor, width, auto.channels));
    }
    const leader = leaderOf(placement);
    for (const part of leader ? [placement.box, leader] : [placement.box]) {
      blocked.push(widened(part, labelClearance));
    }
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
      if (!room) {
        continue;
      }
      const { channel, gap } = room;
      if (gap !== undefined) {
        widening.add(gap);
        continue;
      }
      if (channel === 0) {
        below.add(id);
      }
      const index = Math.max(channel, 1);
      if ((extra.horizontal[index] ?? 0) < maxGrowth * step2) {
        growing.add(index);
      }
    }
    if (widening.size === 0 && growing.size === 0) {
      return {
        layout: auto,
        edges: crowded.size === 0 ? edges : placeAll(diagram, auto, settings, true).edges
      };
    }
    for (const index of widening) {
      extra.vertical[index] = (extra.vertical[index] ?? 0) + step2;
    }
    for (const index of growing) {
      extra.horizontal[index] = (extra.horizontal[index] ?? 0) + step2;
    }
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
  if (diagram.layout === "architecture") {
    return architectureGrid(diagram, 48, extra);
  }
  if (diagram.layout === "sequence") {
    return sequenceGrid(diagram);
  }
  return diagram.nodes.some((node) => node.group !== undefined) ? flowGrid(diagram, extra) : layeredLayout(diagram);
}
function backEdgesByOrder(diagram) {
  const order = new Map(diagram.nodes.map((node, index) => [node.id, index]));
  const successors = Map.groupBy(diagram.edges, (edge) => edge.source);
  const reaches = (from, to) => {
    const seen = new Set([from]);
    for (const id of seen) {
      if (id === to) {
        return true;
      }
      for (const edge of successors.get(id) ?? []) {
        seen.add(edge.target);
      }
    }
    return false;
  };
  return (edge) => (order.get(edge.target) ?? 0) <= (order.get(edge.source) ?? 0) && reaches(edge.target, edge.source);
}
function layeredLayout(diagram) {
  const ids = new Set(diagram.nodes.map((node) => node.id));
  const edges = diagram.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const isBack = backEdgesByOrder({ ...diagram, edges });
  const graph = new ie.Graph({ multigraph: true });
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: layerSeparation });
  for (const node of diagram.nodes) {
    graph.setNode(`n${node.id}`, { ...nodeSize });
  }
  const loops = edges.filter((edge) => edge.source === edge.target);
  const laidOut = edges.filter((edge) => edge.source !== edge.target).map((edge) => {
    const back = isBack(edge);
    const [from, to] = back ? [edge.target, edge.source] : [edge.source, edge.target];
    graph.setEdge(`n${from}`, `n${to}`, {}, edgeId(edge));
    return { edge, from, to, back };
  });
  Oe(graph, { disableOptimalOrderHeuristic: true });
  const center = (id) => {
    const { x, y } = graph.node(`n${id}`);
    if (x === undefined || y === undefined) {
      throw new Error(`dagre laid out no position for node ${id}`);
    }
    return [x, y];
  };
  const corner = (id) => {
    const [x, y] = center(id);
    return [x - nodeSize.width / 2, y - nodeSize.height / 2];
  };
  const positions = Object.fromEntries(diagram.nodes.map((node) => [node.id, corner(node.id)]));
  const layers = new Set(diagram.nodes.map((node) => center(node.id)[1]));
  const connections = {};
  for (const { edge, from, to, back } of laidOut) {
    const dummies = (graph.edge(`n${from}`, `n${to}`, edgeId(edge)).points ?? []).slice(1, -1).map(({ x, y }) => [x, y]);
    if (back) {
      dummies.reverse();
    }
    const connection = longEdge(center(edge.source), center(edge.target), dummies, layers);
    if (connection) {
      connections[edgeId(edge)] = {
        ...connection,
        source: corner(edge.source),
        target: corner(edge.target)
      };
    }
  }
  for (const edge of loops) {
    const [x, y] = corner(edge.source);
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
  const [firstPassed] = passed;
  const lastPassed = passed.at(-1);
  if (firstPassed === undefined || lastPassed === undefined) {
    return;
  }
  const gaps = stops.filter((stop) => ("gap" in stop));
  const labelGap = gaps[Math.floor(gaps.length / 2)];
  const half = nodeSize.height / 2;
  if (targetY < sourceY) {
    const beside = (x, toward) => x + Math.sign(toward - x || 1) * (nodeSize.width / 2 + nodeClearance2);
    stops.unshift({ gap: sourceY + half + layerSeparation / 2 }, { layer: beside(sourceX, firstPassed) });
    stops.push({ layer: beside(targetX, lastPassed) }, { gap: targetY - half - layerSeparation / 2 });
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
      if (stop === labelGap) {
        beforeLabel = x;
      }
      continue;
    }
    if (stop.layer !== x) {
      if (bend === undefined) {
        return;
      }
      points.push([x, bend], [stop.layer, bend]);
    }
    if (beforeLabel !== undefined && labelGap && !label) {
      label = [(beforeLabel + stop.layer) / 2, labelGap.gap];
    }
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
var invalidXmlCharacterPattern = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
var escape = (text) => text.replaceAll(invalidXmlCharacterPattern, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
var colors = { added: "#40c1ac", changed: "#60a5fa", removed: "#f6459d" };
var number = (value) => Number(value.toFixed(2));
function dottedFlow(path, color) {
  return `<path class="dotted-flow" d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="1 8"><animate attributeName="stroke-dashoffset" from="0" to="-18" dur="1.2s" repeatCount="indefinite"/></path>`;
}
function sequenceTrail(path, points, color, index, steps) {
  let total = 0;
  let previous;
  for (const point of points) {
    if (previous !== undefined) {
      total += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    }
    previous = point;
  }
  const length = number(total);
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
  if (errors.length > 0) {
    throw new Error(errors.join(`
`));
  }
  const comparison = baseDiagram && compareVersions({ diagram: baseDiagram, layout: {} }, { diagram: currentDiagram, layout: {} });
  const diagram = comparison ? comparison.union : currentDiagram;
  const changes = comparison ? comparison.changes : new Map;
  const gap = Math.max(48, ...[...diagram.edges.map((edge) => edge.label), ...comparison?.reserved.values() ?? []].map((label) => labelWidth(shortLabel(label)) + 32));
  const laid = scene(diagram, (extra) => comparison && diagram.layout === "architecture" ? architectureGrid(diagram, gap, extra) : autoLayout(diagram, extra), { reserved: comparison?.reserved });
  const auto = laid.layout;
  if (diagram.nodes.length === 0 && auto.groups.length === 0) {
    throw new Error("Cannot export an empty diagram.");
  }
  const positionOf = (id) => {
    const position = auto.positions[id];
    if (position === undefined) {
      throw new Error(`The automatic layout has no position for node ${id}.`);
    }
    return position;
  };
  const sequence = diagram.layout === "sequence";
  const nodeBoxes = diagram.nodes.map((node) => {
    const [x, y] = positionOf(node.id);
    return { x, y, ...nodeSize };
  });
  const notes = parseNotes(current.notes);
  const title = (id, label) => `<title>${escape([label, ...notes.filter((note) => note.target === id).map((note) => note.text)].join(`
`))}</title>`;
  const boxes = auto.groups.map(({ box }) => box);
  const groups = auto.groups.map(({ id, box }) => {
    const group = diagram.groups.find((candidate) => candidate.id === id);
    if (group === undefined) {
      throw new Error(`The automatic layout placed an unknown group ${id}.`);
    }
    const change = changes.get(id);
    return `<g>${title(id, group.label)}<defs><clipPath id="group-label-${id}"><rect x="${box.x + 16}" y="${box.y}" width="${box.width - 32}" height="40"/></clipPath></defs><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="12" fill="#0b1220" stroke="${change ? colors[change] : "#1e293b"}"/><text x="${box.x + 16}" y="${box.y + 26}" class="group-label" clip-path="url(#group-label-${id})">${escape(group.label)}</text></g>`;
  });
  const timelines = diagram.nodes.flatMap((node) => {
    const length = auto.timelines?.[node.id];
    if (length === undefined || length === 0) {
      return [];
    }
    const [x, y] = positionOf(node.id);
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
    for (const [x, y] of points) {
      boxes.push({ x, y, width: 0, height: 0 });
    }
    const animated = (edge.animated === true || diagram.layout === "sequence") && change !== "removed";
    let color = "#64748b";
    if (change !== undefined) {
      color = colors[change];
    } else if (animated && !comparison && !sequence) {
      color = "#529aff";
    }
    const path = roundedPath(points);
    if (sequence) {
      const row = auto.steps?.[id] ?? points[0]?.[1];
      if (row === undefined) {
        throw new Error(`The sequence step ${id} has neither a row nor a route.`);
      }
      const gutterX = Math.min(...nodeBoxes.map((box) => box.x)) - 22;
      labels.push(`<text data-step="${escape(id)}" x="${gutterX}" y="${row + 4}" class="step-number" fill="${change ? colors[change] : "#64748b"}">${index + 1}</text>`);
      boxes.push({ x: gutterX - 14, y: row - 10, width: 24, height: 20 });
    }
    let flow = "";
    let lineStyle = "";
    if (animated) {
      flow = sequence ? sequenceTrail(path, points, comparison ? color : "#93c5fd", activeEdges.indexOf(drawn), activeEdges.length) : dottedFlow(path, color);
      lineStyle = ` class="flow" stroke-opacity="${sequence ? "0.8" : "0.25"}"`;
    } else if (change === "removed") {
      lineStyle = ' stroke-dasharray="5 4" opacity="0.6"';
    }
    return `<g>${title(id, `${edge.source} → ${edge.target}: ${edge.label}`)}<defs><marker id="arrow-${index}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 Z" fill="${color}"/></marker></defs><path data-edge="${escape(id)}" d="${path}" fill="none" stroke="${color}" stroke-width="1.5" marker-end="url(#arrow-${index})"${lineStyle}/>${flow}</g>`;
  });
  const nodes = diagram.nodes.map((node) => {
    const [x, y] = positionOf(node.id);
    boxes.push({ x, y, ...nodeSize });
    const kind = kindStyles[node.kind];
    const change = changes.get(node.id);
    const count = sequence ? 0 : notes.filter((note) => note.target === node.id).length;
    const subtitle = [change, kind.tag, count ? `${count} note${count === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
    return `<g>${title(node.id, node.label)}<defs><clipPath id="node-label-${node.id}"><rect x="${x + 42}" y="${y}" width="${nodeSize.width - 52}" height="${nodeSize.height}"/></clipPath></defs><rect data-node="${node.id}" x="${x}" y="${y}" width="${nodeSize.width}" height="${nodeSize.height}" rx="8" fill="#0f172a" stroke="${change ? colors[change] : "#334155"}"${kind.dashed === true || change === "removed" ? ' stroke-dasharray="5 4"' : ""}/><svg x="${x + 12}" y="${y + 18}" width="20" height="20" viewBox="0 0 24 24"><path d="${kind.icon}" fill="none" stroke="#9d9d9d" stroke-width="1.5"/></svg><g clip-path="url(#node-label-${node.id})"><text x="${x + 42}" y="${y + (subtitle ? 25 : 33)}" class="node-label"${change === "removed" ? ' text-decoration="line-through"' : ""}>${escape(node.label)}</text>${subtitle ? `<text x="${x + 42}" y="${y + 43}" class="subtitle" fill="${change ? colors[change] : "#9d9d9d"}">${escape(subtitle)}</text>` : ""}</g></g>`;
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
  const name = comparison ? `${current.name} compared with ${base.name}` : current.name;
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
      const content = await readFile2(join2(dir, `${name}${suffix}`), "utf8").catch(() => null);
      return content === null ? [] : [[suffix, content]];
    }));
    return toDiagramFiles(name, Object.fromEntries(parts.flat()));
  }));
  return { names, diagrams };
}
async function exportSvg(dir, name, against) {
  const { diagrams } = await readDiagrams(dir);
  const named = name !== undefined && name !== "";
  const current = named ? diagrams.find((diagram) => diagram.name === name) : diagrams[0];
  if (!named && diagrams.length > 1) {
    throw new Error("SVG export needs --diagram when there are multiple diagrams.");
  }
  if (!current) {
    throw new Error(`No diagram found${named ? `: ${name}` : ""}.`);
  }
  const compared = against !== undefined && against !== "";
  const base = compared ? diagrams.find((diagram) => diagram.name === against) : undefined;
  if (compared && !base) {
    throw new Error(`No comparison diagram found: ${against}.`);
  }
  return renderSvg(current, base);
}
async function exportPage(page, dir) {
  const { names, diagrams } = await readDiagrams(dir);
  const data = JSON.stringify(diagrams).replaceAll("<", String.raw`\u003c`);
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
    if (content === "") {
      return [];
    }
    await rm2(path, { force: true });
    return [{ name, text: content.trim() }];
  }));
  return handoffs.flat();
}
async function waitForHandoffs(dir) {
  await mkdir2(dir, { recursive: true });
  return await new Promise((resolve, reject) => {
    let looking = false;
    let changed = false;
    const watcher = watch2(dir, look);
    look();
    function look() {
      if (looking) {
        changed = true;
        return;
      }
      looking = true;
      changed = false;
      take();
    }
    async function take() {
      let handoffs;
      try {
        handoffs = await takeHandoffs(dir);
      } catch (error) {
        watcher.close();
        reject(error instanceof Error ? error : new Error("Cannot take the handoffs", { cause: error }));
        return;
      }
      looking = false;
      if (handoffs.length > 0) {
        watcher.close();
        resolve(handoffs);
      } else if (changed) {
        look();
      }
    }
  });
}

// server/status.ts
import { createHash } from "node:crypto";
import { mkdir as mkdir3, readFile as readFile4, readdir as readdir4, writeFile as writeFile2 } from "node:fs/promises";
import { homedir } from "node:os";
import { join as join4, resolve as resolve2 } from "node:path";
var isSnapshot = (value) => typeof value === "object" && value !== null && Object.values(value).every((seen) => typeof seen === "object" && seen !== null && ("source" in seen) && typeof seen.source === "string" && ("notes" in seen) && typeof seen.notes === "string" && ("marks" in seen) && Array.isArray(seen.marks));
var nodeLine = (node) => `${nodeStatement(node)}${node.group !== undefined && node.group !== "" ? ` in [${node.group}]` : ""}`;
var noteKey = (note) => `${note.kind} ${note.forUser === true ? ">user " : ""}${note.target} ${note.text}`;
var noteMarker = (note) => {
  if (note.kind === "note") {
    return "note";
  }
  return note.done ? "✓" : "?";
};
function diff(before, after, key, show) {
  const was = new Map(before.map((item) => [key(item), item]));
  const now = new Map(after.map((item) => [key(item), item]));
  const lines = [];
  for (const [id, item] of now) {
    const old = was.get(id);
    if (old === undefined) {
      lines.push(`+ ${show(item)}`);
    } else if (show(old) !== show(item)) {
      lines.push(`~ ${show(item)}`);
    }
  }
  for (const [id, item] of was) {
    if (!now.has(id)) {
      lines.push(`- ${show(item)}`);
    }
  }
  return lines;
}
async function diagramStatus(dir, previous) {
  const read = async (file) => {
    try {
      return await readFile4(join4(dir, file), "utf8");
    } catch {
      return;
    }
  };
  const listing = await readdir4(dir).catch(() => []);
  const names = partNames(listing, ".txt").toSorted();
  const reports = await Promise.all(names.map(async (name) => {
    const [source, notes, marks] = await Promise.all([".txt", ".notes.md", ".marks"].map(async (suffix) => await read(`${name}${suffix}`)));
    const files = toDiagramFiles(name, { ".txt": source, ".notes.md": notes, ".marks": marks });
    const { nodes, edges, tags, errors } = parseDiagram(files.source);
    const entries = parseNotes(files.notes);
    const tagNames = new Set(tags.map((tag) => tag.name));
    const unknownTags = entries.map((note) => note.tag).filter((tag) => tag !== undefined && !tagNames.has(tag));
    const labels = new Map(nodes.map((node) => [node.id, node.label]));
    const targets = new Set([...labels.keys(), ...edges.map((edge) => edgeId(edge))]);
    const describe = (target) => labels.has(target) ? `${target} (${labels.get(target)})` : target;
    const describeNote = (note) => [
      noteMarker(note),
      note.forUser === true ? ">user" : undefined,
      note.tag !== undefined && note.tag !== "" ? `#${note.tag}` : undefined,
      note.target !== undefined && note.target !== "" ? `@${describe(note.target)}` : undefined,
      note.text,
      note.answer !== undefined && note.answer !== "" ? `→ ${note.answer}` : undefined
    ].filter(Boolean).join(" ");
    const questions = entries.filter((note) => note.kind === "question");
    const open = questions.filter((note) => !note.done);
    const forUser = open.filter((note) => note.forUser === true).length;
    const unknown = [...entries.map((note) => note.target), ...files.marks].filter((target) => target !== undefined && !targets.has(target));
    const seen = previous?.[name];
    let changes = [];
    if (previous && !seen) {
      changes = ["+ new diagram"];
    } else if (seen) {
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
var cacheDir = join4(process.env["XDG_CACHE_HOME"] ?? join4(homedir(), ".cache"), "diagram-canvas");
var snapshotPath = (dir) => join4(cacheDir, `${createHash("sha256").update(resolve2(dir)).digest("hex").slice(0, 16)}.json`);
async function runStatus(dir) {
  const path = snapshotPath(dir);
  let previous;
  try {
    previous = JSON.parse(await readFile4(path, "utf8"));
  } catch {}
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
var page = () => brotliDecompressSync(Buffer.from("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", "base64")).toString();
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
    if (url.startsWith("/__events")) {
      service.events(request, response);
      return;
    }
    if (url.startsWith("/__diagrams")) {
      (async () => {
        try {
          await service.api(request, response, url.slice("/__diagrams".length));
        } catch {
          response.statusCode = 500;
          response.end();
        }
      })();
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(html);
  }).listen(Number(values.port), values.host, () => {
    console.log(`Diagram canvas on http://${values.host}:${values.port}/ for ${service.root}`);
  });
}
