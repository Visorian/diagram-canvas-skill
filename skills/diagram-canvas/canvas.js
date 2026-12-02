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
