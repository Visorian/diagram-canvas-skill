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
