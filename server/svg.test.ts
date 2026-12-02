import { test } from 'bun:test'
import assert from 'node:assert/strict'

import type { DiagramFiles } from '../src/diagram/format.ts'
import { renderSvg } from './svg.ts'

const changedEdgePattern = /data-edge="a-&gt;b"[^>]+stroke="#60a5fa"/u
const unchangedEdgePattern = /data-edge="b-&gt;c"[^>]+stroke="#64748b"/u
const unsupportedMarkupPattern =
  /Changed operations|data-before=|data-after=|foreignObject|<script/u
const removedEdgePattern =
  /data-edge="app-&gt;migrate"[^>]+stroke="#f6459d"[^>]+stroke-dasharray="5 4"/u
const addedFirstHopPattern = /data-edge="app-&gt;seed"[^>]+stroke="#40c1ac"[^>]+class="flow"/u
const addedSecondHopPattern = /data-edge="seed-&gt;migrate"[^>]+stroke="#40c1ac"[^>]+class="flow"/u
const shortenedLabelPattern = /class="edge-label">replicates every order to t…<\/text>/u

const files = (source: string): DiagramFiles => ({
  name: 'comparison',
  source,
  layout: {},
  notes: '',
  marks: [],
})

test('shows the same visible change legend in every comparison layout', () => {
  for (const layout of ['flow', 'architecture', 'sequence']) {
    const before = files(`# layout: ${layout}\na: A\nb: B\nc: C\na => b: Before\nb => c: Stable\n`)
    const after = files(`# layout: ${layout}\na: A\nb: B\nc: C\na => b: After\nb => c: Stable\n`)
    const svg = renderSvg(after, before)
    for (const label of ['Added', 'Changed', 'Removed', 'Unchanged']) {
      assert.ok(svg.includes(`class="legend-label">${label}</text>`), `${layout}: ${label}`)
    }
    assert.match(svg, changedEdgePattern)
    assert.match(svg, unchangedEdgePattern)
    assert.doesNotMatch(svg, unsupportedMarkupPattern)
  }
})

test('separates a removed direct dependency from an added two-hop architecture chain', () => {
  const before = files(
    '# layout: architecture\napp: Application\nmigrate: Migration job\napp => migrate: Depends on\n',
  )
  const after = files(
    '# layout: architecture\napp: Application\nseed: Seed job\nmigrate: Migration job\napp => seed: Depends on\nseed => migrate: Depends on\n',
  )
  const svg = renderSvg(after, before)
  const paths = [...svg.matchAll(/<path data-edge="([^"]+)" d="([^"]+)"/gu)].map((match) => ({
    id: match[1],
    // Corners are rounded: a Q's control point is the corner.
    points: [...match[2]!.matchAll(/[MLQ](-?[\d.]+),(-?[\d.]+)/gu)].map((point) => [
      Number(point[1]),
      Number(point[2]),
    ]),
  }))
  const labels = [
    ...svg.matchAll(
      /<rect data-label="([^"]+)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/gu,
    ),
  ].map((match) => ({
    id: match[1],
    x: Number(match[2]),
    y: Number(match[3]),
    width: Number(match[4]),
    height: Number(match[5]),
  }))
  assert.equal(paths.length, 3)
  assert.equal(labels.length, 3)
  for (const id of ['app-&gt;seed', 'seed-&gt;migrate']) {
    const path = paths.find((candidate) => candidate.id === id)!
    const label = labels.find((candidate) => candidate.id === id)!
    assert.ok(path.points.every(([, y]) => y === path.points[0]![1]))
    // Above its line rather than on it, joined to it by a leader.
    assert.ok(label.y + label.height < path.points[0]![1]!)
    assert.ok(svg.includes(`V${label.y + label.height / 2}"`))
    assert.ok(label.x > Math.min(...path.points.map(([x]) => x!)))
    assert.ok(label.x + label.width < Math.max(...path.points.map(([x]) => x!)))
  }
  const removed = labels.find((label) => label.id === 'app-&gt;migrate')!
  for (const added of labels.filter((label) => label !== removed)) {
    assert.ok(removed.y >= added.y + added.height + 16)
  }
  assert.match(svg, removedEdgePattern)
  assert.match(svg, addedFirstHopPattern)
  assert.match(svg, addedSecondHopPattern)
})

test('shortens long labels and keeps the full text in their tooltip', () => {
  const label = 'replicates every order to the reporting warehouse'
  const svg = renderSvg(files(`# layout: architecture\na: A\nb: B\na -> b: ${label}\n`))
  assert.match(svg, shortenedLabelPattern)
  assert.ok(svg.includes(`<title>${label}</title>`))
})

test('presents two identical versions as one diagram', () => {
  const source = '# layout: architecture\na: A\nb: B\na -> b: calls\n'
  const svg = renderSvg(files(source), { ...files(source), name: 'same' })
  assert.equal(svg, renderSvg(files(source)))
})
