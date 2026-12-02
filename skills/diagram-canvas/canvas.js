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
    return first === undefined || last === undefined ? [] : [{ id: group.id, columns: [first, last], rows: allRows }];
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
    return first === undefined || last === undefined ? [] : [{ id: group.id, columns: [first, last], rows: [0, rowCount - 1] }];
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
  const isBack = backEdgesByOrder(diagram);
  const graph = new ie.Graph({ multigraph: true });
  graph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: layerSeparation });
  for (const node of diagram.nodes) {
    graph.setNode(`n${node.id}`, { ...nodeSize });
  }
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
var page = () => brotliDecompressSync(Buffer.from("WyZxdYF2+TXEDbITQZn6b37NZRtlJELYODCBbcMPgAG4Qp37E5AVZDdQpLbqf8elgKqqpia1MSwt92kBAVAVdW4PSpOOmKKSF6V4QU3SZOtjjZE1i1SwWRrWsGfDYWHJVph+gnPiOERExnXvWJDigvaggpJiB3Ft+KgV6dm0+hzYeC9EeoS7PF5YZxX5g0hRwEFBC3HZhrCBqFklrAjTBojYZNG2a3zAYT0ooXmURXfZJaVjQxcxobzIzWCzIYEgdkxtPd49e0YlXKxXUkxSJt+FI0sbmGa+7o6VglqUZbUvYbgwxU/EizBxWmIhNQYshgnPqbuHdKT/GXYsxPUS2Qn2BXayHb+a8XwN1iNsGvg3zhH0H2Thj4uBW70VVyODGJSUH18DWBzb3zyoKiE4pAmT0EvcoiLhXJGnii9fafz7fV+6/v/rt8WdSstHdKaghzOk7wNsGg7MNt2m6/m6QllRUkAqojpylyxRi3t/afXmd36+sDuPLnVKTrx7F62ojzmu9FwHplMEykQbLPwk2bED7GZq+frimueUgFwABEhKTm1Oa7ZmKbfzTbR33uZ1VuHj94m51r/OZh8RqhBOVahS9Z/CMjdicxDSsv1dpStf32VNuYR3wYxg09nclQhJIFJQ2fQgNTCEGWg1Sdz9P349bZlmlWXPJ1QoI1PYMUmG6h7DHLNQwGj0YIXrJtkPsTpACf/Vp5b/9UtujDpw0acBjqTnMpksGeNn66kpDUYLGYJBYm31hX+b/mfXMbn28ZrlAfaTdqKqIvk3nXXv+87+67c+7Z0zxrLXMrSXDVdXfdE3tF3oM8txhC0nAkdKpXGalMFe9TWq2nVDcNZj3q+TPH73KUqXOmHDjV9s4hIykOS9BBCvpenrm/TFAWLhUokeTL5dP7khtCdrpuwNrIxcsKlWXRcJjjgD5rP3JNdNsvnlov/63VTl1evsCbP7roMh4RiOwASYIzXVUdtyt8CWjCx30qTGUq0ySu/8DFTd1aRjiiX5jxxkgiAv7/k19xJLYOXvdc+7rf05LJz9zf0ME0muhkrAB4nWbqaWr+9VDTjHdf6yEaZ2phXLgnANhDAsK+qysq9MrT9dyVkQ+YwE3bpNJPQEr4vG0u8Wm8FwwUKZQpskOAC0NVGH2+WraLNxoVgydlof6VJKSg/VGqzVF8TQLIaqId7ABTkf3Z+k0x+8KTszseTvpUChrdMT5nLuYPM0opBK+gJVDlhLi286Ohz0yaHMlSH6InwsLFzl+Hxbk/z2RpqGtFaJ6NAjXSvLLwQBKGbufUPU1BlpWZqUBnio73fP/dL9ru4sFJvitmbbSim79RrzBgUhKU/+/++t1P7/n50bkaYgUd0FUJR5zrL1jR+/yKwsNEi1IVv9nRkZO87Y5uyKa5Fxw6DCZKrSlZhlIJTDIhzPOTcyee/NLDAiqihlZoHdWQW2fgFk/1UFdveC+CwAmiUatZH71kymEJ+TnlXP/vTP3mTIpVGrv7PDPxh+P9zvP+0CCdWurFAVeundW3S+PzmT6b5PCwSqwmWSzOT996kArMpeV8vc4gL5fDNNOppxdsa7t7W9vD1ZCfSTmcKmLFs0Yi4MsjTjRFcSWe55Ee5vZXrIRkpP9XZQVeawBCBWXb4J3zgF24lztEKIvHs/dxu+1k+6cfpJP+/FgEEISUggO2mu+0P1e07ipN33mQIEiGk8e9sotUkudpP2cpnxsiz8Qgghgd2zGr7648SR27h57rMQ4ic+d4AArVS/H7r+j2436/P/lVCGmkZIuDAeY2Zd2eRyn6+rIgJShmnCuPlj+K7/v3VrddXa904Igf8Awzcw2UVUrSqreTtO72NK3CC3ANoSET/Gqrd00v5rZpLdaUVAjuJQS9p64Nt+vT8nqJ0h4v0LKYbIon1rF5OxdFjSn7p1JID//rNxNqpkG7J9MMuJpkUmfH+o9n7JrDLaHgjkJl4xwo5czq7BYCu356QuyQ7AjiENuEcwG6TtMYFVW33EOAMmIjhr/0OuNbWybxAtGTqry3fvAZB36W8puTbs/vOiIPtjHbGLqViS4hH96NGQWlT2VfWeMkSH34FyntVhgCfWawt5Aw65JHax1lvQFRHuyW3IStJvY2gBSrr4w7xl70ifRLyXh/BWt+9BWW07s5XlGt//KTJS/Slr11onN/hjdN0SgHU+Sqnw9YjzGyDVup9SR6JQgUlWwKScqAu8/a6N6pQsd4wHW8HDSvahdgDPtJS+m3l+GloHKWEQZjIX9160uKY+71MQCdespMMBR0b7NmueRdEYpgfQ+iiXznkO6SdvYrcVnJiCjneF6R3BpSZdqmjWXiue2PrR8MOJoKN1QQVPHlbRiYZsWQpMZ0ovzFRXXjt8uMTUyc1Q8/5FRvS6VjRQzGrCT1qA9XWzuE4U9LTQqt918NQ8AKdhkS0qLNcloxwijGQAU6gPYjpRtFXRESok367DTuk66VwRxR+o89MPVTPun+WA/PdE1Va4GlXnTCArO7drSOn9xOTgIvi7fzuhdSK9/z6rXhA1wwpFXL4uoUXNXn77a7h+FdEU4Dx3V4bLxz8mbAIrKol/eIL0Bt1QD3V2lTpFRqG+a8xrsagRov7UHDneh+oaIPWyAIUo/RaNgDLKTLnIwVZvGXL8/tn/xxeJ+3z9Tx+pBQb0GfR8Eqa03m7iCGvvtw1Xst2VCtrX2garVtxHPznAesYdeHvWvbJlfb6Bu6af5exid9QHLvfFDtRP/bsWO1FZL+E8XyyEm/Nn7c6RsU0dOq8pd3hQHLyKysE9FEdkaeWiiVcZRV+gaBU8qxo+XSr/NH9ltRbsNaaM61fl/j/kryCYcjn0PtB34qo3hR7S0H2N+bJz7TMjnX1HJtxw7PCrn9F9+/8bd9sWbkN4z+pvag/pLOhurc988EhHKiIv/kch7mTjtssKg/BrnRXX9RiVt4l1T4ECL/e3CVj6t8dRIZlL813D5gnHjuqEd93VUrLmbAzPBeBLl9ExXqSmuYoC9LdyiepKuJsfN++a9q3+6zar0ndpf3V37PTFelX6xOWlEH8nPkQudhTdnqVBG7Fijn4jxkO9GJ0Dwyt1rLCW/nvWi1FQdUF18RBPU2iqj0toQ353TNx/buS2TkLcuC7yL3Lenlf8ipPoFrcprYEpFVsPP9Sa0WW+WCuknnmn3Jfr8VKdJp13afvmSY7XUularLfljEnz09yP6YrzAdWb932314HvvYZC0jV7jeIlddbrXUm7THZiQLq98EXs6iGK5W9ArR/guwZoMqDzhcWl9dY/98lwKyl04CT+0Ovu8GKDIkoE2iVGwwpHsFWKr7RapCzN7A7RPPdJwXlh+JAF9WNOB1ERyxPZcqLTrPrDduhLfeShAYzYFJSwSWqR90B0BwHtwdET0aMJkxeN5vupmilcJ55LJp4N5Ap3aXAntipnDTv2hN9p5ebHorGL8iNU+41ihcZIP0tNf7aa5wru7eeXYGn8wnKzqbbfeu6S9svpZXjty/DlyvI8f7V5NZ7dW1t+xq46zKlNpt4jHKf27h7sm1y9YtWYidG1N4aot2vBtx+1Pt/hU7owSqfGdiom12/eTrnsAKsPTN1bYdlLpxgA2oalsuTap2HHBe52dBWPAyC6/XbZas03zWtP6SC89mj8yNk7nNHCE7RdgFxHG1RVIylicLHJgrUIl2dbD006sHLIrvHRwOn4wYb7eJR1V++RtNc8xoL9BAZQnlWt/IK0h4uFiKEcY6h5cUYX6n+Cxb+UKVpqfZ6m0J12qbuO0/WHed9QcwKmIltp+hWA1+tg60GHBid8+PY6EhhUn/Rjy6/vASxoTunUZAJfZjXlkFXntiZW8fHe64Bb3j/5MHZ+XugZ4m6zyggGNFbvh1Op9Gx3myip3lMqX2tC2FqYhNVIobO1TrroLq7ZXSkgj5z78eQXXvSMoSvxcSNROshRwYsswfiFC664PknxgifCZgdAZDtdGpGm/0R2wGEtyxe2B7ur9b9bpULS2QH2CAYvfsNuonnK3zOAPtGMQkNEoz3vz0COnQNgIJiGFR2Wu67X/I1g742RQe6PEWLuG/g+uX2CoH0c1gi+RZ4BOhPDjh/ltd6gp4InXWeM0URW3BwEUql2SKwZjiZz6rrvHByQEENy+YUhX9T7tMBwxoateMWlOC2kSTUkbY/X8+g61IC74Osx/D6Z1gQeguFtv2rx60shzaUQAGAo8oN6LQGqLqvUeyprAyGvQyp4lse0KqQnBLS6ATJIaWjkuJUemf4GVHzegNcVcgZ3sUSpUGaMpmf6DHftqXaSNzRrYM3pC3jwm2IjvBICzftsNC+YOXiHgC2xGIidGaqD5Clo7Jw8m5nT/Km5CK3WMIVs4R2zG6gliWTvuqnz28WAyHdv746/3PoTsklpcS3eqjY09sRT0rciRpOjWCIx9YTBGMP2xpDkTVsYv/deu+81/NiVkNCCoZkN0+LdTErHfVp0MVi2hjsSoWKbbqut3XTNfi2PfQkgTSXlG/pcqflFm2sN2/+8qdP2C4oYmmaMwa8cS74lg/8cZdE1s9YqWg2S/wpchst+uC/Q/3VCI2wTdcZR5zuZLgVAx8xZLGtVSgbzLMc+95/zZ674gx8X5ryH5n8fX/XaygFybiJaeHPKF9ubgVRBGnIzwMvqnVfHOxBWq/GfK+Hh/xzl0UO9i7WpayXuMPNljUYr/P5yTKFRhYJ/KwqJxsosIY+yxXfRvz3l0ZWFpkPpAE16KX9RKbT7FZE23XK9kItOYf0+Y4iQzRLqgO2qI8dh/SN7RYcwbfu/GKfJxuUgsnB8OIGbttr7aa5G1aSZ6pinGEU7GSAdxzGwmDq943KJ0ZvlcBGSfZuW6mUJXv7/N1+mbVhqG806PwfMI2r9fu0tZYidY8BBs1fns2wpA5eq/fOp40uRSI5LxTuVLjEf1e0FqudiY+PT3cWrvDxqJEOHPi78iKODuOcZtoqpva30fy+Jsrz1Ad4S4BsxlSKKdR0epHpp8m7DJRdpK6W5Mr0CPnbVU6Hz5UtHlSyM7ZvSj0ur9wqfudTSfFwblI48dOg9LLftjtY4dUZr5XmDqFYlLpNGGnUOUpviFy95WSUzv7bP219QF2rOC7l6Yk5INF5xbc1apKLwxoUiUCdYIzAmMqs3REoZPNgJ4KXt9IqJxqjOCBmclKIyxpzap1ok8HUrVXibJC51m0pcwDalOLM2Tbp6jCi0IROsdwcF/vFOOv+kDPQpQpnzOF21QRYG/CG4GdOlYmJXtC1d7QT5aT0s0GJxzD13iF8JmyE2+ho57WIlaaZ+6GW3DpMSM91xG2gsjMWXoOdleuRmCltkSEjepJLnR6rN+cMC6IVParggm104igzbzq0JfkG0RWi40V/XZT+qqKCEQilY1HWh/Ps5bG9G+vr5T7D1Af4nmtSnRBWaAthhanAsrpyAClJqWeCIY06Qr4soIfFYJNnXmrsNJuyT0h0UmBLVd6ucQAE5m4mx4XD0JPeXOEg9peqE2jFteC0lgALbzcrHOnxXy5LCHLop80IU5es22Yvy4hPEHy1PI0Qi3742Kx9fzxHi0cgqHEk0kIwRxt2NzIoUWYtarGst+T3pnSaiLvaccqM8kKWEoFuqnBuMpHztO6Yqc97E5pQq9LhVraSbSlJ+Pgs1UXyfIAUqjRTnD6TkNKCR7h8xcOflFJ2rOe2FMshLVQAMWSRURH8MNGgyZtFP8F7dhQzH5eWJw1cdJIO85rGPEny+C1nClyKSGNhOayGAjDLIpHtShElpKY2awZuly0gqS0xPJRyRcJXegB31WWkWowZsVLuEW3b5wAxZGGSBXBiLTdVjFxk4vhk855wzCb3qcsPqEvNaNrVJOZwvLfqfG0A7SAaOuMZ9l1PYKe2y0CzoQKdO3cXLhO687tb789qv1CXEyXxD7UQ1cSI7OToltLpcFkxWg2rad+bqP/bmu8Nvm4qLpFDpN8wfrmA75C84BolyGHmRnNrpNQFg0SzgBBPV5BoeMdYYKFDv1aynvj1gMDAqh1OkAsP4dHEesqBnaGKFpLGXdxqA27T9GbvzQvLOBFuakexX+u6TQkqlFQV0/qgm9ZrEIj6kGDsQHaDcUX4taqWbiq01yG6WBhREVlkeGYIUDjPQxx4SI9YMd7WplCEokwGHh9DHYE0UC/llPDItYFsST2iJwsfVAL8jDwv4fmPSo+MghciJAhR6Izus8311PpqNmswhv9UPc+JsGxkT+EsxJkjRYMnE1qappvY3DsMA3C64TSToPiQgaOVxemT26aPNrQkzsiQC+qqiCfe/b3Y4R8z48s9p0gAQ2bREdvX2S7fzts8nH8MsnXwctX+jq+dtJt1/3ejm4OT/RnlnnNto3Lkt9vUYg3icxtcGQo2Ga0O0Dw1EIyty40eNlzQtRfjy1GvqxSi7ylggcQFC4Coth9sotcZOsXj1ht7Tr22PpogVFC7X0eZz284e9r+3MxejcMuA4aKYQ12/Fgo92PBexlQwoB69RAP+Pgyu7a/rEX+tqgqElmjcDgk0RvwPECpSiHmIOe8sPNrF9oNAq371dNULBIQCAX2AbFxEF1lgbP0c0igGxW2nXkvOOtkLReMVihfozaq7srubfXPp7puL5JBxxsMOZeciKUatS3PfHNAo+1Un2CUglHZUYCTV6ACRvMn+4PjRtpcZLpuaYkcQnASuuAE5FYzyQSnoA57giSzy5Li+iVUbOU+dSvJFosiqZz03Wh0P5Xag87lYz/ghAYy/CAB2Koimkmm0iydbJfFcoSQIg2yALnmjbiXp9Kbo4JcFK8bBF7jYZdcfIke7ksfHKLWkBPTVtnbXhHdo0GzmCyaHA63V+364SDy9YCkHaQSVK82GqbXKo4DMKeiKunOmAKPI0iAyZcoXk9tTFC3dlud9snnX8Tyhh16ArJcBY6JHKZbQDdKQN3Hqmvt/TmTk4uPDJe1MPNTbcV3zrUvpC+ohlNDkjriXGODue6EUEcxHigzKF+Fkkw0/rthG6P40yE/V2hoSAIxLZ4VjUVtROmZ5HxYbH4fVmlHRHLCbC6GVu8Em2iBJzNB6X99tDqFtG0plHFTl+IeEkQoljPY/wsWKqN1vUtREHjpgjHw6SC6JlMWI5JpdBcOiSa/U0wirBWuL9EqF+7j9EFNVp4gaYNSGAqqJgQLvG5lZZ3/l6bXnJAToi8zIx3bCwk44hMNCiaNgUpbun9uoOgtlzXRdP+c8jpOtr+TDt1+6kJrgzwb2EA/auVWvQ3JsPa4YcIoiCDtqf2ko0az1X3pvCwigeq3Q3DzvPJgClY8pX9U1jjvNKBETLvXolW79fY0hx9sWg80cJwDx05yiw+cImXSljh2Ui1TnbhwiCesLA9E/f7UPuWZB266tcH4fH2ENBUExDMaZmfotsyhtpZKKrSk/pJ+mq9xXljOZGKI2qHKWmYn0Vgds+SEuaEp/1ZnBeOzM9e7eYUeahhraMIBBcGDvhlz+6GBuI2fufy6S8mWGmJh8rXW2U+YxkeSmT4vMJG/5WEhjMcf+VlkpNWrObjadtchuN63bbL+xjSlADgrZ+srzeCNEbzGaHcnmofJ4MCJZePgYEIBPQSDyUrAnkDqaUQAehC3J4tlP/LekqttmU8wOlqKSJ+gQbf3AApzPavfbXO75qNsJNNbXna3vd9stfQzCwHw4jgNdeW4UAN/Q9H/nNUhD6VJy5dS5v1f0Z15FPWp5quLHV1WC+1tXSjeJHvkIG9PzRpqpxnN+8nXPJAi/ugS+zJPNYBghIzy7qEsDP3hplCb9p+3eNHt78z8YSa+NAKMt25j5+pcGparjhNEB/ekc1bVR3RhtMtu7a3DCCGQdWE1k1AAb71Czg7T9XyEqpdemmCAFQLHbyCRMYDcgd8nHIIxMQoR+1NyayxClW8bC7uboFMMRKqoSAidjK/mAwQUuW5vcot1ht+N3+jHKkXw5SjIDcutOsGgiqzN42uF++f/+CLYu89fsSdBo1MMFV2ffp1GesfmvmM1AS7W1+CftX6NREgxM3xlspo3tmhriMdzH/Hxz2pb+id1tDatbaOTST2VmEwToWOj3hMSJmElitQikuiMaIxDXNisle5ndjlx2++UMAmNacFHxQ1hQHfqopO+Ll9p+k9mb1kuX1X40BXhkIzTHRrSfsxWmuOhdu1HBUfNEqGXoGn5R/7exXlNSS6eaJYsi8Lpicx+x94fb6tTvbBQj7YQ9WudtsrGnyGQrTcXgiZHDsbZQk7QfGDYzVucmbfuzSBVNx24Mj5QGIDP8lAzAswoAdREJUsVmSAh993c+DnmQ9NpsIFCEFphBFNqkpx0isgzuRB1ls1MtDgpwfmVVAmy2YjA+uzRUm4WmG71qT96a4R0+2VPCh48FOzY+PFXskcH/hJYfN1JOWd8MaREGQFfFfJ+UsMCgtTwNL5iCH7/XQAKIJ+WAU7uCZfKWwBgpO6SwitxXlp41jB1hYufS7+IiE+0Obo02DSl8Kaf4GPJk8pEoDn+Y+NIcqsNgHudtOvIRT1Oty11BtdmwSUZFe0Fv1Fs9hGhu6G4BRwg1Ut+ljW8jUqEdWcUzkEc95ARMDwC5cL/yJBCQOUJEpeK+7dxrNjc+w9bY8Kx+Sy2QwH2iulRA5kpXRYLbWxEpO6sRTjOOMjtcRMmlrhqSkJ5xpsyqh9Uyqwp1JejHGNe1ga1yRdmjkU4Vq6UZnreHQG4xgnW95xEhlWp2qSfsBnubQwUt6SSi95gTILsmb8wgTGBRUsm5agqJrvS3fRO62U2LrfSXsQlzhNU5DCxcsaM6H+y+s3ncoGNEkKMIy4V7Fp0MHxue96rzF3X+K+nMDqrFhzpKdPMjmgbFNvACIJ3AjXLDzHNvQzlk1aghSOuerpui+A4SUmYl2Ktry2GdUnWs+aqSXdAizsKt8XOqnRhuedofj3rJNMwCcHhFfPOqAhzcOEnngsScvxmC8bzxNNsd7PLZzsvzHDMCvz87NAJkQrLeOAw7Uw4LujqtuqjKgt0ZqqdrFqq8wMk3ps7QLGwn9v6E3KbrGWRItsVEEphMTMWxifcv8V8rc/cN7W3rsRgh/+VlRi6WCaryVQbfBKXFveUDlArZHIKoJde7367reZDopB1x8EZliaOifOTz5UYxhOoKTlr4bMrVQpKRh6S3mcA83bGfxTRpzZfa+PkZhiwD7LASsg6GFKQsKZ2hl0H3PR7oF2XBofo8bfy7yKCpjk7wLDHwXojXXTDWi9E6nDkfYz145pXBVyWjmjl9Ye3q5fvJ/Vrr2XNrsxNJIm+8RcJf2iwDGgndaIRfuSPPy+/ZBHwQA8waRYskdhN3fJG2H96b/bcC/IZWoyD49JiTRtuIBcS/GPedHUUE5AdwTGjtjDGYXwB8HDUHyjEf8YJhFwBxCuG+S6o/tURXl8TlCMCd47U4IU5XPe/htcBHRaSCLAGuQ6nZoZ8Odu3CizislYE9B9pOLHwAjOWqVaJJhk1qV8YT+y9nsPMH/saeP4wVG63i/vI28mIXG3YX7WxPGaiToAr9lGxw9iWngxqusgWvZF5tFpxm8/4coYOckbMwSpisNmLwaNa7skV7tL6PnflJO8TxlVOS8izjOeP1/VWLJnsUJtfGXup2B8W4SpHwVphyf67F3yL/oxmPn3m+15elBYLdGBBElAWMhRfoXhitLhwHAbP/a6nMpF4j/FyvVL5LLs7gvAQznIIUF0ruJSC+Qg+RgMDOPGPJc8mvcVWROv46fbp3c/sb7rEQDe8FD3ry7K2Rn6T9hx6iy30eQJ6gXK6vzoArmdM0SFoNa9Rjy3V8juwLR8/5OuRDbiWCgNmyx8xn9AciixbHL19XLk1H9z9xStQrxWMpywVq0tsVX/L4uH5en1qGt5LjoCbrFraUqYuGJdbpABLI7RcEgTt8vvRql63EuR2841c5YqbSknvsJvcZDvI1vY7gajTIwwjl39QSJeGXN2ydQZ0vcwDkMshCH+RAV4vslywVHE0mB8/PjAtqWsRoEZ2UOB/76M+ph/goMD1soK/ViDBR2eUS6i9w3uWk2Aq+GMrDl0efxUjjqBLcRa1Q/DTGrtMB7/opyRtDg3Z2E3qQzPjVsKeu8zo/nKfXJZxh/OXzxnfYLm6ecXMjUo+TokxiMp1LHZ1pAEXtXF2d8ZULHkuJvbNJCCEpGSSwvP4kXVSkXCmIrvknDU2isnTLO++aXxC+l6xIzYdPa9ddp0qdrvqcU9/WkYNd1QS48HNcIy4G5ATwhInhY7OzxU1VspFg1T1kpojlG9AaHRfK0SWO2oH+0V0IjuQVCviegqbPFq2fOf7onUaJ9HXMw4/zOsbs0ET2mOt3L0GEpA5+mTli8mpDBOEaFeXNh/F8hwJviPu9NUfItZXyLcXGkIGAcYe9dJKakS3J4lj/8hyAeWO2xXgGAQCPGA12x019NgWbWce+Y87X4UWyeyYb6nmoIXcTkjmMDr5gflKGPClai7KThGJVveSt+pejRfHQuNyfA+4p1r9W20t4DRQDcKeKbn+nm/leyqjGeq8/rTx7wtMskcr+dnYo0mdT82SJ6js8V0cCO3iAXvxXZyzMx4rULAdmq8wKLja/gUoRgIJnm+blRJuv42gE8bdYafMfdd4rZwkLJy0k/S4hZAilWEBje6iuImfgCd2m+BObGUwCtEwQYht9XCdbHD51qc63Yvu2JW4s3qfRsVCRKnxCD3IrjouDU357Pl9Cah+4VmBZJjNFtfC6r6mWpRMMhmZZXlZXrqk0eq9QavEsZBa8Zy/29hrMZe6aML0NSf8RbRF45L/wZTn+Gjp3jJF/kPu0W6XUHRhoLhVCNB50Y8izNhoRBwzygrKkwY2mfKPCoJv9j+saE97xLiwZRqWQdnkUhrdHkl0iIC8OrOWTeaoPNam8HrVbetoOfAg3dFSNRpqysMgsny0DNX1Ip3eFUsgCrb6KVphjOGC7N9TZoszIgVThScPrp3g1CzBJqGdBTBLkrzmfITk+mzyps16EUiGOUFbqAQi/GdAjiDOcUJyCO61+jomxFXy5TxumFSAIg3FNfiCmt6IEZHbszjiLFJ1IWx067NZ5KNft3Q0DUAvL4leY38pY+K4kVFOS4iY+ghEGzA9qlkLFFvysegODGAY7EKcCYmujx70Qg9peVEwmUQVPXYXiWTNRPTSl8DDdXIjiPo7QoD+6jXIkvU2tBwfPUE5FLmyalwJsxD95Pvk9W+yMpzWuHK89pnn/DPbe+xvtxSg1B3TgZ86/mnz9KTuKv7DdNs7fW3jGYcdrlwNobvln0dPe2vvyWiiUlhEHgdPyLnZiGfmgsvASmbAq1VBbQweZWt5pd+xiabhSmzTcZUKW6YE5EhhcU7TaLlwe1/lt00iZN+LQtPZWXspCpnn7YJFho/5l+GiG1RtodAbSIWz0UIApLxvvm4iIv/tu+z+VzYzajcfe6zNYdK1l6Q58t0peHB09pav9ian4aSiU173ZNylcqGt73MSepm47+lvbbXmzHHQMRlIIdf1e7z2Mm45tineP7jzX7sSYjXPs2uPsm04Xz34Ck3oARdBt9Dqm0FAbuZpspasQPkB1RIHGVu1SnkGcFbMRK+31J7r4wM/QS96gse9Ut43UTfqsrjdAsZIoQwsTdTjD8968McKaeBa0UiKD8ZGa0Pdo862OvcDVW+WZuuc1//GTG2vJsRx70tuLN/PEv+dy2GSLYv8bmjYru3tkePwIC0RYLOZXPM92yJPfvwuhWjw+nJ04mvT9bX3r08TVS0yaSypWDeeWeOX1uILGO0NzSvt6LRtLta/VSvvGnPWLd7nHA7qnCpOXced5nHnFm/f445wX4kwJ1+iwDDhSHeHpwzoRejDITj9Rc+oGp6eE4+F7CP3mKfmT6Vja3GUEg2rMe5UHlVG5calAvn8DBycwkGCizkW1gxwHwo6JxsAKynydo7dYtzrxtpj2bALHTBBbExD1jx44UNeabeO7Gt1k21rgPUjACP+x5QLZqLuxD3BamnBGkUBrl0rP28yC5lHljPlfv5XOuBpsaQSq2rZq4srVeHqrlZBrrH93R0SjhTp9tzL58GHqKUrQKKyQT6j5t8NUCz1ppOMiYgOmaNFWbhXEmggEi98b9FbCSy26plj+xIcnnEbNtSxZiTGa5O9gxsM1PF9uHkaPAlOal9p1OyktdDxAjMtfVj/UOo6hw7p1sTSnd7corU4jnjZKkxdfeYxgLXZJGPWPJAzcjG0tLkSxlhUE7bdxUeTACEFPKy0pBaKyORdEp9lO4tPYUBDUUYRQcQR4eYBXW+ldbUiCqEH3VlNC3aWDueOROZ/fjv6BjqmEITFa7CrvMDHRv3+VTQ4TPdXkZgeUQmhYLuM9cIhdueUW5SGghBWBAUGVElEACErnqJX0Yf+xkeJeLHxLGraDFp/fcBwfMaG0bSX3bXxZEztmwvdKESC0qYmBiF+WeJ6IgHorFf2tKLV9gOsMaTl/49t8q2Agtc3iejDJB0Z8qZ1ulKdi/3dU4uVxxFOZ32VIlXGFAv4kAjEbMwe3l98GLVAYdY+rvRExb8xx2miNp5Rz/llBy6emX80Q6fB86YeJ0Smp19YHJnW8ErDUw1yx+/slBMA+AiZA0Pw6x7eBr0p7C7q0sjQe0M2hAKzs1qMvvYDS9EU2aUfYHctpoty2CpPw1TeV68JWa68oZyhu9YXkYuBLFD35CTnTrNwwK5JJYmb2CxvEUxdBzwPCcSgtQ4ouDxRTUkm578J/Z4tpvLMQabcJRW33nlu0PErA4xhjg34p1QSxsW4Gh2JHlX7KcBbxSpc833WF8Kjxgu/l32ha2/oISPzr9CUBb+5L1ZdFSPkXb7akFgNEJetdJ46pexUx37EMTOzLnTHhXOaZ+ixJlXMXvkFSJgiJaFFty+ehn7cMjfghwWhEqAcWBjrUJXPvgd9/g932lF4fQs4NbvLIPyYu0zgIHD1W/1GIAIbFDTCSxd/jMbzfDjfabdowhvurzurHf3r63l9Xv4+Tf5EhD8Y76XafrFZB/Ii+g0ZMp0F/Wy5cYoSijTKs6mcQs6nr2+0GDPprMV9vK0ns/PPn9sNpADd7TErIzxKcVZocuFyiUkrDNf3VZlN8jiUZJaWF9feGqJ+WxQUft8SgX6bYHL5LU7KQxjthkaJLqSlkTZucMwMtYc6ExQMieP4mYi9hVY7H3xDwUhGTddhJh3A3RQiy6UeO/WZRSpmro918leUSX8kRby+FO5cEe0XATXvWX0T5I3A/QFLYljtx3Au4OBSHv4myeDnrNUoJ8IlzmmAfPMgGmPNpEpPCd01kIpmVBcm2fgO0FUpO+MlzdG5czAE2nx2Ly8jp/qB9MKkjlaRudjQENNw/1lY6DHEJ9wfmWYpub8cPUjwINjQaH2pA+ACruBBDfZmZ2zMQCBKg5GaFlmBoVfWbXVinkZh75WXCOXz3NZ6kMIKVzxhhaAA/ZczbZEEuZ/sFmFBeVfQhQQQn8phGef8zIMyRk7iIwtHaElTFl4GN9FDgKA1xPwP6Wr8KE2kXHiCGeD9mywZ27ZarvsWLZgJYVvNDXuI2Hrp+pFpF9TYTLzvRMuO0jMS3phPEW+CvOQwvyj6qrOY3j9mGSeXQ6ma6xjqw4Md+yxNgXn/QHei0rneH6Ve2EZOBBb6JuhztgmkMLVqweTFIqUVFNrAlLKsyugRdifCbaYrGYGV7xvFt2AOJS8RPT7MEVUwLIHHpcUUMoPh7MntSIHBsxVCDc9XBkmN+RJccuR4R9ZTJ5QVvfUfdr8FW3uTe3JGVChpxvGUBL+AUTs0yM2HV04b5XEE/LNst1ztatf/Y349O/b3bR1jpG3oFbIYMrNYn+2baMSbACEQZy+CYB+JpRceTnpyHfsgUeEeK7jMWuKhkjjVe1+vi8YClNTExLyWMx6enbRI7a2/iJhsQgiQ0ozsgUvgGC92WcfyeEy+2L/m8KBeFTWwNq5N1oE4niplM7yDWBrQwzdsLvE8A6CFxwsm6zKucPxiwK6j+aJ0NBoHRo970n4S8DTsczL/j4wClCoHTRLRUBlyu6X0EkkH6jWx4CRqtOXcsvEYLHtAlI3P2vRsW5drcbwbXIqjumPBJkwGhPHcRlkkFp/KiZS4gQiu04VKctETW+wFwyjHUvAyCcXUCCibUT4cLMyWk42bFOPfYVwu4ziRq8uJFVPuNnLsCGqbdDEKaZVe8p8bF8vbho6CGy/oW1KXoiczXv6eERxocdai9mJ72/NBkVi4B8x0drTApsMjj6/H+TQftFyRmMCqxcALC9f2CTEPJSv0B0V/JIEjTlM7fbVjAoEUPPU9+trPCgdqeANMvY5Cj+dyqZdTv2jF6Yrr8hr5A0Q9I1G0lT5idCZwtf5CxQs8VlY6njW1hngHgedOd6HpYnxo11Gu2c3XAhpUIR9L8rthKfG1bT3WOzGiM1Ks2zmy62MSySwGhmRPBh7nPbxkjU4aGFOeecAtf6CphKqbNpsGQnWplxlxMIlXh24oFKDqVo06a2VqGTwHbfTN0vFjv6xWKYJ7l2mJVC1aLS1tPafVQXBCWuVknnGEZL4NM+eW/SBTh8AeCdBSKHdtTabElXlgTt0U2WmALqO9Iyu/jtl/AREzQR+XwX37ARLrDIswOSiX6s/g4xKyoIVwkgxdthaX/nw+D1oLcm27dSqZHPJf2Lpa6FmYWv2Mf3ZmX/l9xslDW36pdSADNCUEo/8O364kVkpfToRsUHDnQ+mo2DNSaCP+ZMRqjEzKMWZduavbYIQaj6WydHMcWlQ11dZC3tI1M4i84dH3lhuiDatdEm2C3QP+7iACvsHJYHVw0FgxMAweUAwZvC6KZRp1Ffx8Mi9PXKbT9GlSQLZUVsrS9jZEJI5asAwLynvAbHGsU5neUYOJDRrzIXLthGojwUL7XnwGofvFI6Ger5pL8ogEgCFKgNAREOjgvKOEutGBy+yMLJrmUPgNzVMBWng2vB+DW78F+8WeF3fVHyHn6gUe0OuU9Z5beNLcGdTNveDxz9kT6nHk9H7eNz90VrhF2775Js+3K2Cgu2tcg5uRMeygCyKS/XV/2OUtTQksC7cGJyOHoyc4FKQ1B+xaAnwazkST3AN1pqWbgPkXRJijl05lGYs6wtO58CqL0LGMsjfO8uRDVkokFJN4HfeQHqwP3ShX4RkrwWVODGOmaXAv5CEgpdP5Y3r5RPkq3AQIh8m6RgBM6a/xoIxk31DXDTRt1d2jKiDOo5ZxeVZ1TT0WU/UdF2pzUIT4mOAOheqo0dLtBQ+UG7cxHjZ0SKT+5i24hzq35MIeuv5i6MeRcn13f3rqdjEbHrfI05bYkYPXY9MqGKJA0XQWCytXputZFNPBLiHo4TBe1bo8UfthnW3BpQyajs7Ceq89HinBYGAJxjbQzc/SO6fs46AEKwwuztcHb8x+QL8r0ciWwk8VXMgCfWXSfeGhS69pygcmaTXCvaw2pLhop8r3nseoGJA6dZx5ZqPR+UDAph3UnOrnrrGwfVHqgQhYDj6pLBwBp0LpyAZTrK2DnrP81BYHUADEu1CErG/vXLl8ChBRdAJQUvRaDEvk4wNB6NvOk8gb5hPydfwoSsXzLxwKiZgvG7KUTm51dACfQK6tshPH7W2xKgGwbC1oadu2jO+trPqM/XBdt0Q6/taulRm3Myy3GRWx/iVz6MKFSivGk21+aoeBRBkRq/s1MAgLVnXGO664I2CM/lYXF6qI1X2dH5utmcBz2by9wW80QtZk+O2ZK7v6LcQdsMsVAahRKc16Y1S2ixllkm12OBS4gzAOJ+cDrH7br14vS4zluY32LHK6Hn3Ec31oF23HqEaTvWWhopW1/LmA5vsxL8UrP5rld+JUmVjlq/OtxnGfILp04t+8HhBhAmePyvM9jbQ68Juc9isLBEA+X199vtrGHqd4A+/wG3HobRv/5AbwW50GEux3iE/PYujN1Ar5gRcV0vd9t2f5oTYDX5pzdDoSDX6OlwZzBjnQikuX4HwGDnhfMCP0SM3PvD+OG4ZFN7966TnJehEMJKXNqLSiK35xuwpi9YjyXA3tUBDUIkOGVpLsZ17zXz6C3NuBbiUm5cmxn2EfmylkemKjpedTRbQ9S9tb6IuZFC5gFLaFCZ1wRXk+FgfKQHIkTHUVSF2umTB6RomFBGZdeA8e8/LXZaYzCKEbjuU/zMPePeZ37uyeJ+4AlJacFdcMGuK+thZCKx/YRLH/aGlhWLSqf9giJ1blF9Scfo/57ioRnls+KX1D1orAg1wnMv4Uq8yzsCnoQJKTwNwusubJb5FR86Rs0QTlF263DlhewNveDhsafnfxiwxhQ+FrNKiQmUoVo/O06WC6uzV5eNaWMCVYXHMtNgcpSExi8LkovJlYHlfC9hmAFxOY7QUEM6GwNdXys+lCTCAGsWmsAXvEm9GFEvqJErkXBOGBDCtYCLHJ5DjSQBfotBR+LOopE40HXXCQz3aSTmzeujUlX8KkWvsxh4y8FPhj2UT5mCXyffw4EyY52HohRNY/fyTi5WYao5hrBQ5ZUxha2+siUM8cTGvU/MZUM8BDX4RRV6jy/srmCYK9sL62hrsJls4Yc9XmrCMq3NAGdBfNI85NNAi3ekE8hyTmfkaEWDRLkvKHTrPTqviGQIPQYWJH1yMN35XsyfGr26wlgr7F4vOYaTn17KLUNJPbE9dNuMt4mg+8F4x0id9clGinrU4Fr0ttqJPxLcNEqBOJtx79SGOuRVBPBgSp/PdTIs9O7u6pMPoYoneP2JBnYGrqt6LA/pJHeTaLuMt7FSarDt2jjXdPGn9DL7XOv1bsBOv9aXUT7A1wqQX3FdpZZxut0+uSskrzbj81GK1fFDvXQfnTxkJ17JFzT0vcAGzxvqA+p89m6HFv7ju1uuouDyCV+Xz8IPBXg4CsC/ChUUrGcQtF5KhSkRr2g6QxlBCLLAbWXRxliJGW5RaeZHE6XkG5QLS7724Z9ItlMQUqbE88uAfpsO4fjbB2VhxlDILBbau2mEUkdakszOCHlzJpbcPkl6hoiN0eq7SHzRR5rH9FZxK7aNQ5/KbhqbRKZ/Ugc++rGNmy3EWtvgojjQf1kpPulpvPxnDDy9SVZfs82vucUOBvzVTOOPFygPMZOseGuKCxAoLTkZ4tjvzCDQD1Vk1pVB7Wstmqsjmqqduq+ulJ3qfmiXoOnk1pXN+otxHh1diO7EeLS5o6XFrHsJ0n03WsmtjKLSyf7EdqwYrqVYJgJv0NbP1pg8yZ5vw6O0pr+XH9Xk9wzQYmQoMv3QN02xCiL8ZT3jfXJ4L/r/N2A/NPgQ+XLy2OcHzJ9SPTome+NFyDrfF3yAoTyzmzt+y0+N47KKVpYms3gRsA2viV0tAJmAtua4rGHtz4oJAWHlzhQw+3rwryxyLnmHMS9i49L94CZq36q6L9kPy/tpc06+jRFIPWFcin/OWq5j/sD/DhToyeXLmvMK4R48zj9njoR0YfelwEjEmSW8hwyKg97gpiA0YkbbnUb0eOga21VRFTXpnCAak6PKnEcPv/Y0ZK5+s14TOWh3Q9i/oWGXNReiGoRDSlWwyJoyJaO/x76jP0mPlzYt0i6ayJ0lUV3aTqGOyT2izrVYea8F8BdZiWLmXfB0DjNv4kuOAypNzuOSCHKVIQoq0/qNPSdpJ50wPmBCFq1Y5vUT6rtAbj2YXoFUMgEBIEyTFA1k8EqlBp8mhpatamUOvGQC2P9P19WNHccRL1AcyI4UW7xboWbimvR9wI+wOIKTMeKotsstG1hRRSZLhT1BtYtVWhNVFSZSSpLm8oisXJtU1kkWrQWCZTrOJWlQ2WhANF+KKkdZCoq9OW6TlBRSCagLG0oylu3lKVjZRnnou1OtbKbWWzxCWICx7HjzR7anff0CKlIuCPfYnCYWlzCZfWhQAw3QAXb8eKXVsu9zTevk9AO+lWGCLNgIybXEgpGE22NrFryenv7CyVHe0fUg/XGefEIpCCYrPuiYnQAbO+BTyo0YDTabPfN/sFbTd/9ll+zBSKZIbeFJmA6+JbvhhV6o8LOKNG4c0UD9B2UU3G6rhSTjSN8Hsh3AgFbtO5S6pGXfiPis9Z67EzSR3wzHX8DMumkPZOMBwX4mTt0GZuvF0Q/9l/dAt1tA8omtr/qyzOOv9FEWGoz08cG8CYzBUEd9ymCQe43GiCbiEUVbKcW0JshY3hDSQqDP9IrqBMmDsoVxdLoUprtWS4itM58qeAzq4gCsHGBI2Wn+LF02Kui9Kfnc9vZ80Wx5IVok2dTyhaWjhGfmVgwgMyIphC3fOd0VqtgTbVJAaYyYMAPTRc4lCg23jli/KauymYSUQLeQlyYBi//Z8MaihxZhXKihepCX9HXLtOanB6KWhTGgeGiwiEYDXorZ3BYM8CrJX1ckHIcASUlVPi4ijhhlrUMJ+S09WafCN0KjcEkXsbjXDRwJJ6TuhnEGf+5lHfrDtpivr+lZ/xuPg/fWzWRI8BGagsFaJEox26foPsW9IzoVRSgOsd9rrFw1WIVQFyYeWh5luS1yo65ZrWXSO909LnfYAbGhgzk63F9KX3xaYzampFUz4+hD0uHtYIp75jfcioU+GwLKCyxfu2ALoxjif+O2Ssalf56wL4YTh8aTaEbMr81sgr0vqU/cpxeODwVbLzFyO74B0SBLi5kdZiMSrBR4gIujKB6tIOIiBFC4nypyNOyQieIW/O62W0sjHPYwkqbg0XZj1RIM2AvMMfsKAmN2KE0830Jd80+6DgPVLmF4lpgUiT0qZ4SYLQNpwg71ppzY8BJKSn7SUgPe2abUTL9hm+s1uXy/I77ask6cUZQggw4Mqh5etDYX48DtTDgBE2hsYrD2E1+bIgC0gNAAMcrmGQ3e2y8CnDjVKz7pS4uqLxeF2u3q025G4+2FB3p4UYWPC+FsXv+JF1+/VjoVLMXOvHxl2cy43gEC7j1jSucKgtDOTxa4uowgH9h9+huOYylkeTCycXWRumeSSTCX/OKg3gecxhsN2Rf7Fr8QdL2gGzk+Gu7Whe54tC8/VahyJe3kUxLs8Fx6OamkCkmYgf/xsqNuoVwBRg4tymWTigxlePJAPr5WpSXtATtVmnVuekLen9GaTQ6kUPxJib+8nW9cjYGCDVQzlbXT4hvsK6IRP4r4GZY783jYru905AT6hh3wrIG7pejNZ9/90nlBFRZcwpZ5kB/t1JF9dDsU5b1iGB/srlgqDabM3P6WKYYPUqtdYMl5GKNJLYuW4+0oYKGWwq6sEkpNUYFUMC2Fhh9L5Eewp5DhPTZB8FZoRszSp1CTLmJlM6nGIpAb0ifudMIze1iAHJk//gM7JUyDq3MpSwZTg06QUQm6dOjXyWaEAHNdHr9S4JCNsDGxwBwYlIwnX76VKjzGyYaBl2GJhRk9alODJRSYTmhabAFX4Fw+q+/Rq+U9zkEiGOhNfHslH8aakEdxGY+tDs8Xkd9bhyfSY01uC8mSaYn5ZZiBefH3MvVCC6Mx0BjxS3hKHLqOL4bR2r4bCV0NPKd5DCMhhbyMFKQBo5KBnr39X0vZqvmiK4zckqPcezVYrQVjdR/nZ0jTTyOegNUofW/d3oGJmYOEJNyb4wCXGBOj7gpbAw8RkgiSBHrdYUK8Gt0LQSUe7eqGzaCg+fljvV5gizN0f1GPBWjLoGcByx7nQ5x4UVTgOVB1bUicp0cmcAkiId6bUYs/M3wX5LVDsDwgIOVv6lJz4SJANHpa0bHiXLhhd074HmUdT1ZwijxT0p3PvSHM5XuldK1bYvHCoN9v5XBNIXazuuK1zYBCy/Y8KOijRAGqcOQda6tZLUehkYalxtWJ3zj992NgESp0UtbXxStRmljNN6B3nEvPKfbcZxrqU5T598LFQleyXG6BVn5DyUC42ZUWsJ9TwGUPzbbU/2h0p3TiSomdQTqrtpMazWSFi7lDXNYuctgFAFMrmXwE9nc3jylpi2b7woH6C7rnwicSEnbSt5NkfleapeCUhgRsyy8Jcdz+vhFngnPUTNb/kgtygQTln6wsRKEnxVKhC8qiGQEQ/Ov0e8N0M6F9QNmaecspZ+0zRO41LLaFKn7ejJpalnYObQiOdAQClLUvDG78vDaV0ZYt8pi6FpazPKsVd3dWfWJovuPG5HwqUzICOjClSxGKA9CUY4LPaxSrKlg/d4ILXsxoSSEHlQSZ9UyPEJphcSGM2acWpl0CSeQAQ2JyUjEy8jMBSw85uSdJfrxALaFs6jpykC9+i2g9X1zh4Kd0M4bHNCEx9C0Mv/JxGyPxP2WYwkcPyWff9M0AAdp5NJaxhlwGFlfXU41Vr1aJGbKccZTwaSbQV8LFmnKC/G74+AEmfDeuUNEoFpVbAJTEwndwvAU9KZbpckEKYhHH+xq0dzw0CAEqZ9P1hNtIJvKuJNMEomHBXcian8jaLyTI2AhUn+LRZcW5BIdoWwzYmSw4HgrXGSV+EIzEKCMS5hKhu5nAQkRqzXPNmcrvqupiMBtmwIte4AZF1cxyWR8ZBTyQV3/9aDm7vcmQGZQwS7Wky/8iyU2MInT9xpsuKUQeaG5FqO4wqApd8xP+CAPMF4SwxCGyhtXyWUfjUAL89+tgareFYFMUzG3nHHmjsOsRX6ZqlEaYY8gvC3gGQw0NtRRUDZAXVvJWeUath8Arh77+OCLGvDh2AX/VpgjXE6zyRQIE2tGk0iEcJcOr0RIorLLOc+7PM5huXg+Src+dUyWHWDVhTqE590sELpg2R0vXq4yNK7hJpOMcgLrxqJKdE2AUSm96+rULywRhqCq741c4mq5FpenSNbXiTLiM0Aix/zvoI+sCYs/8kWTjFRAma9mckeDXYgqKqsBXIvCkdsoX/VfuV+kiDKyh87oibh6mxbrGWThQBnxfmSRJJmgYXIALBpQhzUherDSTPeD4Zfth0ob+vS589hO6p4BC4XhQ5wOMPS6eZlOFmrZy6yVAddNplNRbKp4KQXYm0BzG7k0tek4mr6UNOeatMgx5mxovYo0qoPI6AcAeAYIaCtwkOtOavXWhudX3N5KHtD7bvTnaE44bAL8WEG9T+2gVjmqS+571Iqpc73uqJ53sbRb0ABjUm/ux+LqWceF/HR4xbwOjiRjcqQu56xT/GoevwrCQqr8ea82vvOc1yif99zUStTO7FZ+ImdA68JQ5dZHGRCAaDVWGGufgmgs5VpG1/BNSMtAS1KRO+B3sLl4A0Drorag86qhCjyqMzSwgPmEoa4pHv4EnsuyFSzP0wDWr4B49+OSq/eznl/dNtb7oAfAhLrgWdJMvB4AMLxwHPtR2x5YkFyyHPFPolSvCuPR42tiE3cGDfAdxsJTJCaAiY/C0W6yQ17JyIGs5EYHKm47T9tttz0cM37dD+LFssmIsXMHi23R9yQ6V7RBhO6m4KRZ6z1NvHt28w+CHVvSEkiOkZKHO89uyhQ6sJqz+wYGPuizwE1JQHgyyfaNaBWKgxeCdDohh5UQvPV/D0JB2keRwlD1Wfat6wcKlTFLu4a8eM19T53LoLuGImFs0kvZc0EBn48FwwruZW4iTH4gRgkuYezJJFp0DlsN+CCkOCHDS0EdasJrlvK0vRA4QfBM2mwTi9umBfhGQOqb9wB8jKncM0iJgaB+py+VaGHhBtyPwvGkSZtmJAsnePiB7PuXaSOx1dS52PfUUj53egJSTVvSUCkO8OazRDQn7UCnOfvMib4ALhtoOATDo4gmGnO/+SJhbP6PFt4bv2hitagVbB2OPuu+qdX4T7FdkRFkcwAMkyNXioevhhTt18fTtgXs4fFvplBLuKRR3TWHhPGoHBfz2VY0O3SJDyyo/DeO6JJn8fGsH3h0HRlGub/mf/GmMC3+6CXjj22732hQzxNdLquXM0y0m2MW0HBa7T3P8o45NNsiPJwREV0fODOgjEnWrdfbtdHzqa21LcGa/E+9QIs2lotrmbuR7EACI0/MHO+upQ7GZU9p1eDN0yV+yTWuc+czsD/Of7M+Uam7rzmVfdCDe6ek51rtL2+zXdP4PbUlO5XqP31NaGwqtDFOpZit2yFrSndZZQlIqnzmTqVLaHoXb5Msv4ZXd+vrZI1bk4y2Lg1ZklE4BCX2FbGzrevZ1xSCDOuu1rM/95NwjcY3+sODnJDhBNPLeZVh/3lObpYe0De24UclHsrGT+E3s50tZ4Tw+tAW9HX1ThdQSW0RpxIk05IYpUBSifkQl2hpvPsUbUYWWrXmXKK1BoNc+QODaooB9G8ZZzpzv03nLX/OVrX95sSLxZ8kPFt+xcIDyYVrYXoeuA/VHQaAbBZp6xeb2URzZH9cyKOyrgvMmPR9/qDSDM8rfIsExF8LSkaJ4AHg4ufasUV55kkVrMbBuOKZIehxsjId4Nhrfr0h/dkEHR7nZqdgQ34hDxTK4dXdNuRkovrc4bCdex43M5jDxaoTei9/ahFf+pG6j9ShIFali69x9GABl2S5yxg8XzC0tblDul+yj9xqYU2eVc9AhM2nej828Emtv66nL/0AblFyBoa67WX24B8wgSnAOmllAkM4jk30/EhjUBpYOC0SgS//GKTgcZQ/QMA2aAGkHbKNYNeW0MI+AXDCWa/1EqVHE0ZbupZwWuqAIIbQytz2dDdIjPYQf9gm6CRb/IftBsnk4wmgCcpYxOiNNsFbICAizrCbDIu/dsjpzWV49mwWdX6JPsfIgBC//MYgwKRjZaSfaxu3+QRfTdpwPvi8KLIMUikQnd8mpzxMME9Fgct2wL1n7K+VgEywQEFdQ29hZeplGJF3XLYoVOBeZlW3JhSwyoei8hh7UYW4lrmXxLmqnQO8oeLuo5Vj57jEOQ6Urck+myeEaaQjBWB5UgSnVbaOLflSr8IFHeve5YJhJqesOXMs/9AgNQh6Mvu/bgEeuaicSdH02qUlrlIhUj3Jpriek37fZvBwAwtC/g6ZWKTk0voSH1Tt+4YDN6YwfWJjg/Af9YeBddnCQNeKPHYy3qQNQx4CWBlooZj++jiXMQ4Gqkwj+r7BJtjEOA572F5aaAQCyGeFrxVE2fnmrcX4x7aCSdmql+GcsI7dfBNEJg5UQg8IT/tNPMJhs825SrsjiOEq4je/8VmYhjUcWaLxhr5I6aDF4YPsyXjQ067rkPaNHE+JdlAr1kpCNpIpcxgOlC+PIGrL/jSs3Vfa83mlRDbMqCd0ap4E8XCkUr4piFiWCMCcG/YTPun5Vd6XS/pwfxCniWpsIFO2rOxWNf/3Lwpezrag+KWe1gezX5WbxC662ejNP86JP84xYuNOopt699o66tmx4HFU1mUtQoynA1FYoAz8AKkdx1EpCLr+7RvS/tHQV0+i+IGfUk/DAoJkcyQ68FMibxZBwEXOFOuqPLQHQSkBiowGqqI1yG1TrD/gxtJ1E7/mGH8xdkhoRbPGmDkMAh6G5+iQz5uwcfE8kSh8oKmhdOAPHratbN2g+MUBMeA/OxVK9DNk3WZCcYVcrsx/WT4EvqfIG47418YmPOkF1j0jkT0Q7Q/vWCH0WU1k3/qgGfyM5rAtdN39RGSY1bk4EzX7itdDR2jfuCG00Uqwba80AU04/lgwNJ+usQWzvVaXDKLhMPnAQCRtvsHBYrnQ6+hbDrLQlrh0ltlXJeiEYmgmiM2rhN0LhIXZp2wkpyW7EiAEGSBptQDsKMMX2wnBVoyVEFBlGT1KJnZEhBThWCFv6p8nhSQuy5gWAWRmT+g6pAbBMs5HOynw41gktcAUX3Z01ISXy9KSk6bCTxCpsZ+hyGNr2c6ZEBsgQZOksD4I7M4MuAmkUzQItUof8DASiz5kvZ6uAtkMtxCz61/sf48HFE4yDeX9tIOddUQnX8HJ9tzxVwCqQvoYSlAFwoLeEq/US2LvJze+pAXXzyQC3HOOh3o0oSJPl4ckj5h3Snqa7urK++FoNMFruFcevwNt2CChz4Qi6lxpLOioAwnoaHAmAf0tKeLO5wYGSitZa218iyzOKeq2uUJ4pkyhEPPmUmABTugRDHSTyabiHvNI9bOLlzNhtIgON7yY8xGsSglP9wcbcZpsHllgZgd8CxMPpm6iiQ0LuhWTkMg1G4ZUt5xTbEX2Iy1octNBfVn2SPw2hdO4NtRM23T0FP59wDeVfWZhEg7tdkXHsGUpFJyFdjN3vGh85/XQp7//8pDMDZb8UP/jljH0/4g8GV2weZC+OBrQwJXgjznpk/vQu/bv2LhRK4rU8IAfjSyMXOz/iiwkljFOVwWltp0QZYND19aorsBFR1/JirmSRFqJ4qvkiKqSxFJJItiXdN+jkimZgTH5Cr6t9KLuKWZ1tq3CfuG76gMGm9uagXJdSezh1nj3XIoinBSZcMEjnTiYigzvbI7o1YktHLfRUSmJvLSsl4F1nLuI1f3OZj7/mz5MmRwgORg0FcIH9vFkZVnUhXgb1+ONyFZ6kSBmOZKjD/SeYwz0TDHAlQ9ubQwASQQQ5ErficLy/ZfwA2/f18Qgp0lwlzQxMLsARfosqbHJbisUSZPaFFa5pYUeEK/e1WP3oVgA0kqpR6EXb/Lq0IuZtV1GNyVDgpjoKqazDQnNz4R3JJLLQ8JKS9rHUgLsXNinJCon+PMHR+EXpinJYL2aOcAgSPPrfPfc9PUYK8M2yuTBKEY+8EwC1X6wysPzRgEnvj5enKLJnIh24qve1AmUBBVXB8EiXShhNfbjCL0QOQK5W2XBsyDVxMbtHyAwJYuyU1LX1myUqbYqsjBRIDw3PDwFmMA0ypHj48TOOK5BQedhC1ptM6GGKAS2obLrbt5JWw5V5oOcoRSqcEODvBFlbzbjBBSBg16ae54vZUkgcsG1lnY7yYhBkafpsEnbsZhNat+JJ42skTzT4N1Uej5aY0FAmlXUXYTSPO/IK7lsbCGpWAUmDDzMKrZceFgneHlldujGAm1GSQ5KFMgqNPLRHP67xPtvCZEOg87zA1erl/yfcBx0ml6B5YxFF8ZYhsaPayPTQ6GkGWtGtrdxXIzCGzabGo6/oYgaJXqy8zpYSI6yT05JV/ha3FkpjcWTTTSxBlOMDyeDnre7b3gre1R6kBWGDh7K5zBmos41mPJcpVISeKB9J/jAUwMPhA0pwYDjEf708t6Wc4egxr5dQKwM4HriDRlfFQK/GOCW2qwU8h70J/n6gnr+nyEAGhvHsahKbWDpGlQqfwFJtM7h6eV/djOjJqa/6ldZ1mNxX1o1ZONqb0/XhlMp8qmkwX69fCBZKFHLs9/MeJSw+OyNJpwP9l2EBgKL5ehINYfizTefqpGOikV2npGdGvrPDjxSM2J6wxR/bdLEQRP7+2pFQAZVu/e4ktABsRFyOCDRz2DphYTBLdadI36tlpMCncbT6ig5jJvYROD84KrtDsV6IejO/neLi0JUsK8KXg2qIEfU115qg5EdXL84PyvJp4Q5hvA5O8u9rcLmPQvutGo3tlX2WmjpD3pqy9VcKYUCrb5uU3tlWLR15z9kPlZiC4ZGlFfoNzIdJXSpq+MiZDhoUTNmNUYz4UgDqomw9VJ0P9rLifOhQQIuz7zyZNWmWS//OqeybTZ3x4mHRWkSbv4JR7nI6n15U8p+euIx94NG1G6mFILAkOnz+e03G4cA2P7v5OHpoBL7qr1qgyPpyz4BiLYsp+Ymgy+EYbqCehU67akQgafxuFydKWGP0/P4XK9kVJXeMCqlXaYiKYQeHOKZQTOHdu830weHlg22P0vSThi6LMhhvNv3I13/9nNicofAbhsvxpCO9zSGOphZD29wb/jDCExHIrUSxIXN7IaU9rm68JHmBayvCwz15/3JYlb5rpwf1fG3quPmJQdngyGlzepd3FKl6BBXNWz4ZRhOZN/DQhtqqoWbQuT7IVdFrmReuaOt5mN25uoEGBmLCrg9GlyFJozjdsV3nVKup41nOqlfwwAjWweSUDBMLUq9tdXd/viC0mJiQK0HU5ge53EeTJA0g4dQQ/7wzmhp1lp3lRn3W1TMwFD64jVU9SJyU7BAADwgHfx8rchflAJ/4XlkxbrK1iGRDhoS6Q/siYTQ/onscBDbAiU7171BDOk37LTCiHatd6omPqyX2ho/VWYLh1kNORHRU+9DROayvKXrqFeVDJ9uT/LTLjVybeCkf2VST/I/r5ZUyyrG9g+rYm7cJJCKLYTt4EMcMUnaPSZYTJlea3uKGMQiP/IbpXAYjfH72nmvT9UQtdNGDuWXDxEcVAwO775QfRyug7ygVD2CTfuPBJYY3PgSYO1AgL46at8wchG9nTIfzq32mq2V3HfLkC9qDJC5ARRYOfMYk9y5dt9nxHciigmjfYqavmFj81g5mGYITuGipHw243/MpSdZi7Ss4HaDcCvWDpMbsVCQGeoxrdTgbRjMMrVGdSHIDcwAklx8L6N/ltxRBq8/ds+dlC/OTovYpxoK2C6cl1BzY2EaHEEQ7ws0wwHkRezLK41pXQPbYAjHl7ND6GFXMWOK54gXROMRWzCNbQcCBhXikkUDA5mtKUPSzRRL9zA9tJ4CMCH8l4hoFCWE9OWkFeqbtiy4FWJp1mATDCarBuveFm0reydLBVVu7VF66XwEwQ2XWxMTnwPWAHposmXqXGorqWrHd0bCb26k8EfRq9/C7DChqoEPsGXoqE5a2nqS8RJWOLuKtIvlQQd8f2dnXiQUZnKf8zCGo5Xs/u/E4NQhOdMmcNaPUXeeXrXy/KpX5t/XWjoPraUM2OmcB1eln+LWFJbjuGlyE8fJ1ZujcyDfdNUdIgF09eDcT9TWoMnZVN/5czuoFixDCRm0AydP7Ex8CggJVK6fjvkaeRIbh1fTYYu6QokocoyhkS/bcqQFfT8OcO3VtYOIYHwcsCKJl81EwKunKclN2S64vNn7OLqJyWsJgCpCFGTCusRe5mLT+8/grW3RjD6aySI8bGzN2DRVWuzOQKjTz2CrdWyKIFxZbfI4X5xDjoPozRm4vAz52n7IOCLKkzQDFrA/gaiZs8byobF5Oa3eYlI4nL0/gVmWgI85sHLMw+eWr2iKZWDRGcsIIhuuKHMKezApL3misyAtBWeoqsE5yaKgWC2/VbwPEh3DFgyA1XNlDHcfwgY4kHCVEKaZ7xsu3pCTm+v1FmD3BCRmAcAEjBBhXhbOWZRTyvP2QDXzWjSHDMt2f3IlPyYBd7naG1WGrBtixyqXE5xFNzIQ7GRw6BqCEtFoBRt9WoQeV9HAGSafbjbfLYIzB7rkiJ4lwwFF0u/BfL+PAlBT/TvM7KTLuvm4CNrZZigNTXgz/g2GuIqAY6O0ek3jhKycc1KhS/8OkJePYKqvBXi+5eYndi6pEHZtxKGWSJMSaCuJRVyGa/BFX0qVm1DD63B0p8XisaZH98KtCm5o95uJsxQo5JlLGbgAN1z7pjvNgpBeqUY2lfUUC7yrLIgyDFiA5KiKkCcKJohzXGag35DVFcGH4ZBXBNwJs4VhJ3E1e64OWnLVJkGMMyWklb4g08L7MwuqBfBDWAn42JR1e1o6I1kSk/kNolMgMU9Jyc0qs53knymGshexdcxfq+qsb5bfJkm0WplTyikzEQBgUujrRIGm5fThANIqjtXJHmbWVdM+wdiJVY1FltqhMQPlQY5mWplNLutu1QOP5spKOJ9CMDPbUBvlNLabf+VwjYSZhjhRn2OvdQV3ZVcKo04P9/E4Qj71I/S1aP6R7mPR9GTarhcdntx+Dqp/u/YXrZF8Fj2v16XV57DWRcw/ML79VSPUSPYQf66v89u8omT/Ht2NU1RNuehH0KUg/nzwlHPFxPNJgdbAg8PYmnkfppfFQ91xzyD5gFM+u4vW7OwzUrGHBRLketTGx7E+9cI36hZ7gL4lNyeZym8tyM84b102tsLNdb/zBgsFROQt45tn9Mg1uhULcJBmQHQFMWBjEqt90GgIamIvaASWYU0+yZxW/6l3uZXKjqIBm2nqdc47S2kXyri+2C0KyyVHRYD20tT90rsA+9vT7mhQ6oB8G4xhmGW+x+JhMS3RlRb54SFVmAUVcD/0am2niEYzzXOZm9MJZVlrZS3Ad6CPAWPXC/A7uQVHgkD1kuHVf5q+JqmUGFqJE8IGOmvrOk8IONlI/qU/Q196R40OIb3zDAnuhtMxPRF/C8bGBbQN888vicpcssZtz5/Q4GpBqcnxO11EvKOASAPFKfCI7UG3mURGX8IHwNFAoKQHQY02DAib5Bo57ZYmd+u3mtQdMtqxnc669iNZQKsSQv8sP+iHSpZih+KpR1IvlSNRdw+v4BfYacyBUYJE6yzPmknf1/KjN8Zs1DndgCZfeSR1fJ/kAEol8LOmoL3mF0VrptbsDO4WRC8fwv2wQigu+i1WDdrPb+AmIx5revP1+hBC+BalbzC9A2wiG74EXCnyldna4F6Yyxe216eW7Gz4G0PR2x638WMlyDNDyAJdPU4tOXXee09HalYB3KUmrebHO+02Xl7rT7pN07JV+m5jGtEsqBfIL/OjZA3Ewj9QoPlMM4blWETo3sq99VBkur9IPsGqahZkW7iSWZng0+N12CvkGf/ZvPuNIYgVRhDsZEBRjdU4H3HzgH6VA4lMNBxzCCMEuaTYAo/SHp/dAKAiqJADtjiQHztaVPdbmD7N+k8nxMQGBHRajGyQMI7ptwkeTJKNmcaxrcXDn1PdMKzLZUdOk53hgCIOaTFukOJufy34YqHFBB5pGRh2vpow16IjC+g1yEsmADYx2GYGAcwwKxhgthBbbVkMx41XQcxGFIFk/ySmoSlZCC1xoKFH55wLzrHYqSwbq87Qf/J/C37mN+n3bVCfKemt8BwXGcNkILB3wwWIQtjqctbVPlmhH6941jedkqtk7hlj7YzE0W2oaOxYOoyp0U7OOgwlUCF2kwMuYYPoeBxQg3nLMSuUKkDL8Y+94lr/PffwogdMUwAat6yAkEmLs9aNY/ep6tK5ZMBrq6RPOLyrfIkWyKTg9KzAMsmunVSsYGQKZbIBmx5ZMjGi6FoYRKAdoXWRAZ+VQ8rmlzYUG6wZtQIzxrIUdtPnhfdjabDLlVgaiC/LaNCS1qvsEJKtddHaaVcIsgYjHXXTM52C60NTdbZna4rTlOOcsw0fElPtangyPEkg6QalJJEGyCr3pQjQWzkuxNlcrdr9+cF61JjIg5Cx0s+eSfQ/Spjo++skPQ4fFdANSrIYWG9lg3AvWvMYX5NS6aRk5o3LWkGUGVHA4IlkA89knU3GmTZbdMjHquRczna81UTboXzE2w6m9j1JeISC9avT2+5zELEjS6BOgP7f3m56T6yGOG+nbqa0xW5+nUM24zbqEG0PI1rIr3WjmGIa8zn2EG2PW9THufVVZaCRJYVIhJeTAvhFXAeZSvbxCW7rBDUNh0pNNwKuC32VBir1sT9oZQn7wauYhZP2FxgtzqC3+2lRE8l114vHkXnBW+m/IfMn1AJ2ZkGEq2UKVjzb5Ec28lY+gy8oV+xGG10pNoMSTKWlxakPtfERCi1gCkXKoIHnVBxpIWo2oSXXbep0slYuesMLHHEnzUK/mDnv317cX16e/nPRtguB9nzYGXy2fNzFwz/2vK8okuqKdgfFEIUJ2xpX0ZNzKTb+aiXgfg3MMg03fUHgTvGMcQnrysbbvGhIHZpvqgEmLqGEAOdFmBp+9IzrvyJq2HzCDV5qG38DRfNKBJ64BItFJOQtJv5cG7kIgVmXOgTSk2HiDX7weCAdEzclviEVHw8wPVCvQsqVKEhjMmiBhObSIWuesr5z5zZEqi59i/oHcPUouiASOLlp0M06sFvb3TIjLC2M5LIlfdfWP0FW5JvNbOm+6a1W0o3Cb+VE7YjX4VE8xtSWR0bftkDfCUpGiBe1jNpzpC8egO3UCL+J3oBGIiuY/5V8dXS4Yz2ETPaqWiSt1ZnOCYR2us7+A2sEEd5dMqBxVvkW/f703epeXeKHre7jFiWjGaeOp36XU/zd6vMH/7PqW/c+00T8/qP1U7Ar3+Qjv7uZ78g6lrQNyaj5gxUyFvxkYPaF9xdd2TDA7NyeNIDJG7Jl4xJuTuf8P3AlTXLj0aKtFPJ3vdFs6bfpoYggImf7aPKtl2TMNBpxnC9xGgFe8V8s1H1K0Cqe2p9+6tWG6xQgn5Hjx1SuZiMzBEAmCta8mS3Hk9VWmmukJhy99YdHDAsaZIcqGrsftPOKCU7lMG/AdnARSyYw+C8EvjWmsYKTGWjFzr1cZlG1iTZC3n/fqOQ7RWkTyeqbn2rKeYBYmVybGgoawGh9RTlMaUTDIaHNInleqQC/1yfqdYC+8HrFBeEN2M1BhgKl7dDWmu1m4MPquNg9GaZqGWte0R3PyKgyL2AJRHOACpqMVVy11vCc3dFTUFdP1lk69g2dj/W3KJg0AEBqbtRMBnhYq3Nzux2JCxcvTpORwzA01hFnUaKLfUTtpvKfzpg2sEqwrR7gvKpjexMHph5hSNYtJa7PSJ5YrrhV5tD0Cn4gh8Jt/iQV2fTJekAvQ+enlsrGjU2ToecQOrHlR0seS3jFZmyPMCzj01QPXnQDPAVsR0qTiN7+Bkpvk/KFgox1er65Y5m2CDFw7KOBLtEWQVuE0j6v6G5F/TTiskCTpp2EqWMddtrY4hlzEK/487f7LSu8me7vhzxgCa+r/1hRmpkOOr2Znay28vyGz996Ku0zLoPjYWlT4ue3mqEGTOj/lbIbu+NTGGdzGEMCtZFHXUd+MAbu400z0qwcOreV5b7F+GqzrhuwQC+v6o/u/wF7Je4fuzHcGbMd2G9x/9idHx9cvb0FLLGSDULDd2wNuEH6OpspLc/7tktpvatraDTqNCMYzZooQsb09/HXZ7rNbGQsOy3HimnMbWsHBaXMfIF172OYAGSujjqBGCJnaL/lh41VGzICSn+ybVZzuZ6GQt3X4lbSrnizFzwSdvvxDpjIEodn6F3z6pW47XDHnZ0xRvsnFdLFxgGeyGMyxFQ6CgxhcmLTMocPLWFO88D5cojleVHdpV3snNi0pJfAt5E/YJiVX5ZsOjpvGhZxt9kcTtuc35iAqQGUnVABxBFnirnL3n1Px/xzH6+D5uOoxmNp4mWHtcCNRxdciEM1r8FVckMhkoF7EYMPVJlZmsghhxtRSiAYn5p8mIvUwEvnCr+G1968GaXfX70fWsmLJSiBG//BP92V9orTntprJw8OEXeXm+WMMZ4+DCXEm1keLdPJ5Xk35tb5Y1VK9XOmirFqzPtKsyEZxgmu3Q7mx2Mqm7GtX6rYKAwqbcLwW2NbUwYUl/tWJh1B/Tnah7xxKdiV247QvB5JbIwCxeQMiOhS1OyzkI9M+CmvTw1AcmET1FOtnWBr+sT6oO5ooUl+t5frBdbMuQrM3RAe6cyjdj+AriHTrlXFu2cHb73kmxfejq/jPPSOOy6Z57Fpx6HF1zpAR/c48EPfiWfGCd1/ta80FmVXoo543l+kwxLh3xkESwYhQFWwwyve9BX+rOorQLSU7K2t5fDX3WbItqLR1rBooUxsXDpSMIWlbBjpeA4JtW3VIj9r7t+fFZtmfgRL/zcVy4/jTzfq0Rj96FPprTSSjynKiCSOC7JmjXTh7gEeNe6GQymZrAFMFc7djHYD+wFf1njEGqf8HBznxmbfGzjBob1eyRh1X8ZsscraTqyksEOo4ihCFVdSy64n0cmttHpD7lTk2bgIPfYXjoFg10ha2c7FENv0kzd6KKcBDMukwdH/dn06tSo55OCPpiu6SwGe3Bp/wZ6MkrRpK/OYQGG5tVnVl2mIvdw1dwFQqj6rZCHz29RleF0gJ7g28QIFHj0Q/HETfz6bXvmL3J4vyYqPhKqmVKzYWpzLdSOvoa5KyVZAdpPWrPTb2LYcIMjUq524tqb0yroHSRfK41nFFbasxPCyKhwsvUC1gbv5waU7cO/l17420/LvfHt0ibG7tXfo3XcrV1wbznWQPeegxNdb3BKR0DNaBHfDgkh6H3G8YY0Y7aMLX2/56BIHX7fN9PtGt76gdN88nUPDnuWeLMO0lstFgansQt/e6PKfep5v3kGAgP7QlY+MhHX3/+942s2/kXBqZ01vS7c+hnBMCHmhwUu/KupU8y3azR821rvBA4h0f2YnzFxmnJavUhE67OTXzf9vJlHRUpbCkXUAKYz7Bz1S0AvRqc47MTN2PiW4kE5FE7k8wWp4Dfrgaa7L+nZoPtlznrpSeRYV7yIu7OLBgdgwfJKlvyRjR8DK31kHvqqvtqmJRZM1FKW2yC/Vz48C7Hp/o3armkPey5eypUgls3aT9pUFqKWvgi6bMBq52DQlojrBnKMWU1+NFtZT0GBh6pWXSQxujAVtvB4aklod76bzaLhYrgZe4aTv0irmQqwd0X0vYPio7NNoqlmfyuXZCKKzxiUL2+R+5g/WqYKHY024Qw5nuyLZ2tAE0Hxrq/zAx7CqkC1MBJagzbuNS/6EDkBJRYNXVwxW6happlJfWr83cN8AVISFHG5Pbxor7GhiGi2mCHIS0IMwmp5i1GjSgv4Z9eYKXwr+Gfk4VPpfsGTPVFWRyOB7xMlKW40XP6UP/efmtrvDsH6TkUtVZpMwMsEskbj1cjreUGD6stX+wUoguRxulDytl3aySp11rvlIQ1CLgsG2UAT5tfQFA9/aAnz7PDWSY/CbreyMPTcxNaCtKS4UoYe5PcEyT6tjS4EGiXy63B63qB7mzMUySkhnH/Q6aXri2lz7AqYM1zMRxA+ceyVPDBYkk726qy1zwOI0c57zGpqxFvMzGgEDzevNvMm+lBVNk7kRM9dFYLhgNGiXUDIpqsTDibmfpI/V2arjiKQwKnCBHmOmwo3mqcESHaFTInXFEjEWS/dxrMAAb2C7XI9wZgQGbDv2JFU6CJWTtPsksxJeMUST1gRzePVg9VGquBoV5xf9qELwySn0d1sN3pqsGYDyjr3dT26TcEgEHgUY4wv90MhEXORpetTiMI0rQwopTUpDdwQolwaXfUzr2wGk1TXBFWIB4THUgVx/kf73pWZqoG64dCKMBOlyWg6itWvYDkKU5xK66yJeE7G2CHhlFGV5E8DshyHXks4gX/4SyRaLxBZeTDZHw3BIUsVuVeLY6AgkQd1h36K0mll12Q6q5GDc3guEWU33fcJizWa18UgAPRI/5Kbwe52vHXFEr3tK3ZLQZ6uamXFIZsiVXTSbmA6cq7yzWBuCRi+zqfNXPyilPNzWczsYFd+oeth6dL4L3kbplxE3x5KeLx6H8xxEuJODtMSqI5jQyUlHo7mgQ8gi5sMazzeTO4KK4SQrPi/QLQKRF97kxjADmTh2Y5C032vu8/OZQCxuR8rEvr75psqsjLt2nu+koT8usZXpc04E11JB/Yz+Y19SbsJ//XzsHiWx+kYdpPbLoysC94r5n1r9OXjqr/6nfjMQ8CGagR1qOuBa55p1rJ2M7GyUXI48XcLtBNKByvVmmZFk3Cj7EUGBLtTnWob73GmabD1UU07tQYZgYJY6tfuLFuBtDQqCsNiHYzFCRkspt+aMz4lHysQBlVX/k5q8dx3kSzSPMmSKuJYwYzGQomJp9kq/IZdalUlb6EgVDdwYwY02k/ddQc+Xh1DTnCYyEc2Yk4OgouKQ5vbclMXYDdMp10xPlEekHXB3isEd6mKTOiYYHchSvWPGV+ZYfoP4lvGvSXRHURgolriF1Thyjm1rkRt1/X7OZECsXbn6eP1xm3ywPS6q1vi88B+qggfVB+ZUqHqEwXEmDH6SNf9/e5lNA0ZUZ9hiITU5TYuMRtjqFjVdaHKOPz2lfm7aBQegntxSr6YtkuDJ2dOg0Uwm59epMLyalpst9HwopDvY1e8px+C8p3qcwgr0DhUPuACYbC/BegSlOIEEge9Wv11Mvg177mDUQYJfRH00AEjr3Uqa3fgWdzQMi+M8PDv0PqXwPoEh+Qmz8GwVXzdcMRABrg5dioTwaMMIY5HRJaYRmENGv6drIC+UQpfWaU3xlPZOUzdggEs/5Z2r/RSFCvLVcw51Nes5hs7RxTFphtpCm7dCkTcYupA7rlZCPq5OPndYvN2A52gLHbvpLo4XkLCW2DVbFYZDE2BOVptHq+rb1MpvmGVtqIOspMXYhCZU2f3G0yd19RKGJ3345C3AYjAfsFuKMAo0GbEj0Tf4jvmw4vyuUjGqf4JnxKlst/lPzLe4R96dfThEtIBzUh1MRvSuqSd4JiBZwtMA2sPQZdWJ5JDTkKsoOpTj3GnUzgs7GOradNfiay1a4eYbY1++EaCVZhgGq+lgTYghWCU57LpPEkJGZk07e8i+wyguZNRF0rQeeaW2ofQ2Zuy8+IhtFGxTrYjYndATiPZFYMx44Vc/hZc3hr/EjLh/v1202Om424xAu4Q4SVlhmP4Fis846kJ13HnDP6jjqXkf6kdWeLEOYuVy6XiqP/c1Lt5FUAddX539ukunHXu2X2qasrMQx2TUXaYidJZnwd8xkeeKiVz7xaV15iBfrYN8xN1oRkDrpN74qKJOZa9PeIKGudTJdwTGGc++cB7Afmy7iMximxGMlxDefz+9/C1Lw1lr/Y2/pNN1EdvMXv59kY/bnRQ4x8Sy4k152lRDWDLK2iwvXV9r3iH1hFpuJYpxbRIX2a1fpMRitaAk5PyxwHoR/LuyHv9Neiej7alIcdz+m/5FebMTlmffREv7JrJ1rQf5CPpCI203sdloG+/FWx8fpM2M3gw9RvWtGwOMzHE6kt3e4epUrd3+919zeUwU1yIbmmKbSOYSMbhw8L+MPhvLweqbenN14Jhpbvycv5fznXRmmv5/CWW2Z31cibxHc/PpKkHdDLOX/AeUm6dTNT/wMfv/6uEfX92s/8emPUoCqaybiWbG7JorKbNvM9d+XeGXNEDXbjdbVjuj28OLoMY/gs5d2RliHqukP5+lZfNIDF7DviVh6kCM4ZUCGjEHMfJrp5c5srLYBzWkuTt0fnsJ0zCYMWwubA5J+3o3tMM1eqEFnPUQ1gYyPRnLx3cTZEO1yK2s6bS2wmYFM5NP2LIKZqw5rpGhLoqc+/T7oJBgg9VauAaXfY2irdp1bz+WZaNQVb4jRvqSKYHSgVeG5WQpoVVjuLjjv6EPGPo1UT068aIBaPgfT7Q3nAOc+HaIWLY5PmLLoBqKpH8gUxlxmvq+3v5mNJh/EDgvX8mvORSuOEkF4G7q08KwEh4aO0xP/I2f1176FbvNir/StLnyNfzNqdKpU6D/uXiszLeOAOHUMQzjqj9st0FIHelU6W1qfmIFB4xXR99H//gaTUkv+QgX42mdFQh39M1mzudM8b6lf4TPnQOldmGlv9QXxTMFeU3f/lAgPr95Opqh0tLulwtGMUfDej3qbCp1lnq9y4fx8C9d/8Uvss4d/RCnPGsPow9qs97+a/vidvzLLqwuWMNGV0Obp/5sPRrPK9Gnpo6ldvIuPtu8STBesLQx7z35jUFbWufrnrQLOZReX24GwTnxZgzM1/jL28YviHcNCcrh1RxIuoKTzBd3Y/hBz51saVZ71LwUiAvp8P+mtkt9BAqhSJTbZYjkYMiKdj6PZcODKfdBzO/AGQLbbMQPqkCFwDoGmGvHskJRclF6Lf0zRn6LTgtH73OV02JkhbCLmVmyr6HCi79cen9RrGLyuGwVuP6KYVVXkVjiaUJBIl6Zd6jclFseALyLyS/MSWo8A9Z+ZW6wcPEmc77m+QjjT9AOnoZN844zy1zXxjhI1hoB8kkZ395Es7tR1u+Dv6xQmIE9kwRN6H56Yr/4/dMy1UzbPSco/QsDR+7H4s/mB51erO3NxqqSy0vjURrRNwAUUv5zKBr/iJO2aqtaMF/NcGnkAFJnVH6tyaBvMne4n6WlAKGPIFP9u6sh2/eY+0hiyMKDpnYDpVL6LtnETrF5IKAYJI/R43qMLMVuytxFD1Mn8bl5mad5a1WlR+ChJGH3zmzaJrTVJemj7Yy6wp9L3GtK4nGBTshwypNzCSJPKMvYKryav/Jz1EIbdmE1ZNDxe5asQ9vUJOb83xWaV1rP6x2rXpy7KOKqQmJ88gSpejJqc0oi917RzciwHL5FJpo8UPOJ+BgWM9ETv2mWA8KDS1cahqIA7cuTm+SgOaWFwUpEkgZeQB/BvP9eNIwd4HOavda8ThtFNWfOUH/ZuDIZi2YljdlAT19v+6ZRNOTLJoouwmUw8dAc6ROBtoPqtF5wLyEOLjHmsfC0FIH7a3TKXJfKSDDPe8KTuHmjs7aANtG+vmkw4ZCgFpA1Wk5Gp+08KQ33S5frwoWqoOf4pZ68KHnJZiZgAZvyByacbfnDqxdTPe7yDX70Mo+TcrvpbTWodKulh+7CzZIvaoKhJ0IcFCL2kVhHduSNxmQwqPFWECugJospgp6E0JLaiIanZ+04QO6mWk9XvG+EygUHLfj41IGjcO2BDF6uFMcxCAhlhEQX8l84h9/4IdQfpu6gYvW1UyN7RLtqHcjFJmNqbpXaBB8VCn+wrbmgj+08xljd/5mQmT+jYut4k8O5z99A4JpgDL8FmDr6G++fw1WzPM7rzhS02cg/tpmBGlbs81daoc24SdOPtWByY5hnKHiUiXPDVbpJx3N9jhrjLC1yJg5gG2FJnQe93mRFQ4AqzBOMc0WcROOCIkli9bhyXqHontrBse8la3PLQrJ35g/Z0Pp2bWmyKG5vnOON5b8Ubvx0kevzTlecU2FGJaKXLBZPgWuxHbNusljM98YUv/tFMlmWu9xbfXt/Az6niaGMsrRWL/ZKdbeD2251hU/R5zhFZwTFP7OmSK3b+UEiAcnkazfZM8qquUV/UwuF8AYR4JhBvU/td8QLwKNLN8JHSbQ8AOHGQvNakVNbqm07/QGJTf4VbGdtA2iwNwFc3gzMlE/O5dSN84t9Q479+Hv7uADpwm0G8dEy23Cjjvw81XXw0QyPqz13YtlnwQMPlEM1Vn6PbOSpX6qx8Nou/k8C/MSF9pPlIPC+6VtFqGxtvYZNfk1CHDifmL7S4+Igov4CNl0t1e5JNwTRE5EsZD39najrBpk3kcMh1hvy9cVgZZlTVSvhugXwIW+mJ9NJV3eH6UsD5qm1FCH7RcCqmeD0tncDlV75Ai/z3NDC93MNZMCjlUHIa6eae/njQiBy4Cz/ZRvxDfDeCpG9X6nb5zmCU1W3snFK5fDWdvZ+eaub5wIQ6T+Wq/xK4pO27I/xfmNUfoFr7Lvdyv/uAaPfd+eDN5AQA4fcJ3T8sxg64Pfz3pf14XfPdv7v9o+SZbliuUX7bEyU9A54y0OgjM3m5vSz3sbCVGqmQAP0tCBuWDvv2kbgICvQn1sKrsa+34fgVRGH4VEIih8R/NAB4/OiQEMof0hgCwNPcr6p9xdawLEQciLM59YQXX1uJwPVIFrnipsl9Y3Dh55TMlGEx2LhKwBQUsBuNOJ94Cn/cvD45f3cjZwGblACG6f51hOAaF97xkmSvijuK9ioHb8JF+Do0wPjI7yMYZTEuxy8ZnXwP+HcsMy1n+gm0fW/HVs0jXjB7MXvZbOt+pLe73WA7fYm6MLsflNZ59k7WzN3nAAvQomrbjW9zxzWJC2tktjk4F1kUb3pGFa7Kw6aP0OH+yY5ZZ4OpTaknzUp9RjYKIWTT8btK1n0/NbwieCXEQgvVz79Y3O7o+3x+vW7VCZp+/VVBr8QlDDnetF3Pohv/QOm1dZTKi09JLWdwbCYBCecbpjolA3Lx9v2eVElKtIUtuJ6CbJ9wPeLe6oAngeuS7QW7E3SaNTkL/pNTvdhn7TfV1qsDhDre6sDHMMKTAIWqGKWVbAGBYwMIrxVNMgVInklf6V4Wzk8fCpKDkMF2owbuNcGH2+K7eEoAUdJAme4qQNakXU4+FcW6TTOxazj++UzuKqopRdfES0aoFlAlf9+pAo+t5/99rPwCgA0MdEbdslhoPQoyATPviqGTQtZ8vXa14bjkXGWpD/fnCalZ7PHHh/Q7/sAzmAbFLPBFhUVU2u0H2M8aVHqtUWI4ZIU6EKsCwY2hbsJADhU+cEpYUyUYHzR9EEQ3CZyox9amvhCV+ZJehDjBLc07GGFWOVD9pKEp/8OOJdqpnwFtYzSmPtteX0qGYPsWFD5O3Z1SQjJjeBWuN19XzwAImWjWFOfYdzOUyfRDOYmsmXncshpyI+a55UM9Ahwxvn3CYBWj8KBr08VwPnZrSpfht69oYwyK5K9aqyUZvk6zN7nIB2UC272I2Uc2mx8zcz4dLkg+nY+pQHGZSYQZ+h/livA4TMAPQcTsnwbS7RgdVnd67qMc7/4oT8Kkj51qbaNot4kaKnnSJ6WNf7nBVo+Sr6V5xXfaEYEl1VA1t6nXck/l9neOHtlO/1KkbNZQJWhB+y9a3PPwFBgf+3yrzC3GU2AYwXn8P8Ucljqm0As24yE0d6VPb7sEXnpY5zvIpe70sFBIsCebVULzCH+bSJCcLCZUvyByXuJVqLSy+GtkhvdEd2pfwjn+qXbsqu5rUlOSAj18YnSgobjO3qO9Xrc9LvfDVJ9155kD7zH2FMn3Qr6Hyl4mOCTdNS3bIqOlQVHqq+VW1VyvuAdqvypm1mxM1UxQmt+Lb+FFylRJDN7uVLttWtntAM9O4ls+CWSECR/hURru/4/NShEiuP23/Q3aYfdVsvT/uTpzlO1mN3+cKUKQqaOIYmz/Mfr+ZEgmJEmUpW3sedfXKsBzwFEqLA1gJYePh4TnlggIv8urHb/almI8c1YeHdPgFlXEBbdTWzPVyUq5mlqlO7CH1doqOGRDhaTA/j7BvKCzcQiPGEChgZChw7quuQAtrwVRu9/6891+I7riUjtx6fR6wdFW8Ek32uCj+N48E1dz6h90deGBKjmqwkP9jr3nGUnylSy1wi8EHBgqJyDIgiYXb3qdQwNeeaVOgoLYzKg4oOIwjSupZytQUeqwmMtUOEPHXa1eOBOOHgCbsD6T8NVJGaAw5TLjpxK7rHHRpseiOZhVkHAQhlGKqzAjcu9Cflw3tvDyfPgKGrzIOv6Bm2DCJwMNgnWUPg7ZxukPUcAoiFxgxHgarv1qxr19mNcHgU8VOukbcPlLgp1lehBIWGur5SgDxo1DRvQSQL3pvsWf4Isqidgx2Qr2obE1xNZlAgS3vCkkCJ6JBaUbbNaIdxZiWcYfGMCzXo5D2GEmM7oHnRd2odT8bbxmSXUJTDbDHqbTQVy2r/u6Y/5k9IqC5edwofIYmXpSRcifaJSKpZG4S5ANPYrXtQ3sp2GVfvxSwrwaA24YdsTa/zfT0H/Kav5SiQ+hcgdZUXjTnWSzY9HDn3HzXAwp/yps9+dkIuGrEFLTi24Mrvp0PnAmPMV/0O12YsFo0t76sRSR+7binbBy1mmFC73+KM8kMO6Dwby49wAOkdAGoREjs82CpoFo0EoEfFXVIuEBlMxEqUfPjYHEWfFEedDdyrK0JhHGsRASlUp3gMuWyKY1MdTlhEo9A3vh9NSSU2WGzsB/8FTk9EX6pkI43GsKh4e+OSmpqDl3HpDfNhUyMNThF8vq4j6nH0xHPz5bg8pEq9flVQCnWCvVp2ghK0gNuOhKKAfbM4H9EOweXOuxAHHQR5xW/1HQgSgyDFOj0hBut95VuTMTEwxz0hoTa8GAT0wFrlex34Y5RCDlzsQ8NOeOgqrJEu//vBJmuy8zWvhcAoF/veWi6USgS8iT2hCDCsbpnueJvb+5CPpzyMjSdSLHzXO6NhFgrQIC+5MpSYpv+SfE/sW7Ym/38aHEoLOmqH7kz6oqEDlXqv/VcOahmyhhFkscs5sr7//M8XzLZeC5CMGLbwkU6HxefXHbxIWfDZboueH0UJJt5X9aBOqV3mDyvrKd5MO7D6kxhgjm4yxguu8H0Sab9t1JMF5Y0hdYRWxRLLf+stBw9zW0UwwiWiQuFB2GANc9nKlrnmk+qxjFCijqGTWZuACs2OPK2y/fwq62DGAF37hMeh/vgJ9ZcUehgO520WKtnjg1DFsZqpqzaM5QtR62xD8vlnSqMyZ9vgyMy6IL+icQ6YGBTq1t2QN3lT5BrXRO7322XedRa0GYxXgo+Vp7GLJDiMTtJEpwQJXLrk+mLvnJwtswoNIuaM7rPOvoOZO9HAEuyUjTTsY+uG3/t4zyvXzeicLwA+ZPXpn/zbAVw88qoXzKq5kqgq1zaBuj9RIWP9HAMxQSjJDfE7fX4NDoMRjTl6zdqoeLKXT1PoU8lIbReN9jQaKMArh1NrMG7as2EaQGnHBUtm9ECfOOCjJfO9Vlgyc2YfGCe65rboXpMcDS2XAkfG1HS8JG8dnp8m3VP1orVJiNbnxAZtZLL3aopWmqBwLfHAHtVDDOmlaa99h6Q60rtHdpxtDKml5Kyo3MbxSUz4WrhGXlvOR4fkIAFaPr8cViR8QTKCwhlgb1mWI1uN6EA+wHhSFOyGMA6wOo+PKAdcfqt1GKXoC4BcH2Akhg5tptpgtL5Ad4fs5jMYQioTibN1KiDBRYkzjRLUVaQ9VbS5tmi2FBmdy8kbz6oABQ7R3tPqZI9MQUi5bsyIQ9rJJ9YNFlMTVD8UEuU+xJJTLZiUdtDNlPulqvWN5plWm0H5R5bRaxXWf4aZpLc4gH9IO4SpZDIS6Nuxar1/D1FDAG8cHvKc9ousmxtSX9myNF3D9gekOJEjPgwQx0fxq7sVmQEq4xx35NJdIpPTqZVD4/pSkcieqLtaCMNDOZ17GtUPLdgxGdP3SuYTk3IxOly6TFa8x83gQE1NmFwR4N4dRHcUv6SCQdvYU+aHVsIjfF/0Jryd/LNbOjgctkk5oM4aa/yH3LIzO1eE6Vg1021ki0NptqTOJRuHbXNdFU2FJCviaf9EZS0GId7XtpE7lqHvKCuhn3MpXDEcKIFxDxfXVfJRiwQGP/jvpUZf5Nh4vXqQOEptjPuvJmH2MvRd7Rw28/3f2FvXwLTGmxJElL/GVu7jcDIkR2zoPkc9tUxZB0fkZ7QGCnaVGj5UoJ+EO//w6z/L5jJwkBkoo0BiWNSOls6JsXkc0RbrBLAm3w4UwWnboMB0IVHDzO8GVz9slRVL4F59jZIrQXBo/oKLehxgeWWawPWvI6WRs9fOclTgUvM1OFlEqo7PZnP8E0BTU2WJwyDUt7gIm1+kekIjp9OPvVl2AZC0BXi52ofZSgqj6mn0oOofwSdORP7VX1LfHV9HdHKAOwSJJ8/IMowm8NX55bT1Ag2LKrdSjBkpx37DjJ52PIWicN6byv72GdHUleGf+L82mAUdmVPA2+zznl1d4mzl/6fX+gRpV55+9I713s4Of5gR+6oG67nCw5yY+u1+plyNiO7LauhVTeQOlCAaRwO/Mu5yZX0NZPnCqhjgWKK2aeZaWq/Mn94u0iw8Nz/R1OD6bG9SnP+778pcoQhFPD9GO+mrLBZkuUW6XCAg2VGL4Bbtft+X8OT9vG2guye0o7a6da7HrXVeLHYCcq9vt5qU5EEM4wynbXTMna2jBcvUtZqS9bQy3ka7C3KKXym5zvbaRmLPFnKCYGEsLs33cUs3ludlk7g9Zeml+9fSlamX8hVilInxaYuWzgSILNCn7zE9d+mV7eiZaoamVuMbmSmhymi0jUVouSrFKLTMDf1sZKleXZqyDuWdAxiNwdac3gdD6a1B+Lf5RO4leGUPgDlMSD/hsV6jK3Bke9WJl9wMjxBj4HhBfMIvOmBgZLrOfrda3hOCOb3UsIV2nqhiZocEbamnw8S8OHFtAX4gMzghyVzzHGhgNcxGmZ7mSNhaVh/6VBw/Tzi4DF9kbg5gVnm1XAGShyKFH+wzngia0zGPdG8iSBdtU52NIESR+JZDwQujhYtJctIzouKQhwMDP7WsUv0fmFfxEroY/yKAduwzw5tSBDvUEnYr+sr3urkSMEm3z0EGkiLDtlwcjTmXrKHJksD3+OFb6Oz/7c262pVSKyOnQjJsCdq3JVvd+R9fNyFPWxLewv1zH68lFmE1zqIQiidaprgGfysB9GEfTcVGlBWCzN6462buLoBBUezY1DEv+a8DSkTOsNK2YN1oJwrdM/YOnH3w3BbnbyckY4CR2qnPbBC5nzC7Fd4ToS+kVSeY44nZqvrj0RYdUB3C/nKqBtxF0aewuddWq9H1fTE2M89qZZJlrp/9xGmikDTNaK2/9xASA19wx2Q7vo1Nzz9dno4ME79FvZkPcOd9dhJE2tAQskJJtArgKTYb8TnHsBRoAqifzaDxm3VyNHTT7sk/TwtgMz0o0ZZY5KkRlrXTpAa1qnaRJNokAvWzoThm/pCysF+ZgqdvJrDk6ta4u7i/7kKrVxnwpJ/3qohJJx8IUrEtNE87/VrcgQi1o7sAUD7+I966aJG7EQ3NLRoRVV6fhEt4GZaZpzM4Ii/fZY9eTMl8DXI/xwC9RdTV+1ZeiEkjS2CcWbp9yD+Q5UlN8WSiIO7/w7f4tToRHOXZyRhcWJ7ayqlG49j1NOnyHBDRQrMHoJ0m0+xMgIfskkZjMfBm9RahfKanPOZ71C0FW1K3vScMk+iWh9aueki++2r9snfnY7PbNHZfrvcVHy+l7gROnkSROe5p2ZC2ipic7Ga9DFDJev5Zi23p/e9Dkm4Q3l1l9KaKOLx3p5tGadlwmCI+H3532+G+vwIlYI/oNDUWTMs3QnLpD9VKIx0dnTNiCPKzC91lw9Wj9eyCf02vIHJ7Pa2vTOPuP9unuUY8KCFOUCeOXlS0ONBug/oSgP8+znjIe+kpTe3oTk+alsIg8PwNi9g8W/5aJrzP6ocs0I4iQ7uWkzJDCndK8talgFyVUWGXs8pKpHMfLySKwe8X2WwXvyQiicDwvp268pj6X+5f7Nr+Wvwq3RF8+AuyCmJH+OB1umKZFsHHqdd17uGlgcKPsAvhDUN/9RPvxbDf8EKL4OEREE/phfMyHCrNCoHhvomQ1Rp5oO7cpfCQ+BcULPyrOMhYmMectSj9GuchwUmsVv3muCHPY3aNoHaRC0CaWnQKbJ6EBGln+yvvyTAVILUa/OoKyjUqzWLsQOM6JVQsKknIDL7dh9f4Aw95zKeh+z9Is3vTU6sapbIEVqbMFCmN4WFGwANfCJcxeB5L2BxFGonN6HxDe3PaPtFyAblT89qY1X+YpW1hcmfKsJKGptagc1gAIGCuq2E5kMU2bSakfLfl8yN3lMXy8ZhQRSewHr1dH/oStfpeHhveAsShQBy1fmKJu3JDio46D8H6gphEhnaXWKYrej/Tk2PlXsiaE6+UecZ+p1D8Y40ddltYtnZT+MOfcByIw8aNc20fVhdaWquYGfV3ksGD9mcIpc1P+4FIjNzNycy/+J824kZfGHzEs7IipbPFNFp2hq8oIHNZp+37AFZ7WAFUXOo0JUqrDk6AVY1qGrJF0mAoivjj/ndHNYKJxV/RlrMYTxgsdEi6HaX5OvHX4iTfQH7bfyv0wxBy0JS1Nw+AZeBMXMWhtsMyjajYTNdZwlRPFyUNUwFTT5IJYQlvhrjaXgnL1LceXHBm4yQSQNP4AZoicwaWo0Msb83Fgh1FcIPYIotWmBQD0woIg9dyrb+Kv8OyOyGkWwekbDy/cXGW7q/VNl8OD+mB0zo+i6upl/f3Nr2Hs66nmX/0PZfs7HV/AjERdaMVGz36Tl25v/qjzcFNLVfUF+Xg+24+2s9pujEsZd/FCQe8w9h7vlV3apnl1w6eYNCjsB+mlNpdxyn/VdlL7C1hsEKJQ+/qllEu9wzN/cuTAZqSk6++BsDFOiuf4yaXb9Cf/KoDbkcQxQFNXNjob7vju283fCTQFqsLgKp0+DM/4Mmkc2dGZYfXEjsTRgHZTcK1O2onyvvgiTC4AYRAV6NQsXBil55lDAn6pn0A/XROM2Hsb/s8yKLCqGQtNDCqCrJ9RxxBoCY1UWFJnverlmD1wQ3vfU38foNTsiDS2A+E74NfwxdhW2O4W94mT0KShObxJL4ZTh5QfKDErRCxLAhqd190hDCeXsliGg2Oyz604cUT6JA1r2NIJqHDJeMwA5/UZ32cBKNuqXaEU/OgmeBtLVzUw0uOLeigW9zUkzjFaU6ivPXHDhmg9Mx3J/qkN05WShOxtDmamYxKVLqYEsdzYvUHt+7O0V99T864QCbzs9rq/16adC3CjBIwem0ZWYd2ClNOXJUVawqpfvrEo2aUWpn5xgvXc2B5OaZIPK5nZTq1hBGtaLT/tn2TkyJJdsBDM9j941hIGVZt69+JJTIVVgDFPHX68NA2SuU04RgegEaOFFnrXq5piEkW7lLHJSqpNQPPOMFY66ThtA1WDpKAaMtKDwuNbRw9GVPQX4ltbM+/zDv+pDYHNTGC32JagwXdp85s0ur3FcPtrj7W+uk42fOt+EMuSZBvbWbM3+h9X2ZZZf7/ss5wSvECB/B8aDkzWIaPLFsypt0AfNOX4opJ90tT1JSVjoSjPu6voS85o4C67dv2bjmh8zqOnvGXzYYRszac6tuFQYXexPL34kr++ar1ZutQkIh61Mw7sdrwADc6dMjXyDis/CH2VpbmKHYDApekZHsQUbL+HBLJkjWyjH0JjDcboI61ESq8pBkZ4ygIN9VaFyoX2yjdQnkK2JxHd9vEwSGgytIAjCYD5p4p4XQm9kY9cKT5m5O2R5iPZcYb5J0V5+j//rCiEykkw55tmUhzEeq5YNaQqAz+orYweO3xHdDwEourD76ROy1PY0bShnPYPhChfUs1VpE3Sed2w+ChOJBqNBXrBZCGIPKBDRsLG+L4PCz2le96NFP7nMligUemMnsDxtjfJizKnPEqV3mgRCoMIbqUIokJAzfjho4kituSoLZKjSCN0BbTiBMMPD23Pr35nrJgx75QB8m9k2ziLleNsd+swaUUmHlcYej1fHsAFTXD8/QyWKJAo4H0Q2wWROQAwUiUodnvSof9ma7b5YqznX1rUlGXbtvpLYBXPdVhxb3lBMOMYmkrG1Fg2GSgZQgUdwmMnrVffNoURcHhm/JTBRBvCfSKMFVnJJ479xFJ0l2rwHNUZNOQPU8rKa2ik1O3NY7/8D2lSZqDwGeTIELS5YfdanSq3AaxzPdsEkhYp3gM6jRyKjk7xsI0eJ6/FR7S1OSMqk3wfb2EwowlVhOk8PM8d7ZhRUV+pj9jWwGHfMeixpRIDloI3DkTwr+EnuxdqrDcrNLHHFdcScny00B8AauEUm5dQ2F88ZCmlwNgAnERqUCKTUUF6OZt/EjtEervgo4b4d0MRiiKhufpFmX6UczSLmv78YE77BuiULhmais7Eh4qIPR/Pqe9+6+74jSQicbP3nXmyuLzGPp1pBXkFZsE4HXvblCII5VCq43hpcHLGGMcMMAW7rI9CyFyddMKiccnwRHv7miFf7OzTM+JkDxLY7SIlsW4f1UYh3mcxZGcmKQ8ARZjxA+k02HiuoWetkg15N/ZfZ1YztA2ahTx4JwouSOgQ1K5xZo9VY0V6XyV190PQvyeqdNFut6ZLDQuMQweyAzl+U8DFCHYKcRIIrA/RAiKbcQrW6PtbwMQUV8rty8DSY+adfaIT4DeQHYqGpN4uAlgOHRnMNEr8qrzrwBi0yThK3kBv8AoNjf91NlExAiIVwOzTTcqG7kdTFLCzuktDlCpbQUuzs8IlwbkfTEY9OZ5FsqhNDmBKXUqaeI/36kChhgtGOIO1jGSp2R+d/nMmToieV3DgbU0rhgVy/n6ZPPNrinaK8EllpeBkhhALnMYvQs+JrCb8gG4bR2uQtW0kkagBCWneZRibhlnNDBUCGJZyi4hEv+t6tSngFUnmb9NIVHZUVuEqKR4cT4wJ5VgF5Mnl1OR4UtaPHQ/Huxx/UNimxub9vhWMmem9MDFJK9ysOmS70+15s1YQvCrsHBeTSyL38mgMcmMX1kpnoojI7v1qXwNMwE4tdQzktVlgs203zoN1KBJpVudcbY6asVlxR45nP3VaIqIPDTIWq9Z8KbftiYZS49jL+Vf5xONpHtisovSuuWj1XuBjzXu3vy3tHh3kGhyT1MhMdXZRyIlRsCzmkDIo+coIL0dU57W5SNJFUKgsw15BDoUEl/tA79yoUdj4jjWEXR1vvOs2qiJZR1K5/ln+9Xoxp5bHzI/lTqsizQW1PETblE8iL/I2GtMMtzjoXKL3OieHGjtyXeRYk+67mNj9DpS+TJdI6D4u+6iN3Z164HI9BH32u4bdk4TAI018fR6kT5vSCWp/cJlAr4+wt7vytDprPfc+fGZ0sL2N9hBJpoKe0whI319U62Ybr8curV0Jt06z/aGL1vbhKKIEKvNj2PmNVa0ScKp7dzAsqohGliqrhL9dxiLbm4MDx+Og1vE0uI2goppbdv254IlQOstSR2r04MC32038q2ybdUh+YSVMllIYi0gN4FscRB38DN55tPc5rXQT5fcG212RLOnI5jRiTcY89tLi8OH0++WPAzua3ULW1xfwsfWVkbqJNvMqGEUQ4rXrcHb6YmcKZOGgsIYxLfnJYXq7nwpxtgzTEuk9opFriIw18KM7/Jx7Kmy1TkOCcOcwiqrAefGi4xfNl3V5pzsQmx6DtnLP/xgyGx+KsnRDQQFyQEKKZjjA0VyJ25WvYnI+dRvDwC7+EwrXXf1wpR57IGpvulI82IY7SB+4bc2HgyBC1+pyoHdy99mhRzt+zrbCl4z3oud00jjhg8J04MH+aPGfx3iN4ac4CEXJSlhWE7ZvJy4E8CxRORz9UHPWgE9+aELJM770tFTxgFNOfQCXC6Q/l7+BEgj07V2kcp8mGh1xXS6DIF5m5qcLvNOyO1eKYEgiRQHD3cq8+bD4ArtF8eDFzuUzuvBOpxQDkF9bTBaZSaD0AJaNGGWi0HCcOFxY/uC0IUM0cJOZUpyDUGZpZsm165R8h5DuLeZOzeseZR+ttNwKtwoam0/2aTWGmAKWgSOHLbVa5lMYENSPeUcgBIeJzT9mLakDSoVlDV99qAfTSevT5lEfuFuLvNRnsxZYC3m4S3VEFJd0+FVPuH+1KSoMggSZ7dq2rLfILraYzqNatSq9gOdOzkyAuc5hpTQRsjqJzJ4sqfoHLUA9ttLn03fS2Vp6D5I2iLRZudriWjWoiGVTjyk7kLLwfqZQs//285QEyFno0hSZS8T4Px/ck1kKwSgOrX9Mlok6TmrDC4t3aLVBOjzQ/aV0vP1mRiv61W266thqFCLJx8AVIdTQAVckje+PpEnkrzvn+7YFLPAWbUkJ19fl2jFbzb+KhC9jeZoVCflrMYvKqZ2BgVYyqFaszRfi/SwN02rzx3x0kJfgnZVX7jT2x1QQEM+HGJc5Fy7A+7+J8pOYyNLV6HklzLvC9sP6ePEHQL64yvCrXrHZtFnZLguZ5em8OX6KED2NyGX2mSGQCbo1NO7M+Gcy5Ima1xp+59/Efxf+hibP3XhmYyzWTlMUv2IRlugzAr37WurYzXeBQjvvS43TNv+KdaBeVBRrX9LDVY1dPXVkj8Q+mI0Zqr5PoY7YfLzBkv0BEA5ayFmzAx2Vk/6GWg3Jr8Ny8cHjLRrSzZLEmQ7kK9VcEpIPaFyOd74qHVAokPXONU8RM9eRD9bUOMKAizrO2qxcWfgO2cOwdB4g4m1EUs1IIOub5sIeeKTntjFvCWnBHbaugxEMd4HGocBkdcQkIG+f8vUUi0e9b6GMNwJQWT+EBjP6EWtpFeRSMCSx8ZqU0Fwo8btiYxjyvfhp4RsrP2wpungcufR+AW73OK+y3NBn8V8SlFkB26pCdnAVU1JTZc28k5g768WRbIF0hSyM2g0WZx1WbFxFcdshENf4Vb1r6A5uMiPyEbkyoJuucZbQ/IiNq36XPwVi0Q47jTj/588RQ+QmoZfsZLj1RkA0BoTM4IBl9GNSfkzECZm9SuYESAbihJuj2vuDKh+aKyRxW1cpDufUWcJ09R6qPNNY42IrLhc6z3PBQW00gqV+mtedzbZ6UjzyrGVZzusjj5JrOmQh8YK2Yr7M7HVxocegq0FfMZZqvhuN/Tyx5M1kFp5MFDYfAn7RYOa+sAa3vb7yMlHtSMIZiZjDX5ZUvhd0NXbBuMBtM5Z38fzIjG8yT11+XlYsevonzN8VHJ3uVEgliYRoEPlzq6K2c5fLi8BLSrf5LkgAud4QZwegFvW0A0TRd4ZlhmapSmtN1W+bjlWTsgIWSPGNqeYhGDI6WwcK6K9rMqANWEeXEhElfy4p4hEDZpLJ5BKJ5LdjvBRNrLGcL55oF9G48m3bG+zOWoD6/KSqGj0LHqIbMtg0GzmSIXM7X2r5IuO7jqvtNDunEnVUAqvMbq1ZyNkiYzJYYSaGXCR+DLA7QODEjhwQ5CHcgpdJzUh9NJd/Gjk1Tj+pTlCLfq36thJBRf0K3HPzEPaNsqCwmdwolSY1BPWe8CYKoqU+sk/G1H6zHgOtNXmS80TgYZ7rUYTOmDbNSmxVRVJPLiIgSfsUVBzx4B+A+M9o3/JsX4l+Yj8BqO99VsTRJxrPip5nRcTrK5oTXLVPRQAlCJoNVdlh6Qm0Y1PeSZvQPXQ1+SuVXdtf2D7I5mlCL1ten7c5oXTbXj/bnLqk+K6vZRHWSD5/6IrXxbxlvjVlQbbP1hsSAvwco7JPGxVlnCrLRBn9O6OYJ/GAlBWMs58tuNLVSMGUcgaMY0v3DxqXuGcOLSYuujNkaQUY0p7TaeNYQVXzE+HHapBiJ1/SFXGnTUvxMvZQ8Ama1Tmf1UcaJmGsrGKuwGRVsFon5TaGtOm42dUx2QNAlztCmPXQnLwTpGP+QzaDXqVq8G16tJNoN0igQ10sJURTU6CWrFBQuqbwblj43bA+VoFRmHesWTEXtJ3ismzj5zEMhAGWlTPpDhnxjaiW3zg+9mlkHkO9ViBx6AVWgZFX/UaZvARyE0et+xoNUJJr1Q8Bawqpi2TQfVadM8Spe1MvjxuAjHuRTQimNfB5MRedNBJg/Rq0pNoixF8WUvwed6SBYR+JLTMLVcH5APslRdfAa+Mv/56TJldKVF3UQCO7hW9pQDtsdsfuIkfTM6tSaTnXrnMxBPURaTCTIOmM6MxWHVHdQAhazxq9KwRCnSQYZOnnHLlVaWVYE7jCePyGHSJN2sJqc6H34GQbz/qvh9daxcUPIq1wdn+IwZ6Y6QJkcsHkKOo0PmxyUP8jjNtRr2buN9xt59120tzWT932qU23ynrLT5vfNHx5Wz+q23+gn+Q6xcNjcL1ODVSKx7//0TGPMVev9F0zpZM/7s/KS3VIWSTigEpoJoO6/PHTBgB9G9waM1t2j3X8vZSLXle/r1DB+ZI9ar9i32L7o4ik4vNWsnTYeXN6VIphU/6x75Phtax3UvBYys6kLPsM8Feib/Uu5Whv08OzG/HKOWOCrz49FC7Rk1XDw8Bb152KOaK2j5CMdukrqPXrjTZvlgYFCdcJeZNmNZGwEzn+i9gDCWR3VVgCFVNfBRS/n5nyOg6rkddO21RmvOUsVboZ78F5n7QkA5DbWIGPTM1JqQpObTtrM8X0xE7D/fN3npJbcIsLyXJIaa2Z3VKpYvKEFTyxRu6KKJDFvOWIvkRvcBD05W06sb/JPblaIaiG89pxsXyDXmv1DtQhS5CVcNNWH1GScvwSoj6zsXg/z1PUgzHgVEvSJyioVpTNhJFARmIFghpBvShCPwR3BWexo54Q6Szh3Gjq9lPYuVZKl/Yym1W0HsvU7svGSpVJzwvWmH3F/XNoDRsfOMaz50L1xL+qZAPQR4XUTkDuPY1qKyC8tUF9kbJ/bh6GV1pQoX1O4nkcdKkt2pjy+N0fIJGpPsbkQwksaH0zYi1gVgA8ZNeVJzfzowWcBbs/EvmqGd/OkSqPSlurJRf1vbTJAkjGcVRdpSvHPof5wWlCxsCnT50mRXBJLWvf1a4FIMeAHhNzOckCvZ+B514Fxsz1ZxBdb9VUWNz1qfUeZq+GWDcJwic69QsFvcdFsOgZ35KtoLhMyNTZ21/K1yvt6ejTQQLHT73VUvUsoJzlFYsEjJsre9xb3dW+9e6FowQmW0rfNRBBs/sCUcpetys2E+myDEjvT6YvpKIV1YgAKiDif6+4nmufFSiylrvRGYSGUi8h3kLrAFHFzofNbqEmRc1umgWVoVDejU45Xa5fXltxEuWQjcwAEUj7tOYma5zl+3XWsskFjKN3hfRGh57i7U27EGH4VNlvtPtmFbXRHuUPNcuwvSWKXqQ4UJit/pxjUPU1oyB82cWP3BP++FCGG7N07JdHTgmCl3lOL/rWnASZ5yfI3l5zdnlyOoqgN5rJczVz4tEbayYPmxNQvlnGZe1tMo38Azy1IyFWxIQY+lVgaYzneuRqwrxnsq1bvANjCq1pfuQ4ywuVgBiU/no1l2UTsdyT1AoiiLnjlG8vb0Ywaq8JK0Fq3leO3xcugj8GHwuJSy8K5XGLAyN1XAHwkevNmXRunX9JXMvY6uZbt1YHBsjZ7es+UdOZ9r+Zj35aUbJJJeHrfHQT0SjUQTcSs5Bl9RDe1z0jYvNwobUySTIzVmjCIiZC73gaWR4nNQcj23d4mb7N9hqnSVzj/YlqqQbjrCJ0OtOieqHpx1x25plOFhS65WKHvLBG8qorjkxdkYM+XIHXUfLV8tuoctDfJdU/dVVx9OG7xmG9Re7VK6WhOreKCI1zZtwi8ugnM/t4TLT2njkFlB0dF3VP80seWPbCX1xGYbuTrfN0htwVC6XNXjIikkYAXCuXKN+CHZgH8Mw+48v3hSkmpfrp7kvKp+yF76Z2n2xAVeC3KrqjcZFq5tlC0NuTCQiUlEgyq7AKvt7aMkoBzh3fzNMybQCsKvPhPPzS8EWj5learDINxW+z2QrqRYsPSJrPxwCTKHPSQqKu/boScjtKloXzygrJjF6H9+/CwU8VS7u3TZc0p7+3XDomH88Kwu8bMDsv/RCn05fQMxkCOJEj0Ofc+9045QILIkZ/3CNXd2ObCa/cJpZGnF5jPykywHg7eI7BibfwslCRTsp61XI60wuljsvX8lOMSoBGgy0f0LS5GkBuWI4+tTO+Dzu1GV/6pZa8B9te50tfP8n1Z+XdAThiijcO8MDmW/Umm2V19X8b9DqEDT7LnZQBy+vie4TwxEXlc2HRjvk57uBYGDFMZ7u0ZHZM2tZqo0KBZ4mJPPhzc3AP+/u35exRcGjF4SCeRytg0rpHDPrfkX8G/Yx/VnaL/iz+PCUrHn+VnoAF0bcrDQ9m8EgK8cnR5c7Py7HI7xHcPwIPdRPovG5BTeXCxW6SdxXYFMO6jwt8xqTYjN8taLC58E3Tu4sugvhgHFyS36+tYr4mSDA8N87IpsG9I25fXCzbDkKcta8lDGZJF6nPXXBXvZRz9TV5IL4v2PKBzdmLc4BmuM0nU2yjojfoLu24NQUJVRN8NDIcpTylAkr0TQisVRwGm3gv/neCP8vfHPO4FHlDVKemdHMWTMrSfCVGXbMglm/9kbeNIFEyw9g1F5b19K8U/fXq9WZc+qo0SDTqm0ZmyOhmUOkxQ1baHgHvzlJyM45keXhWjLqUdG7+05ZfG4w/ZATudTWU/q6hCS6H5HDtnsvLR5/4tLfZVKNRkpUbz7fQohmLA0fL1WE8H1JXJ9g1B8RTPNYVNojQjeyOvaBuSQjUyWNwmd9en64I28RRP5m7xuET1kxoBOoyN6f8+LU25Tv0uad6H8MzWz9Dkbius1jQ0Y1EbjDL/OVD5YceV832dgbmYPyQajGfMDSGESZbV565reAOYwZRTmDfYE8PlydiMSsbxarSbEbzdlBXAHQEYIhdiENa0xTMx+kFPUmpVissHtjsAAViWhqNpefwEfGyy4VleMyYW2PlG2FTLRXPUg06QJRe5keSV+0GAXPJdTUL5q79pfQRYdI6bfcVDPJYSjkXqi/pmYiNbeYiFOIpsUhp9TzMgFi9vuKiSNZOUE4SucYrMv9/mLbbfgSxc7/FLqp1gvJEMUh6ThJVyHirh3TuobrCSq/4yebDdMtkRdtpAWppHmjOyQaAxqSA4KRx/rb1EHkY37l5oYzIZsUdkCfsITrfAYhg0Z2/2zqFnp7MkhE5KoNo38EsUE/fZHRdH5rbVf8OfUkjkFAM5RjWOZxS5MT382oAvyx3ssIeq2k3GBtjyOPjh0LLN84K7BXYKfjk9kPUCyqNi6yzSRyOeeW4y23Gdd8hnM38NJYEBTWGHyPwvsjIemPp/vaaJAD4RnbBwJ47UKuH3s6U/8hsyikP0yk7UM4gNfs8vWf6+fU9zocPDe3xGqKqS2gCKWxzwT8xHtbcntyDnu3A0epTG2fquypxFuhXaiFT0nE5FsWPEAOPyr3YCrhivtD2BAYBsSvgZ54KN27HFdJdnumsOlvlHeDoIz1PIlMjQyErpa1yqi3Yi/2ItW5WYrt3Vt2gqOqF9wgu5DE0uClnVoMFV5JE9yEYnVGKFtOW092kReOxWuWFx4KuTTRZAKzVeJ268nqiEeGwTTrd8umPSW7gzQlTVoQY6xlgdgZYvhehlxMFmXondF6tMB2JhNEBw+OXrFbfs9IFmftoRvf93NC6uvspdh0wyGAy9JHWgflZA+oFeyrz/AU7jmXjHX1nqxbSZB4LduZFek6YdHXgKezTNOqQXkae9pAklMgQL2ZGrCs8q9GFATQXW3OKe5hrNcCNrim70TWh0bG1dhRqKLLpuQWvysPPEiM8lLe/bQeL3Af3HawcMZuZjJ8b2yY98FMZTGjNkgbLqorXakUV0xgv2q3uaYoawSOv37KSmWN2bb+DAeOQ0PXanuwhh17nMXeGU+NM0O+skKPsZ3POYeku1V3zA3DsuzIXp3DJITfCaW2xTuxq4FDHqmBvth3HT95buQexW7l7vmZH3LzWiJ9dtaZUjGA7wsGBD14JXnoE5CWHG5Y38tU631iKPsOaTC++aKfy19N3lx/ZsGbIIUWK4IvH1sBjYcRDvzHquUkxaiKuPmXCppOBmwoA5ud4DiWxx/5NA7x/DoKt2REdyfqEhxzHDLznRYfI+JMZ7vhGOwWXN2HQE63pE4ta50IwzzAskNXu6zVaaBRzxM9ZQjnkkr4LHYCYKGMTDzyBJwdiJsSn1SkZdveQDeLlOwwALfoiZ32y0xHTa9qho3kYzJbCVp0cu+qQ+ykihqKcnODV2qRDnSfO2opn4xLeNg+phPTKG5IbaJ7JkGg2lHlrNU+s0PkHt8sa+AysH8/EyuRCD8yprMTHQCWaWHhHK9kV75BJwdv0USnnCZw7+B4KK1JEq9QRFx71K1bdhT6MC0UIzhd8I/4aDXOVh4aNtUoiyR19lPXOK4lIsIz5M9ki+HaF4h3ptlkkisfNz4O5vxyFooqi75DigRk7zwWR/uZtdsiPiyEnbN9wl/wn0GCqtKNUhJEkood/p/6qAYsbZw/7TtdPtQTi63kXW27L2M631Ar6OV7JLMIFxfy6KnVyYloH9et6Pj1u2UDm9v8Jx/YC/JBwAxE/9HutKVQgeiZgOiKi6n6QhqxTregKt7DRR7EKR8czRFTGg/J8hQNlQYpdISufsnONNRZWjShJ3I5+2g5uqDiCx1YqyiMcd09Pailn+5kHJ0zANYY1/ZGWK+svEsAhFTv7H2P7Jzl1c0rbsvfFkqfkHNUVQW6UjgbmItLBxqBlKVaUephiH0H40/w1tScOi+6irpjvXLKerII2akbt5PPF2LROjvnOYHNBaDXby1oJEXcqW9uWMnAsCthgGMOw06cUuMEJCeHajXNm5RhKsSYJaA87ktV2GsZFzmzywm2Ox7AYRZ3oOgvzY6QlPFCeUfd/gSrlvF+Z0WKNNzC8X4qbQ2H/P6phmi2XZWNTqFd+fdN8bF+BmE1KMLkhvwA3tzCjqXQA2yEd8B8qG5sknSa+bw11dzNIJ/qjLkh3lxYqhMqlPigrnvYngZxmVzFJlsbaFl0c6+BTCgsvBhDGO1IEYo9H86Ea81+xhHf/AUcrwQ9X964U2svcFJZY06WNbr/5IT15sXN2SZ2nQLEy6DjBzPGgewwwcoatn+dcY/QYYdCQ3o6m3Y4St31r/4DsXlYN5TWWkhuimu1+s/SiNGYKCYgyRZTeEms27xAPAx6/VF4oM50ZwyJO16KsYE8PSZhAnV5Y9ieeIWrEx45Ptvq4GVKquHGmmfHg9G820MvfQr1Sg8ndu1ceZg7w3NnpLygv7Sg4SGCUF72Y0rlwUwtQ2+2AaU8rNYQ2NHc14bvA5xcG34CFtwEHAQ840VZpws2Nz8gQMlCziLeg74ZeLdpwhS5h6J8YsG5zMCn2xeOFD8lVj17QC076DCv2fiy4QOBB8z3F1QiTFskp9shSzk2AixOo6smZgMLdb1Es6CuRY+xwUHMxg/Fjo1fQvLWp2KXGdRf69bUYpOQ5sf3XaUKnGmoUrYVDj9Xcc/k+x/ghNJJtYtenfgfKyNwfneyidtGZ0CcQefw4h64kBf3xifHNmFk9px2o5twD0JWmw/5CykLz4GzqfaXEW+ZqS61P7mkq93Y+ja+3I7v6hFQumOKM58WU17Kq/dggMZkFD3ULRNc2gv5VQp1gW4pFVGWCEGRiRLrYMcTjhrGJxKcTe2tGzxR+T4wOqTi1WqKkDnPkq4BweVearnE0kkkQFlbUBzLVstd1SjxR+G8p2c1Dkpg05iaabWeTKR9Qw3OX1T+euOvusn2qpAaVO+xWexd9EfQbc8FTRMzFpB9booxrzD/h+1gUg6PhAJbJxZwRXDU+isH5cWub33nzD8RBYQ9cmTjoTz6Iky0tWiVGI+CSQpx/dk+3/AlcJkjZUjx3I0VPCJSN+9HYv8elnHd/M4C0fc7rO4DG/U8ojJjtC3I9VreSXLF7XVnd+jyjxOjvFqj7m/C08YyB8PoUfk0NBr3wO0dpUV2NdPXgA4AY76+KmySh56I7FfS60adBlVQIvhwNKK6pvaOnZmxpUvQeUjcUXR6r7i65B3CBUeHWoZbA3yVNuq+4hD6dUZtEJV/d7M2/a0Vuu+m32PW/r/AXyxlvrI0JYabAPatVfPEIlUrTXT8sc6FR9b4o91+9jAwnQSeQfF+ReNg2M8R5kSnrvxaMTuWx0UYo9ZWqa1e2OcHxfuFrqb/hkLIxnlcCp9MapoPF09hzGCDPvE4RWb3EFb2ESdFiYEzluuRY1ck0JNNM4jXdZTTSImdxPaquH6OnTUrTEy28nW9CXUxDcRTRwfrG4fQ8kmJrPlbGCffsBSRTSunjtR84GYRivw/zhae+ag/jpPpiSg6HT7Usk5ZFmPE1RCd0jjC4geay4PfCujOg7oP4vv8Mqf5HWSNikMbyMmx+DkWV3CwsUq5vZr5XriUuLQnC+mFHIK5FpGokXy29j1kU0jUSCkfeRd54WRFKwKAc5JopU2jrRnlq5QadkJsmuWOx3pFXWWjpRePvWdTKV0viyI/S8oBlYvyCi74pFa/sgptzUuejhgD1CxUNjApcvXg9SA39GevZ1oPVR7LarBtJVwzyrlyo10xR/BDemJot5fxlT9dKpKDjRk/D+k1F2ZpJV7N9WiPUOSy+E6/VAcDa3L3myvCxESUi8/yU04sbMqmvjeZlWj/vVoyq97AEdPX4xAM5dVBylZHVWhkpdfgo/Zl7QItzFZNnSCFSZB78RLJMBc+nZtts0kF20ypsk8wq3K00/uAHae+/VBo8OZGvbhRGyFzOPocWC9pY1A8d2CYawjD8jnv/VaeAtt5MMKUWGfjv4oKs5hdfY9Ilj/lfRe9/I4RNE8pu0bvluI+NnLI2JYcxNTnV9I/AiyG24fA5m2F3lAf2uUfGlvHNRYsNKzqz4mfqFj+6qKF0jZfyi71I5JmMeMwhT5KpHgXWkW0oFCGviQQjZvCRNGNWX4g79/kO0qTHD08QSFuEs6I/RNnQyHqS6Py1IkE0XuMVQwR6yuX6TOAElZ79uEaXJNcTh7X3PMWsnuh+B6JPhiIaD3kRJEQ9/5Vg/HE+4mduC/lxsZsKTbjZ/6wwLO9BpXsE/bNwgEyD8fPObrrdeOwc9lXSVg2tNiukYqqCMf6y5YxQvZq9lcqY9TmBk918YGT3mKr2QyJAx/4gX2s5v6/XK/gI8FmT/VFBrSHUf/3Hm1bbGk0ELysW9AsGf/S+9Um9kLs6KrDNvHLwiTuN3tuY/LPm/V2vNBGeXqr/R079SsPmUiOlV+b2rR1HBgx6aKn+fJMEIvrTyz6+YGL6F7e3Ioa0u3ypwFFyJ98pYquUIwTk1FneBmocuc6VcPwtcIqcH1uWZTl3K6jtoOIe+2A2r92lTGfPgb3dIyj3xx469DNwRXVo7qdvH4qxvbNMu25SRzXCZUygxCCqKq9oRfKpHqJR/jEr4i+sZyrjXmu9jOFo/arEgp7LijE/BLyR4lHEcRQQ1GompWEzmXr7SkEZlDn0Z51yUg4mIGHFJ1nb+04WYULPMGtdMvvMFqxjP9lM2zZGoUYKs5uIk27LrL2Fpgk6pwieHFNS0TnNyuZs1NO0k9WCg1sgY6AptsiPxo3GZjEC7lp0J5GotI2kiDB7uJX31KLq6+5C7hsDLv/LoUH5xMxboCp9mleLjAmxWxdVUy1nLZpns9ZZLrV8J0bosuUxTWMPereRQhtJdS10WHbQJFABLBqh6lsqNe/VVEF1rzCPsz5d2dJ/XoX31Oc/gUGvbxhMtZ9TxrQuHFwnKyvlNvT6Gpk7kGKFEifGgd0cogrxrjQhpoYek4ltjriqX3KvVwnIZFl5DWK13BK30UVEkbPsTQXrVqtjPamfeZVTq6jDlvWrPEZqAKWkaGKfWXrLrovqsn1D4JIWOeZzN2jLA0PQNTyy+zEsl5cNJqPp18hL9DqxNmuEmpNqxRXrM3Fh/f4UY1iEVpCU56thARTYGqDws8hJfEKLmQcQn1gXjR6smJzUC6wjgDmAF7ObAfJzFF6YUkNrHpj0fqZ6xuw24hldVH9cUZTORaWUPE/i68y6QKU7w/r5v4NEyAPvxhIWmWUJZEZp2EthC5fmfdgzeoCdZHY8deh/pVbTRyRnG5x9V4gcWOCh5TWNyKVq25U7z3/kUqG+nzZPp19Vc22JIj148PR0KR3gYoGvfebLEFz6QxAjOwDS0xZ5k4+FC3YC/xK3T+jeuM1e2o1t+uaiJ1fkxsTL5kKfynPi/REEQhT99l+dmLw2nk2lv6JO2AH4uFXKfn+qFqmYAvrC8Dd2S5OtIr2gQsT3E14cmRAQU7SF94T8AyU3fZb6mb9MIFNV2epX/8qU0zCmhXuCYLlXrcXQn+JnjgNJDQHkMMHozAwLf0dOtLO9u7X3JRzonLtdNr7I4NMWBRqEYkFngkG8i3/Ips96kV7VL3CBysGGOmRwdclcueb0mnUCLs5F7tVjQhFMj20BZCboG+j3Luo3s9+steneF7bPr1y/NWtErfNXcS8awBjBYBa+lVVSRndIvO4Q31wXWDv+shctlnXhyCixtR+82Pa+vd80tVeJcswFjneQgMIWJhMXKV17ofsqAWiNSMjprFSEWaP0fEmaX9x2YYXL0n6GDhGOt6jMyki60LIndMY4jnMGeNvloJxCHu6xe8ljYsuB4fCVwMy0w+EtgyEJrdgqb2HU78kggI8AJfRGr7r6/MOrHsMV6+WzrZbeRAIDV9noHp3RlKHn4fLBglTYFnDl9+45soBIWGeP5aDZtDNex6Z03LviRC/GtJ6kCLGtukDVMhRWNXG1kXwUY0ZguXCIKNnUZ4cdDxncfL7wxyUAjsuHPO9tCSNYetoHh1aa2ng8XD1HmwapdddEt69ErelNjZ+51hM3n+qvUS/u36A5LqPxDtToDctYm+o16BXXo8eIk7IckJ5SqxuqpzZHoiu0U6sVzk97+Vxukp6nTXS3lr4kTVWvMKz8Y2teLGdiVE8/TnRPE5tOhYR3nJYkmZgJ3n8Bniq7lneTZD1dtLFoIOSBlV7E1/Qbmj8rXcxobM9TIc5MMptuPX8xwNGA6L5ceRQ6DY9c5xwyIl5HkhNPvnUzEPwsNkX8Yi7FfAd3zztCGgRUmK5GDnLgH27asdm/AspxeZtda9fAVph/zIUvPjjMH0sV1ARfwsDMtsxPClFA3N22Zkt/4p88pLAZlxUN+IpjZkGqzrOFhWQyZ9uyuSU1hT88GrPmhMeAjHceeHFST+zk/OPISDOmOc7w61A3SAyzDOZhJSZJNfIebV4nugegq7NqcRUA02UW/TJeYr7yOslTpW0Nn1O+ajm1+484zbsaOietYvs7QUuuBa/svnQ72tdZTbvST0YlNl+uu6oQ0hLVBGXbn1KgvHFXDqws9bC6rXdwQJJzszwSHkC+ZlmZ3SuYRMBy3G9xskC6PyQeLZWSqtlBt7mHWS1aoX7b6x6yIMIYZKIKVwrD0d2ukHSMqpiMb31gTlg+rEbVD/BU9QBWd4CEnL4M/4qQjxFksboPfu4XGgjgnznmrJAirdrdRmcch6luDlFc6lXT0KOFUqqcQ73RDO6zz8b6W9x12e3iqHxJZhOA10tdbazco5sBPlm4CLisgsSQkZcklmdG3Y1EI4M424Oc2PR4ApCU5bwsATP8TFJ0yJJftoipJyrxmfiafV9rYTdhkPiJNEaxXgymFUuXmGcoVtDWNd8Q1UgbAVmCDXcn+KkANN18vB4SYTMT6yHHKs3S6dbJU1A3M2S+lXKYO8tS1YI9BDKCmN0XACsunURUQaoOH5on/TV/l/XHjgXNbzHPRtyybA6zKUcCirzYvopiQIh4wgkVeZFIkBCNMsdlQDRSaeXBy/4wD4ixuhPWC9mXU+lawrF0WQVHo8M2gaC9PXDH/fKwhn+dvJ2PQ+A0rGRN+MZz/zhbU77XsJpoc/SaO6CLz1nRNnuf5swm1FLOz4hfSMWruS6bNMaa295PXqhWRzQT1g+rWOXkUc3keSCuC15BkWP/g08piTWm5StQzz9p7H19KI+Dfl6fDw2jSqWteKzlC+cnG8bp3jcZIvCkZ+Byyqy7rVLuE53GHbUmscOob4ipZy0V7sYxOW64jqBnRGj4MUWc3QGcu8nnCLI/58bWm3NW0sIwfBhTnaoSe9i89yzRR43vV1GF+jlDd3COD+dhaZwW7zJE4EnPwOWUWXdbpdyn9BQJvCidxnBdv+HL95A1MpvKVc08gfR3GmC1r9LNaob3Pe6E4AORxad2n47YjWwS2fWePU4Gljc+2dg/2dmdrmz7v3InpQ6Xfv4gJwG1ORcvdVwuVFd/0M28Wbrm48A8DUibn6+YqIWYPOdR6a0l+7W47NCd7FVWp6KLCTEcmgBZnfO4s5hd9bfmt9o25MYEsCPNnihMq5l9nxp5g7f2+m7x+DOM9byNxSB9EY/YfPqwAZJ+AnUQoAcuNrIRpIsRCZ0hji2AX48HQUaCFcxnbu+QDXgcdum1Hz/mhiGEaT6VvEogllHpkMgT00hwXjrL6X0wvOGKAYBXEDih8HqgIzfGmshm+5e5S7sBRO855b9L/DdPS+fBJ8JcKSyuEmpmf7aLn5GIZAcy0xW0vwUSAtVePVLXP7WuXB5inS8Lwpj9XTFqv73l+xsv+DDfiof6bTT41f2SnzaLLbizNsdRx0/QGjWcSzulSIW+hsNpa+5hN1RKrlR6aLOUpx5PUlS8Ntrvm9x/31yaLrnZ2zTxYQ7MdjL6UTKsQnqpeMQef95P/QlvYq/ZNzneD4lUIhXNSFKZwiBVPLQCG2WEomyUrDdspBUQY3ZHtiNxrru+FOgUCo7ZEB1fQWB1HXjVK3ZXeI6+tVm+uf4lLmrTYY+S9IXD0qc6bJT/vmGkyk/yyvd4yiA5Q8X3SrHHAgR2c3CM9TD3Pqgkxl3/ky/CuG+Kga2eKzwKB/o0TJ/ujE5RFldJ0F/okq3TQvBGcZkF4bZKLO+dfYnd/T8ZRvKSBEFLAAcvGIoxDvRVadtUdahka2jAeGSFs4t8yz5opu81XuDx9PPhKcz+cOOnKYD3MjiLsiv3CRb4aEBYKNZ7bRp7NE8ltxbVSbsf7EAkrNWM01E1uV6efM4gYuMbKzDBqlXJMTgD+F0fJ+n+wsaW8tKwyOQWhtlpBomO2/RqltjjvbMLIqlhGrkpF1Uv9MnjIqNzQTxrCjyBAPQBCa4Plmhedld6dijLSBa4s5M7kWui2StzcdjWOS8D22NW1zEz7WqQImG6Lh+mDeudzNuaD4VxmE4gUDVOZNL2byrhWEPn0iM67Oulcv8zMQnu91K/Hxw30DKYegSstENYOcZWbfxQO4Chyk0oeifTRxqDKst3/EJurBeZ4BTwFH0GGYSJr7eoqsf+esFuS9H5YfYOs8jJEbbT7yzxgPS2C+IcMtrDHIlH2junXiuhnH2sYH0owHN2bgNR01g7kzrMBZKXQzMKHVxI0n5Wu0WdAniyXbV/sDsUOQTqcKWXi6RnU1DaYYnOMF1tLHoKggGAy9nylzFl1dF+GlJdf1CcjU2t8fZQ9/TmstXDtR5q3lpc2uN23Vs+EL3pE6FqbZboHbJ9Qw10gAnBa2w62vf0pP32h8rP7aszpCHRRTLhPoZIiNLM2NmAzOnq1KlEe9ZMFi8i2pHYvGo7sB+mKr4Uhus0AoDGwUDqEVsQA3JahmlSlrXsp/ZA0zR5anUIuqLzc6h6eB3bz/vWdAr9xceymWjjH8PsqcVqxAQDxRjGDwJLfHr+GOycPtahY9ugpWHPORufAqSNjbXDn19gPPzwWAJXOV4O6WW7mi1t9sV9bBPhzJj3E3b0ku28v9N9vePINi8dUWUQXbKB2AIZxzMsRjZs+xGjE4sy3NoxyuUPhdUz7lvVVUqOTJNUIzl8HbFeSCugQ5yUSd/ffZDP6srs7qeVZvCFs2fnP88sGAEUDu5IWjV9KrOkmMIp+ea3yziyOgVD3u4b7c1PZ4tFnKMzSNphOhtsNW9l9gACQiv8HKpfW20QDyTuLYhg61WqFrFgN+91jL6npJVe3qgGQAv9VkroEaALkkDjfBXtsXHcveHniWX3Vomn+q4JeZAKPO9WenKa5oDB4w4UiZ7kklDulCqXfNc5tMdqnGni7SnPMo5W55vcs3YtadqsKuZ5dPD+V0JBOysL8wSYm/ONoCFBf16J2ybd5pv7VUaVLs+jPn0kniewQ5GRsLPF9rHIHnAcFAGCX7MulmQtxK+vcBhbCVni067fY41KYzLCL38zhLNEMseSY3m3HWshHcs4GMnG1UkeTZhN9IiCcT4ZD1kdVILsqpNiADUQo2IH7TYM2se3cWsP3m3ehJ30cBUkMozGQ75rVpICtrcdVZNzNODa8mUV2YqZSlFXFO8XN1U7FvI50FsjkD8C9N02IqEQ3lRCl3YRXVrmGvE7ORgSceQZUWJJYAEwZKSy/7jdQZwu9hrTz0gaRQxZtMgFCgTpIHUhdELTdf7OWdE5sqI2AaygDahdRJtpFfTfkUFGBC0tB3wMHaq8W3/TeGOWnuCABHTvXtmYGxyxn1VftcIbnKTWzE5NXIk5xddZEeAALQKZa3Bhnjb3uB/yrK8W64DwQo4cQSlgqy3SzcVXFBbrkpSfsEa9NKKoh5WGYLmp9w6YPZmQPd8PiFS0FsFVjJx6b/rlqhoh8hYHG+sBY0qK3XifvyIO54LcjWAwGdGhGj9AFCk+xLuJAb4gTIcKkPcYwOKp5Y/dB6Wq58z29CRo/ahSXIEqQ4LrsoSkZK8+qILssPiw3BAMH6YHDn9LaTaXXeblU/ZhgyrqeSLFbZQ1SYY39nCXfPjp/SS/mAq3cEIPkbJJwLqaKm3qMaUoeqvC0+/l11fDAZRR0mLvsPiE+9iCD9p8KIRzEfendH3yAfDTvBK1mZcvYntA02Ctv9fIHvf1jNKeXfeJw35h4cR9rT5ppUeoBtdJungz5gIS/UqXT4Ll9Y0HMXPJp6jiDweO68hZTpb+FBOpusDwtJNyrJm/7eCRPmX0ZU2qWU8YSleys4KOR/J6bW8RrBi+vaNvdIszkqUWTxEFYEJJjMGus/2b3fyIkWZBrAwoKcM7c50V4TW2vJ0m1de2XN1FUEjxNjTDV9oiLTf0YuqynIN7xYcq5rmNLUwQ9vDuxtMyvFxxxOnpNOB7RHeGTztmCNcFmc78HlrlqVutEj4hfAkDZ7T4VBqQYqlPKv1eLG9/tXgZNSUpKJkTNxjV006Bzsq0rwBk9nk62lWbLGAQ+Ju/R8AFBQc+6imlLOS0UhAxBxij4SxD8wuipTymgGiQI3dDALlza9n9ZlgmST9sYyVQfoDUtI6NEU/2L145Phxbp8ar1Re0INdAaPJsexUq5wAbLBYsj4sWj+cZXzzcCo3lOKAXzspRKwYTFxzZgDqvuC5y7pdHt8e35lP8gfo0TRt/81OcHlOhZLogj5sW2nP/7/lXkjtDeFuygM4fPKAraf4gIw8nTcWmXZg8I/YIudLP2I84YQ+d4YC3Tn5cviDmEplvOU4ZcYBGvImi2Pl9Hf7eGBo2LWSVulwQqUAsBfytyluK3Y2nnZVYjaxGgfo+fLtih7lsCrZ4VGI1guVhSeTMOCoZ3RpfNrNC2bnkVkqAIoq9o6FB/796uwC/vgX0HVcFvNPNLYlRRlFxd39VfcVXGVfXk1wpxUB1QIJ/UeILVmn3+JyAE6Yei1u2JpAMZ9pAugOJaIWDRPw61SG4BfSzVxxiVMxnH3ardsykrIL2HBCUHvVvxsQMZ4SkC3+Jaf/sS3W3jcwzU19mP0B/onni7lBdAk+8SWI5QsThGg73OiimDaoQwoMIlEYy0K0cguFaGrVtYalyd2MOANX4JiZjlKXtwm5QDy9smqJGzIXtziPc9ZfoCXKaamj0XbQYh1SROAge8MvjCvqVnjpUiEYs61J64xxdMXKLcaYhr49o1R2aqdC58sAnIKtDConP1YUh1nIWHIRRBm/3zmXo0u1uf/LMYzhnFYO7PeHAwFMQmIlT4xrAIR2qGrtCqN0fFYk2yyL0j28cFbvk6WTQFcyMlensYsQ/K1B01xWuTfw0FxHRAXvvviHjEFHaODTk8RtFNEbY94CZAkEVrM1vCs5g49C+XdId+CmBvGLnGEvbC3pRodcNM8Y1YWsAYyJ2668wWZ4xQSPm55iMi5CEdKAgs2mTD+GbYSjjbI1K/rH5uzSfHJvCBOyEuvpKHCl4Y6DwqkYYPt08qyozqnb44cOHw8OLZv/f0cynzMciDqf+NXyzxiuAToWUiOCMn1NOduELgJP0mdLKXwBbuGUCWrDe3tIzjgsKHbnsmyY+PfGU4VqOst2uqiYM3zWDqVxqseExwHAzYC8nk8ddp08Ng/pQ7P7f6OpNTzGYUuuKCUNV+sgpF6L/Cnvhg0GssESg/exEPzHygz49VpqjaSw6HNFTxGmp2I0bRgVTzZkYKCIkp25/AhAhx+FzRmcGcu9bgsGWNlY0i5rxJ3Y2zUxqqEwjixM+/g79CnsU/G1mH+wES/qiC2SU3+JKPX3ZltpP7wIhY7j4O8bBO6XeDOp+VA70+fvhpA+Mno5lLEqrShU6CwdO5wUzrjAorq0DMvlRGQd7knii3Qbc6nFl99E988fArHlG7lc6V2yudcLKBajUJA28rA0+faS+GW6GkRWX56Mwdqlnnt5kAd4S+GAe9bs+oBVMXcKDChLTDsk9jcYDnrUlmlGOP5IWKkzfXP6howuz1Y53zpoGtVPVdiQQejLd4MsmpekzmjCVidqsWb5ILGUYzDt84vcmtUrtR9aZ006nw4cpBrvGOEdt5RMGklwWi48awdcMCCLLt8Bzkkdn/sX35bpYfzGEzjA0LjIYqZ2HXnCO5Hbt1o7Bf9yCJEFZfF4tba1wLkiwJmGiYihimmBC5mryCgEMh5UocCyQAt51a2UBBIlZ5dQg79ni/gVeR8YZdJ38/tkiTAS9m1FWX4vtvobQtRgNI3djN1ORRjnVKHK3esQ1HfngzWQG3H3xaBjk2KmYYMK5DXXpW/PCc2Coz2RIBtKKjSAL/rs/v7V+MmRKWfrW/GEPMATtPLSxYcjnkgm2IIlG6UsjNLGgdIDi4IYjvtJ01kHzprL6evuZEryxWzmtPru9K2NT1mLvwI7N1O5EYT53jKOsFeOtmMQjEna0rDDJVRGHmaInXNEW7gjZgEAcwyJyj8tzymCoGtwDv8U8LUY2Ql++KSz2lH1onPTHDCmj+VNszdYRyRhvxF4lXpHr1AHUuUtAY2EzuONF6+8kxiPHw88dTZkTO07AWTc/zCzoJlGtGjHjioxQhMQHeakI0LQNXirKLL2kVxk8szg4YvNkDn9R1r6U9OfPSvXdqa1hbiajSAL6Ns4qf01UFxEXWe1DSJ+uorAYn8aUl1iYGtyuY1e2L77ROTcsBKo7wTX9A76T7+01ZWXwAKtxI661WIAqc8tWprsyRbU4izNztSd+azRi0DESnk/RNgnTxPAChGD5iO63ml4rg0uiuodoj8/aEs4CaCdacqug/3ZOzwfhT8j+3xVZTJemDFe8lh791m2DGA+iBNxKD/Hhdthsmp8QXwWQfK9kv1RKzTIFLY2+YRDeFioioIB9tdwjFqsWlMnu0Ascj42dFL0dMR4TR+DdZhMeXHW6bMDlqKbSWzmDaCBmvygnUGQnf7IiBXTyE4COslCYpJ0zjorihtQHx1Rm2CeHhqmjyX4bGBVip1W+PatndMuPRVKs42qddyuOu0IlUCR1xYi3SymWKtAvYz5JpDg8gAZUWbEjJRivCbYl43ujNLLr/vPfbLsaiT21w6ZnZHhe+bYg0sTjO44x+KWR6vhcPWqJgQmm5PeAw2GKMxp7cfZsDjrydOUD4xBJg29ExTytK+9M+6CgkBJI0fE/j0hTcrzyBh5JK07gyh7AGOqtJx64qJXG2PYVh5hhTCE6M4Omc4hNMQHcYzDwJIKcCOaPgt+ZfPHxjYbBHcV+WUyAacN4SHfxRfar1cm87ANpvlgqc2OBIg3EiW/sjHhsxRPZlRm5PzgkFqmw4VE9/BhgBKVjs5IAq6QEu6UxNIO2PNSy1SpqmuccH4PSaiVZHEgL4/FLL+US2CFM1Ey6k/G70aXXkZSxcX6tE1MeAmOxaUpA2Vik4rl07vyW1UTHT7pCke/KU3deownCOEUj3hviy3i1PlZ8BiMe6PFmf+zXpB5PcuEtx+BhR6lGhItSVZ+prNZRK7bcFIXMmV6GMTaKuDbUGQ9kbk2JkqTibHNpZqqsp4dKMu96epA/bs/fP4WJXeiwvU3olnvpCmg2kzlqnA3wFq21UsD9E37uiufrEmlkQKcDJvOtthCkezrKmabTE8sCueRy5nKGotLY4/qeG5Jre5HAiDkzDWTMEhArgQhYC10rsKM0h7W8WAQDNDWuopGLhq3G3RfSA0uT7QbF99FPWrBb7oosTrV0VmZVSCWnF/AnTMeANGXt3B1vMzGElETdNHdr2+BoTXgcHv048/qZAwZlORXQQCv+SljypWLo/JElyjbiOV+vBXhPIp3NOJLvGcvn12sRPAr+ZLLrEc1RRdkNjqB9lj1oqCpz6wRPB64asiVmlKZiLklZkT1YH4YWT3ANytP5PNTXYLog+9WiQKXm9qMIpEjS5esjrBJ8Vhmep7/k8hktkGunAQGjArhh9xS/vBh2cy5jPo+NMqn0q/4Z665alx57bZSXYzwlYy8FGiCq9yNAOBQbFQW6KpE+sHCWU6ylAWqpITXOIyZsXYhyj2uiXSKXpqgGmiEanady75FlvjpgbERQkdFNpDNXfzfmnGO+vnvKUPlB9f0x96mpJHHL2gTxD8liZvrUTphWjDXr388LPV+WmjDSxV/LltY10cb2o49v4H4Zv7QUzssYCu1657/ffWykVRwbM74qXRbuILuIHJQc1z7WmVfD2+BerFUfXF7nyXSnf8KYPdLGsCA9RaAhE9ge9Y/fKUpYZE1QkTbxPnr+M20rrwnK+frDlN7UTeWAM1a45ak3lwKgmMBYR7OXTSBFnaxwJXfBDzRY69cDKsB18GniCLLvN0Xs3oeosKOc18KJ1tfLxH9XlllUkTCGKuiQ8SjItpk6fRdbDXOo3RlVbuiJPVazl3ELYaMxTtoslNMHqwPAIqiHOddhNZ4cLdUuD7xlZYlTXKPpaic3KwhCGYeST3eYkbU1zhSpjqfaPW970l4gLJXAVEtVipwOc+8pGaW1hYaA5epAyGejX/ydVkx3av4W1nwBtI3KRHWYQGSMW2ucTYEkpXDr6FdrTdRwVNdyxnF7MhzfxyKD/YLgiqYuGc1xYQxSqfxwZVHFbOVzMdh/vBbt4YpWUWyE5cn8R0aRfOs+xVNHrNmojdnI2ohA60zIWIIENAS4XwC3T5a7lI0X7cvVUpRJUXxvtsEOZ5IMoVy3u23sQcmm08oScLefdh98ipK7RDXz+y2S/zWwoXcmMXfc8q4tWhFnRsQvfCIOok/W+C1O4J3aT6KCE3xlrhIgVr5LU6YD39LuueucoHp8WOl7lxAOvfc3We4At2qbu8Klb1k2ML+5ln1pg2YNyWVuzBUfRv0NuTuh6PYIhpn8NvupQxZrtsDkrhpHYypMSlq5IRlILiQRnv5yAP1LGfvOhs2lr2rxB8bsAlL065+Ct+1vO3trmtRJjroZLnfjSNgDY+aYn1J+9VrJ2XGa0G7dqDB+THiGgU+eFA8D8kRmFDrRarMFgqPO/et5slDeYB+MVDpyZdB9kQvIFL1ppwpDK4RoinWtTvkN9CF4EhHmIclBBseyHXjM6ieeusnaWReemWwReckOTsprx+nXEXE/hQZ7mlRiaSqRI5a8IxkyQU78KS8MpIuaLR67gMeB9ErlIYJX4Nj2Ir4eZ3hTn50xStswF90nIms7G3otDiNGJgKuiWiqSI3RiBHogkMnikAIMe21J3xNA7Es3CYau+iBdSlCl8E9ot7AhK8pBOXS6+A/HpEZENzXq5sgecEX+xOVw6nkdUQ9i1knUzsHfR1oqTWxdX1AFBfgQ5fPEEtHDDgabZBPWbnbz26WYWCXwxnqTFz1oGv6cdSQw3JPw7Xudm4Op83hhf/ImsRgMDmlun/ltD5Pbv9y6ZHzKWUCv0A2IF8hYWWkZyygQETzc4zNjFKd9taocJtFygOjN1lAYVQZl8klY5JUFve9TxwyVOV0Hsu9d+zw1O6cvZSzI6jFbaO40eucuTPuqbOJ17OsDM1jMl0voN4t7mMMp3WVFQufhGAI0uDzqUhuAsn/Z3k+CkgoFEbVdF++Yg8n1tKOoczo9pqM4LZiOhpmlw8cZTSzkCeeLCJQTIBqnM3nPlzvuevfGgBzQWkU2Eykfuzfr1y2viojfn+AuxYW7K7FpafN9gb1n16ItLL4BqFlrYWDMezBw3oSqFs8rcTzHVczb+wpfjd/0jHwx0TUq5bF/4IlndiJyG0/6PDh2V0pFZ71YuzPpFUeD/fSQUaFvPCCqmfWEkdZkeZmZ6KRS0tgQYpdNvrxiOFNNhKf5YUFJNXrtp63gLOjtQoZ3pcueqO/GDvy3qJUr3WQ3JNyFm5+i+N7/PDBMelEj1CV5zkLyHLkxI3UFUTtWW3zbqUfbA76orY9MdoOo7rf54qgP4DWBnh+HU3qwrqiGglf2Lpr4o9eiljELC1GxzYb/QLxd03xY/Wm7aCUdzEHwqvLugeCDqGGB6tbyDKk7sor9/t8EHvnwryXWWOoF3tf+1afJW2BogDIKvRIIySsuCh9mZu9w4JUhbzVHRoLsVOeenBVaxzfROAd811dQV9PHAwAJGfRH9BfVxPkNtWR6hn/Ufi491zqWuw34DFdN6Z6x1+LwlfvpqZBPZtYxrJvkD/LKfQQLZ1w7RNJUm1P3Rca2xejUT9CfgoONti0KdEDrwVOcJGkViAGTzepcywQ/C5Sb1d9MiuQB3HW6O1qMtvvtDYv3mxPh8QuZOqsWYtY1ngwq7oFl8iJL5z3wEM5lZxLxbwgNu33AM0253oAVfLxWUHAloADerIgV8cWD8/pj8urE8T15KAoeHVUOS+WvQalkM4gWOgka76K3On49x2knl8+C4Odornoggm+H3EX27Nh7QylcER3qpuMW/TvjoL/IvlpLCjkgSmLx85CHo6yOzjalDcKimsvKvVIecF1FKh81Rn5Kxa6H2ZYiEFDl/X3nK6taxqvPJ9c9ZA4vLaNrHnE43Wqrj957XZ/uzYGsbNMXztOIaxjDHvcqRWyKoryuZxX+ZHDorL/l0Q8vn0VsFN6Ysbx5le7eC6YHGuc3JRpLyD6LbVGwJ2cMynW+lT/PuF1LERGbONriWrFXWzymNEpWiGDbFX8r3suQiWZ3RMJNgElY/qB3Tta1Kg/8U+rebwHXvBBqKVFWMSoqI4aw6Prqsj4q+rG6gqE5+sldHN7vDb6dUkYEf4et4MnpmPvurWmMggJEO72fN+o1YmVwYA1W8VQOiGEyfHLzSQ/UBwHubBz9IC8WelEV7lD19ENa6O3pAZEHrjo1+rD2/pavZO2LpIPYATqezgdmkM22AK159fUY93NoUmgLNAjstbnUsEGhlAqZF7PSYvXhg1K0qk1gKRNUDHIsQFDJmYb3QlSqK6+cQdpSpqiVMGXUhyP7RWTyYfKiVtkWn8EYiNxYLacX1f0/l90JSGrGpX89dE+C2QDxSds+Oc9ya9m5sM7I0NHhfy3Xga3nxA7joD7rFMMJ165sRTb6Ox5P3xuvMtm+s7QQ2sjeIF9n92s625R7Xe8NrGNUd7tcfKxT8YxsX8qMrhhLIwSMq3skjvRUE7Si824VFmE1QzWI1vSQdZRIETfNy6AkavJRpD1P5czcNEktNIWWTVulvVzy0qE8ELwiaLjegRmCcHfM4ZQxqYAlX+w3F59NXQRhQCLLmlotKMNLgw4xnTuRAwBY3cQHdT8yHzEcSAsq6YoLqs+fKMJxwdisg4fRvUho580EaGUfNHN+LlsPfpFA11bzCoMxcmTRT4bLUaEAnIkTq1FCEgI8jRAlxqzEWpni3k5KQL24YqHlOlXnIHDCQ542fgHY4LXjXs+I4LRhTRIQW0MZPwL/rdg07q0Pp9vjFF2l6sOOZhRSowBJfj9RvMFYfPND3vRvouuJ1vTc0rnX1Sal4E6Z/XArR5L8drKdApj8+llJQGwAzaobThuUEp3Bo2AmjQDZ+sfDd/K/9+CpZnMEkMXWbdmhHjK5xJKSTpXZ3NnTMt98iAROJNk7xflpXOHbwx7pNTXgXhg99VL9+EZbzZOf7EZ/j85j79Xb+I/ja0X3xh2no7L5thexrlLsbYRUNRJIy9FwRm2HDLGnXWztJ3cR7lKQJ+tE9UcO17Novj0GuWy78tCVbMHpK/Wb9Z1pp62MRPaefCmPelTBLrGW/gW6oWIP9qERXJ3oMWvdsh6ZRhZNGUXNxe87rNn1ieqQoxFBOOIiLjISXdqM/1G9JhKbx+fKacnoxSIUxzkPfRLkvymDN4ZThlynNuteiAZfhf8y06MHhtdmJ8KgbeZObHIKJZO790epuADT9E+f7dOsYDigDvuvduazJzZeFQfbcbiaM5/rVHzlP8H2EuVPmXmRL3J/yRwotLNjaYycryhfkcqhfxYQTSDXj/EGAloG29v3xApHANOiy4dn/xXzqfXjkyobVyz+h7xh8Es4kmNaT9ntYyvMToJRC87nJac3ct7ODdmKigQT6CQ0IM9CxNoRCYc64UHxVqkArNRXi9UNk9rMWVqeTTUz93/0iqrU2oYE4cgI0FOL5fIzIFtY/UmjtYiDfGHvtnopiRlwkPRndVs38e9mlUYbU7RMfPtqkxVoVvuImjeaeZQzUfBSLTdPVyHGhSo5k3kFeak7UrPtRz6gMntoV8a/IouX8bxDNwoT02xtCKIgJqibja21f3VtrSlw9O8LXS8b5LnK4PV0bzDhRiP/+0QHu3k1a0NVDvZdRDWcUHBZgG51oCT09pHPDcRLue66qz+eLbN8NOuknZzEC/F0B+a9d/1497m8+l4hUcHcVUMoskqtTvGBpo1zTIr+3uVz8We3NAUGdpY9fkpplx3wD29dudFG1paP2ijviOLSXHSAai3iqBPqTEikJ04ggI/hV1T0I9J6j4AAdQz8KL+qKAYmaUmZTJwTRs0JxS2Q53zsoo9CpNIxJcwNpuRTPnGMdSqvvn0aVABBEU0dxZbmsUVgwI/MJAbvFTpiPtakRYknhBk4qlwmKeW8MgVDwPPSUU3L7N8JZQKsp6HH9ju6+A4UQtXuD7MSINYj8bpLw3MbHF+WQrwux7GBvnUA8ohJVtuBXTf4MJVMSb5VuweQ8gRa466zqk2dhWrVSzgCGvqvD4UMo2X44CwqoICH6Fiip1/cMulXbKv8BDMG1AA+h4TBlnFE88LX+uXPNfNx8hOE4SPQwM4FQSyLsVkmP/UphnxebgQWB5DjJEkfxElJMJwRDlih20cSXLcqKb8FU5iS7ekAJlGtR8Oke04ZLzsUiJz4nSMSc+q9PX5H8TzKn/leF3eSl5ZlomUeOS/B/uzdjLXbp7HW4XNrW9m/hzQhvJGaDdDSB/pSLDWmvOLS0oBsTrytsa5QAKU0XAfjNDlKR5J+kROpRF1PtJetju1k1KTPlIR4AQuxTKvcFZpfJ53Z4ab6rb02iCmSthP2lVllOcGJpK4sZC2L+K+A7gnftBSl+g6WSmdWiPrKJq51pIwoo8HUBKRaDzgZRoWbA2QrBxub5hwa283omJdcQfkhHzClaInwhdz53sc1iVZMcPwjFlh0wjNhrflb4O1NUkly1AwFxUUIsQhzIpUuSZ4PJ3QUwgj6wLHF5pZ+t3H5B9C96r6yukVraDw5S/2GjgZIC3bLZqER/v7Pf51MIOIcPcIsG2NXecj3FMKyRurHx/+lP7D3om3/jlID/VOOVWmVxxYQBPMxkpwbP0muRmG/zovH2dH0ZAYlSSxgI3WzwMGxfTZzBsyiIUEXav5DOyYu/s6Xq/fUUEAvvmn/x2FJBPot0dkh8PELZHwaw+CgxSBUNTDneuPdhD/BSJCE+1EgpZwCqOTMp5AMUM/i52JlMxteyCbs+ROyzX+lo1alkFi5zAhOXb0nDIo9DI93ERHL1OKAKZnYQMU2P8PVPJwcYb0UONXBrC7LT4LZdzZ5TpaHW7lI3yXGVa3/vYCl9xRO9NOWv1/TYl/3x8SgzUHl/0PUQ12MXDeYljoh9Ap5SbgzIDvkNIMQp81vHkPcFelzynwDaKHup4U391KiqkA0BEE9rtRALjOBKauPQ4B24AqMc2brCxsEld91Nb5o2Lxw3udvqUuGQmKpT/p3ZD2b5yb4R4EXaZLsQvyZU3KA8F7foS5XDQMhVPyGUS7EhcBV0WQIrD6nYWeUad1gW5oUjEy/IZfTDgnL5xEWHFYYs7tW3IjLm9l4OvPfgdrcF+yGyXNEVqfwFV2AhTV055RkskfjhtbR+fTFARI4YEjBVq97s2d+AWlJFwWveqEWA+m1qGLkm+HkG1yrYk/lFQS2lcFWMcdEm8i3ymEIaUQ7ibUs/eOgGy7tSE4Gt1g/N0fNUPPgrzdDAM/PN+FUJdQmQGIn4E2mRl21PGBHjBY2US7Km5cxnL60f3Qy+1JiNjDEOAzsg051UJFE+HPbGoPdfXpoNrY549otfrLPab/cCEAATHIeTlOfdbziWcbk7rWYQMqLBy8ZHWvaMbmzuM7xIllkmknkoLGZmEFaX9mZhLMKVT9oYK9/ieaZrOZYT17DmxLDu5bCYyHj6qLzUdP7yJElky91S1Zwt709qgAIEjhGsMDmNF0RpcEzoMh95UlzzOz2ibAHm7dp6tyExPa42W+Go47E2Gfv/c1UlcBq1E70VbrHCYGqapsICSoOo0bzrvvcBoNZBiX2/51/Phx2sTjlTpNXMVgYYT0fdwFGL9a4frj4HK8l5yvIPDR41rYsPueMNwj5Ivu7+SyL8N2KxclFq64KXMex9d9KcZ+u+93KBPmKGDVq/VRdLWnVbJPh/giB+qhy10YHqlYzqxVF0UBdsyozhaFgv4/zy4731ld9u0ap0bkE81qg6LLTvcf0Ga3lNgb9a0TqH00cAVyVl+Fw7kh287DePnqblLJlZN3EON+Bxom6/oyjsClL9DVVzoFEiCzVaE8C6eKR80mt/3Zbenbx8AfwXXLCnCouB69bZ2DBmsqQVixjwVdHkYu7PQHpdce7mQKV2OiJVjXeB1p9LPU7AKjixH7Ij8WRLigc6/DJJgbkTUHpcz/ZI8fMdt7pNUJ3OmlPKTmudhSr7//vBElTp0nwjzJU0DG2iZ+JYeXSa5WWzFXPoxEztM5b565voxaaZnIh3vw1lirBBMEcTLGPCHOmWToTQ63GMOvzw/R1R9Cx9XmI0WR2hyYiY6utit/yjoyDXEGph4JsNfS4JPfZSVB6I+tZvXPPF7sfY5/Omr7CpS/RZc7Aug/Oir/K3jcsqQN/njTai4LafBBlH53PpqPMgpX0z7V4TR7ncXHn09RQZFEPUq688l1U8VJkqDOfOxs89ywHiQu9mEUd2VFalO6OI4CMmLTYe4RBLydTHVcqQYnGNg/BjVvzXL6rF0CtsdYpZsEl1UV05vjGI5RWwVKnF6lRrOYHmh9i4aadZDfbHpF1D1kaJpyoqSPnNzDMiC/9R/0K8lBQvIfb9/u9PVDVd3HH1fdzXMYQure3ZI35yrdAUSua1OlbdvqA097apE8Hw0zEphZ04W8GEVuR5r+KqZmiQ44udGKFdAxAwp0etNtmlUq2XSMbCa7hlS/YMLOiR5q52Ruc+GmY2dHgBnXa7+3ohIwxDtR2GbhOyUiL6cu/ZzSxHeOSc5RQiF8Kgy71GS687HzX7Gq90izw25Wpi7qWr9b5ya7763mr8NbDzzmuWx/Dvw1tJJFOKEHDc3O32VpVP04ACKFhKYEQfjuw8Kg/UWdy+pHFeaNJwo+VmTg9fX+ZDyXyvhRmyIfBiDT909GCupeluGtBaqo1G6jM3erRIfrnvklZ6qtb0K9v3R11S7MdWOiqL8LelpXy8IWLFmuxEl9s8mnJs/gpMd/qcyQry6L+KHhzdPhTn17I88L8DChE+jD67gtx5s2jLt6l3ezotJL2NqxSNpkF6ZxljcH+aFD9CX8Ur/O7otRSHcX4PDv6Kf/67a/fMSczNAIPuGfAEyQ9ga2LfjpIpULsxSV2KkIS4/U1rq8xGAWlX1jP5dJG83jlBlh5zTngN/9mFTMxPLIqi7a8rac/0gY8MbQ3yQL1dxchxADAufxXYR3LieKqZT6Y+23Y/a7Fw6g2IB+d+pxh+mlBBR7J4yELIaXvnt8fOfRM06xx1mFGfA+DFTbor9yMYn0pJzjIGC3kNqH1dDiEjoRA1V9ZkMgRHcE0vr0wCfOThhMbtNxhvIWcsyJKkGvpkvz5aoi532bwR+rShnbtE6uO3X8U5Hi5lOYygqG+81qlPnR9UJDnUIQc+VV9p36Vh66h3s400GiV72Idh4JbYNCEOe5xml/cvNxQw31w5QvUAfEsan1ZgbuFhZVRtULSeAHAT5jYFKwaZ6eGm5ApDc4KdKp9dLZ4wAWOlyhPixRMRvmHwKgNiCZJIHag5UQ+hP5sQoS65wVBbmyOe8Y7FaAHMlOlU+xp7cvzNWg/k1liZWklZVNzJenq0njAecH1VewVCod6WVsQS5oJDZSk3P7HhFApunlf7RWgVGBid3Y/i+Nfyra/PyGSbupvfJv/2to/1+HADjqrpDKGXbaTuOsCYpie07jIieQGW3Wp0ynj9si4H6TUIF8pF433/LVjp7P6rQAbiBzfrXChd7pOVq8+M7yCFtI1r386pQHUsFEfqBG2lg4nhZhD5hgoJuyYwXfHlUcFWgA5Rco54WFQkkKLxBN2M1B2rWQSu82qHChtOGIiJ63jeuwCI4gx8BZPJGkNmi8/EVQUZlBqRqcijdEn6isTA8IJMdFlMp2Qn36mpgg6zQox4keo0L94C4CEndRFlwoceUgXlRcroDJRmVZAOXPZ6YRJGj2nmvsssqU5o0nRNDSSwzA++5MEgEUlMMVg1lamYwP5Lutf98qbn+CxS/6U0FnHnUjdBaW96lFxejXn4iMfyndpb/YCWuo9SiIwnU6qeMo+spR/isD+P+jAoZmNX1B71GQ4UzNAc5UHo/BnVX/IBNI15opPOTNRoMzCW++Jo8ZnTLf9ed2CWL7EdmSUkqVeWoH1aX6vSJh+VBVdNp8pnwsyiKXqg7d4LqPMdgmFyFx7sZDeTsv4n3OZqU0vFyNhXNvc+geX45RQaOZJZgxq/9Z7AQCdAIYYqN5K8FGVB4pAWMq+ODJ+RXCPbB4fzm9ZeNkSVfk9mgBbTWQFjO115msOzwKHroa0URFv8lc2JGQF3K9NpP5bGtZ1lHWwh1bi4QEnoV+yBvN/QufwMa8pCPAkw2DXXFWRmLmUwrLGwGSTznIGBMFle61GLBTiK/XdPQuMHZx50yzxbMXfcB5Vmevx+HwbHU4hFvahiHACIieOAOiUUxt39DHAv4761zybEO/7TCVBVzds1IYl5qdUycxBMPlS4hDghORIViyz3LMSnTwMrtwpBgGDbqLta1F/hr3D40PnQ2vcFMv1EazqN2ge9iyNphZJ5ZzdiWZp2XAKEug0R+7jG+FBQzOyGTwMAfoP7J/wRmUZEsUlL/t3eJyTGx0YewloXHTa1GuI062W1sazdLICj5YKGURWnSXNfGDWZZ+kFObvuFjq9wmLNWpOCmn4RYniGOcd4WHrOiaHs/eG0cUjO4CpDVhMPOSxnI2beZxZhZEtpXb810Gq6kx8x9GB2VOWt/5QnpAw6GUOKSp1dXuXlrUUm7U+Uz7MCT7+ZQVzl51VyUmjCMWaWBRF1jWozlx5shvqZADiCk3ZjVN8FiI+fLddIE/9jIS4eJ/H0mfGsc1Rd6QWYZoZgdcNPMw5m5ZKEBRySjrU2QeZy55kSypky29xCSyFPGg5Ev9Nc+L7POlFj0PW9kosGzl1LuF+1J9V+43WmgTKl58ihKgwZon/6/BzRrS756KQybofB2k6FfDPhgpYYbFKAecMT5Y3ZsexPKhX1v7pxU/TLziKChOn3cieaSXGIsiGxj2jApBnyKlkEMOUzUTtdViiRSZNYQ5uV8dIGf7d/Xma2B73hqHtGpCXsa1ThhmlkqmMWce+AzuS3E5bT8KPHQL6yMJMYVecHIatgkBJbfnLlqPc++3Ss3xsOQ3823EmGShNeyfJc/kMPvnT9JUBHX/PJ3zJb1T3880E9mNn/meuSBRvKDIJpbAzHNwJjArSbdTLvSyZdr4UiJrYaNsybLREWSELl7mUkmZsijOUsgz8a60APhRMtcq2/0y73GUHFjbZEbKsLaw0aJSZ+p4XKihO0AaXYmrqCIHfwrx/tcYDfcLphnb5A/A33eB7iP8rK3XCpj4BnORuhTO2mwX9bPK/ZlwLysymCuNpWS5SatF3Neyw2y376BqnhGlmqn/qVdxlPzut1h3V9G8qrsBEUK/Umb5kkmBgCArD+Ru/L3MgE0CHo5MSis0PRXue18qt2ILedQiXqVcMtdju2xtxURpKo8KpllHQZimPXepQTvO81OEkRF3FD7ijKKGZnK6Ey9aqKzdZmxKAAa8QXaTuW5HdPgWIV1ZFfVM3e2ETX8qOn9Cfis2xXTcZ3BAdGBTlM5t3dOjcigWFu709wWGcuV/jsmzPCuFi0z6/uvQ9LIt4u7Oxm2GamieyIV9Ke3WHDbm9HHIFZPqKwuGPIJgMxhCKxLkcpjdnGs8LmHZMUqpxA/siKprcSY/xDiPeEvpzinDPXunPdxzX4qUnTEy1mdBEXdaUzzXiTr0RayjO8fsjz+RFKiqgqoFH6Qvuc1Oc2Fm0s3RkdHyYodTFuzNsPVd+V48pAoGmG6WaAbq3oEXNd7LeuNBfADmbBD1s6KtyVBP7WCNev2ms0hrRqPNSQCqwf0D//Mbhhw2pKTajvsCmzuYv+fHj220LjDGRs1AGKKJrW+7bkyxOJiIP+44gQsTVCAsNGpu1JIHYZ9fWEZU6+s1HrvL8nDJJOLukxXvaHtXu8RUg/x/0ZPre3ZBh/JhZVIF03xnh1JOa+Nw9/YslXKJOJ6hpYQpzhkz4w58bznzZ9vbrStxl7a9b905BK1qbxvc4fRbYifu7hlrZ0Ssj3pRD4vFuDr6YKASOsXL54193OvHYjm0TX1fJDuZ9QexCqpH+AvkUwI1BBsqD+a4XpR7MAN1qP19xEONmLmp9aPqo/JB9GjeP8wbK0oiGO6pPzx4cez1+geDxTdTuyJsY6/9Y6Z5V98ejD8M9HDWVb4cGz2fy77Rf3+wkHj/58krkq8/X/Gy2GvbvUDSUHwvUrQquuNW+nJn3KmneHfut7zdqd4pVcOdXuoemu5Uw3g4ujt+o/AUmmc0LFSurd1d1qi+RnQTXYUgIToQKl1f4CwUlC2d2fiaiGBJ43zLUN3TRYF/Kk5pF2jvW/4+5V+6pYNdOCy1hpU5aeEzc7eikzWkbyEwDZOI60Cnb4WSCDkmKQLbNMpB31AfyjY3Ih4KpZZZd5TDO0a7xs11t9BV097uZ9GZ2NBRKRh4s8VJyA0cO+PJ8wUSqIQRAzjXOShvySrKcTAWKUdTGReHIfUkjkVfh0/OfXmME3Ng8bUj+/yV1ASLWuIJr18c+/aByqupXz8i5fz+y+YsJS7ToNDa6jDtN2ef3zgj6VpvtPvNS1GH3/BaVXdD4iKKS1YKS5U7Qcl2QS/Y8uWYPLzl2t4O9xdd0mFtC3PDM2/ilfzv1vJ2mVWGd5///Uf5zEwmdxxfORMqjtXsNq25ej/i0mAVcAZJzN+9kEV7IETlQnAvI3n0PlmQZOMQKii/FC+yAeB9wyAeyDta7kIFtLifBi4W+IPMXfYziHIOLd/4tB25H73D9fcJjSAYtD/38PKqWfh3Cw0wsm6WqlTZDdf2APkg5dPayt4fGqLdZxxCKfuvwImE4fxcbFEOvXc0rPG8mlhESGKxE/BVt33W+SkfmDhuj/kjpKDzNSEaZ9F94E1X0rt0uxfFtfzBRAEPg3AaCv2XHP23Ygh079pFCTN6vlc5lSnT5z36LBlPJIrk487KSCtyzNkwaVi+zkpNY+HDzorY8PjPWUF84H1WMjedVUm8wGflEv9+VjFub36tLsj/Jih+0OJRPc08i6riGDixGU97FQOJA6b5x4XwsPpBnI0Fd1rNIFvaJjP3xBUdNYN2M9fEFddvme5chR5WjokhokFe0P1bfiCPbgzarh0mXoQ6ion/dpRmyT2jwn79b3eanpKs30nVC85+2+bxAzshWmIHCYLd2OIiSlMnnD0c+ywHAwQj8Xo+nfknyV1chQrntArlO9/vgzwLfx1pxevfftw392DGQuk+5t0aAaH41ipMsigUcFk4MDnsPl9QPhTkl0vUvFvXXx/vP2qc8H8LAuadHKeC7b7ZFACPBnI6SOfkXJlxAUZIc0lDPr1+H+KJ4JQl3puRmTr3E2E39rZvD4/K0OVCgBXuwwGIJ+KSaCRmzUkfCVllkVOXUWqMEEPrNWZjkCuxjhOJrFjGd+3GKPyko//pL+/7Oamuhd3dykbGO6Roo2kyN9OZhDAdro9qkCCFiUTH2Nrck95KnNZhlgTT3UIFjfcIYglc1xF2IbHXKODGcpYS6TpxTqX261tygLzEhpX+yBpyzqR5t4lNcBahtZXmqrAThKriVcZlVT5ik0qOyW0yogRswKdCS9rKuFspQ3b/cqQGuMBEv4oKquIVYV1p+R3+pVZZeZeP2Xu2SfcX04gEwhUp9u7T33ryBy/wekLEnSOtYG/AFhC2m0FaPaHHfp+Z4MXrZpuwIxYyDuJCCDtjFypeFh4G3yi+5yGl8k/SoOJJpOKtFOiWisCuz9oln/o2X87XJMajemrPq0YMervaq2c74SizSqr+8DOa3FzKVtmx+EWT01hiULfBX8qwlxxAPDMkzwCEVv/UcLrKjxI1kgQiKLcx/Jlt2/Pmz+a8pmduLkukBf4dBNSpy8CkcL8+iysjND6gZXq8EURlgf16t8QsIxAQ2Ak58ZbYS8U5W4gVG+CjYmw6e/BzdlxhDJMgx7IHIi9VW7Psw9PsCE6O4jYHgWjNgGwwRUwcaPIl3wP1vY+/KmpYZxZ7axPq/+zdv/QjephQhEEQw3nGi+SxfUTJU0A87ly6wUo3udYf1BRSaqbYBG/TwOTIzNr6bP8m00Orwfkf5o0//IV/y+P56w1/yLt//02G7Vl51c79DQgdXYjvkufxf2f7ObO0Wiqscye2/E/XGLXX0/oz/NrcfNQ5XXp/bMPx9+/0sI9H/HoOlw6J+fLxXHzzo+DR+J93n5VgLfPL4q+wyMFj9v6Uu0yLWK4GbN+SG02LcSZ8e6rV/urb9rH/jX1KSPW+9WzfFPwveybBT6Wi6ALB960IbFM+F54uE4TY1g34czEd9zfk0v/GXL7hKpk1+P8KMCuugvUCOfT/C1R9L1EkB4hdf8e28bf66Bf7g6x2NNbh1tRcanpgpxbN+W63uGLS1Uyz8ZcO+T88Ku2WUVbo+7g3Qs9vq1C5YYL53uHudFA7xwystPQ58XXb8erKrnx/Xd5HVA9Wizxn9w5Cqe3VuASv6b9aj1FqI0VPG/8aowQ1ZKQbofbVKhL1ZUMXjGRFGE71Aij/j8rXuvZwbbBwwhXy+1XC32lkA19bzzrR1wJG9JJPl6pvfHY+hUBLPaC+x+ADNpkO/LWpl13lBsRzlg7u/0aXjTFiYOumKf5TtUv79yyarO4HGsiPDh2k/72SYDEu3lpgQ567Lgtr8hPhiI7l7TlZwJBBF/syauLntgi+x1zxuVwSZL6fOoA8mxcC/q4DrkvMg84Vn/qegzxfw192NYUmw9CPyzG9KFaLobfD3+FCTH7P+scugRJSHZB0TXmxa4jBeEKhYfObyDexd72Eq7ixl89SYVt9h3oNDhbL4uGB5qfO3qtH95zwzmmvy32EDtBYJw43EVaebZlfwvCzvt3lHWTuZfE2fPo/8MtLAFOckTB0vKq74W14Iu3Kko0n7t5XORNiTdh8/GWQJ9MWTg/H5IqkWr89Xk0QcVMiCALQJ3PbV74HXauz/0SpXYjdNLveC9JOqvWYC35h8fz9g6EYbrXLvrupPT0Jli8pOtV9Uz0WxpgLZl/ZGq148+UoecN55v9DkEjIQdq2mS6qoDj3rMIO1Zo5FJ/71Z29uVQK4rYmXntSrECJv69vWz5vItx5o3XgrJNDyiYZ0eLxs9KNpBbF1gQUNc1J9KKJnEpe1KxI9AaIIAbkcphZdv+985KKwdByevY06ZBge93gcDf6ubkMBsU0UwI/Y9+2uyU5+kQjpClJj12hm2W+z7XiUtBle6OHYOoW3YWv3iAfy58ruXu+01WgTLqupGs8GcTiXFestvgigkHh+hzTr6kThjQLXIiE81+duNZmDfBIxX6qK6PG1fmG5ztot/8iVSIT/dx+GN/81+nCc5vdQKL50llVP+3a/Cq7s9aMYF9uxMtz0pPIh2vBhaac04Msnx49f6cB0nBdv2zgF3+aNd5/8mIFuXjWm+mXOCOqgJ5v9iTCgisIP5f6f1dKUAWw/+FUU6+4+OWnyxV53593uMC1X2vfheG/dWkPsWjGLZv/Qvz4qS1q/dI10ukL7dULWv6QAzAfUtdBEcECQ9o3Oy0CBbWyzEqyDVNAwTep2hDh+eYJnqWuV049wl9Wit9jNqloJg/6SUrPnT9/lUM8/Ydcm2wnW4N2PlT1mBEgV2po/56XskMVDe/tVZACMyaIllvjV0/0JnunuEA57Dh+SIXAfC4VD5NbiPDLfbvfFq3F0PxJZ5TsgL/cD/FABl7aaX6ISQJ9RRgQeAVYScxflY2/kakgdNNJMH3wdMr/8PEHsec5TrXWIkBAcPogFbN4Onjm7ny5igI8JQStGqHtHH5mAA9nQI229pdiOkj+BsrD82zK/EbckPWXONZXGGUnx85nZR7y7pjd1yPOzCcUEV1VxTAK8+TioOaVZvAHyS9xoTmXvRNY+4/KvJ22ctM/9G34oShtuhPx125V3Fl+GS6QC+iquRv1hf/Mta63ecN3+ZpI28cBImhxgfWhqq7fGiOXbalTlu6raO9byS00pg9c40OgsrtxOijXaLpUkUHqN8rpFKyUfo7+FxqCldJ7MpwBLD4bvCx9yXjxNX41DplREN9WLO47VP/Ov/eWCADr+QzHW8PKfiSio8kL+tG0+Nmk/ERts9pWM3GuR7eCPQtMasA7zErigZ1EG4zrC0OFQCj9WfHYsSbiKS2AFlNgPjCImpMGOsQ2Bk9yDP6WqtLd3wVEred3d9Fm2uo2Rb2A3w8GvISw4NMolnzJvZnXbHQUsATHW1D/Gwa0m91xaw/Sk3A4mOOAWfkY2lVwn+XIsG7F/AcIUr2tnghT1JqNFpbB9lEyTW90osYxLl0QuMYBRzoB+IJ0EZN+Pfg02vVNocJsRMiwYvZxz0bbFMOuE6t2q0jprqYbOrPkKc2Qouq1nT7Yz+L1R+E/RTrEJTFOj5stqpmIveMTLVrxKumLnhwU1qFkWmwPzZlFnB643DYKYPXrT8I74tzupAZdtI7bHRBY2qcDcAdwa6RQow1+lGTlclH99GWhtW7Afpe6HjFcQHpWZ9AscwT1U8xGJSIyOE0xuVowLBwK2xSqtvVac64Z4LzCJRuk5CywQIr82lq0xyDoFjaHSdFG8NEmTQxok22iavWACE7PidIistYKCAatbtbsCBuUYXj3IfMHoUWkECiNfIL8fXxptUlhjP/kFB/tb66TWwZeORrhBhlLe6YeIFT21jQf2bgGsqBLUTBfTsM1zrOoz0PS2Gw70nlRtB/gQPOSeKah1zbAul8qSuAzBlUUinin/TGrTdYBg/2x/RHPNL8gdWK6f70p3id6s8nolJmFdMATo7o4E9w4m+j8K6mmHexGnudVrGM+E/GIfYm/sKgvjv89U0Xh6NSQOxybswrfN6He/3ujRsQxOWp14E97srXMUxR8jb0tDs37jnmJcmFTvY9xVZob9m8vWCGCSqRg+e2CrvKpt8E3HrFhE2FmJ969SCSqFwQy+1Pk5HO+z+dS9Ff64XgtzWAwmcdv/La3icSeQpUfs8vKTf1XJv4gXKhERq0KK36PPzHBupJY621Iy+uFB1G5aWmv/f37Im8PIzrZ7IPmNEeVd3CR+LYo1FFvo9fd7ShGUNrgna9suqrPh+0Wd7LGeIiH70Owwq3J10fTtTbQYzYflPV9RkcOqVWkKj3ddRompZU9IutPrr5NwKRJXEuT4eLHmAS+X8VndSQCb6eLJUNC27SQEEMw6QlWn6lH1iJphYqWURICFyn3yvYu7n+nXY045JYOhtlsyAsqN47HY+LSDSR6t4WigNNIOv6iYeJ1/qdceEF2RwFGj3CTjtB7yvYo+Es3k7aviNc+fi1MpftSfZol1SqyVePZwGf9Z120Kg5MZs/CbHq/sFgpeurxkkty0us3f4uzgiCZFlSPTNT9CfTNADVPHTOkymml8f8eWRmaBTyYPDOaXZ3sPVOJ1Fwckc/mIhnWBB+9OcW6r1yljFRBCe5n9kyU189UB9LXz4RPNNy7CY36oCqifZvWa5XaouJ3XGvOSZ23STD0EqHJLkR29ngJowwF2rw3V2FA8Z+OeP6fpRQXLc7rPC+lqE+WHLPhBPsadx4g2oCN4LfdUXkb0lmGm7JrS/yCSMoSCD0nIDdgtcU6/zH5DRCtpFrCmGDYfSOsrG+PP95UXGwQ1eYq/KiWF+sy3v9iRzE3as6OVKYQYzU7s9hGphdSPdmDo5iurn3k2XapcvU/pa7xKs/UnB7+8DMr7lumrp1MkaHVpTZc91IxjDC3etnYcNCzheM/0OW/2tofKJ5DKpgbi087QDrUV/7dQcPy1hPOxZnL5wWj87ZD1Kvv+wayz57oI228FZ+Xg2kydKcZphAzIdVOLsAuF3afnv+eDo9j86VtWeh6gwzyHFl9mn0asknSwlPl5HWvnlmFlCHZqfaBhulNJPULxwUXqySa/yR/DTsHDAxj5zQIPvWeLl7+7tmALr4Dht0ef4GFzVQJKJHpMvuA1GueYGt4rbJpBYaYnTH2glLMv17KadHTfJ+vZ1JzGAntO5yXulfqSCfuUUsWX3X9g63z5EV4eUG9F7hDD6vYx/Idm79AsdT1Wbklp5yjqm76lX3bPSTzln2T5I+rcFGm/X0p3t/qrHIVvFNlWvG4tiqZTz/PZRZWev4lTU1JKvK/ieDnoadwd+bcQT4VxlHfFaub5eJzZWL84Edy/rNq/wTodwG96DZycr3r8tcvbrQ/iW7BaQo673Ek673eU+M4XfyBUdT8Z3uAGg7Lz3JgcPxcRFHU2DELbuRA7Tk3vBjokAia8S0lxjXISEP8LEnnXco1RBfnvnJmIUWsPwPU/1jsPzt0kdv7wtZ/mamTOhj8wzT9mYZuprKqt2vjQiHoFWQfizCdgXoDZBW5mkbevEI4hBTgAtHyNYVR5MLECfpVfzj8XA6ify8HDkKm8ufCz41H052sSqy8k/RFbe6i9MWSE53fgu6N1iZOYcFUlNqBzz8rBN+u8GHJiqcnuDlXUNGHShNmNcqye92wqAhWC67z8vau3UnrqlzxcBxOcE3Timbyc6gwQjoqtYp0/AbHag8c1FERgv1a32VPy03XcNDadeFxImTFp30xY74tb/sMe9HWJa91bx5dnKCsTD02iZxhwstUOjWsPZXaOTgbNLzeK4Bw5GuB4npaEgAGD0VTZE3tGsZoINBp5TXYTJd8BgAGkmx8FJF47MCYfB/QSGpKfng97Ha1M/XSLmolyiYVgoQaSbs5PrcYKXUu/TuMx8k5/9enW8XcMLDVbwX2TdFgAFFt3WAmbmyOLmgFh9LeswRfaqo7sV+c30acJDKpdQQs68vKtbzprNTgaj4tQdMdqAdTl0XVnt3UMW0qpamADrwBDuwhoH3fqUfD6kygqo3HiU+34cywJWDlEaCaQKYADTXYDlnTfbvmDREGIVyWlx7OONUFaIIx78X7LAIPPtuOKOS8okAVb30WRzUO5+/Mo5H0Api9ghYYqG/N3wWPBebRDAIIcwVXv4mxC0WaKQVML0WkD8LKC7yZhqwU7Hzj1P3H+aoo8fts733Z+r3xf7Y9L/WLfPDrLX8t2fV1IO2cehf2h3fL/32VOuxJtxf7b7jn8B5M3T9YTenaZr526gvaRZ7wDUMcuqtY1UoOGIzPCoG6cvON1TtpHA7ns1JPk9GGTSHI6iE8CPSVhydJQp4/0Gbf1zfbG+Nls6JStrNi0pMu07h8sl93UiMSbr5xn5OhlOaLZhxAj3ca63a02+38IBwVrD9tk+ac0tuKG+1hNO6Cw8BZXy8M9k46Ig70/VA0OMUiy0nZDRKlM/fFesHjdZtB7rbwkbKXp8eVJWXwgwUjxG0L1O4/xxMkkomks9dGOwwKzOu6DL9Vt9vCK6Tdd03Bzu+jIeQM3eLcMlD5gHrogRnhyU617EqmHNc2vV8yhdVVl1qpHZopX2/dZmgekjtkfQta913Qtl3tFjRbMflkZOLFS/t8OvsXryLA4C3P+32cdVuvH+K9igv1Rb2VhvFNLfPZPETBHbbQA7M72KjHYXH969msk5H7fwFnZTTwWaDJYvNZPz5WNJjnOipUOAKaxEJDpV7E952sKpXhuZcCtFhhHvxprezvRyui06qjaBWAphfIHJnpjdNMbF/aFGRnC/mTzGTOWvVC4OZsNOrNGkeKbolmY/lqt5tJsKutyJ5voG9t+fHML387YAutxI642tV0frvuLl5SnVpLAzVp8LaSfr/e7rXC0UjxviYfhh6+85oMRuoLceQuMxEIH8faDb0Kac/jIFguzJAlkx39BQ8LVh0uCLgzaukL1ZdTthoWtx7hM0gRvpkRPd7+mEZMBxpENpNgsqNAetW1cXhK3eBiPbepavEQTEwULjLPwxfkiSNkpzx0siUGFRcToiamUGnIGrKA0oGLo48KB7DONEMnEIscroj4mxlMIPy7Fs7JjXvNRnJXQLOan9BqHbxSJsW8iPfx+JeSR0TDQaWEjUOu0E/NsEIQLfC5RgQlZwglOmwrFE9AxDL92yqKQl+jv7JlFH7ZX+Z91vnqU/JQ6tGMrxaR6B6hp9S3zk5sPJ+veYp6csWyZniu/CSouDLL5CjeNOoGcp0vvM9eEf2t1LELafFLelg0gh+a095AgegJmJAA1KeANIHuXaCQZF9GJiT7a5M3aKdX0Khb6H/TLs8RBAvZQGmYdVaJe9+k8CI7fOZ+W2alQ/hovWx1XCmoXkg1SkDzO93Zv3R87dxtHvkHZjbMXta/2tiac8/De4IPeMKbevBja6pJR51WqrbVcJCx0R4PGArW6dPCbG1k1AMWXZZ0m663jyvKyH7CXiVfE7NZEEpmyK0lPr13PA+tRoFq3XMSiaei5Kkq+e155TAMKhGY1Vvvgw31e28Y63vbJ+r6F23eN5hywpGYain6q60JPN9T0MWBxbSisGkrdOovo9q3ZoAbjOeW+juebIpkyaNtcMT1lszbEox752Jmyk3KMsRr3h2s6+prizbPQQ2fpw62ffAWy14j7I/Os61847lxQg82M5r4nfYo9sGARd9jeaugq9R4tat2qy6/4pv01Po1Ke0/+tos4/zVYU+BNv/njGJMj/q8+0Nb9qd9eeh62ylwBuZJ+//Mh6GqnNHyI2VvaUbHIPfySEOXdsIfXvM4SVP7UYLpkHyw6szPQhbV4r+epwaSjghZ37FxfsXhw+9zCjs3Nd13ZPGmmtUiaJEl6jx/vKUumfiypVu0cXrKoDarC0RMve7PRI3M4rOurzpKj/nHgCpEhIhfXHOaP2ZU6mr0fvH/P5jImnRF/dNUaaoZR6wMiouz077mrodP3LaKzR+z48f4qcR5YAlArHq1r2hBJPvtqjTif+DAgciigXgVrUExs62Ah5HiUkRazcWQ/VPm7H2sqehpzLT+W5DK39nTpydgw2BWSd0SG9J0Jm2+HZUUsfvNc0lu1jG+O/7ubLO9ZUsBmb3ea2RD1rAHGsObO73Xl4UurhxD7tEB26VW04ME4OBmvXjMyKzN2uJRLqH+6zJ47Vxp6LkMMD5X7bQTmfua+Gyx9t/jhnmMMz++rVJ+I5UYbZ1pzja/QxkgA6rIEqMfz/rD0fdmyd7AJyKuc4Z9bJjMcRxqv9vbAwqe50vx3Ora3xvxD8kjjimw/vpTWBUErmng0CqPmjAwSLclxqnPfqhMl8+VRml0MduNq7spmM9R6Ht0w1WSHedvqoNDn9hQbECHZrx3aJ8TIKL9LZHFp/eWfPm9GWDTQnF0LXDeC2gV7TU9vyI9y1GbPKZGPV2ukC5XvdLc/NE2OK4Dzk83Jc9dc9XNFrUtNssIgeK8IrvPXqZIHp78XWEUnRjHZqBa9aizH2zg6defs6/3QDzPgVT9sRr6GNffY2vt4MkwBsU7z8LHrwO2rza6Zfq8SWhyYpvI8xoxv0DfHEnBZx4fmQr93dXxwY0zm2DleRK6Ojy/rJjoBuadY9RHgh2iiqyoTo/Ya2p9fLq53EB91jngNr3JIGHq6EHDHznqHmozR5iSRUgecrT+wp32SAU+/9whX9rlYQj3z/dTx3hY7A/EtDWMCr1cPh24lgOcO+rL+CpEAzy3/rwfrmRli6UKdbHXGyMtyCTLL6rQUvB9X26Wqn7241N+/uI5jR8MBpt+NBL/ylSNNmXd3kTPEH08HpJyCw28ZvXYDzdd9/569YbUK0oLGmO6K0btl3+WH2L68ABDKrhog+DmZIdycn0jS47Gp0JnveG5vr5xeGQ//KFrFW/Esb7Hf2v3iCee+coOIO0rmfKDbdtIhpeYjQOrBzrASM5ls/FefWMeEcZ/CdRPh2073jbRcc6vJNswzNA/owIG10WU447//20cTMPQVHrqH+Sa5AtaKv+QvUma7ZVszSFVQ1hZ5mc7Pmne3l91cXg/lG/sdtVgtSR33p6NUcNt9eDfke4cY9/fHsaQ0w9vb2n3ChyGR07D12yGP+I4/DFX8Z94Fv95YCD7DRwtDgHHIM8FpsFzxw6LKOhwIChCpOf+GmyHOTAPHjIsL5VyQK0cp4PL1baiPrjm3S4K0pPI5KVO4H/HTH6BIG+uEx8GHcDEo036Qrk/qt1PnG8hOP7xiwyeGw9RZ44hmPTo3v2lhETl5Y0jl0dI9qnY39ZKkrP6G1/CONmPBUuXrciYUFPUGQIrk2TC2VjSlGx5StYxB9cTWpRpDdsCtqNX9c4DxBMm029VgLW+6odxjEQ1hka2WD5cs/3Hnia+QZg4MictHBtJHGMwXRwXXjJWy0kvEoNQGEg49PYdhyb8Z9Qf0iSI8vnNBRmwIXvXjqPiu/EsDKqWiNIwpNVsmun7DglkB+otETLq6hjdvTmh4ar04k/jrp7uXhbx6HvzS8SoVhitzeVV2yZFlOxztKnFK04G5qrFgZWTqBC/XV+zPMeGEtLTiOnLS210Hv9GL01QQU6HM4i9NWyspJfup9UYD/zaqzLWGVLK6EqgQQS8+qyY9hqQJMVbfHKZiOsCOjJbQ1Wg06t8epnEoTZmmcexFo055rKur16Fpxp30KzIkH5WN9r1cEiRJhVeWZQY9Jdkz+Zx1E1L1LihIcp6N1zbArZnC72DgnDe4QAHVpeaI8ImoUu2wzVGPLhH7BklQ4Ch16zukTuXbjbWnCsrihyGbn05Mth+6PQqVL0sooka2bisPvMAMz80q4spKiaIyVz+kugGRuGdZfUpYXq+7tfRu56VP2UZ4XQqOk3j7ZJLETYBievXE8FGI038EkVz7zTwZg67x5jqZnhwD43KZF7sWbYJ9+5CHSHFBGkmDEcb2NJBltpbAJ8iIs+U3ypqXAa1ikanFo31h2dCWfwXd/cCbv802TIItatqNP27ps0udqfN2PajxmtF3bvHFNV0L61KxTZ20RniJ1xkAEMWdycg2V3RsNITDqQcFB8OcWjUzop3bobusjbEEvzY5yG877iX4pahCyaOCVrXZUU2rBSmlziFUTpEO94COcxRmpZCnPobTONecMGqkr5ZrKIW2eUoxhstcDGrZTZl1L8s1+l3/M/+bVRX+tUrNaWE8CDgV5qiN7unWDPD7LIoJQGnodRp+joKCJPLOkD+An5InK2xvVXIop9HVMMOi3T6sGjA0SIGlJH6Pd+/MTPMDgJHw60292/QaeBWUxpRptKPFqgT1h/aZ7b52poZle/nU3PqytnXOq/dkllY47H63LpId4k79fvYX1IzAJHZyGyMXZ//I1+jzxkqH8CEv4MwXHyLnpnZgOQo9aFy3UUwqz/RV4FseFZ5zi6Nnd2Hv91ktW0Wr8s3wbItYlTByy6DetmZUCi/P0CoPadtgQ+/7frGJZhAveOEKVXMEQkq56l+0A+Z9E/HlwXviex8lE7dGNqH+gz+TusmhSbwElgUAMNyW9wD7jQjJEs19MQyOqsM8dqNuzv12rtxPZbyZW05rmM0lIC6Cz8zYXuoQw4RrZK+2cLm8TXtezrjlqB89L5xR+gQ99S7qDTBlyviEpkKjM+D/TSI+UtJIO36teTHbJHt1+z8n3r1c4mPogjjs4VNA3vgBkc2N0xn2rr7M2/tbrjpgaQxPhXveZ/+exH5d+quVqtqiLVUdEd0V7XBRBxtrvw/BNRG+vRJ7zE7x49pAuZnDIbqs2R3rtyMbaCjGkDC2zk1DHukMVJDgwqWGRUzaOxBVdJyKEc0hjanMhijhrHGMIyCQPZXwTh0IbX57EF5G/eNxxvndbJ+tmuo0tEv1SUCKCiHy9iePqsKvVEx2uzOefVA793PUXrmnTGrK14PchVGEM7MepteWhyzL2sX6MKXF60SUY/Jj+EoX7bWWZZQuyLtip4f2joUNfRRaCdxf3bXWNKMn30iVdu3c2EuufCjqrrTnncbW3fD7t6i5SbLumXhYKCoPH7ml7eD5uozo99s4/2T1ZauE7HGBx4KIsIV66F81pgX8jSvPRli3SL6EySfhVjqNVVEbjx7ratO9fZPRNFmKiNyvN6eHGpWwz86qW7DXP8pE+vPEVi8WtPXTqfjNuz03A/wmCjTfoCRy2AiQ9BrUbKntPMLFIz1aXktJ2bK8GkxqboAJu5/KeiRR5X+EZPy1u/4nP2DWQ483fiI2DRew6DAVgM26smhbl+ywm7UsO08ZeP3wGiGjWFcTEg4L/JQto6dYAPNCakGT+bW42p+cTcJHIXcuwiksmlWIw7BaHJoqYa7I6HvnvmkH7gZokkO7uJSLoNSsvSqB0oJdfCkK3RBRTys5y9f3way8kvZggARde8tmqN0lG73MgniQCfpjVbHVjSye2TMr5eQAea9dLL9TYI6KeFk3Sk5b88mfCOGRUt5h9JFz5WuM+AnXF+b9pQ+HDGlQ9sGeqppNaXAvufSCaW67m9UJfg6b6R8E/dd6yWdgYdCy5bkCIyFZ+5BxWhMBrr/NYXCBm0CqaUL3F9jScgSzBsthAd98XeoMLLkFIfdJ0Saad/UACsLHGJ63sohu2f7A/tQbUzMxRSFW150Y2b0CiTYDQrBA0+UPykiVKqC+jWrz5hBDZSd266YJFvzLrAJC7ziZx+fPs8UA41OBoVj6Ent93iIIX/qT6DR73ZIIbmVULaKiQY59hcJ4dVL4IiJKzpVcIlBkipT0PV55uW+eDcdX8E+c+vYQZEF2Y0Mi9FdnaeeKjypcvUy8LMc15y0i/sUpubfIiWk5Ww3NhcXoIJaWhovjqcPnwTXlrmrM7PYrBWjmrcLZL2XHowIEw8frCrG/eA+oMvO+fUHdzPXusj5S/l7NlEVXl94LNpTrf18Sh9w12V5kHFMJ+V8FqvV+iUkOXlcxEimeqU7+sdQQC6VGsiQpIsvZcVbeYT8RjLPGFNgrL5bVy/ctukhh6vSnTyHP/X33p8z0WoZbAHFNY9Cdq+rLLlBf2UegAFnTRKz5GjbrzU+m7Fy+kB+2HEJRVHEUd3lQ9/TDKe+KOoAAswkdNf1Y8z9XT3o22ZenDHpM45o6hsq76k/sJzVIwR4pm+fGNqnXrBwjRZAeAirHjxAm9rYAJ4JbSI10k1Kz/gFQMCm0QGACG7gt37zGXDgA9g0WgAQwQ2f/g43YN9AOeXa8AHWrsLckqHex1gCWl3boF2tc4YQEK7+m3aoN+5rvlEvZG7fx8eMfc97a773Kqm1G1+AeitS6iudjV7byAGmX8AeGDM+uMa9LBCqDN85+DQg30QZC9RYRrsex84zLBGSt0Jq2V3yj1Z0Dcclv5vya8Wv4UYR11B5kwqRyb1JFLvmTYsGQPG6RvUSg0++L18B6qzyKR4a6c0fIhCqH+0JYGbVLvETfwCWflFKqKfM8msGmLjfn4R7DUPt+0fsW31ktG00/TNdiAuBRyWMVY9Ju6f8o02dg5Mi9+hLtLI3r7jlXaTRs0QvkJQf8YCg8QM6v7pIrz+AP+/l3i/q7VgSElzFTRhgDEwjaeaMH2NwGwWjDF4BQwOfWFli8qPEZYjDth8NZ1pqi8LiqaFxjlxhy/QisZ1dkP2vdOr4Ye5nuVTBISLsO6rNb+ZqDB8c9VpPzMa5xLtImQqcBv7VByx1WZNUX1nwCHrn0J7+nTIN+Fqo5VWOQlFYcWgntCviT8iKixR/8pZLWY48WAm7KQJ2Qe2F2FTp5De13sk04CO8D2HUFTvAIPYIPjE/+w/Ts5hAyXvmoZgjMfTCX8vN6GO6WJtd8ZePMfP5XyfG3PBn75LCTeaC0ae9RcsneCHj4D2jm/uS9ybLRVsjkJII9TriHr5FajnNl2bzG7yU6q2QH8VMutmNlNtZIIIjRlTkaZ2u5KV1V2zPt67NLR8tBmF7YvJ27HIca/4zVqNZondymNntLqw9W+rJid+Qi26adlrYS1d3uNzj1uDzJQSoJ6swNnuvkvb3sQuK2X7eUsm645iBv9AMDqDsJyojZu+N08cCz9biNyZJHOZiNc5DuDx6LqpYlNtspD+GjzB873WyvKzonRsY502pwmFs3KD5D0qALI8rkgfOi9CEodqx4Xp/0Sto+gucZv15WvX5NOnmZaA2EM8aQx+0c64arJj8LRcekHOCDOdjsz6asdoLhAGu/cIZHz1mDep8fq9YRQj4Y2L99Rdf5GE/kTjpF1Br5BXDBfsRfMWBfJRg+AXMMdzv6vdt2+czf+Vshf1KZVQGzK3s6ca7Sla/+GXdmOsvB78adkHurw3slHglbWkbYORRqN7FTAaYgojlnIt5Tscy+Vt6hasJDhB1A46D6aRYflCh+mwU6yhYxl4Yyr8vwtKKg44Gpm2e5E4vvtQu71+5vNDyzAQyv5KLYaigEqvhmZcXXavKtAxTFeJlRpGgvkzlbbFIUilA+w4QY0EaRalXiE4ELWjmiFmIhbqUaPRu8RueTtNhIkZQ6ABSYIhgCAJrxCJ2bxAivqljE27toWpfR5rNXQELiIVaExz6y7TkXx6Wj4Xl53KihbAUkwN7GnuBkrFVvSZd4kCO9C8LNQ0Y8YHK9/xf3u2DluQi51LQqKyTuLDvZuVNnywt4U5A3czxJasA19V0YhMzEeMtZjjkKuOOE7Xj+YZVr5C4SqxGQR6j4BvPDdxGLrKARse40wtdkqN1ZsPwLX9w2ULu4bFh13ysRDN+kxyoHpRH+WGFFruFovPCQZWAYrz9Ss3wbAQUgKpzB4zDbUdMQiT6eBeKrjYkCNahuHTcd5Eod9DVmu2V5aAToawuIaym2o4UT0K22QjHp9Dz7HXiANEWcsFLcCszK089HEzKeSb805xynwYIe70hq7UbmfOAh6JeaWgdqW2aZIDmlFeM2Jkx6bOqjCcO6xu/Er14GL4EhWV4EuGOzD041mZa20gWNWBAyXlFBxAT3MT2/209/n10/boZXEmW+i0PLCbyxWjNhE+v07RUxSTw4x4Og4f8C8GBriA7UXr8DVCikEWbkmg9xkQoWyqlCesQPRlmQK6SFLz6qR0ji3EuAygdddjmGL/jcwrDbehoInsh8rYFZ2HtaoclCQ1HIvpNFGSgm+y2v81f5/cST5ZyMn9im8zyND7ZM+ufe+DZmPYnKUovcL23LEO3xD9kz+YPCGeNEnTsWlaX2mGEW9tYZqz1KPupqxw3DtLldgQlWds6VWpgKFV0UXXSCXwFkPjsQRY5ijMKyywghpwxATqFogu0Dx6Drn9GXBrWbAdRuqui6sk489KakiRjtnNtRG6hwTQwEnPPTAxiMS/Tyc5l43NF07AasBGppO7+zTkNpVTeaRcLctHbiQJvTejUaFw1SijUy0sQwyJbzeD0eiY5BHDsyUIRg6xmUadsAmHXwAdKl/PZ8Kalofr+HHCZGe1kwVX/kocn/nscCXR/E4Ot06koyisoDjpzIDYc2gb+GHOkObyvklM6q05JcW8ZXc5PTEI3n0uR8s1UY7CG8Uw3py1kQZ4Fy9A4nEJ0Vp+ZueqSM4am86kjtT3NnHGAOjdHi8sn16NB3IFhnUXyfgnYKri4wnmw3Vowu9eFx37VWIszs3SPbUfrKkSXhkrdjuOEvYJ7/VHuZDp2kossrsxHfVNWMeJEx1EWDXhwjiypfvlUokycWnQ2quonm4tlnZBSFf2DlT5A/At6Lc+Hy11A0rxl5uRQG2GACpj66iM9HRVxDO8yUybMySpnQv7mNtV0lFLgU4wZYOJljmGa2Zj9pVgAdE1YiE+F3LpVSlOXzgTkJ9lc79gWXwALwFkj5GkDIezampmgVbOnm5kl9zpcvQFy2ZIQYjQdlT3qN6JVUt59Ke5ZNs1uQ6ka2Y8v8JAnLn9Ts1c2b3fj/blXhnyvZTNPrTasAPkaoTBbiDb52ExX8T40QKGPgYTeUtYP9dscz9LikmgcJxcNUsky+KTarQ7XStGX3so4bJgBflRPeG4big5NNC/S8riXVGMMLKqay/6J/FyqnFwzqNlpzHp7/Qb2K2erxEp8lr3qqa321UEtYarESuzNTkmW0Qzpxi4v4S7DZjw/nOyrM17k1N4Kq6YyzK0rw+w6voJfrZtJfNTmglqYaQAiUjiMPOiGdnsEKIQ13r8ofuWgzsiLq+3zOxRPrLgsjHlJDUsJyeAP7KxzzjJP2NUt9AuMY6iaV7eou1voF5rjSP9kMl65TPIY32NxKePhCZSa4K6qLCCV1xi/0VASBVEpDDt4Gbp9i3szZs1lQKUPwviQ4M0LQ9xvoXJcotiZaGmcw4sDpdp3ukhV2Maq8JK/+3wOqejCR8OZVdsvfDtQJYCLt2r7urbDP1qKkNhV6xF7nj34XSo6bYsTiokFau6Iz8VqDLr0iSGNX6/XavCJcKIMTULYwxuA7GyJvbAjLPdOAs/kL7wr0YwzkbTGvGbjXGTldFoTQ0wisW/+UTZWGmJPRgnlsxE+a+co0F589avO3lThAnXNQ4egPRAhzHJ7LnuoUDVlKeWpskby8mlf1GwWLLyNvyAleyhktDYPb43RKLn21Jw4E+Bv8Zq4s9ACYd0kbup8HSDuuCtudaJDs6n6iTe7mGOZXhA9SZ/Eg8ETYFA9zep669xBXz9b3K+tOd8DzajeiWkIK15u7tATrwLAgZqBy00HPR4fN70g4oJkKgHq0gbz4Zv8tF/e8YF5AFmndC8RCmL3XOlQJ0C5lgY/NIYurfLqvY/+5fhOlCUOiVHOiBX+RLv46tvBYGXSdtJg4nUJd4N7Vt/drcg/Hzo0yLWAh2HiLlJjZHILVsw2qSsMTTKlV4cbmoXqDq3hIw+eCwNsIe8fI/P9teARC4ETp/0h5imGvjMGbLSH7P+F/9Yz572XdzIwjlJMQ/FMbJa8S5IvoItvrH5w9ImQRatzeKDB0GqYOrQW1EMTeKC8R2ScSrfdK9Aw7uJ70KrFnglSDE7LDK7rVrOVOwv75AzRRN2mWc6SkYVSKhZ7EK19+4NgooAxxKhpfSIyFyMEavsS/lBfUvkI1aAczM0odLSYnI2N6z155t4gmcMCsEElMHOnL95C3kCqdGuLhsAyaRCsDBMCdpW/mJV+CGodljAr3sEP1/1+fFKVh7v4pRt74Lxn6zVmcWC2c1Qaenm8zbjEtBkWY5GjTJm/1mxmeDVIzIcEi5MF5Phn/QAfJC4ZJFbXZyZUJG4bW//np7fndAcToIeO4RgT27RDpO53PgqAnyTJg4xXnAXmUDHNtaxy5zjbPyexnVk9fPH/P3Z9ASyxliE92+OBPH5l82DNDLM9y3acLmTOHcUzCWQt+NXE3eBarrh1NAyL5ElhfPExEz7fBJc+4amJpMQxUP5whSVKZEYcwNwRL1/eL3DLiXJv3kweO+sFzqNvIPr7fRlRvyaKYmD/Xuf+ypTKBrv5u5G1OP+bo743vMf3OPgkMHGAB2GMwdOAFpR+ov1SFBuqijGivIRxXA0ISHhOTVZlYORCcPBqVCBFc0XclxpYNv4ZSVsoDl9U0d+BDNm6Jzy6yfudd1CDnNj1OIRk0R8UWbCdYbKJt8BdKS2mSwvp8bCBcpDpXtPogovhqmd9eawGIc7VemWliSTdu+OoNDzIR0gpOhxs4qo8wZPgzXhIs5idnzFPrBdDGAlOf20cf8ZKhO5Bdgu+EVqKtNNgmciEaImF+Th/L1WNDyjvdv9AO4SO/TVaVw8oAoxcN1TSdpsGhx1HlZUvaazptddphjEyB8Yc3Lg1qUDwvUu15G6LwrSwgMXzYm78NVHil6+rT9wpahi5wXuqxhiCesdOwHbMyy8uWbWm8HZxZs1RhGK355Mq870rkb1swSyduKhBLQSTWTIyCP3RlzrvR3AuSht2fr2Ex1o1XV3HLzG/jhmc1rfFYrgZhOa4il5FBmFquwwEM+Dbsc1mWYx678LBFwd41imKTIEW4/wAEx0HFUE7uZdGebMx7iDa/TpPOnq06QGwp/GU+JqFHTFPRlBGTDNsmaPJijIMNIHzLPisvO3w6D3gLe94CHtnBkFl2dP9dHaPddlpfHQbyMOD4zI9PBpqj8yR6zMBVdwzgIQMed/XJlV2TuGE64tcJxtFOAzT0SMc9sSCWskdiJPcGWbjTBSaCT11MI4N+ek4oZqgZfxrQeAU4EgDH59qKWHerwYGrb6x4sD1uKrOVz3BHScIhpci9p5jKjA5OAw6+eaC8IOs3AxbzBT3ULQPPz+Ck3H+T9mNn26P8qgDsLGXXHh0zCrN+4oM0L7H5rU7D4vlarAl4Keos3Xtuv1acSrft0/N/aMukIhX6K6bTTFCCx6SkpNyNjLh4CjhIGef8NxM+IeYpKGmQgkUiX0mSuN34eX/B9NsbYLu+UtneAnk/rbC3V8b8mQMatffPDA+sJ+G1lETiD0kI7NDz9pYVBjB8V3MUyxg+U4p10wVHw+LJEs2dpjyaRw75cV5P8Ls6FWPnOkrYRZ1tuwKkfQwi1l8WcbhgbhxnB1t3AbfuMPGn09HIgVvzLxjI5zb9EH8vDjlF4uKeoP4VnveT7au2uo0TLsYwnhf1LWYqKwfHU+nkaNizrUL7vXhoqPSVmTtu9dZR8T1vTM/so4nYp7rStJLK8twkCg3ykJYCzfPZCIu7NsV2dyLklY2D8/m+C6YJHNb3OrDzmaZ9B8v4Pg/72fFZ+aH9n5fBd5XcDCIBK1MIUZLQ3aCM7oLEVXMVRaCZJHL5HzMRo6JcObMT1QFbBnXa/ZD1qP/SYsu58l2vv36sbKs9npye5PA2I1+uaGAnpnpCcylRz7jHsuQOmfrrxMeB9kDLnJk36Szy9y6bciNsS9WaYvcvRgYhsbWyBkAg+C3YoUZQYKMIZvcOZsRj54iC6fMmapmw1yYCSrwjILhyLNLzn/MabVnqnr3KVsZ3a55VhxXJ6xdYCZOw1cuKfxWVeIde5GPFkN6zJCXGhacTFFVyRbmXU1sI3No9zhisJEaR2o0Ee5HmTx7vn7ZQXJgWG/gYcc1Tf+5zHqqkJQyLZqDEQhIWxnH8mxXWVy8aHBjWT91cmUQ+qxj2o8cpZHXp3s59OWBI4s5ooGJFF3C/VjLg/C2zeAoIgM//fBujMF55BMFW0V4P87gWCKNRNtFmKkLc05e+4OvNG/nK2V2TsPoKy3rLK1EFQU/t6T59vBmmVbIjj90Md6JUFL9e3fPVU3APeZsmkN+tqv9xFnnz+VoZXNfmBiz0QJT/h+dI0kjxlB37jHkY+EvVr4jdzB2QrMlGAotuLfXUHefrETv4ZtxrnNtb/uWRFb5CKaX3cPXlNLa+1hyunGg79uDJMO2R8q8lxAagmdh+Qo5So2dmrVkoWAPi92PmBr8Q01jPYgnav7aZzj5JE3P+qVAPaoXUVKlT8R6FX3dEKpmOXHvjkk1OPXj+LIfXjW61/OotNbH6ohr2SCyKXrROEXiEpa5pb+/3x1hcSXzsDINvFvKgEl+xwAg+WPH7+QqV3y4lMvgfy1wy7NEBIdLkXyRFdmH3Lo1Lz7dX7yvYhu7g6ceXTMh8As2KYKMGTOTqpEtCgx6Qi7sdHZrInE6QYDHttLNge58pkJUP9lD2DdjK04rrv7dvYT9RL1dwzz+FbikcnydfP/1DoV5oPx3Z8Mg2gloWM1/OgW3RQLXsj1nqokszz7NnQ7RYlOTqs6T6o5vFGVZL8+eEvdWS+sjbFmek3yhjkpV2ebzHsmnrBFRduIlt+W7emj7l00P12Oz3rKqzL1crqIVXghlAVFUFdkVqnhFKjyHuL9wpHblU+d9UVm0LpoXLWrSPq3ZndGBAe1QnCshv86qvGyVUpmUEz5e2sRmIwF7FMDkOjKzMfX5Azg2kHTi6s0N6o4m50l3kl6Mvzd9Qo0WBvdAofWjluUcXcjWSVeSQsJUFgXpjimy4CMeZxLLoqdijj/3q9fK6Y8WBaH+ZiDLO40ZVWp/OicMYgTTdEBp1QUKrb9ltuRbDGoE25c0CLsNDxKpsRMeFY6IyxydzbASHtABzVbUWAchwqkzkIKvPEzjGh44W1HRDj48lzi9Vzd75k7OADbndJQbbSES+QGh6yJSDVxorn3RV+i498rbUWTr5RTem6keK3pJXe7pbOfpTHfI65PZFy/ayK0p8YsNjdiSt79m91tk9a2BhgmILTOjLj/O/6rbv/154qZXeOiEH2BY46cTfoBBCZcaaMl0Zd8BxOZ1oDFcIl1QLcIXruLcCE4bTk0fN9D5wG1K8Q9hCSwArWGSjws8e9Zy6wZKeHgwYBWImDgQ/6q0k3lv6nfa8qAMJj/Y3qLp83Ivk6phO2Odtu2A4eMkDZwwE7JaoroSUdEvouAEnb1U6Kew6teHQYYazC/3J42Q86RvZEx+pg198YCY+NUpEXdn7KDwOS4hJ6TB/XYG23j1H9SA43W8Lmofh8OyylS7JzYy+WKEGM0r3iQ2Rwnz9S3dKLD5cDtf1cp9kNuZd/N54YJ24J+M1iM2XlhzW43YOYDpOJfdYDDWmuSqHWvdsR6tn5JpmTdVt97kbZPMfhKXu9yHfT3+kIQFNad76sxXnGHhSW6+/Cso37G996Ol6DlJ9Sa3sjw8yEpLOSxhM5VzgFnXV8wjuXrDnldee1p9mqnhs5apEQrTTd7B6/0RoTwjegFl6cz5HNLVs5AOwdlsqKK0Q3gj/iv4YzFYuB49BeohB5S6D69JkfM56qGZdAR8znoYphyQk/Ipxe1briuTVO3zOWVBv7mKKy25Km0lXZHGI7/G3J4SlfxfC9Gs3OuKfszV+eOirFsdkR6hThQgLEVZt5lk8nl/x34hzRiP+8/U1LbyRD8lJ0AF0RyQP5yyPKBoXX8PJz2k5pjyQoSFzIRNchvdJmZDgSzPlThNyYaAD6+qrM3i+gWlBL7orqAPGMuN54475XplLyT9YZ7iufC6cWPqrwd6VL7qEKfDJhcWxXUZ+KSxvq0u2hjCqN+a2G7dwWxrhH080zb21Z4NHJZ/nA485/1vnEySfpanGLjtBaiyV9UsVH3zyPU0AYjqiwUYlfAkECR5+k2TqvLDlfYYXIZ75dLkUkSOKO3mQtz6kzRyIROVX9Gl1PB8bHzvmAtlQVw8U/0TRSNzgX+aMhfrNDmMU7gspvvJA+7B3cimo/F4YsGkZPu0rpXfR+OXOU+HkYDgT3O2SWo9rMSQFUO3aFsvs+yah4TUOyK1rXnWjVo7/gIS7HJcpRq9C2hiVdDaWAc/trBbzoVoGwVCkWM3JKNAYrGe1fZnpoFJoLeFTnvsjZvTG/vFzI7XSo1PVlXTHzME4DmlZMvllQAuUIi7KYFY3zJUzZ2gQ7kxI3nKJtOyhFhNrpYlOITWfChW6kw8IkLnO02SG9QJ/+fKmRZih0fhSTmcJzDFjI3dMnmgTAqrSOvp+YHk/lsT5lldiStjE8+8CpRJNAd99yeK3DRrvQuJHTpYSrHtq6EtWWf105DZIOobPUmYx4FVm0IJTZyq48eBRY9p2Y5ZaZgI4H/3hn/JKpG1wf+OaRhvx/GaGwX8CLm/1PkPPQ+LrITW9DIadNUJs3BsXiowAhoWxBWyumsvFhzmuOLLc2CZqrt+scbSCLMKhYSo0cHBMFnw9u1WY2JTaIaqEcyPwkTD0Twz3GoMuWI04jZicaOE0RLjjgpLYoSxWR7Hh2T7QChOTp2ygEJsTgUxdD5WdLUBG6a55Q5WOEUKu+Ism3yFYzZAXLWLPbeojexntnH075ukvor1pj+QMsNrutJNaXfA4EpAwdopp6dgqVy4GTp4h3OPEMUwZBZXHoIMqAvzciX5AyPsV/ZaMeZgj/AwKlfgrMXq0KJqzB5Ncr3u3up/u1Oa5WeQ3/9kEMwJIRVzikFIdGC1/nvgQfFE2wOT/bGziHHhph8rULmunLiqgkOyF2J5sFalxaJleV4u5FRkTULZsCjTdCJo0HG4YKBw4OfjIkHqQlfot37RGjVFab+Zs7dMOgQItv5C+UKBLN8/yEwZzS8Uisq1wHSQOcPUFaUBGgnxhTlmNZOUNeUUPcKn8SmmGUethRgqMzsfzkxDblf2RvZ4bACH5znsoMVMhOgI7sTJYCV4P8hgb0luYH0Ce/nfgEmaU6d9fKxF47PotGMEzaCs8XevnnrUgA45Up16MI9AbbjjofD5sixqt0aakSwFBSvyjvKFuPJVznARq0C2A7y/7BzcmuGY3r0rW3XHHItkNg+qwslmrzIG71+u99RgrukDif/Gw87qTrQAmGKZ9FAi6GbIV9xyHWCA0sbKzICrtltQfKohvmwV9myFN8Uz4GOj23n4O90Q4R2gw5EW+sv+Rt4oGvzbefEsJjzH7tzvL/YxNlKm3FfPGZBXY5AfDPBIrcU5BhmTIAEUJiy9qmroR/qOfLfKQSVq+W0HLS5Oq4GkTH9JfxlvUA8S4lVmJopRtzmm6Jq1Vx187QYQosHOMP0ou5a+4l77qEALZ+JRAE/8/JRiQF1neBXTG5dLKOQilChU2BblZr8Bc/3hq/6NE4iTkKk4wDnZdbJnrUK0n+tS9oSt6cdhTU17oxYhyc8iO028rOokWvuSMgXY7xyC2/Kdwef6iVtcMJHbdON637QKO0jy2IPeb2jbJ7d71LY7g1R5Wrnu38KRRf+5i0THAzuOACJjndfBzisv8bov7x7b6tW+o3TYKT6lfPkd20XM8w7cPxGLenI+jl+30VCWTKNQ/+jbDMhsiclWu3P52MfhfyMseXUoNbRAwmKnX5aX2rmjjW0cwUDvZv0UWR+hNqAT/G6PAnzxjDi6mjJvDyTqpXiBnyboXD/FMcNcMmBGnk2jRhfQfmKKhWzb4WBcLn2ji620X2rPo0wjudLPbe42ekywbCFXWsoMwh7K8zZJUwKiXrAK71WnaaZ/wGwNaINuVf4bQ85zPgRoS8yGOF+2mQZMIAdQBR/o8+SUGOti38BUPDzbcN87CKjUHZcLgLx+AOvsHtbsSKpAK/R7Y246tzaXbW5ga3MHFIzPdgQ+ZCvPmHbft1lhggsO4K5H7bzGfwL4aSgUZMXQIA3My1Z/skMNAza4AfT+HO0rKli9rzsI7rInkWDrhiGAalRB+P9hU9cIAoXh/h+3Ue00ZHMmw9I0q6w2LMvXVgo74YnAqDy8GtoKXi8pF2EWniDriJKR5puhleJvqWXOPm8Yd9Wju/Z+FQzJqS3e/VGQlGu2wLKBGO1ElwHC5B9Dx86oi3NBn6ThCie6pZUJ0sIVdhcZ1JCY4GFvrlIDZ/cg1j6zOTr7BLH8PHrA1gHkznjsfmUaKxvhQIqtM6JFF80jt9HR01WdMK5ValFpxmLy8zz3zfpZ3+Gf8+gNXNfsX5lzBOj/LTUL+roynYe7yRK3BxMJjyZdBxI2jPuOcF05ZixSl4qU+o6YdnTXS9AxlCNCmSNhI9bJNkSwzJhaqTc8/wVfdkkwGRk2YZELMXVsqVueUt0ERzJkDOoGCIbiNa5bWkdKOCqnPp9gFsaNMQI8HpWBnpNH4h7fKePlujPGMxiS2kqOTqLIgLKNgogZN4JvsbkBjcPIqWt2GHTKKCEwrvMNRYNSeVbXAItnrNIjuTGfanggPa9qN52sP7gt1u5JNpXMl/tFRWfjTbChXanjd3c62GhrbkSi+XoEt3HWAQtuHrJk5E5AVj5QRKkvXhwqk+ReCR3ld8b8qj82hI7O9gu+htSmlGupKNi4z5ydyrgRGGnLyOXWMgpn0ilMvFU266Nu0l1nk9LUwfVmXovaJo+GqHg+lsRF0orXSzjS9MiVmjvOIlr0mcKuhZFzwVKmEUMakir9Ek9GG5FJIq978VUgrZdkeMcg0xHOPMoxlh+KKTGukpuqTh/01nuST7xFISFm1NndVqYcQ2mLXGIc07ANFy7WRk9aL9RdU4x/qFXlKtU3g280BsXmV3PiIfuXCJjfCcFV78L1y0sOqcqjG/cxveF5RPOKXhlCGx0zd3Kv53uKR1fMT/+pIddbddjLW/4bbRn1CkB0Q91rdLrDmqLpHxt94uzlKll9H3e7AnHpSkdL4RacmwIwc4W63yzuC8lbW4DIUD0z60PqRHdj+iRRNEnirA9fgF+fRN+oTYFaHSEt23KeOa9eYTi5nLst7Ocmt0QG56g+6U2J6J4XAuNWqvtM9XrmXdWstnn0MzTDp6/4sRGdr8xNQ9idCzYavDII3iV5lQz3oR2m0SdjFVh0IEnQtfZ9iL5WfzfWWLsjT/6XgXMCfBqlAZ/+Ojf9radY3UhWIfJoBqZ/483g0lA2/+XvposAiCGkCiHaz/jHMe2rMTuqb6TC6dRJevKY7W+N+jMe3U93+e7txbBNgIvhjb8rqb1tdoORCZi5Cdo3BMvxXPcUdIVz618B3lQF5w8CpuMrEJ9YNc6x4JIyCXqwg3qDjI4T/rDZs2mIbYFQVdE89pGQLdPT3yR8u9Ye7giQsWDS47vyLGrytSt8Yw21QaR4db7CLLv0kiQiDSXVNeL6x97/Y6M6tvWovnhPmZ25mtBVJsGlBsV5dUq6X84geVVrQnYQflWY4OsIADdpcrBcpl9Ayt589byNp+M1DyQ9CqOOI+9jDrw/xewn82NblOI2dZcMup56qU2Fpnfi/FnrMZqnP37WercBHAEVH8GbiVuenZpZvK7X5FTj9T0u1883KvS3sIsLmcZY9U/clr1EgK1QhxJg6mYYYLv9Zfg5LnCBiQHNfAGdfLsj9/kPZmOcX30QwY0nTvTWSD9smrsSTbrAwO+j9uf5KdnKEm7Zv/Iz+q/9J/tXHIgNCha1BbyI1lAAnrwqc2U/9/Jj8m/6fVV5TSy3SSnBk7cVQTCyN4USaK/0xYDW91bNwYpaFdfdzR/0YVZL28xzMEPsNiA120wfrdXTQHrv5Tjdh4PsH+onyGXQid+mmVMgcoBd9NCtoN9lyNtqCGzVDMiMWNBhzaQRk2Ls4Iz/wRvQiYhOvY5vUPWBUcm1m1AXwcHn2ybcI/BB1dBTSbZeUFWU+K4rz7LQwiFICRVZtA9edzlduuot3mjQtohAODGFverEx+Jgwsd3/XbyLdzf9swW3qdu+KcJ5HTMkT5AQmvInLFK2ISlOdOd+21+LSYYowMtLMIo2iuMSGBlskLrCaPrKgxnqZcVPGYJLx9ip4/y10K+2kn/pwcVs+lhuiyTXnPFfVSW3O7HYhVpPVi8lcFwJVfIUipIo+OugrDJJvrGYZb5fyK+W7uK2FrWTC9+eG2iMXMS72TO/jY+iVaHuxoW4SHGa+MHy2VyqXoa02aaMd6hQwB0hbfApucS4SffjdnmgHmQH+NgTCOYhMe6eosIZ0GGcFLycYGd6WpxX3I6rhu3X1h0lPWF8R638hSxXO+ucPTtwbnf0zIATjQ1Xt7Jggp7Xkb/D5TiipjBomI9ZS6Q0SW/jkC4QKyU2gnAMX3jr3o+7q9vJJR6XtKMEmS5wjgmtw23XJzT47C6sdcMV6g0aI9hMvtMRQXuNZP+dtBagIDnin4f7W7pUn643TnlZMobB/j30idEBaZ+lPmV/ZXopvZ09HimEVljxccFTdbVa6p1nTgsSq0QDXVtfP2rbYklHtIWkfVUy+Y4Cx2ADd3QNc36myHkVQDMOgif9wWhvQW9F5h/wfyXHnsTzKT4iDAxpor4Kw4ar2BU48pGaKkAHTsIZiZqGI/PX/8atvtN1VmFlQOi2Y2E6s+vOwgBy7wQR3vEn324P1Ymp6NOHggiuF2uvY10NXJ4W+bk9VW9cQfuPaybBe/KvHvBnhBVqwSmJIJQsOVN2l1BWZDUcFaBCTf2iU4XTnO9jSTL4mdfG34TJP2qjWutFTkiDlXeaanqgzwZX7rvRzNANvAMj/tGlFoX4ixYORgnctclkaIIlbKpgIoMskVvUNJal7U/sYeSxusT9tfYDNiMio4x7zJjl2b76ja2zU5X5G0yUiSFUTC0nzRfvOUp4WafiEwWDD0m531GHpXEYk1Ti21TxdAwp27LnMxQO6+PVzAnMThMmyh1IGLmqKH5gSW2+0/XpGreaRVzCGbuqU78C9jkle1+8zWf+/3eYlzWfdSNdpp3VG0JWQFlEYOFZafRhZ8fAjPjgFeqiaT9fo7v6nq4HcfKtl9H7GWmzaiGaHY2fRWK8/B7kpidkXX5tBBAxA34oJuBrDNNrUOzNL5m7SEf/IqYh/Ez3cWHeAziYGV/tTBMC3qGKjDVsD3WKgTKlI5kuBw7mN3P3NEZ2FPRDbOXktvKwe+YxJ3Nlk9zqlMZ/e7qG6Kv3rq/giNMgk5JhqMpbtZg/WnPQGVOQyXBnkRdDxmT5UH6aXlNXKVjZ4azpuKZqQShEUZJw2KOjjXC5Abs/jV4xx2WV4JJjxuDp58+GyUZgRWXbjuKfydX9Kk7rzlXXDWdGOQVHNWJZ5lK+F2OsX7c6Wi9PTrllRjFin1CP6eHJ3Zxq5ojC5NlIell7jchn6kYmknVWBhB/wWbIJjDjRzOVxCuaEOHGAEectmfgsUPs120HQXUjjkfqe5rTOCGQ4kWFuS3vAKO2QCOUyj7FNeeAeaggidYJrwsgEoznn18lsxOJzNQ1TEZGGW2jCVFdZl1gJF/WTJa3+j5ImJD5ClgZIsGYQjRSTbdMSSPSqXMz7WwyVEtd2S8e2+tnEt/+bXo8CM+Xgz9qTBOn727aoY127H/vDqHBSSpBLrO8IkSvd6hsK6xL4e2T0me9By5ZcVgDCJqJ1/xF7n3WMC8j78xDPz2WdjZM8kDDJG04wYNcTksJBPRNHA6UqMe1biVU3E75xsBUCmspcqV+w1hYhOgaNML3C3Ozmgaol+I6Rvv/POwt410GGvxsMXMD9yMuidCaCqNza9nvPDCuHPauY+ilYBA+fW2F32UbRi+rvOp7t8ywHpKy1GVKsZnRpIVW8A/Logfy6YyoroksCg6WKsO3HFnDFGObHn3y+1R7C3bpvKZLWubLTGUR9pLlLE2RLDuvlXOZafHxssTRq/7Ka8ZGqu9XpFv/aY6kxJ328hUamz1U37YyvyJRrBhRQ6mCiIKJQJ/9ykQuuP6IlDsM4NVpQIwShoVJUzS4ZMEgNYzDKZ0W6XOxJ3eZybkWCITRHM1hTdWxdmdHa+KY2WVJi/G1r23SrrG/PVFL4v08Xuc9/td9grIqpPQiouxfJ+SARZsL8tts4s6EpWkT+ySl41xnrVhPd5UdJ1g+MR7dFTBK37i7GLiMhSkiRegFOF6Rnb1egHh/OZoJ36BEo8JOn1Us4o13V+6760b6pz33/d7ks99mhyP6TqdnsW2/MN4svGf4DioJ7J1EDEJY6LrGfVD72PdB/37j75+WZ+/Lx6vkGiGjvsozRQfAMI19fYdsQDOQGU/i4vsz0FUUYO2PAV65RVbdga/T8A/FNtgtGQMY/ebws676hh2I9W8j/YKNiHnfudpirtAD0733Sd1fU9jMfafASf6GWzci9GTHDmu5lOkQd7FSyJXcfyCkb4fFPnZXZDrxHNR5HB16Fdg9+sDg3mGuBDn0u1ne7Fvi461sgio8roEmmmxVg3TM/WNvwiTUdxjGZefWdaz3wqqu3Xk99hrlvIOl/K8mbpfvNsmmynt6CaWpaZsFyjqIoNoqd/usY5395F8XXZ64jY52EP5BYnfWY+CMiPHkZd4KGzU6PTPtpIzfbfLNWYDITf8yvIR5NtH8djgahlFwVd0ozMg/+aiR+xzlTmDjYl3e/wewZb5YjWUY744Szp0ZXt/vXJZc9ZT0QOw2Onls6pnIjRo5wrLKayjAbJWG7/tC4KVyx2ESepZuxdrj+nuZ8NVy1ucBkNBFaYqTPWkFD+ECTYWNsFbSCQXWI8on8GqRGiQXuf2lw+kWdsx4lLdt2Fi7rNz8LKqO/0QhbOSqbHbH6d6/o6DI/v7n/ZHj3YPpE2GcVZMqsCj1CY+7mjVNEY56/nD+IlNGrwBHdnAARUIFK7qGRknpK+snabu9ecuVNcXrnVUXXH65rXHroS0dq2rA/qMF0S3K2/Q6c7b5z55b0WrOPkWZw5vApUYYVGeznOJN/A0IH13wEX9GI/7WOCnTr4RXkZW7DD37F3WudAOpWos2c2FIgtdAsgonhJLJoWjFJVOPfs1sa75umHeZcFqDfBcotrvBhZdpozXseU90BXVVyyMVlpXCFyKbrVcAZWza75VwDdnuwphGb7Oi771jQ+zYzTmD5/lotw783823lj8/bRP7Mek0lCqhNRJy7O8Xe4zpKURWtPPBfx6w/sIwrgYBfgWoo5OocwXnlOCjlKx/d5ADaxHhh+6EkGdjJ/xUhSx+NWZvo0pDy7Iw555uVekdLzRhOPk3qY9gav6swo0EvTKPikCMTSTnTQvanElFfNsh/6KGWb11k0SHao7K3dQy+ulm3Emnon1/ux0XRvZWq/jeWuGT8cxD8s62eCF8aGkwniglId4LpMosfKGNmsWMD0eVgsnuvJ7bojvevzKTlVjlgAc/jX1eNnBn22MQYtYNujQmNBsOVR738vwPmqvYpHm86LW9scxa+Q2X2qqKDjmuNrtmLcxhaWYPWQOr1Ize/nhLE7ss81ufnFQdYigqBu28vqI//IGVbQNt5jUYHH4g/h3OKT2x+zkic7aYqeRtdlz1Y+OmHIwDBwHy7ngAxBQCjucmMNVUnBTcRbzNRMAPxfYvwPvbRaUWjsftljG50nEK8bWSPRSrPnMmlWaeKEtvNHFpKyYhjMSXBzLFhEgbbZgMWuXjwZ4/ZLYQ/+o80ht8jn606PiWzypl9ZlhEKZk+RZmGiNG4WPNI9DqdXdb7GpjJZDHupHnMrygM9Np1wOZ0Rq/QLdUsquJDstGJFSPTYOI9vTL3K7crOe/dOgqslnHRXvRhYBKcGRGUsik5NJPZ1GvG7iA0teEzmGf/1VIYuZJSBPDOroAtstwdg8g6y8sraDu6Z2zEJ6zHRLmlFGpNv+b04z54T94LmxmluU34bKBlawRCQ1cQNGWRVlLqrsoMHKzIBcqqLo8Cmbp9Rsaac0kdtb0f2ulOR94YpfmPKiDKF8kcLwaVK6Hf5JLpG9TInDcBVrFuPUrcLaMO1fMGAk0sq88ofiRZz5aXucZCIU9+nIK8jHvcSBAqL2PyFGlMZUJxQs2SZRfWA6p0h/7uSuYEXKYttfPSyNwJ3dAj03q9cRPEM3w/869pV+UWGk2hcT26JQQN81Aa1qNbKMox0ZUg4y2i3KAEDeT/2nWw3LMPST40Nbe8lIasZayGzdmIXQ+KmrKub62PkF0qvDvZkaq1UUHAzNaX2H+ULVsvj8FTM2oFHGnlgHvcxpj53Y/T87piuO/jRkhWo2CxSUsu3k6F/ZlG/xulitLP5xofSxO1/7h9AIhKD2CBLgN3FANiSpPYIN5m5ixG+jGrg5WCzhbLTyUS+4A3/Y59GxFagxD2LJJVrRC21SUK+Hzv8uCo6YsSiN5hh6CuA4EFuABy8hCkLB/WLUjberP0tZ5zqejtcrzO3rDMQFTGVcaieZ1Ic5C/uC7jCp0mOmU+FeSMmtBjObzs88prWN+KRoK1wOdSlMB8FknZh+iu+iHRCI8N8kRvtYjwNVtkPifag2fIJmmyT4IjZFVh71+JUFP7M5BzYzuKb3nvnvePkfk79+/e1+j/OPKiYV2FXH3b7nz0ihkzhvskHuQ0FYqGuE9XDFR6VEFYx1wYXhLtuEmluBAztJ4Ikzo12mi9i6Iv6X3EID2xD5eoWdZebYolfG+uXpnkijyJg9XVvrRsJnO9wTVKPEDpQkwLCfjeI+cYcbNNHcNKI7/U92KztpzjgrzbZa7PnHlQPiBWeu8rCLp+Q3xvOOJx7+9ElOPb8mgsDUzaQFrYs6AD/2PcryTVCcwmriaGnRbokHbdvH8Jt9+/HNSemPfeM/9i3vm02oP2xVoxJuoMdHQCF1Qx8OAjQ0oGEttkioj9IvMtx0WmDvmhAPo/24FjEw7i460jI0GoNhxhiFSLyO2tbTtSrrfCChWw6FLn+xXnKem8h7VQamjFVMWX0fEsW1hhG0yD675o4xaTxkNjBXMwZoBZB18dJy2fzdnhNZ6mkLk67gvgMirZqdLnWlQ+d0zl8haQ5qZqpjpFFHEu4MojVORjdCZp4xaji2j9/9x/n//duf7v704/LefLfIwfR2rqI3PtdEo4uWKGZo2aCgZUponz0B6V5cxN0BcIEcYybtzYa8zOlHZy61f5izkS5J/YIIMO+kRWTzptdLUZJ2vGweDL36jcbGRtBrlJRk6285QPJl7QrHZs+8DqqzLbb9wG6QDZTxhHQIrwtRvFvzCPMqCR4aR4HCjYyZ62+t16vD1yCFvjToGJiOIHMZQld/P04uRr8+qdgzTWYbu+GpgKoZWZOohwvnG3D74TduyjIZN/ONbWQcmKuZTp2FdTwZ6f1b7dUJCZZzNpv9Z8YyPBDv00ziDPLoGUDB6busGpL5NEJMTG1Eiw3MXMBgZbxpYTZv2sPyeKopBMk6tdMBXKhe8rlkJ80SrzNndXJRZ6x1FzILzrmfKhAGj36hM/KB7/jwpww3gGnmysG3lasnbHZG3sjZ8M2FnCHrsF94mYSkOEqmPJurYDGzcmW3YiqFRe4jwvug5qItOBcbAsUWsrBIZ7/hqi1GyWf6xwkXflqcdxrjF217Clp+bEUa64lPTLWJaCy68h6H5rB7z9NAkSIt4QRHkTcSw/1YX1VTjcG5J0GzgFTO1SJy26uiXVbDIgWpY8ZLJnVYik29wtByo8x091/QgpaNwVyy7mW2EEztu0f+RepU7Tv2ktJvPKFD82rAkhj4TcJqjlcx7gQp5IV7oEtVsCk8dfVdR+bnKlV9G1IjPggV28XJzvK9xVSErqDm5mWXv02kS7MzbwGgu5gzqHDWlZjihapQowIBO07H+s+VN3nizSg8tmPJ4qVMTs7YceyRIPQWIXo+0d7WEA57JWCMXfYLLDcaZMMWD6xG2SYWsmlOKo2V2Q4jKNaYEza9jGAkq7nKqYs6XeA2BndTjawwJxDhplYOcmyekWpTZrdTJquVngoFaYu+pCE65mstWaDhfVqebZdbM9cNa1WV6DJOHrWNm8JW5+hFxMlMzXRO8xLzx3n4dl34yIzeFiWgq83asWqW3I9ocZQe9xxUxgwZOGOuzO2xT2XXkT06/FpU7YXiibs9nOmLumWM8DEsgozGeaavq2OSFkSA2HEcRZBztGG01VMKVG6mX5AQjWvZdz9FF+RuQSfhUOkQcjTbIFcQbEbTPmZAxg/zzZ1JSvbY7UtCb1/By27Gx77uu+wGfSz510I17GOTc1Sqd9kxkEbBW5mklJ56MVJCMOR1cjmY7RP0WLlOPS8+Q3EhWrSfcul/Hfs6gieVI+Z9ksIX+C6/bY2tzNjpAQ4lflV0FqcCP57rnEXDqO6ziS2ADO9N+7KkFkzCYbs6JO8ij18yE6QPWSaomUKYMPAsrJ7aNGJWanklhrcVNOgMFE/0BQFRRJyngvDMQE2UIo7Tg32IbbsxYt8e9KgLLRif2nKOmR12RotYI0fBFCc0qemEIhbGStSjizV2qXX9GYH+IssCQnXrEn7ET0T1I6DqJjik8Gn8FGps55mx8HzA99LaGOQtvtkVQUHQ52GS/6tN4pyt6X97HuA2FkDLVGh+QW+unO6f4cO6dNdFac0WY1gADskhVYSeSgv418cDHd3gjwE2qn+ayM5PIy2FCf/BH4gIDclo0Z6JLsL5QPEDjZmN9HLwsBveOlJ/pjxWOpjmxv34npj4Qp9+wQsH8F6QfsN0HhpmIVo2ZErKrHRf6P1vOszPEcKZGPbZdYmFGogZBTCui6FHa8w7opiyfgAMzk847s8hrRZ3UG/mMe9G34oztp1kEF+NPs/EPTrzMGx+tmfOzrGwBLW9smRORFywJLQ6FyL8tLHJtrZDfdA2Y3gpgFjFJDrSuRQRs8XC/fgDPAM6pKi/1xTPeHJoldg4xx4umCIgOZbX/+UJQXZGmR3X3DDRGUDHUSvlapauTdumNAKIspAMY5nTUi7lJZkYPXSZ8Eza/xGMcnKyA/nUtMW6dhE/ZVbw56eh9pr0G73g6Sdw2xAV4nBB8kdUYdNEfOWVfEJyTp/964/YkdLfERHRoqeUGzFAGhlhCf1aKwlrSrrwLQpnsOhHWKZHDvWuV3sCJ+MMCGk60Aw7fe+Aq1ty3gEEg28KfwBeZhkfhMB7FYbanvMEr+y5gazvg1fHep9U6vRtbjpPSe7Uh+bGiAKYqfkUw4L4BXk0P2PmLDd5SoyQf0YVn/He3c56/AWPWEK5z+KwvtV+wJ8sjKigWTWawEUrVePNPtoJbhiAyLQ69vEjEtv1Kilo2Z8oqj7tMWrDG+NFo0qBxlCma3CKEPEVTO37OUVjBGho7SQ4TErO14RU62JaELS5OFLAsIGymomIVZ6Vy9Duu28Lct8H5U0Ttk/bMIBK5rtGRh5TL3MzULE6w3sN68xUlaLuckEl54Y/Ldr770oG8VQecE7AxK/cCIQUDJ6/b5C9DZUqkGv63IWHPTccwbfXluOPM78gmxU4Hv6fkBh88aAD40QVp1ORm2cJCu4Pioj08XpobKjioXmZn7FgPfRHo/bY+6/csXfHP9lw6ZSwv7942KpcD/tHjhCXe7Cfgi03G+Gcgf7HKOB8InAusO/6e/EKhx3in4wLVJPaEpVVoRP9pX+mVy53XFFwX5oF91I7Smr8D0M4/6q5cnBAMPU3W+iO8F7nimuajrQTxdqwFiXs0ue6BkkLxwF2mWPL1XaDGdDhIgCslwpRNvFeyt+vRvahIiSY+FIHxA/20OTdDG57pryXG9eKRZy1W7Hu/u8TtrRtKIZkqSiRWWp3HQX8ESrkrqWOgXqyhfRFr1yK6U9Z9NIStFY2HkdDs4RXO9QZAwNTdsA2+jT6pOxbDafr+6h04ddUiH45Y7XUuvv8HKBs8JTWBBSRHCgnzYYCqVlVcLuPeCY14DIrORMVEohJa+RIoCU9C1q6meen+3Jq5fRrdfxDH6CkelEOUUr6xw9uH7IHQRRc9ENUaGoxhRLRJ3DWDe8WfazC9OYXbhx+SWekZEEFhdCpCzpaiQAyaekec7hMMEdKaO98d0IX8EG/VPNPjxddOvK5pbcjoHoBtTrsP7CoibHSqKRokZyb3ksSaaw+ey3kUymyO0Jw1a1F66xSWoAcQ6vyIf3GY1/NQ7G6SXCNO/yixUOlEv8grOf12vfVPyDiJu4R3oLA3VD5b/inBf6/8M8MqeNZjBdazK9TSMidNwgKS5c/8/1CJLH0euLDnWxn6GgfX3aYzKCUVA9v/ddE/WMTtZLQzMLz6lFKpe5To9U1iJIjwUxu61KHX/qjbwG7boUC6QTxdqTAUTtU7Es20TnhCsISDiGEO/iaoLrZBlwOkBpns7S2tA7B/DkbP7lLC+EpvJH1lGjBQ8NJOsfR9vZz94LuPGVSZChn3Mx+WYuS9LHRvSspK4wUb6kw2VxTQsH6g2lCG1FY3AssQoJcwoGpzA/C1yiRf9IDbc//3/TWD5DPgsPSz10cNSeYYhR/5l481qDjm/oMdCfBty3dymcTJZwd1NEp67b685p8NY5suJ7eOYtlMXjO3+3St1DzhI5X7jxBZCygYVztIXYrAQXHC+Es3hLHbwI5cRGOlED1fXTIAh/LTIsAILNqJVYWAT819nXYjlZliA/EtZD2pnjLifPqdyMaEROIKrYTfyeH9B62G6KbVVGZFY61SAE6Sn5iJRfAYQrbJUYAocBqK1VxxGAz6YFdbBFCiD0ZVOGu+LYxcAjDbEHaPQ/xTwXWo7Av+Ul+ED+KdhbwLI5SSjSJGZUVDxJmuuZp/0+zh85SSuBobmca9QIfc/Y4rIBA4YjHgouEy4af5onO9G8MgVhAo2zn3JkzJW6Xb8IT9PzpGHoCQfOqLzzk8gxVyvmRY0+hsLsrTNyK1A0Mq2HQtmwNBnXKPYEp2r5XAm5mrc8U8WZQnqkpeo7n1gM/nNXF6M8tfZoMW2FyNVJomM2df4SHvEOY/oxX5cNFc+fHiBtQTESsOBHgs6nr0yCkyoqCHzYmkwNcUgwZBBQVRgmYQqD9VdTImr0Ou80ynqNsy9NpA+ZKPYgvFAVgxVZKkst7ky7P+rJB2uf17MfoVYeSLjD6Wy0wt/Js6ff/RC9dapValqu8Zef06FIPGY907ranqtl6Q+hH008T/f/Cm2I0bED/Aj/KTsy7xTdBUd+i06lmut1FzjuDabLtp3GJ3Adr5hijk6OtjaSCMpI0aJPEZmcAaRN1FrE2pGEWI7XjF0XcoEXqAVBf4QSBftJCaX+N4+38sqwj5SmWuEN2lXBTxRNM1lX+IjLSup0xNm3nBrlWsF6odhzQ7dBEukaOgsqbXQdm1Ejiuct9vpCPRpiKk+u9Uqk+LxfRcJAcNcBgDgz2qqwL6Nk1ajwUBUg8o6p9PVQXvLgZi/UX26o2Hm0H3ox72vPnPd43594Zk3RVoQ+e98NTory6KtqonlWNP+QqwZNWyRpOceDGWfftv69ytkggYZxRF8/2q6JRKXrs7LUHthBp53ECCSoeBTXVYXGpDSDiEYHUfLCxA/9dr/7X7KgiXt02DCJ+P8ZQNvz31ewJHM4gvnrl99Z4rJ+dHChbtXFbtboP5Sa+m+VO0Trbb26raeRZzaKpoiXlZudLyr+uvcp4LxwgWcGEakJC9fV85kF2gMztjoOIQvy7ONgqQtRLFe/CVWKtt1RH/elQnqYy7TFD9aTMGyP7PkqNXUSFJyra4x0Y5YGr1BPzewuvuASrCmhTHt0q+4dbX0/Ors7ZjzpmwNbaZVLuoE72X4lBi25sFfuuN+wsFt4lU7/4bnPnJh1w6RK6XFpyV0CtyL1Y678qQ93mfHaYt/9gk+GH76s31Ee9lGsa7ngfq+rHuVB/gSpZkNQtuc5aZLhIpbRs+Odj64odD60JXpjdHSi7hetiH+9sSQ9fch9gVC6dTLCdodq7ROW078miOnlM0UcP1PtWQ9RZNJbSOkh/2f6xzWEMwpDIOGMwJKCZFjuL8cHqm+pxycj3DzSJygepbcbr7pKgM57Oorn02ZKmNfOz7S05+aeMTcQqzpyd1YvbXYZi174JZ7v1FyiS/M5Vds3jGVrc6wTXu1aHVmfxm+yeIEkWOzWSUg40cx0gxGNXnjxobZSojd1Dz2d88kqOfayxqzBLM2rDNQ/na7CehkQDQv478LCHIGOamAfvD9jffd/G88U4KkDQUHFQr1BG71e3k9/JqAnJ2s4qfkag9xSA5VVg75Uv2c+7L4MEe3qOcfb7o62ckiUSAS7FJIWfMiXYIpLFTy6SClA+kAVQuBf9z/q5VGkm90eNJyHuMolenlvwXewS2+ibcVis7K1Klb77HG17gXAwHW2CVUDkAU+h9xETng7YOXqEojkPOgh11Ys3tg+H+gq736td4tgMIbOg7PcuEW0+MorItsaZuP6mbnqEJ6le4GL7KLzPCJZ7dyi4nGOqegNn5l09KYO5hp290pGc0FBlgFNpCV/Th2yLrVk95l3pXUj7+7cccuBXYddn27jUgf3p3Bvd4xH1ZSLwggtOBpN7bsqf787H5Ro5c7aNOI3G85ybaimXQCGfmXkKK9+2NAKjOl9uvk2TEENBcGkLgz61RQ/8j9Toz7L6BlZSQlGzSHiCvhl5vOyEKZWm/Tf754IDc82L5IygkRKvsVsd4ZTDgFCVN4warksKjMsJUghAiDSNS7z/wT9kocGc/LdlUiIcT3UdlFjj8GnA1XQ3X76zRHFidhA16RbyhCfR9xVZxB//Sx/+MIu+JzhL+2sX3Qm8Tr8bRBa2s01/gvol6oOolPhIzOWGb6u1R4AgBRimwm3Y8vagpeZ1YQstqoCSURof7DwawZeRY0HSX7tYWIeZerXuhCIEuC7AbTUCDJVBJong1iU1qZBnWTIec+9ltvAKymB0R0uchzP6SjuDKDpBt0agu322u8p+1g2O9x35O6omfZgd7/i/5eXliMV+owWvNWBocgBtMz4XTsN+qjNiIIm26wf0PFC/jhKD1vFo7qf4LCxloYZFHSH/7UZSWkple0p84AAw99fw0w+vNbeL48WNys7aX22/2nikx3qJTpa1ZjSrm1BcpKcw3VKK18Z1btyPWucqEC1dBR0vlFW2tpXi8OLUuOZVyi+6ivy2Yveh7jn+pdn0yUq2pBfrZ7zUlmrgdWcQSLOoxVdYuQ+LS9DPbn31Ca4k9VUCr6tx15q/XPHm2IM2xv4LgiB0CZ8nH5/xweOGbbRIRwmavVEqYiw4dh3F3etuJ3Vev14EQvLmzYcfsl76fsaKnrHjT6vZ5LSk4Rj9Rzj5MrDf44K6uG00zyTz9b8orDq1jgdORCbQ2p/47GZadblorrT9fmMRZnfn+/Xiuevqf/+sRsilEFf30hyprZnEjtgQoIeeE3M14Y2HJrtE83XUX3sEizkvW9ihLIlMU+ihep1sSayyRpZKg63L2vSCE+03V5NDji14bLteIT4NPj3kfdbOLBNoidHdmwMTc2RduZUjhizenN2ejuTetnyT2GkPgYcQ23IUbxuMTR7fBC6erE6OaEtdLkho5LLFO8wh0OclpC0WkAgxhDwj3w83UetYr3RTgi3BAnuDJLWZoC+nxs2QXipnO1j2quVQiqOZdk92J2V3HDKRRLioy4vpEyhjhHH1izKZTIVIHw/ilCEo5wgP3sk3gGjua+po+mh1l9xLLA85xBSVd+t8eg5MGRs0k0VQdjsbvhMYEtgAgAcHTkDMTG+00ux2LjQFJBWchFvYEImY5zCg2tave7aQjKTESAQccjr8ji0VnXidJBh4bxJxwnYkGHtY7E7a2JtMcSeLFzai7lPaI4AzJgmKzoVju18+slpGfltX/lHN2I1ftMg8Pbuesi7vQB4et6nM6vcUvZlkosQyUIs9RVoSmaKSIGo/ELtZu+xDHOhYgKGvcjzhARtpGo+lfU3zssJBL08eTitfpg82kdI6s6BOlOfi+tV6aLVUYNEpV6XMKTy0GSU9fEBkBb2o1QIdNXpNGV+OG37XqrKM+kqAoRb1T3VmdKDvLF07tDZ++meYqoXnvQFODpT6SzSxv0qSTctx+Ak3CAeN18z2I3qKHksv8vkAZhlBayvSc3qTMWIdFNeMFxHUuwQUDs0Du7cpcrtn26YcmZWlgW2naZzk1vKdGOdsmobvCBxFaPasYKOlBqO+aDHehmw8J+9ukt5o/gN2I93smim53zuHnI0NVYfZ0E/iOGZlbbGbaUiSpMOKdUIKe9QYlYcEVwXu9bfvjbWt0psgfdugjUu0U04HjqVNSjwZ5LtRW5aUbuHKNwTLfvsNucNr/9cgaHIuHXfUOHjNqU2uamms8nVK8v//IaWuFzxf5mZYjdTnCe82OVjfbeDByCXcdG1NrS+nKF8f9aUPoS0uPz9xaFxBz1Q4GWZKXAfw8TiipIcqieVF42d3ColbLI3I3XBcmM1t5hRpnW3x1KPxlnmtnph45A/7mu4LDLDnNvIkDO9lI+tsBia4T+fkHRqZcpJuDVEDfd+RMBAQp/54npK7dK70SD9puDdwuikcK3QQ7rnAM1yTCRXLz8OAy79r//RsND5OBteZcaTiSBN79PNV4ebc+SUpa48STuWxoDjODD/s0cTI+IbRXHzCVSlFsXVz8u80EYkLV5qh2V9JAakt/XON63JC+c588z8f1HlWZ/32Ck+jniSOzla9VLKItLaQ6fA5VKiVbdA56wKtKbzzWLqVZPYz/yRGpfwtj7/vT8AiqhobfWa74cDwUleAwI73LoVnejsbuEzNTmui53ohg7cvkv3aVG3hfqiznRRwbkYXArPlry4czrR/dM/73HOE81t4+SUJkSkn7/jU0EKSqmQQurReB4UqqDW3pSbJgtpMWa3jKtlRzsXywbTB0oCK8YAEK89cOeMp8mWKrlJ3hufbwKhkiSsxWNWA2P0aweKhF/ClrxTLFY2cADihF3y9Bb4sjsi3MUVZUAVRkT64rlZJ6Z6btXi61/PE+VxWgtk5+x+UFtUiU1ll3ExZvooPiOgtx60Xou88G93IMOo5+FrSm4xBi4jw4sCXupBlDnfKaVlVp46b76+FSqkdLradjN2K4k721oON9+8TBWaRa6dYH1E7UcQtERl9k9U5k2T/4dYHoeAuyWLEuZhyLC3yzKdATybJ+LJXSnlXTaS4pw8clLJwWrWEAzLBlN5bcsl/o/vnXRBoPfNkRWxT3rQ+2+nylbMXKc/neGIs98lQdOCbNUbbtQD5tDbS3SgtqGzYdTnUwDKv3QkQ7D6VGVvZIneTZqyrItjNmfHJbXAgqRjNBhqOSWASvDEbkcxJrb4uiB2gmF4qJN4Y89DQSW988SbMHDdEY1zaqiyek9Lz+vUVax6kBwGex9m8jpdzMDre9sVbnqU1ZpgjKkJ3Bq6HbfvQZS6GBaFjW7S4f5IK6iUWsFDfsKg3/EMP6sYVsFAvrFhuq2ZNVuP3Bx+zGOTqD4tSzh5TIJx9/hMBQAanTgbrMa0Kudu2P3wVfnJkys9416R5/Q996XC0xm1Vo6M4nh3QY3X2fU3t9sU0UxjxlXPL1HVaSncAVKfJLngITIKFaIwri3AvGYgPV0WsLK1r2cAixhaFmmhX3LVxBptLBDm+bKqGE5Fj7hQt+G2HKuxPX0V3LRIJp5CgLaS9w/ULor/pJJ2Cc3MVNYfdH6H7cdJsJoZmQ3wkVTHmI+aRqe7OUELzetH6LyDnZnyCCH3qNkCH952xOtA4ww8fvhHLLiLi62FWQ5FD8+1ivmkYMltScE8D9E1Opk73JCGkNXGGrTal96mKfitTVeH0oPIHdPLpSdpPy1UbiVL68oTBXIkVmhHiZ6xC+3fdvmR5bIHagr2PGAy56+9EtUVg0tze5U+rX4gGkmTTyG7g6sdZaDQX2SYNQxI5KMXEWAfNm3zzvwzzOYRCtgsjZ7CJcyN1lwA8oELedvpIKomi80ds/7ZPegW/DUrGReuBBNRWErzuKM/t8v765J89ymy8Ey5n3/6SuS/rTldTM974BhpyCLT/2gw1ygc0iMD8JJ0ofmI6YlLluv8cOA8bF+jbfS2wS7a8KZc/f1KpRs6RUnNk8Ne+bsiA6sZ5PoIUayi6NLlvohiUb6H8vq3fOJnd2hA7i8F2tXgzu0KthSkIGI6lZCgnG5aqkySh1pt9yK3NdILBxXXRhHr/hUPX9vNVtylpUHLp3/TPdHIp9ODQvYhi3HIrxG+w55JBY4k4eEIXR1qWgkrWDUqI3pLNkgrT2JbGz63Ld1+HSyHe8U9laLg4zGeNF3S7eli6RsCNnLQTgTLMBWq4gYxyASd2DLriCGlIWZxHbFcQlfB55KNwdDliyzf+XwzqdV13lFid6MfNqWWW9tE8WqCxiUkE1nW4akxDUkMdoeNuDPBe8VTR99vJ7jP9nhwKiDA2dV3fpl1IMxMjv7fcZVtr6Xv2nRYpqd7eEHdMGZZ69HkfJSTdBy2svWctLJZ8NqjOtoDf2kTq8FyVdsCX53iclIJj9ixWWpwwrLk/pCNi0GNBtNxs4V2P6x8XfTAIBmtt63t5mN0rhNGJRXqhA1suohCxGG2onjqtSCA7lVAfmdBdDMPXDZjwmMA0w6zCZ1Yb2QNOKQkTpM5g7h1I3hI6QxCqUpazU/dTbctuPZcVg07knvLj9XyghHFWuSEy3rWkVOtfTzMTxSRp5mJhUgzrKyd1soW/DfVF5q12msGugghu0yJUex2bjIcvX47XBU7/9FoEM4D5FkgpaLkZYce6v1qQxFLdGpL9Rl0TjGqWm+G4Wdl0t7TpU/6GMchOUGsr5f+SxFQi3MJ4VlgqObnDOIsFDqMg8Xbu2O0Yfh8w8TJHFmE2DOVMG96WUGMMPnpPLF1wIqHRfQE9wS5CGvtnu57XpZjMHEFXMYMyyqYIieQEmqq1iObTD4229DUCb+8BHukBKlNNBzL1tNbW1NzS4Uw9rdbWxeUlgwYjPpBBxxjS0nZh2/uZoVNb12S+Xguc2AQXWTpMVs3E6QfVqMe1YyRUXmnawklNcBZIhISRFttaqR+Mk+zVHYYm4YxaBcOSzLaSaGvczdGlL9sFic8lQXMdKtBMQ9WPAW6dAxZAtp++g1ayAYOl1c+5j0Tunf9TENKB4GlHrY2xQoheIMTf2ATYxYGOKrF0ciaBpwjbSauFsKxFgD15jhdCMzTHMecEjwQY+YH7C0OtVOttyYOOIllWc9KT643UmmINs4cllTxho7QnYpqntVx8B48LA7qLqtntVgyfLQoxusTWAuP9tFLAp1g6Vm/Z0X0EthXL3doF9ZBmaGEHC16rgM/q6A2biFfBIBenxhs6FLmKDs4Cw1H0ZMVqTbbVuVPyzm4u4sBkMnsHjdI1e6hcMnb0yAOxDzfa9fObsIBHX5+06Lm7XkECOZ6rN0uQNo7oSPYR027K/j6a2w2S5c/KCXJfIxXSRz2cHcdbHqpEgXKR9GoYuCsNx9G9H8YhdVdEZbOjQNalPhABgBdn0pP3paNPoSa+xBXiKjc5wsoURRJP5ZaL2xeALnZGD2d9Lz+CNsqJ/YPUebNfLxqDqu8UnvRGRqQUzeA5LM8jMXxV68aHCkPw2eHv7t3UlfBGmlIHZ9bZnFgwMGvqQIW2Um8og+lxZI1TMrqd4QjvXJw2E3eyKN808r+ykhEF3F35XtligFJ1tsvqIPuGezYB64dwiJqX6tTvyYPKR81oaGixRN2y1Zy62T0s6QUrK73RYchAyDmvXJQtLq1O/Z8bTASuc7R+xL3hoiFqbqlk9Is0CWJT+TLVlOvok3Hr851JMXUaxE/lLqUR2sWJbnNLG4nCRCEnYgHvTAIQ0hybeLxiSlYZ0dBH7D9Ae5ea6fURcyluhKbipRChun8+juOnQsvVXXzswn7DYqo/2zqfGoJn1ZKCLtbqEyXCpF7PGR33DawBrDJpXRkbAnSPbKt27h8rbFcK4SnG8zEP/5TWLyZ+8pxrjR2llLXI57XGUc+5ghSyFlUnJawRv8TFxX7lxV4ShY0J8g5RnP77Mlf8mUzNsZpn2N3jo9AgGrhJ+OwR4T3dIyKVGePd0P7+Eex/mMNs3T+Fu2wiFoISiid2RwxrES1UGc4aE63H7HmBcKmHirCc2fvArkLJr0T0+RlGGrz4Mx0EZplklGUAYixqAxZqVf9/5IJuhgjmduDPl3HJep2Lqs3ZLH7obKo3F8YInhgPMVSnLbdnN1UvPX4Sp6JpSua5MNibjnb6bD79jSpCSwEO5gSBD7rtNV//Kbb8AuaiVxHzWtSR5OmZJcKSR9vYmt0ipkajScFsLm/sH7h3jL8i6tsTNPV67184l4oEM2zHLKFwNp980dQEKxFTLbsduReijCJvLPDZJ2+hCEx3rn/+hmtzEfG8OhH7CNPTk4JwcxAQGl0n/fcs69+4PG0LklMmPjNL8ss7ZjfRXaPjI3QnEknLTqf0L7h1R6BVHUYWuzgAeOUI8j6Y4RJm1j16T4iOL05K2GTQ+ajzwNiMkedZ5nPG7R+RIc2josdTCSfQAOm2b6+SmbGyA03F2Q0Y2GiTV73LXim7RpVMKFFg0RJNwJl9M7J6fhZnYzgQIrzJavsFxZBkLuu63/KyX2JZ/L0iJH2lm2rbDr9rM9M38lIVPaE4EOE/XUPFpMyHRXV/3hWfhfTl8KYJ69Zq6glzF9xnbc4NT2VAFF5wB/7BJdmsTq43cNe1gpvcAGxKIMwuKFi74o2bA+t40XtlI12K+EnI/U/L5HWatzUtLy3L9I3Zj+E/IPHSUY4q/m6b6FMgtwXRNQNbIHJ5p/s/f7uEHKreG7T2sQlW3FwZ8FRlYhRZc92CdAa/pOPsinPjQjsuka9QwvNKKrHNbCd+3xtsnCqB40mKMvvpyKWb8RFLd9xKhprNDnV7mui5+HD262n7HVGLoOlEYBcOtPv4+yhDMCjrKciwuaFeM48WOnguACtchKb7rvPrXwVkcDSR5mYo9mq6uaTFcd0oclUE38NDI6sxXmjeCzR1CCjzaO8cZ1gzucBTXo9PesQQV3xGg7ecZdwJ1pe/g/CjtkXxU/Xp8LsSUROruALFVigRFa9vruLMOCO22Su+agX9DfT/hicEA8FzRO6cVhH9PW7v1UuXwmfSEOHCVVNM2MgTdt/VYn7DIORLlyIqfuJoklGwRcdpENVTHC/z+0FwvNSbCoJ4HuAOX0vjLH/YM5wvjOtRJwS/BOOAAIbAjWY1G9xD9E92sgAoRCgoUCJx8/LiA6TTNqd4sqn6eh2e4D4fyFuRq21DW7CIP36woSlOjn2UBFSEH3AHRji/fDdqoro51MYJ4zMgXB3mk4+UaA7EoltWWloOla+JNrjs2SY4hA6GG9egSFg3qGg26LU1/nS9Esc/oodTYZX4XXh++kZ7IIj5dul61+kAC6NEOq5EPwvbj99lAr4ya/H2YU67nSFzmsGgmNtdTx72FG1ChHTrdDCXrCo5I9nBONU/2c4+irvuKNGO7LKTSvto7u4eJ66TbFJVDpM3ia0zZGeMKhAI/HCGEuZ17qBqFxYhZEe73drKxLSFvAtCDb5TNs+7lFMNx6td1B39FplGh7DXT7uIaKZVh2sbnSza0HrMx2VirwgzGi4JXkY1TGVlx3snHmojw4uLPlhcd59EmjBKReEdQ8XX9AFS7BAntXu+P7jxbVM1xIzD4zr/Q0lbDSysQo1zNjViRTBhasuTVQjHdCF4YLmFloy4vJ0NCRXVM7Qo+GrgmPATiTrBwauj6i56BxQOK+1uSJ0V8mFpue4jebIzk5cEcDI/NsgvqD+4/+Gx8g3XLDj5gXcR/UUCIgdz+fROktal9Xifd0P3EhRjMPkCNxzXjNR4bzyYoozRb5TaACS4vNouq2h/tFfYHpezAkgiih7/D12e/1CdCodaqxbHm7RPUFbmCYGBsQjuyUrHPWEHnoBC+ljyyGdDsoBd1CIiGJb83UALIW63PfOAsaoKqgHpO+OgLNenacNqrQtPdU+T5aVaIJirgdDEe2VSgsP4kq4gZjxkai5xQpBnMHKyrosz2eRg3bY0q0mQ/wxlIaYPeuSpxueo7dBJqy7ffCYsVXEB44tjTqcs8jZ3SmNMymFLd5SK0vvct3WSxDNABd+MpKdy2/28sRBsIBZ0qmYETEwH/E5XONXP4Jvg7JL4kAvAG94BL7U2IQQsdKO77hs15NHCr8GKVTYFL3WTDoKlgEU+X2BINJ4AB+jospGw9tz8CiHrHoqtBdXMttT4k+KCP9ZsTyKlbDiX++4wraY+cB8FX7+bnI6GwwEFnnMrl4ZdOxHXL2ruAx9w0tyAaBwIRvMFAslLinUbHUcmdJKuTG6sPKdOgIAXQTcOtyK+l5l07j5AIndaIbLpdgwymx1t1/VTM3E2zelk8juS8tzvhwzC8t0YQwtxYAH5XtYtTN5/7cYUxIwe2DC23/pEm+jDaLk6JnfKWHfb1RWpa+5ThZ0JzkeNmjeiq47VKEaz69/BQFp1Jplyh4j/edRXbT4HjLX5Yj7yV6qu3+PofLaNf+wqsp8OxGzTb7yqJbJBlUDNA58XA3xym7h53FqsVU6iMplZ3d1TrLKrkM35qGH3r9NeI8ecm+l6hVZzoAWo0oCuUjdgS4rjGpH5FVqiC6UYNi9WtXq2wTi1y14ft+nJ0gsUUjGNcAIZrCayKCqiIL226r5NaRdOHbMl3581beGHsxz/LIAQ5GSay91VEav9U5VjIB1QT8ncHaM03rMrG2mIq9XyGSa3ohzc1VEYhJw5dczcFX0RQrleTupmWMWEaF8j2NuHtPmLqeL7j9mCW9NVJr3LeJB3TrOJhQsJ9/azZ3zHL0UD38HU2TaavLmbhyN3POeBOThkd0Hy8h8ZOqJexlRtNqRZ3uLlBRpUYjqhOcpbGETknRnCZpjJnSNH/Tne+Q4zSknKOmfKypyzCVcwIHPBZuuYEbgyK1H7zFaOiCaTs5zNAZYftuVAPTeRGwWMUaYCTW4D+DPrOQOSmm54ryzmR/anOMUZL5bMH+bvHBHCSC3d/t0umA4ADBFanimSEfIw18YCTopzecK0+mGPHc09rZhl6jCPTqIYs9hNo4tR6lZm13GuWyMZfTRHoC0dt/KesyDvDZd+WsnszRko4vPwHHmQd08GXNboXo5i2Y4Z3EJhsDgS5kKtaOLMA63LJCItTt15yp/WVtn1i5p5CKVcrbVPnJcyPuRo6M1euRf5Tmu6q+iLz5kMZ9bGzNNc/cJSFmN/2DualzIDRY5lb8JhLjOwk1iULkF3dbWPQvnII334gu6d/Ezp//qYPuysnIjhyx/N4Z+lVODerkkV6kTGK/8lqvaNJh0PBE7cwULLt6eIzalOzg713s6kbDkyTcqwtedGeMmRWMUZ6R8DOZHZEP6Wk28MPYZO/ig4ZrXfnXKyo46bqCriF82OIOe3VdyRr68uBmT1+WO2gml4avPsxUuHBC4bOzWkmXbipILd7DVkd7XYgQ/If/aV1Lar6H82zbZlag3VsGhH7tZWAnrZxT+hGLunQGHviWgDCmmTfZ2N6gd6ywPhTW0BmMO98iVtqKVALDO7zTUfa6Cb1wN80suDlM9rZGmvr/RoDFPbqBFs058hWTsauVWxbKM8KNTOtZGzHXd3c1Zl7n1/P6oK0Q3Q/RtsPzJmEIi50b4txRO7CDabF/kxQ/Qud6GiDB9FgGRRaqnKgL+otVjBzlU10+3mSpaoWhlCWTPmQUpNUaa2OM7dGihr2hXSlBb5jcyd1js7h3rmlpaW9d2FZL99OhmwwHU785pfDZ7h+VfVewpL3Tj3Jg/o8ZeaGjnZvOtU+X5hdTZWplr8yBvrIrwrefbHzmLvrcVftjhOfEl0/j0l320D2GwLTjDKrl7UNRWELeKrWYayi5xnrmtZ2RmcX14suRKdHaFMnxqNVhwtTEoVPv9jtJ1QnCBIsOb9UB+0Zdw+/l1ZAlmwbEylh5IOBLW1GnfmNCvM5aeoHOIEhkpztv/5rab4v90c/XHZxQUxZ5790e8HdBt0KlPtige0FRp2qbRrNCqQzoRA0yZWadR6jsXmi/f0JauG48zJP/KxuzpreMMEafPbLKZBKTaBKA4l5TMbqg8xeDlPYY//g0LawYsw+bNyo+X9kNWJ7E3tw0GE+nYtw4inyABlrokPOGbb/szalJodfcvYPXYx54pOUZNlRbvhKao5tNHUvd+3zZOnZBMPI09myVdvoZpVq9nYPcFyEoo0p+6xxhECWSVnczOMQk43LUvyQG3IzD2EgEV/SeQOle/OLffDJudM6ZLI7cywAPyLq2uUaDzgE00TS4UqlBxcx8ggmbNCSIQQ0cpet/P4U+MBUzMitkYgmU3x/PloN804pIdcLQM4fcfMyvxYjjd/znB9/CqYc9G7/KNjeWpRY9uvfvQM1MHZKLoTDOy8SDzrSHi/VG/kf4MKstlekZX1+lmD2Lvu89Xc639E0ve2ifVUqbH7dOkEfrTOXbY1s7pNp31qzWYHsIQtr9E70VjWnQ1EEkU6Bf3fV7M/dveeVyfwKw8CmPdT0Dfs8eGKM7TfV/28k4Pz/yoEkg/BA3U6tdAnxtNJwCGMmWkrozbnrUF57HEtw5fRs+24WZ7N0DWLnQi1AbhelsYuGpOLAOWJywFptopF9zN4ipGTFQFNCkP4E1Wn8ZwZd32FV3G5SsYEhN27pwUpIY/+Kc9LY8WZ22oUpaJdV+Ydjpl3+1wJgjanFhc67ig/ACbLLEhtz58XImwDQXQR8JRmuDr+351/FtXr7O413B7iMZ+wRigD84TpIYO4Bdm+PKKZPTSoMWxxy9mcGxrIhvej05gy6Lyk2c+P4uy26aYmiPDuGftLPYGU44jYBE69WC3/O5iKc/F2LN0eYl22BXCtz5iDzM5f55+tq++JNI8vHhR8PKut2fJ2lp4x1fvqzKxiLHZZBmjQl0sWxbUBR4IQ+skn8Bf/GDuEsTr5xDuN7G1IV0LRSDVzyqNQPxOO5xI5k8cLNcgsJiP0JbIXyNqD9h4pZLFJkUUDHbNd7m4fM7N8MDkhtw0o2tKx2Y8dz3TfbVQy5Dmrct4QGWZIixi7MriGkIdvbtmMVjLkjyOrgW/xF48uWvUYFoKv3vDwvX8QH8hSpZzEIy3fUmZxgLjh4na7pzWU5vy1ZPXDXXveeYlXW5IJ/SocpR7sPfS9yduMfqx/LCFpvMJ//FqbC/7Bhbab//iH86v25v240oeqq2r5yFWQO+PKO93fV5CnZL3w78YHxt5Hr3q8ZbYUey3tdoK+TiulrjtbJyh+ZayyRlthGcJauaTz3PPq7G8x5iK3hvA4Ux6R6hM9eM3YiYY3HxVzLTOKbJQuKlSjlgE0o6mu5VSiZOkrdSxJlmP9MJnF9gPLRCOrRn5lXwWIIpoyJICtLZXvqLuq2I/NkfnDk9Vp4rtSNnb2svEKl4VEEpNVtj0VLS0Iq1nLg8aWC1Bvm2sJ6fWdLa2uT6wiUKN6GI3qeVWbMGJLahk6uoypjYxRqFDv556eQ2rVWlTln7vbM67RXOPIyJVZLuVMbW/+YphGAbWbkSRAGt9PjIqvVj97GGQGcZLG3vqPXYtpXBnt29BD818vcVesNO6qEzQVzSTBiVEeLV+vLLiqP/e9aMEmPq3L2riF+eevfwd/IZrwwc/8cpBsdL3ko92GNOCDr1iOklxTZx42WfIktHWPDz5YHbIBaFyiXfPBW02Qo5c9opK6/7mluhmC9NsFilS0ZbKVSGm4kh78ix9PeIxdv8YHfAIKkBMjL2YOEAxQhlZnfdf88AY/07M5f/PV87bRQf+Ko37BG9Z+QPr3UDcDPjONQ19HfMANlkDKueVx7XtrwUnQs7tEyVaxCvmtqI91JkQRhjjS5pMbmntokl+V+/7+D8P+1zcP8FP0Lf0NVPmxh/X+5N+VWt2wvfG/HsGAnIAnduFazrubPkMd7CXX4RQdN9TN7HK7Z8cN9dAY7k+6CbOcKx5PNHAvvYcnITuiifNR0ki5xToRUIzrll8BuackOfOTKt/WguFniBH9g7kXjTpxjGxSF6XVHfIjcMn22lfizNfSMZbti1RidI2T8aOzSN6XhZQCzpD0S1bFVEaTbgXuVFSdx8gBY7owun17eS2ITVczjwG4RKpTc1YpcmEOa7Nt/Rer3PZ9lVSlHxB1bqPRiIi2LKVruaATpEisW7m9ohdQlyhIK4NICaeVxWkRGmyksw0c7czSrcL9u312spIROmjNnguUt82ykq9nMG5gbTfzs4fJ4mUE4bXRRGwINmICDzhXwJrfaAPW+UYB9zfV4vBS3wjg+QMZfdjgb2JgzZ5TEuu02iLRj2amqrb9unqopml5rE+M3omB6Vp+vQwmVHb61696DkoDokaCRUof1rQuxvPws7xGeGWz3l1vRKQbsaDDhBnsBV4aKHWr4ckjLchbeHryaiPY7J6vDzqaaGm4Yed1V13XKAZ7nsrtFosIox8wZpXquSJRLxDwWoQLEB8OMkVk02QXSmoNvOA1r4vR50nFoB/0khH+e8hUCbH9A1yRTnl6a0MeiTlerK6LmRvY2q1to8LacVNf6/WWxp6eZYNiiEwbzA5IFncgz8AxEJMxeR7ESC+VdBAc5qQIq8XBDfYuNbwaY7aafwiaRsolew6gD7hGGt4wydJk/+ySM7AhkZ1uFEYX2FiMzcGeu4hEWDXQj+CM7AhE082USL2eze1t5+RVhDF4gG6G0pH1JPYCbMMzWl1KHNlprY4qzI7XviZR20xL45Vv4KR0WcOWdtoyeV2BJYmurXaFoeZnkcCL5+oC2hsl3I+6ytbDBPX+DOgLGiUAnLbLb20BwrZfg8FbuNMR6HYzwF3rJZIH406bVFVZz9nxr8Ys2lnrl3u045MBbc6WQSsLNV+KN6aWwUgvI99hpUiEU/WaDBBYvQbkQ8MIAFavw+mRTWgs4U70HjVQGEnLWHggusj4sUZiUPg2LDF2GYvusooZVdi771UX4uQDtCAZejkMaXZ+oVdWHQa21tKfzVm47rVHR+Pe5k1pcAHX9PG+nmaQEQwKiGl1kRtwhIGYa3NfAi9CSkw3Wj+bUzm4fWfqjfRFqQzch2kiGAEA6NqYW7yKq6f2rgA4RXR+V/U8DSoIr7yviDmtex8MOIYZrPxt7mlcjxmMb9iZT/+WGKuHAITHJy7nDCbKuY/9A0zaOSPV8unGcYBzBQIC/yquZOl+vveWm3nM7e5kvuubzbWB+zAhZCb2Iiw6BXWa+W7znTz6hHagMw2pA0sjNQAtEEpzlUDucMlAHpWJtqbTny3bKq8IB5vdAREZ8EZBiUoTpm6Dcw7grO1X8OgS4V5G2KvDbLxbAHEdrqG4CwCn5vb2nPZD5NtQPdyHWXCYxBuzSnQQ2jdRvYTuADLNGTKDGlwNcMaW9mZXz8PUUq2nISQ7WyyMmZPYmrB9kTF61FOsnfgxHvGqW8NFhlWBuIBcbWJITnqKc7jH9K+VTVIjqu+Mvk8t2pddsNFIF8T76ANkjel2og4VmMfCsm7pSVLv8cy7vymYUH6cjH0IdVnSLa0YmwzWcUAZoM7A1m7//grAIqXA7uhi2fJVnUjRycpm2lUTyWShLu4KXw4KOCqT7oP06OD7rAtqMdCIDYgcTNyH57iTaN9ME3IieezZ8cT+qByONulmKLdUXHxFeFhXwuGrqhpeZMkgP6WBtQl3+BgI1lkHPUFdIQ3gHDj4DLfCkSHIlIVEXZzTZQm8cN7Zvov+rZsF17uT/kyQIc0tzyA/pN8MWj/33PHtLowrHieePJG9UoogEs+vW9AFQrOPv/q6xRGd7GXL9YIuQyksMr9lRzLJ2ppNEw+aZlPZHbEfQ2mcplCVFrduaR1BgnDnWtZscJSeCy2pRI3gyOciToOkh6i1WW10bp2Byyv3Raq+p7symUoevzAgZaMTOgadZKBaiIZjNoJILT+msXuhI7rJtZoJA2vDtby9DNav3mN9DWNxjK5JXKww2sXogpkGZVGt1c8q3gcnkPGbBXy8XJveTQiXmNu7g+ZoN6IgBXQJrVqwCRuHK3Yr4VZUSSsMuBh19xqSMuEaOxS68bB60AV3Xu1DWFzlkStz2Frt1+N8O5Kj5+tdakJh9AWKks0ty1yrbl0UXqg+rqKeM88SgkxYrsNpEpZBFST6ns0tmOODahDN/a43LK5o+aTBDWgVSmFVMH04qmCaMvlWEjoBRXpo3elwy4RURXpVGXiMC9ia6x+vusCzO9vErakUxnuXPU5fqsJbmDT6PmUCLiZ6RRWUYmFMdBapMnsS0myIqT90qHkRuIf6Zncxd0ywK+LxZS8r71iZaHokze2a4g7KIlpeubjshtQMnIhSFicoh1OZaG07823kV2vTiZtgHycQMqBrRFua8vLZBQoLQouMvHTLyOc6zpDjDQbmOsyg/sZpGwXBLbP+R5QDBmBqfTzwNgP/NLiIayaK8qI1H/UCEdLKsVbqeRFpLwlZveQGki6MqLt0BWvHOIq1HfWnkhuJHemdz4w7A6Bs3gRveIlX5QCYh8KlR7+ca2hDBgAllEPu0YpEuVhjTEMaFIkdA4LBIFNkWxh51UHKLkc66uVeVcw9PqKiMGtMONCMzpKdfLoA2VZ80gUnGrfGVaytqD/h41VDjJvkUy28y4CuQlPIHDBgEkcalEkQ0EwZX2zSg7+26hHpnKU/oHAlt14eMXWBOU/wFNdsvAgIRCFOo51oHcuCrkK3xGLd5EDSF08xTerkdnAUotHvw+vhCDNnsbaj+czKV3kLmTm/8WNVDhyRUsbit4RlHegvVGL6MhwJgIGQ6PovilbpgaNtof1oozWRB+qFXJTGGe9opADzRXvvAIhhTmcJMNcHIA7Rh4ISn/DWqIOokuB2CWD1qFVAUZb9IuM0drYMPxvtVY/br5tPbXArjs0K3YLLBwc09j30yki3lBI2KVQx48FNAQ+2obzqmAj2gYlodTtR6UYHody17z1vHnhLNDEE3f7OG3qFfrYXj7RsUVXPWYk7+VoB7GVoz+tK4Ftj/MDaYJftPTEMuWY9kGZI40GRCI3eBd0g5+y1E0VVCQAptt3nAUR60QdOePt6q2iKgwu4jY8bJH46iPpuUp+OJ9VVALigk9AsPRUyc7LlleUGOMWWnLFknAB2B0R1Ja1Lw7YmkxP/wAeTVo/+QFtbjKD5LoC1Bn8+ixewhXzsNv9yrfLOUdQnuKOorTGVA1BwgSvB+/6Ic/EUw92DyfGRisW3Jv9eUEenVX5LTcGdY9KudIq7OCfKV1MgqIa5TrmY635ko8HvJzu+WcNzgBMryETpziHX4D87GMzzFO/MrNG7MFRjby5OqPEhmY/zD/fXjJRehgVxAPK15q/Jexfn5+urQNiWm/fPLVr3vcxOwbox4F9r4opYlr75k1bhIkwV67GZRzU+Rrp4idm2G38M+PD6jdSl4Npny48vx/6YB/LtytUaBb2UkD3qrgSVXTlcnq7Im6vjlDE4LnmtM/n22fILrERMuyX1ueiJHK1+EK8XxEQ/v5RYkPnslpILqnbPUMbDd/M3XKcPINTHQctpFmonc/KJtahoCydT2kRbPJlFrdfjramUgJz9p7GQvejSny8H57VdNiO1OL5+BP2i/De48FFG4tYoqRtwqGY7gVwa4VnuH8lJDxoiBudwPE6ITOYobjIuDFuHjWucbrAJPAco3s7/Q1vF5IILd7xN7P25P48BT0/KrBHSFqLG3K+YvTEIULIug96oD2eF5nLIXKmnE+KTNMVHIPN04RL3duekB7mpYyQFA4Br2fGnlsOxP3VWl2ADWxHO56srcUM/Iau4T18HHHRXM/4n+jH6W0Xq9or/gvjy+vO+z9Pn6UfumM2aFJTrQEeZZdR3ek3cIUe/QM34fAz3n6PBdXMdMz4GH5y0C17ANceQCziIkRw7Y7cr4DWMjGnz0AqbQeSFOMZ9w066r5g00O/nMOjS1jWD/TbwtvDmx0AG6ctvM0yXB5/1ZTz4X+zmKUPs+Kh30bF1FpYlR6P5xgumhVuUbU+athJ7zjTF7dzeRuXOSoxj2m4OIpsdVL+jf7QAsd3io7cEye3SUXa7aREKozu9nBYBBoeL8IGSsMSh8Nyp+bLEGJ4tevNc5XKQKM7qFT2irBZP+Oq5jvo6jvmmHfcdOuG7lWwLnsLfTPHW2Bz0ABqnMeQs8LhsnD8N4xfSvjxNl9o61egIlTKEYftyt1Rrn58s4cQ00TAxhLBHn8UgvCyt7OMEFDe48yuUwzI9TvV8dMweUV2AMvsB5YEioHKgAuDJhAAxkwdcmX2ByoH2AdoH6M7KsYtadfQJTWjTVc5ExqjRg0i6w6j/2pt8rCYFW9pG9pwWzSUYFyif1nLQBPIE5i+NRrk7WJrPzaQOCtnmc43U//qr5NPUNyn0i7StsJsfdaSO1Un+1Law6Uaz7DUbxx+j5bHxR2mqvZEZhTfQSloetnKah7eNftd6+en9i9pt7NafrnaMnUN69lS9aPhBZUAhUASUAO0DVAKUAO1+0KRm+/wOnpTV6IOohYF6YXelwT/jyNOZXryzdWW365VWmE0rr2PmcjTZi6nMPoSyDCpqENF158X0DVdM0qbzIoEPuSL+6mexZ1O8SjwSZI8Z2iJN63fSOTBD8WGUAAo5HlEu/0NbAkPYNlQaIJA+IRGPZ0PUNlJbRvO8KeLxOcO9UUpM+OIfOF/ecXrHvfvDyCBQT4Qeftn5o8P6p8PtVgHrN4Mb3gJqlBuRP+6lxcU07iyf17Za2x65gbKUZTyq72IDW9O+3UaUsoQ4xjN6A2omdGJ36tnojN4szpkNlXqLTHCzb8Tg2wRRmV7l8DHBXLpf8tM5QhfswHc7WoL5h53ZCeRouUqyQstxPZu0IWW7km78JCsK20NFeKTnegD/oUaRSyS6vipa3z0/uCXlKbScS1JbevxpovZLRvub6HwJ766g9DW4NTVnFIb7fNZH4/ClPBbod3MKzkfXRDkPeH5QQ1NyW/zp19G7cgKpmflfX9/j1ErD1UH2ILfN5HNN2bCdumugQ9TqHP8wLj0gETNBKR8tQqHXlIcParRX17aowzOwGk5zdMlF3eHfN3xqkeHGpQZKB4r9EoWww8NgO0baPtSs901YAmJhzEhmSxIowNhixG0v67PXQYe9kYac/20v3/9Ctvn8AXwXbi9fiDPD7eVfYmZwe6vbX4S+d7L/6nlwrZPdp+Z7cIEm9NIJmn8lHh3CmHHnJG54KPo5jM+N5yYbgbCVCOhcIo7ijFa2KkSQEoe+EJuGHtcIDyRllEgke2Ntnb6rPnLtOC/DSqSMbf98h2cK37GbaCsRZ/H0/4ZTxgWa04QekQZbjjMm6nh7Pigt2RTKI7mbFgoq60LbmSir8yjRbnQ4p56saOt8tHRG8pw4CkOtc+LYLlFxGiHqttIHkumuK15W735DRwrh07QCCkECJ4BX1c0Nxz5tywA6ymUb3k3CJyUSLdh0mLnI7oQiRTeZ0NI3V25O1uRZbwrC1ilMsJJB9zcRKCcNGppg+r9/kBR65A7zKo2hhyckA02CkdrTQ8lPv6H+5b6TUUdMdOi48KA52/T9vxbXDUmyy+Zm6Cr5sRKF5NnMlGsiiai5E3TjEnpMMwH6yMJVY8WXQz43na543/qgD68rh+dRM1gdG27C1CmfMQj48sxCMB67AAkRgfl5E/Xk++xAoxOdlJZnSqdRvjeuXctv1q7WlcGr8m7XvqZtv7Fu7emiTplDBw/clJsmiYXB3ZDF+PsUqb78suBIRD33zmJ2e1HKG9pgoGAUnMU156m/5c54Fg5jrcGaRlwRD+fSzP2tbFJHm/Vx+6wdvy1vb/UDWvjSL1XscBdW1UgdN+kE9Mw9rDsz6D0D3b7aLfrEJJIOBTHJv4NsYIczqyFpKM0b/+d7LQ+NEah0HOWMmpNZ+Rm2l5S7FqpdsiTHeIM8PSx5zUsMokeEh51e36c32ackeuGpO8YMbUuK6Ge9mybC4q38wP9AQPlYUJyU+gryl7lCc8faOIB57BBqpnUW3SNimogIxfpCw4M04sTktEb0FmKOmFdZ8XtIq7z+2knS1afdEOYqcpU9FfjuoiH+zlQOzwaQ2o2wdiJUmMK3w0+1RA93sj39mLcJ3Mxh3v+m/jBapmCn3J681hc5acn5nrCgV5sjx69UElvhBZDj8nb60/+xuXClVvptkVG/qomMmis7hvVn+x146gyTKA/tE+nOlVW/rs9me8ubfU7UTybZCrYJe5NSWi0zLFF3ouqAzNo+5FIfLdPo07B9Abo+neyT/lY1afUlSF4aBPYVoVEMQdMowFAfsJc0WR/Mt3eOqZ5gaxjgaR0gaxUgaRf5NaHpaHQAS8kHrG1DT6T3ufmrnzGQbmUfnXtFjO3r7e4VyBe9/IZ9ZdSk644QtPUHvYBNDi312jEpHOolSX3lqAoQDAjgHRSwHyQQgOGBD/UxoHKllwmJsj6OCh+Tk3Z2pPssMQQiSpCYJ3TM+pSEFz4nCjMFIkrgWfI/HW4rrrP3y5UBmG+3PTxVxGc4JUVKIkMyFQBfPYy3rxWAq4ZDm9OdAnDVAOM6FYCrBlRYTgXgqoAXGWeRXcBx1rGR2iX7IgYNVoRI1QjL0jS5IUatGw8Pamv76aVi9Lg5xTlu/7GNB1AAfKapoxKKKgBnCtRdTwXgTAGjXxWAMwUqsqkCcKZANTdVAM4U2OAEKABniJ/kcDy3hwG9iwRHWASlZb+rk5CSuswuM+QsmfYVO3LuE3bm9lK6iy6DpmhY9l+7T7wgSAxG4N/gwCQpsmvvyLkSrS6ZRoxL9NCW9uh0EWOc8sg2snf1eNaJ1BFHMsmU8zgurGqnVVJvFarbSjakTBqsdxD1YZE+lf5j1C9LCGBOayvm7N/Ay2rqdxwV389eVWn2F0XFpMZJchWnu3H8CGcbxxvzQndF6azx7wBO1eo0FclFu+ye6pyYh04RNvlZk8vKm39DcGWFMxFntTjN8RCalO+4XLuKLruV7ju7Ma4TzP8JJl0PI2ILR+Rm8e8R7vg8d1ScTUNZEk5yFN+US5v540CgL5/n3IbjGrQYW2qM/qy/n6H3cfU84Vf95s8uUwFfioAm0t7d2YXV4zTHw+jcpIkudUUHM8cYHXCT3I2gos8do8tneWfhr0v5Sc23x3xDTx+zOv2E64on/2gZ/lOKCS5eQ+LHib1BIK/WgoaqjguX/fuUaXB7HFuQu47WZEJ5+R0hkTDd664adWHPwplFsberkLnolbyw4adMjEF/kuMedVf1bfwuQ11jxIsZ5uhg31Zk9huNSObYDwsD2ENSCwPYnpEPyL/0FRfYIyCWfrw3For3xq0H2G2ADKx0oYwQeMxfj+jgc1xbF99d5C5bpxvzcp+YrLFzSK0ps9OI3SabjljkEwd/NYwFYXKDHmA3B6YH6wFnDkwO1gPOHDDKXg84e4zDaz3gTMHv7cGwcAlFNYN4I+mWIhHR+oLX7qYOUWtde2BXlH3cuKVBReLVA+xVhaLu4+oBVxXIHdMDrip4IAaoUQ+YoqwH2OsCWYF6wFUFctL0gKsGek8ipt0lRa0H9PI6r/Us4ayC1H6pwXwD9JCdZbQC4XKjc5uE7JFbLeeKgwjBeLlUrD8ZfJNk2YWcsvtFCEVR7Ij9Jff+ub1/yefpuedpYR4xpoqHoCTmRPLilWqhCFm9cyf5bNCLCwQul/4z+cfDiE4Vd9c5tS4MRdHrvpAQbO4HbIAoZkBdHbYBnAnCaJQQYDgCtiaNOM4ebrysZBDYE7vlutjO7IFEDnmzs6GUPVO0hagFxjZAlCoCOR9dD7g6wKa4wAZwVcB6N3rA2QOdpzu/JxfadWPw/wmaXnyIoXzLM33JC+8p+ouesr/sqXqsnqxro2xkbgbGYNq2dJP0Gp1EUnqv0ov0yjXnk+36UjXZ1LAg+W0PE0VNs0e23Y0i8zkR4Tx8IFasx8gFsA5CinsyYz1YAEI43D1LiLiK6FMu04/Xgiu0Ipg2wfwEJWPBiyw6KJ6jAJDxsJ2sEr7nxw+nhVdNb21Vd0X/Y6fBcyN7UDnG8LvILwEtFbM8C8xzqZzVQbWa7aX6bKDllbrtAT3BvM5SZxtaad9o0Z9bBWtxtxlSQGBM0CfJnwRDL9WP26DIxV1KTMvoLbmnVntIpU24BSdfGSGqFDupLLm40Ry8eiWQhjU0RIyManV28KBzvA3e3xb7mP3B1d9O+7j90u1sPOelx9nM3Cw9z2bndul1Njd79A2WEdR1GAiHoWN3PR+lb4f2Ifmz0aruxpPH5nc09G2YtBXexpGcJ9J1OLynfntgHCXEWkt1Xdmj5dmOEjwQLkwycs/rKp6fOWYStmYJCZcnxnPapvujZpyU/BcHpS6V/vRMnrCAOXbVDLf/MKUh4V3kGILunrJvSSTPIlbi7iY2qdBBdtsxbsOzC0O7mZyQ3C7KrI5zHG4Jv2XkmveRZtFv8tgCmhHLLJNL0JEtAUlemPSLEPozPtNykIqaFg4bIlBK/GS3jt9ayogdF1Rvfn2ooMR04Vn8bytAQdHjwsIoLCFiusHtCCvfdJVa9l+E2MXj7jp2I3PPQN+XpdvKORlKPBjcrqAt9v8BRkxPrTG9sxPUDex+23TwpCJ/t9SLY7lNnlt5+aSy2BgBKl4k6VnXoYkl31uJEnL9IoQ2bpH/ihL50D1NJ/Ley2XXf7eKU4Wo7Blkpk3/nmQAV/xO5liwhqa/pcacyZyeC70+5p97Fu3/Vhzw0S0r+yNrzUVth/TYN5+mjOf+oFRYM750SuPz4eVWmgz7XMVq2e5NtjqTLRWYApM3iQDtNrEUJ8LKSXmQKwYrHuVBLg1RNbMX2v7V1bp/tb7pqkmRutMwifxNaDvFo7ABWd0gD2IxSZBVCfIgZwLOtc+D3CsQthHNUcvTe2+JwBQWgiqvIeB1gjV4xOQi/ZQIhBwXzJyfm/6l02sO1tDPTf9Qco/AjXI//UQfje1igf8cT4WxaU0br3jS3l0s3n3Hdu47N8qbqb7CSat3U83TlJiX2gS3PE9SJkbgXI1Lwr74BXrRqBi3K6nVf5jmxfgPcURR4rZHeG+OFCs1haRwy1j6NElvZg2G0UynqTSz2m6lR4Hea0Fb2/QI4X5EMNo+CoXfIUF/+9j+Hxe5CzbLLtwcdtHNumjuw6zC9P8JgsoseIP449eeM9G11vjYNfBjNGBxW08hMWHTt4pfOPcxQsK2SDU++Lezj2FiHHD2e+2DZEFU5zzEh5tFb4rzBwOvu+XOzVuf+lljGyjZ6P0lrKmaNGYdDK8QVljMx8/xkn9nQLZdhMeBY4i7sMqCr2lLNLKh1CUR5c3QWFube66+5L7MnRwOQeygKFD7xJfhUPhsn3CpS/my0vLWNkFU4wRqm3Bpl3BrmHAdKIUmaJ/qP3P6EkxSZnXSK/xLse2TvLVPQNukv4Ia1m7GbYAE+QMkYKDEVz3VVhWF0PYJAtsnpvYpuEZJP3LWsO4hpLdOEDY4ghscAYMjYHAEDJvQKMMmYHgE8UMkieETN9rgqf6jdFhfm8fa2Zf574c/3t800x+v0l/1bTXXD8R6OnpTTP3Gp82sKHBRFLOXfB8xVStsP0efYl2ilBaM8jwkvUAdEuFpNTkEYY2niLemgbBo/acIxRsXB55TD+p+kahMbXufESU0aSTHfE0AguGiz7xGBYLlDT4IzClMAPEKVklkdSuyuP8Ksqvxe8RrMIdyguJHTJn3Ad7C/AHwYC248IX8cElO9c+YhEldbbCXEslQwI8VD7u1ZxT91aklraXGKcz2LBK6yD0GUnbZGRta7u8pGY26v8lsVuaGvKCeb9YQURkqzRGVhoNitfBRYuaWh/7qTbd53HEiZFCobz8DszSt8xeTUOQUn35xwY111ieXNDSj4pk9JxnKmjD0tw55H7LNl9g62zLfAtaf03LF9FduaTiK/EM9CGNL1Y8TIgb2Lw9B2ZZTNiS+YBd4d8x2OlgtNOGTKfz+oP7XUMdxhhX0UHQRVc+mNh7+r7LnLS+JPvyaOQcKTsAKrwvZxMyQkJU3KjWfl6iohkLy570JPd0f38Rf/AaQQ4+JvBL4UXELHR7yC55HEMUCXCMZP/ucgc53XIh8ygMZ+UcVm8uOEJXsT70WoFQlVwDGgNv16x/8N/6qiQF3n+cd0XUIL9Ociwc5IpWsC33e+STunP++JITQe1MZqlLOHnGA8gXg/bzEHIWPAzDP4vOcrzx9N8kxdAE=", "base64")).toString();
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
