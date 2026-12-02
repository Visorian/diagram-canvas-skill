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
var Sn = (e, n, t) => (n in e) ? Te(e, n, { enumerable: true, configurable: true, writable: true, value: t }) : e[n] = t;
var Mn = (e, n) => {
  for (var t in n)
    Te(e, t, { get: n[t], enumerable: true });
};
var je = (e, n, t) => Sn(e, typeof n != "symbol" ? n + "" : n, t);
var ie = {};
Mn(ie, { Graph: () => T, alg: () => H });
var Pn = Object.defineProperty;
var Se = (e, n) => {
  for (var t in n)
    Pn(e, t, { get: n[t], enumerable: true });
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
    let d = Fn(this._isDirected, o, i, s);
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
function Fn(e, n, t, r) {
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
var Dn = {};
Se(Dn, { read: () => Bn, write: () => An });
function An(e) {
  let n = { options: { directed: e.isDirected(), multigraph: e.isMultigraph(), compound: e.isCompound() }, nodes: Vn(e), edges: Yn(e) }, t = e.graph();
  return t !== undefined && (n.value = structuredClone(t)), n;
}
function Vn(e) {
  return e.nodes().map((n) => {
    let t = e.node(n), r = e.parent(n), o = { v: n };
    return t !== undefined && (o.value = t), r !== undefined && (o.parent = r), o;
  });
}
function Yn(e) {
  return e.edges().map((n) => {
    let t = e.edge(n), r = { v: n.v, w: n.w };
    return n.name !== undefined && (r.name = n.name), t !== undefined && (r.value = t), r;
  });
}
function Bn(e) {
  let n = new Q(e.options);
  return e.value !== undefined && n.setGraph(e.value), e.nodes.forEach((t) => {
    n.setNode(t.v, t.value), t.parent && n.setParent(t.v, t.parent);
  }), e.edges.forEach((t) => {
    n.setEdge({ v: t.v, w: t.w, name: t.name }, t.value);
  }), n;
}
var H = {};
Se(H, { CycleException: () => K, bellmanFord: () => Me, components: () => zn, dijkstra: () => J, dijkstraAll: () => $n, findCycles: () => Un, floydWarshall: () => Kn, isAcyclic: () => Zn, postorder: () => nt, preorder: () => tt, prim: () => rt, shortestPaths: () => ot, tarjan: () => Fe, topsort: () => De });
var Wn = () => 1;
function Me(e, n, t, r) {
  return Xn(e, String(n), t || Wn, r || function(o) {
    var i;
    return (i = e.outEdges(o)) != null ? i : [];
  });
}
function Xn(e, n, t, r) {
  let o = {}, i, s = 0, a = e.nodes(), l = function(c) {
    let f = o[c.v], h = o[c.w];
    if (!f || !h)
      return;
    let g = t(c);
    f.distance + g < h.distance && (o[c.w] = { distance: f.distance + g, predecessor: c.v }, i = true);
  }, u = function() {
    a.forEach(function(c) {
      r(c).forEach(function(f) {
        let h = f.v === c ? f.v : f.w, g = h === f.v ? f.w : f.v;
        l({ v: h, w: g });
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
function zn(e) {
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
var Hn = () => 1;
function J(e, n, t, r) {
  let o = function(i) {
    var s;
    return (s = e.outEdges(i)) != null ? s : [];
  };
  return qn(e, String(n), t || Hn, r || o);
}
function qn(e, n, t, r) {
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
function $n(e, n, t) {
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
function Un(e) {
  return Fe(e).filter(function(n) {
    var t;
    let r = n[0];
    return r ? n.length > 1 || n.length === 1 && ((t = e.outEdges(r, r)) != null ? t : []).length > 0 : false;
  });
}
var Jn = () => 1;
function Kn(e, n, t) {
  return Qn(e, n || Jn, t || function(r) {
    var o;
    return (o = e.outEdges(r)) != null ? o : [];
  });
}
function Qn(e, n, t) {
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
function De(e) {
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
function Zn(e) {
  try {
    De(e);
  } catch (n) {
    if (n instanceof K)
      return false;
    throw n;
  }
  return true;
}
function et(e, n, t, r, o) {
  Array.isArray(n) || (n = [n]);
  let i = (a) => {
    var l;
    return (l = e.isDirected() ? e.successors(a) : e.neighbors(a)) != null ? l : [];
  }, s = {};
  return n.forEach(function(a) {
    if (!e.hasNode(a))
      throw new Error("Graph does not have node: " + a);
    o = Ae(e, a, t === "post", s, i, r, o);
  }), o;
}
function Ae(e, n, t, r, o, i, s) {
  return n in r || (r[n] = true, t || (s = i(s, n)), o(n).forEach(function(a) {
    s = Ae(e, a, t, r, o, i, s);
  }), t && (s = i(s, n))), s;
}
function Ve(e, n, t) {
  return et(e, n, t, function(r, o) {
    return r.push(o), r;
  }, []);
}
function nt(e, n) {
  return Ve(e, n, "post");
}
function tt(e, n) {
  return Ve(e, n, "pre");
}
function rt(e, n) {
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
function ot(e, n, t, r) {
  return it(e, n, t, r != null ? r : (o) => {
    var i;
    return (i = e.outEdges(o)) != null ? i : [];
  });
}
function it(e, n, t, r) {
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
  return o === 0 || Math.abs(i) * s > Math.abs(o) * a ? (i < 0 && (a = -a), l = a * o / i, u = a) : (o < 0 && (s = -s), l = s, u = s * i / o), { x: t + l, y: r + u };
}
function P(e) {
  let n = D(de(e) + 1).map(() => []);
  return e.nodes().forEach((t) => {
    let r = e.node(t), o = r.rank;
    o !== undefined && (n[o] || (n[o] = []), n[o][r.order] = t);
  }), n;
}
function Be(e) {
  let n = e.nodes().map((r) => {
    let o = e.node(r).rank;
    return o === undefined ? Number.MAX_VALUE : o;
  }), t = S(Math.min, n);
  e.nodes().forEach((r) => {
    let o = e.node(r);
    Object.hasOwn(o, "rank") && (o.rank -= t);
  });
}
function We(e) {
  let n = e.nodes().map((s) => e.node(s).rank).filter((s) => s !== undefined), t = S(Math.min, n), r = [];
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
function st(e, n = Xe) {
  let t = [];
  for (let r = 0;r < e.length; r += n) {
    let o = e.slice(r, r + n);
    t.push(o);
  }
  return t;
}
var Xe = 65535;
function S(e, n) {
  if (n.length > Xe) {
    let t = st(n);
    return e(...t.map((r) => e(...r)));
  } else
    return e(...n);
}
function de(e) {
  let t = e.nodes().map((r) => {
    let o = e.node(r).rank;
    return o === undefined ? Number.MIN_VALUE : o;
  });
  return S(Math.max, t);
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
var at = 0;
function $(e) {
  let n = ++at;
  return e + ("" + n);
}
function D(e, n, t = 1) {
  n == null && (n = e, e = 0);
  let r = (i) => i < n;
  t < 0 && (r = (i) => n < i);
  let o = [];
  for (let i = e;r(i); i += t)
    o.push(i);
  return o;
}
function W(e, n) {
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
var V = "\x00";
function ee(e, n, t) {
  var u, d, c, f, h, g;
  if (!(e && n && t && n.dummy === "edge" && t.dummy === "edge" && n.edgeObj && t.edgeObj && e[n.edgeObj.v] && e[t.edgeObj.v] && e[n.edgeObj.w] && e[t.edgeObj.w]))
    return 0;
  let r = true;
  n.edgeObj.w === t.edgeObj.w && (r = false);
  let o = r ? (d = (u = e[n.edgeObj.v]) == null ? undefined : u.rank) != null ? d : NaN + 1 : (f = (c = e[n.edgeObj.w]) == null ? undefined : c.rank) != null ? f : NaN - 1, i = Object.entries(e).find((m) => {
    var L, y;
    return ((L = m[1].edgeObj) == null ? undefined : L.v) === n.edgeObj.v && ((y = m[1].edgeObj) == null ? undefined : y.w) === n.edgeObj.w && m[1].rank === o;
  }), s = Object.entries(e).find((m) => {
    var L, y;
    return ((L = m[1].edgeObj) == null ? undefined : L.v) === t.edgeObj.v && ((y = m[1].edgeObj) == null ? undefined : y.w) === t.edgeObj.w && m[1].rank === o;
  });
  if (!i || !s)
    return 0;
  let a = (h = i[1].order) != null ? h : NaN, l = (g = s[1].order) != null ? g : NaN;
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
      n.push(JSON.stringify(r, dt)), r = r._prev;
    return "[" + n.join(", ") + "]";
  }
};
function qe(e) {
  e._prev._next = e._next, e._next._prev = e._prev, delete e._next, delete e._prev;
}
function dt(e, n) {
  if (e !== "_next" && e !== "_prev")
    return n;
}
var $e = ce;
var lt = () => 1;
function be(e, n) {
  if (e.nodeCount() <= 1)
    return [];
  let t = ct(e, n || lt);
  return ut(t.graph, t.buckets, t.zeroIdx).flatMap((o) => e.outEdges(o.v, o.w) || []);
}
function ut(e, n, t) {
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
function ct(e, n) {
  let t = new T, r = 0, o = 0;
  e.nodes().forEach((a) => {
    t.setNode(a, { v: a, in: 0, out: 0 });
  }), e.edges().forEach((a) => {
    let l = t.edge(a.v, a.w) || 0, u = n(a), d = l + u;
    t.setEdge(a.v, a.w, d);
    let c = t.node(a.v), f = t.node(a.w);
    o = Math.max(o, c.out += u), r = Math.max(r, f.in += u);
  });
  let i = ft(o + r + 3).map(() => new $e), s = r + 1;
  return t.nodes().forEach((a) => {
    he(i, s, t.node(a));
  }), { graph: t, buckets: i, zeroIdx: s };
}
function he(e, n, t) {
  var r, o, i;
  t.out ? t.in ? (i = e[t.out - t.in + n]) == null || i.enqueue(t) : (o = e[e.length - 1]) == null || o.enqueue(t) : (r = e[0]) == null || r.enqueue(t);
}
function ft(e) {
  let n = [];
  for (let t = 0;t < e; t++)
    n.push(t);
  return n;
}
function Ue(e, n) {
  (e.graph().acyclicer === "greedy" ? be(e, r(e)) : ht(e, n != null ? n : null)).forEach((o) => {
    let i = e.edge(o);
    e.removeEdge(o), i.forwardName = o.name, i.reversed = true, e.setEdge(o.w, o.v, i, $("rev"));
  });
  function r(o) {
    return (i) => o.edge(i).weight;
  }
}
function ht(e, n) {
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
      Object.hasOwn(r, d.w) || ((c = n.node(l)) == null ? undefined : c.rank) > ((f = n.node(d.w)) == null ? undefined : f.rank) && bt(e, d.w, d) ? t.push(d) : s(d.w);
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
function bt(e, n, t) {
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
  e.graph().dummyChains = [], e.edges().forEach((n) => pt(e, n));
}
function pt(e, n) {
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
    let i = e.outEdges(r), s = i ? i.map((l) => l == null ? Number.POSITIVE_INFINITY : t(l.w) - e.edge(l).minlen) : [], a = S(Math.min, s);
    return a === Number.POSITIVE_INFINITY && (a = 0), o.rank = a;
  }
  e.sources().forEach(t);
}
function A(e, n) {
  return e.node(n.w).rank - e.node(n.v).rank - e.edge(n).minlen;
}
var ne = Et;
function Et(e) {
  let n = new T({ directed: false }), t = e.nodes();
  if (t.length === 0)
    throw new Error("Graph must have at least one node");
  let r = t[0], o = e.nodeCount();
  n.setNode(r, {});
  let i, s;
  for (;Lt(n, e) < o && (i = yt(n, e), !!i); )
    s = n.hasNode(i.v) ? A(e, i) : -A(e, i), wt(n, e, s);
  return n;
}
function Lt(e, n) {
  function t(r) {
    let o = n.nodeEdges(r);
    o && o.forEach((i) => {
      let s = i.v, a = r === s ? i.w : s;
      !e.hasNode(a) && !A(n, i) && (e.setNode(a, {}), e.setEdge(r, a, {}), t(a));
    });
  }
  return e.nodes().forEach(t), e.nodeCount();
}
function yt(e, n) {
  return n.edges().reduce((r, o) => {
    let i = Number.POSITIVE_INFINITY;
    return e.hasNode(o.v) !== e.hasNode(o.w) && (i = A(n, o)), i < r[0] ? [i, o] : r;
  }, [Number.POSITIVE_INFINITY, null])[1];
}
function wt(e, n, t) {
  e.nodes().forEach((r) => n.node(r).rank += t);
}
var { preorder: Nt, postorder: Gt } = H;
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
  let t = Gt(e, e.nodes());
  t = t.slice(0, t.length - 1), t.forEach((r) => vt(e, n, r));
}
function vt(e, n, t) {
  let o = e.node(t).parent, i = e.edge(t, o);
  i.cutvalue = nn(e, n, t);
}
function nn(e, n, t) {
  let o = e.node(t).parent, i = true, s = n.edge(t, o), a;
  s || (i = false, s = n.edge(o, t)), a = s.weight;
  let l = n.inEdges(t) || [], u = n.outEdges(t) || [], d = l.length, c = d + u.length;
  for (let f = 0;f < c; f++) {
    let h = f < d ? l[f] : u[f - d], g = h.v === t;
    if (f >= d && h.w === t)
      continue;
    let m = g ? h.w : h.v;
    if (m !== o) {
      let L = g === i, y = n.edge(h).weight;
      a += L ? y : -y;
      let b = e.edge(t, m);
      if (b) {
        let p = b.cutvalue;
        a += L ? -p : p;
      }
    }
  }
  return a;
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
  return i.lim > s.lim && (a = s, l = true), n.edges().filter((d) => l === Ze(e, e.node(d.v), a) && l !== Ze(e, e.node(d.w), a)).reduce((d, c) => A(n, c) < A(n, d) ? c : d);
}
function sn(e, n, t, r) {
  let { v: o, w: i } = t;
  e.removeEdge(o, i), e.setEdge(r.v, r.w, {}), pe(e), ge(e, n), kt(e, n);
}
function kt(e, n) {
  let t = e.nodes().find((o) => !e.node(o).parent);
  if (!t)
    return;
  let r = Nt(e, [t]);
  r = r.slice(1), r.forEach((o) => {
    let s = e.node(o).parent, a = n.edge(o, s), l = false;
    a || (a = n.edge(s, o), l = true), n.node(o).rank = n.node(s).rank + (l ? a.minlen : -a.minlen);
  });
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
  return e.children(V).forEach(r), n;
}
function un(e) {
  let n = M(e, "root", {}, "_root"), t = Rt(e), r = Object.values(t), o = S(Math.max, r) - 1, i = 2 * o + 1;
  e.graph().nestingRoot = n, e.edges().forEach((a) => e.edge(a).minlen *= i);
  let s = It(e) + 1;
  e.children(V).forEach((a) => {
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
    let h = e.node(f), g = h.borderTop ? h.borderTop : f, m = h.borderBottom ? h.borderBottom : f, L = h.borderTop ? r : 2 * r, y = g !== m ? 1 : o - ((b = i[s]) != null ? b : 0) + 1;
    e.setEdge(l, g, { weight: L, minlen: y, nestingEdge: true }), e.setEdge(m, u, { weight: L, minlen: y, nestingEdge: true });
  }), e.parent(s) || e.setEdge(n, l, { weight: 0, minlen: o + ((c = i[s]) != null ? c : 0) });
}
function Rt(e) {
  let n = {};
  function t(r, o) {
    let i = e.children(r);
    i && i.length && i.forEach((s) => t(s, o + 1)), n[r] = o;
  }
  return e.children(V).forEach((r) => t(r, 1)), n;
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
  e.children(V).forEach(n);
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
  let t = {}, r = e.nodes().filter((d) => !e.children(d).length), o = r.map((d) => e.node(d).rank), i = S(Math.max, o), s = D(i + 1).map(() => []);
  function a(d) {
    if (t[d])
      return;
    t[d] = true;
    let c = e.node(d);
    s[c.rank].push(d);
    let f = e.successors(d);
    f && [...f].sort((g, m) => u(g, m)).forEach(a);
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
    t += At(e, n[r - 1], n[r]);
  return t;
}
function At(e, n, t) {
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
  return Vt(r);
}
function Vt(e) {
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
  return n.filter((o) => !o.merged).map((o) => W(o, ["vs", "i", "barycenter", "weight"]));
}
function Yt(e, n) {
  let t = 0, r = 0;
  e.weight && (t += e.barycenter * e.weight, r += e.weight), n.weight && (t += n.barycenter * n.weight, r += n.weight), e.vs = n.vs.concat(e.vs), e.barycenter = t / r, e.weight = r, e.i = Math.min(n.i, e.i), n.merged = true;
}
function Ge(e, n, t, r, o) {
  let i = {}, s = null, a = null, l = o;
  typeof n == "boolean" ? (l = n, i = {}) : n && (i = n, s = t != null ? t : null, a = r != null ? r : null);
  let u = ze(e, (y) => Object.hasOwn(y, "barycenter")), d = u.lhs, c = u.rhs.sort((y, b) => b.i - y.i), f = [], h = 0, g = 0, m = 0;
  d.sort(Bt(a, s, !!l));
  for (let [y, b] of Object.entries(i)) {
    let p = d.findIndex((E) => E.vs[0] === y);
    d.splice(p + 1, 0, b);
  }
  m = Ln(f, c, m), d.forEach((y) => {
    m += y.vs.length, f.push(y.vs), h += y.barycenter * y.weight, g += y.weight, m = Ln(f, c, m);
  });
  let L = { vs: f.flat(1) };
  return g && (L.barycenter = h / g, L.weight = g), L;
}
function Ln(e, n, t) {
  let r;
  for (;n.length && (r = n[n.length - 1]).i <= t; )
    n.pop(), e.push(r.vs), t++;
  return t;
}
function Bt(e, n, t) {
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
  var y, b, p, E, w, k, _, O, j, R, I;
  let i = null, s = o;
  typeof r == "boolean" ? (s = r, i = null) : r !== undefined && (i = r);
  let a = e.children(n), l = e.node(n), u = l ? l.borderLeft : undefined, d = l ? l.borderRight : undefined, c = {};
  u && (a = a.filter((v) => v !== u && v !== d));
  let f = we(e, a);
  f.forEach((v) => {
    if (e.children(v.v).length) {
      let { result: x } = te(e, v.v, t, i, s);
      c[v.v] = x, Object.hasOwn(x, "barycenter") && Xt(v, x);
    }
  });
  let h = Ne(f, t);
  Wt(h, c);
  let g = {}, m = false;
  for (let v = 0;v < h.length; v++)
    for (let x = v + 1;x < h.length; x++)
      if (!(!h[v] || !h[x] || !((y = h[v]) != null && y.barycenter) || !((b = h[x]) != null && b.barycenter)) && ((p = h[v]) == null ? undefined : p.barycenter) === h[x].barycenter) {
        let G = (w = (E = h[v]) == null ? undefined : E.vs[0]) != null ? w : "", N = (_ = (k = h[x]) == null ? undefined : k.vs[0]) != null ? _ : "", C = e.node(G), B = e.node(N);
        if (C.dummy === "edge" && B.dummy === "edge" && ((O = C.edgeObj) == null ? undefined : O.v) === ((j = B.edgeObj) == null ? undefined : j.v) && ((R = C.edgeObj) == null ? undefined : R.w) === ((I = B.edgeObj) == null ? undefined : I.w))
          if (C.edgeLabel.reversed) {
            g[N] = h[v], h.splice(v, 1), v--;
            break;
          } else
            g[G] || (g[G] = h[x], h.splice(x, 1), x--);
        else
          m = true;
      }
  let L = Ge(h, g, i, e, s);
  if (u && d) {
    L.vs = [u, L.vs, d].flat(1);
    let v = e.predecessors(u);
    if (v && v.length) {
      let x = e.node(v[0]), G = e.predecessors(d), N = e.node(G[0]);
      Object.hasOwn(L, "barycenter") || (L.barycenter = 0, L.weight = 0), L.barycenter = (L.barycenter * L.weight + x.order + N.order) / (L.weight + 2), L.weight += 2;
    }
  }
  return Object.defineProperty(L, "result", { value: L, enumerable: false, configurable: true, writable: true }), Object.defineProperty(L, "usedBias", { value: m, enumerable: false, configurable: true, writable: true }), L;
}
function Wt(e, n) {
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
  let r = de(e), o = yn(e, D(1, r + 1), "inEdges"), i = yn(e, D(r, -1, -1), "outEdges"), s = Le(e, t);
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
      (f || d === u) && (i.slice(a, c + 1).forEach((g) => {
        let m = e.predecessors(g);
        m && m.forEach((L) => {
          let y = e.node(L), b = y.order;
          (b < s || h < b) && !(y.dummy && e.node(g).dummy) && Gn(t, L, g);
        });
      }), a = c + 1, s = h);
    }), i;
  }
  return n.length && n.reduce(r), t;
}
function $t(e, n) {
  let t = {};
  function r(a) {
    var l;
    return ((l = e.node(a)) == null ? undefined : l.dummy) === "border";
  }
  if (!e.nodes().some(r))
    return t;
  function i(a, l, u, d, c) {
    D(l, u).forEach((f) => {
      let h = a[f];
      if (h !== undefined && e.node(h).dummy) {
        let g = e.predecessors(h);
        g && g.forEach((m) => {
          if (m === undefined)
            return;
          let L = e.node(m);
          L.dummy && (L.order < d || L.order > c) && Gn(t, m, h);
        });
      }
    });
  }
  function s(a, l) {
    let u = -1, d = -1, c = 0;
    return l.forEach((f, h) => {
      if (r(f)) {
        let g = e.predecessors(f);
        if (g && g.length) {
          let m = g[0];
          if (m === undefined)
            return;
          d = e.node(m).order, i(l, c, h, u, d), c = h, u = d;
        }
      }
      i(l, c, l.length, d, a.length);
    }), l;
  }
  return n.length && n.reduce(s), t;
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
    let u = -1, d = -1, c = false, f = l, h = l.findIndex((g) => (o == null ? undefined : o.includes(g)) || Nn(g, e, o));
    h > 0 && (f = [l[h], ...l.slice(0, h), ...l.slice(h + 1)], c = true), f.forEach((g) => {
      var L;
      let m = r(g);
      if (m && m.length) {
        o != null && o.includes(g) && (m = m.filter((p) => Nn(p, e, o)));
        let y = m.sort((p, E) => {
          let w = a[p], k = a[E];
          return (w !== undefined ? w : 0) - (k !== undefined ? k : 0);
        }), b = (y.length - 1) / 2;
        for (let p = Math.floor(b), E = Math.ceil(b);p <= E; ++p) {
          let w = y[p];
          if (w === undefined)
            continue;
          let k = a[w];
          if (k !== undefined && s[g] === g && u < k && a[w] !== d && !Jt(t, g, w)) {
            let _ = i[w];
            _ !== undefined && (s[w] = g, s[g] = i[g] = _, u = k, c && (u = -1, d = (L = a[w]) != null ? L : -1, c = false));
          }
        }
      }
    });
  }), { root: i, align: s };
}
function Qt(e, n, t, r, o = false) {
  let i = {}, s = Zt(e, n, t, o), a = o ? "borderLeft" : "borderRight";
  function l(h, g) {
    let m = s.nodes().slice(), L = {}, y = m.pop();
    for (;y; ) {
      if (L[y])
        h(y);
      else {
        L[y] = true, m.push(y);
        for (let b of g(y))
          m.push(b);
      }
      y = m.pop();
    }
  }
  function u(h) {
    let g = s.inEdges(h);
    g ? i[h] = g.reduce((m, L) => {
      var p;
      let y = (p = i[L.v]) != null ? p : 0, b = s.edge(L);
      return Math.max(m, y + (b !== undefined ? b : 0));
    }, 0) : i[h] = 0;
  }
  function d(h) {
    let g = s.outEdges(h), m = Number.POSITIVE_INFINITY;
    g && (m = g.reduce((y, b) => {
      let p = i[b.w], E = s.edge(b);
      return Math.min(y, (p !== undefined ? p : 0) - (E !== undefined ? E : 0));
    }, Number.POSITIVE_INFINITY));
    let L = e.node(h);
    m !== Number.POSITIVE_INFINITY && L.borderType !== a && (i[h] = Math.max(i[h] !== undefined ? i[h] : 0, m));
  }
  function c(h) {
    return s.predecessors(h) || [];
  }
  function f(h) {
    return s.successors(h) || [];
  }
  return l(u, c), l(d, f), Object.keys(r).forEach((h) => {
    var m;
    let g = t[h];
    g !== undefined && (i[h] = (m = i[g]) != null ? m : 0);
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
  let t = Object.values(n), r = S(Math.min, t), o = S(Math.max, t);
  ["u", "d"].forEach((i) => {
    ["l", "r"].forEach((s) => {
      let a = i + s, l = e[a];
      if (!l || l === n)
        return;
      let u = Object.values(l), d = r - S(Math.min, u);
      s !== "l" && (d = o - S(Math.max, u)), d && (e[a] = X(l, (c) => c + d));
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
  return In(e, q, n), e;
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
function In(e, n, t) {
  var y;
  let r = e.nodes().filter((b) => e.children(b).length), o = {};
  r.forEach((b) => {
    let p = e.node(b);
    if (p && p.rankdir) {
      let E = new T({ multigraph: true, compound: true });
      E.setGraph({ rankdir: p.rankdir });
      let w = e.children(b);
      w.forEach((G) => {
        let N = { ...e.node(G) };
        E.setNode(G, N);
        let C = e.parent(G);
        C && C !== b && w.includes(C) && E.setParent(G, C);
      });
      let k = new Set;
      e.edges().forEach((G) => {
        let N = _n(e, G.v, b), C = _n(e, G.w, b);
        if (N === G.v && C === G.w)
          E.setEdge(G, { ...e.edge(G) });
        else if (N && C && N !== C) {
          let B = `${N}\x00${C}`;
          k.has(B) || (k.add(B), E.setEdge(N, C, { ...e.edge(G) }));
        }
      }), In(E, n, t);
      let _ = Rn(E);
      Cn(_, n, t, null), Tn(E, _);
      let O = 1 / 0, j = 1 / 0, R = -1 / 0, I = -1 / 0;
      E.nodes().forEach((G) => {
        if (G === b)
          return;
        let N = E.node(G);
        N && typeof N.x == "number" && typeof N.y == "number" && typeof N.width == "number" && typeof N.height == "number" && (O = Math.min(O, N.x - N.width / 2), R = Math.max(R, N.x + N.width / 2), j = Math.min(j, N.y - N.height / 2), I = Math.max(I, N.y + N.height / 2));
      }), (!isFinite(O) || !isFinite(j) || !isFinite(R) || !isFinite(I)) && (O = j = 0, R = I = 0);
      let v = R - O, x = I - j;
      o[b] = { minX: O, minY: j, maxX: R, maxY: I, width: v, height: x, offsetX: O, offsetY: j }, p._dagreClusterSubgraph = E;
    }
  });
  let i = [], s = (b) => {
    let p = [], E = (e.children(b) || []).filter((w) => w !== b);
    for (;E.length > 0; ) {
      let w = E.shift();
      p.push(w), (e.children(w) || []).filter((k) => k !== w).forEach((k) => E.push(k));
    }
    return p;
  }, a = new Map;
  r.forEach((b) => {
    let p = e.node(b);
    p && p.rankdir && o[b] && a.set(b, (e.children(b) || []).filter((E) => E !== b));
  });
  let l = new Set([...a.values()].flat()), u = new Map;
  a.forEach((b, p) => {
    l.has(p) || u.set(p, s(p));
  });
  let d = new Set([...u.values()].flat()), c = (b) => {
    for (let [p, E] of u)
      if (E.includes(b))
        return p;
    return b;
  }, f = [];
  e.edges().forEach((b) => {
    (d.has(b.v) || d.has(b.w)) && f.push({ edge: b, label: e.edge(b) });
  });
  let h = new Map;
  d.forEach((b) => {
    let p = e.parent(b);
    h.set(b, typeof p == "string" ? p : undefined);
  }), u.forEach((b, p) => {
    let E = e.node(p), w = [];
    b.forEach((O) => {
      let j = e.node(O);
      j && (w.push({ id: O, node: j, parent: h.get(O) }), e.removeNode(O));
    });
    let k = f.filter(({ edge: O }) => b.includes(O.v) || b.includes(O.w)), _ = o[p];
    E && (i.push({ clusterId: p, subgraph: E._dagreClusterSubgraph, bounds: _, children: b, removedNodes: w, removedEdges: k }), E.width = _.width, E.height = _.height);
  });
  let g = new Set;
  f.forEach(({ edge: b, label: p }) => {
    let E = c(b.v), w = c(b.w);
    if (E !== w && e.hasNode(E) && e.hasNode(w)) {
      let k = `${E}\x00${w}`;
      g.has(k) || (g.add(k), e.setEdge(E, w, { ...p, width: 0, height: 0 }));
    }
  });
  let m = Rn(e), L = Cn(m, n, t, (y = xn.get(e)) != null ? y : null);
  xn.set(e, L), Tn(e, m), g.forEach((b) => {
    let p = b.indexOf("\x00"), E = b.slice(0, p), w = b.slice(p + 1);
    e.hasEdge(E, w) && e.removeEdge(E, w);
  }), i.forEach(({ clusterId: b, subgraph: p, bounds: E, removedNodes: w, removedEdges: k }) => {
    var v, x;
    let _ = e.node(b), O = (v = _ == null ? undefined : _.x) != null ? v : 0, j = (x = _ == null ? undefined : _.y) != null ? x : 0, R = (E.minX + E.maxX) / 2, I = (E.minY + E.maxY) / 2;
    w.forEach(({ id: G, node: N, parent: C }) => {
      e.setNode(G, N), C !== undefined && e.setParent(G, C);
    }), k.forEach(({ edge: G, label: N }) => {
      e.setEdge(G, N);
    }), p.nodes().forEach((G) => {
      if (G === b)
        return;
      let N = p.node(G), C = e.node(G);
      C && N && typeof N.x == "number" && typeof N.y == "number" && (C.x = O + (N.x - R), C.y = j + (N.y - I));
    }), On(e, p, O - R, j - I), delete _._dagreClusterSubgraph;
  }), r.forEach((b) => {
    var w, k;
    let p = e.node(b), E = o[b];
    if (p && p.rankdir && p._dagreClusterSubgraph && E) {
      let _ = p._dagreClusterSubgraph, O = (w = p.x) != null ? w : 0, j = (k = p.y) != null ? k : 0, R = (E.minX + E.maxX) / 2, I = (E.minY + E.maxY) / 2;
      _.nodes().forEach((v) => {
        if (v === b)
          return;
        let x = _.node(v), G = e.node(v);
        if (G && x && typeof x.x == "number" && typeof x.y == "number") {
          let N = x.x - R, C = x.y - I;
          G.x = O + N, G.y = j + C;
        }
      }), On(e, _, O - R, j - I), delete p._dagreClusterSubgraph;
    }
  });
}
function On(e, n, t, r) {
  n.edges().forEach((o) => {
    if (!e.hasEdge(o))
      return;
    let i = n.edge(o), s = e.edge(o);
    s.points = i.points.map((a) => ({ x: a.x + t, y: a.y + r })), Object.hasOwn(i, "x") && (s.x = i.x + t, s.y = i.y + r);
  });
}
function Cn(e, n, t, r = null) {
  var l, u;
  let o = (t == null ? undefined : t.useDynamic) !== false, i = o && (l = r == null ? undefined : r.graph) != null ? l : null, s = o && (u = r == null ? undefined : r.rawNodes) != null ? u : null;
  n("    makeSpaceForEdgeLabels", () => hr(e)), n("    removeSelfEdges", () => Nr(e)), n("    acyclic", () => Ue(e, i)), n("    nestingGraph.run", () => un(e)), n("    rank", () => dn(Z(e))), n("    injectEdgeLabelProxies", () => br(e)), n("    removeEmptyRanks", () => We(e)), n("    nestingGraph.cleanup", () => fn(e)), n("    normalizeRanks", () => Be(e)), n("    assignRankMinMax", () => gr(e)), n("    removeEdgeLabelProxies", () => pr(e)), n("    normalize.run", () => Ke(e)), n("    parentDummyChains", () => ln(e)), n("    addBorderSegments", () => bn(e)), n("    order", () => re(e, t, s)), n("    insertSelfEdges", () => Gr(e)), n("    adjustCoordinateSystem", () => pn(e)), n("    position", () => kn(e, t.corePath)), n("    positionSelfEdges", () => vr(e));
  let a = JSON.parse(JSON.stringify(e._nodes));
  return n("    removeBorderNodes", () => wr(e)), n("    normalize.undo", () => Qe(e)), n("    fixupEdgeLabelCoords", () => Lr(e)), n("    undoCoordinateSystem", () => mn(e)), n("    translateGraph", () => mr(e)), n("    assignNodeIntersects", () => Er(e)), n("    reversePoints", () => yr(e)), n("    acyclic.undo", () => Je(e)), { graph: e, rawNodes: a };
}
function Tn(e, n) {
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
var jn = { width: 0, height: 0 };
var ur = ["minlen", "weight", "width", "height", "labeloffset"];
var cr = { minlen: 1, weight: 1, width: 0, height: 0, labeloffset: 10, labelpos: "r" };
var fr = ["labelpos"];
function Rn(e) {
  let n = new T({ multigraph: true, compound: true }), t = _e(e.graph());
  return n.setGraph(Object.assign({}, ar, xe(t, sr), W(t, dr))), e.nodes().forEach((r) => {
    let o = _e(e.node(r)), i = xe(o, lr);
    Object.keys(jn).forEach((a) => {
      i[a] === undefined && (i[a] = jn[a]);
    }), n.setNode(r, i);
    let s = e.parent(r);
    s !== undefined && n.setParent(r, s);
  }), e.edges().forEach((r) => {
    let o = _e(e.edge(r));
    n.setEdge(r, Object.assign({}, cr, xe(o, ur), W(o, fr)));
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
  return X(W(e, n), Number);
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
