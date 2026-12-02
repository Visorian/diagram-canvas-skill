import { computed, ref, shallowRef } from 'vue'

import { embedded, readOnly } from '../mode'
import {
  isDiagramFiles,
  isVersionFiles,
  isVersions,
  parseDiagram,
  partPattern,
  toDiagramFiles,
} from './format'
import type { DiagramFiles, Op, PartSuffix, Version, VersionFiles } from './format'

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === 'string')

async function request<T>(path: string, guard: (value: unknown) => value is T, init?: RequestInit) {
  const response = await fetch(`/__diagrams/${path}`, init)
  const body: unknown = await response.json()
  if (!response.ok || !guard(body)) {
    throw new Error(`/__diagrams/${path}: ${JSON.stringify(body)}`)
  }
  return body
}

// Earlier versions come from the git history of the diagrams folder.
const versions = async (name: string) =>
  await request(`${encodeURIComponent(name)}/versions`, isVersions)
const versionAt = async (name: string, version: string) =>
  await request(`${encodeURIComponent(name)}/at/${encodeURIComponent(version)}`, isVersionFiles)

// Another diagram of the folder, as a version to compare with.
const peek = async (name: string): Promise<VersionFiles | undefined> => {
  const { source, layout } = await request(encodeURIComponent(name), isDiagramFiles)
  return { ref: name, source, layout }
}

// Links point at a diagram with `?diagram=<name>`, next to other parameters such as `compare`.
function showInUrl(name: string) {
  const url = new URL(location.href)
  url.searchParams.set('diagram', name)
  history.replaceState(null, '', url)
}

function useStore() {
  const names = ref<string[]>([])
  const files = shallowRef<DiagramFiles>()
  const diagram = computed(() => parseDiagram(files.value?.source ?? ''))
  const layout = computed(() => files.value?.layout ?? {})
  return { names, files, diagram, layout }
}

// Canvas: every edit round-trips through the server and its files; file changes stream back.
function useServerDiagram() {
  const store = useStore()
  const { names, files } = store
  let latest = 0
  const accept = (next: DiagramFiles) => {
    if ((next.version ?? latest) < latest) {
      return
    }
    latest = next.version ?? latest
    files.value = next
  }

  async function open(name: string) {
    accept(await request(name, isDiagramFiles))
    showInUrl(name)
  }

  async function apply(ops: Op[]) {
    if (!files.value || ops.length === 0) {
      return
    }
    const body = JSON.stringify(ops)
    accept(await request(files.value.name, isDiagramFiles, { method: 'POST', body }))
  }

  new EventSource('/__events').addEventListener('message', (message) => {
    const event: unknown = typeof message.data === 'string' ? JSON.parse(message.data) : undefined
    if (typeof event !== 'object' || event === null) {
      return
    }
    if ('names' in event && isNames(event.names)) {
      names.value = event.names
    }
    if (
      'diagram' in event &&
      isDiagramFiles(event.diagram) &&
      event.diagram.name === files.value?.name
    ) {
      accept(event.diagram)
    }
  })

  void (async () => {
    names.value = await request('', isNames)
    const initial = new URLSearchParams(location.search).get('diagram') ?? names.value[0]
    if (initial !== undefined && initial !== '') {
      await open(initial)
    }
  })()

  return {
    ...store,
    open,
    apply,
    versions,
    versionAt,
    peek,
    load: async (_files: Iterable<File>) => {
      // The canvas reads its diagrams from the server.
    },
  }
}

// Viewer: diagrams are embedded in the page or come from files the user opens; nothing is written.
function useFileDiagram() {
  const store = useStore()
  const { names, files } = store
  let loaded = new Map<string, DiagramFiles>()

  function show(diagrams: DiagramFiles[], initial?: string | null) {
    loaded = new Map(diagrams.map((diagram) => [diagram.name, diagram]))
    names.value = [...loaded.keys()].toSorted()
    const known = initial !== undefined && initial !== null && initial !== '' && loaded.has(initial)
    void open(known ? initial : (names.value[0] ?? ''))
  }

  async function load(list: Iterable<File>) {
    const contents = await Promise.all(
      [...list].map(async (file) => [file.name, await file.text()] as const),
    )
    const parts = new Map<string, Partial<Record<PartSuffix, string>>>()
    for (const [fileName, content] of contents) {
      const [, name, suffix] = partPattern.exec(fileName) ?? []
      if (name !== undefined && suffix !== undefined) {
        parts.set(name, { ...parts.get(name), [suffix]: content })
      }
    }
    show(
      [...parts]
        .filter(([, part]) => part['.txt'] !== undefined)
        .map(([name, part]) => toDiagramFiles(name, part)),
    )
  }

  async function open(name: string) {
    files.value = loaded.get(name)
    // Links to a published page can point at one of its diagrams.
    if (files.value) {
      showInUrl(name)
    }
  }

  if (embedded !== undefined) {
    const diagrams: unknown = JSON.parse(embedded)
    if (Array.isArray(diagrams)) {
      show(
        diagrams.filter((diagram) => isDiagramFiles(diagram)),
        new URLSearchParams(location.search).get('diagram'),
      )
    }
  }

  return {
    ...store,
    open,
    apply: async (_ops: Op[]) => {
      // Nothing is written without a server.
    },
    // Without a server there is no history to compare with.
    versions: async (_name: string): Promise<Version[]> => [],
    versionAt: async (_name: string, _version: string): Promise<VersionFiles | undefined> =>
      undefined,
    peek: async (name: string): Promise<VersionFiles | undefined> => {
      const other = loaded.get(name)
      return other && { ref: name, source: other.source, layout: other.layout }
    },
    load,
  }
}

export const useDiagram = readOnly ? useFileDiagram : useServerDiagram
