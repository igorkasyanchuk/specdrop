// Renders a task as Markdown for AI agents. Input blocks are BlockNote JSON.

type Inline = { type: string; text?: string; href?: string; styles?: Record<string, unknown>; content?: Inline[]; props?: Record<string, any> }
export type Block = { type: string; props?: Record<string, any>; content?: Inline[] | { rows?: { cells: any[] }[] }; children?: Block[] }

// z: layer, higher on top; fill: a palette name (FILLS in web/diagram.tsx)
export type DiagramNode = {
  id: string; shape: string; label: string; sub?: string; tag?: string; accent?: boolean; fill?: string; x?: number; y?: number; w?: number; h?: number; z?: number
}
export type DiagramEdge = { id?: string; from: string; to: string; label?: string; dashed?: boolean; accent?: boolean; fromSide?: string; toSide?: string }
export type Diagram = { kind: string; nodes: DiagramNode[]; edges: DiagramEdge[] }

// Output diagrams come from anyone with the task link: keep only object nodes/edges, coerce every field to its type.
const text = (v: unknown) => (v == null || v === '' ? undefined : String(v).slice(0, 1000))
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const side = (v: unknown) => (['l', 'r', 't', 'b'].includes(v as string) ? (v as string) : undefined)
const objects = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, 1000) : []
export function normalizeDiagram(d: any): Diagram | null {
  if (!Array.isArray(d?.nodes)) return null
  const nodes = objects(d.nodes)
  const ids = new Set(nodes.map((n) => text(n.id)))
  let k = 0
  const fresh = () => { while (ids.has(`n${k}`)) k++; ids.add(`n${k}`); return `n${k}` }
  return {
    kind: String(d.kind ?? 'flowchart'),
    nodes: nodes.map((n) => ({
      id: text(n.id) ?? fresh(), shape: text(n.shape) ?? 'process', label: text(n.label) ?? '', sub: text(n.sub), tag: text(n.tag),
      accent: n.accent === true || undefined, fill: typeof n.fill === 'string' && /^[a-z]{1,16}$/.test(n.fill) ? n.fill : undefined,
      x: num(n.x), y: num(n.y), w: num(n.w), h: num(n.h), z: num(n.z),
    })),
    edges: objects(d.edges).filter((e) => text(e.from) && text(e.to)).map((e) => ({
      id: text(e.id), from: String(e.from), to: String(e.to), label: text(e.label),
      dashed: e.dashed === true || undefined, accent: e.accent === true || undefined, fromSide: side(e.fromSide), toSide: side(e.toSide),
    })),
  }
}

// Mind map output: a tree whose nodes may hold blocks (the owner opens a node in a side panel to read and edit them).
// Agents send each node's notes as Markdown `content` (converted here); only the owner's editor sends `blocks` (owner = true):
// block JSON from anyone with the link could carry links the editor would render.
export type MindNode = { id: string; label: string; blocks?: Block[]; children: MindNode[] }
const MIND_NODES = 500, MIND_DEPTH = 8
export function normalizeMindmap(root: unknown, owner = false): MindNode | null {
  if (!root || typeof root !== 'object' || Array.isArray(root)) return null
  const ids = new Set<string>()
  let k = 0
  const walk = (x: Record<string, unknown>, depth: number): MindNode => {
    let id = text(x.id)?.slice(0, 64)
    if (!id || ids.has(id)) { while (ids.has(`n${k}`)) k++; id = `n${k}` }
    ids.add(id)
    const node: MindNode = { id, label: text(x.label)?.replace(/\s+/g, ' ').trim() ?? '', children: [] }
    const blocks = owner && Array.isArray(x.blocks) ? objects(x.blocks) as Block[] : typeof x.content === 'string' ? markdownToBlocks(x.content.slice(0, 20_000)) : []
    if (blocks.length) node.blocks = blocks
    if (depth + 1 < MIND_DEPTH) for (const c of objects(x.children)) {
      if (ids.size >= MIND_NODES) break
      node.children.push(walk(c, depth + 1))
    }
    return node
  }
  return walk(root as Record<string, unknown>, 0)
}
// for agents: the tree as a nested list, each node's notes indented under it
export function mindmapOutline(n: MindNode, base: string, depth = 0): string {
  const pad = '  '.repeat(depth)
  // quoted, so a note's own list can't pass for child nodes
  const notes = n.blocks?.length ? blocksToMarkdown(n.blocks, base).split('\n').map((l) => `${pad}  > ${l}`.trimEnd()).join('\n') : ''
  return [`${pad}- ${n.label || '(untitled)'}`, ...(notes ? [notes] : []), ...n.children.map((c) => mindmapOutline(c, base, depth + 1))].join('\n')
}

export type Item = { id: number; kind: string; data: any; created_at: string }
export type Run = {
  id: string; status: string; summary: string; created_at: string; finished_at: string | null; last_activity_at?: string; stale?: boolean
  agent?: string | null; model?: string | null; tokens?: number | null; cost?: number | null
  input_tokens?: number | null; output_tokens?: number | null; items: Item[]
}
export type Task = {
  id: string; title: string; status: string; input: Block[]; template?: number; note?: number; snippet?: number; brainstorm?: number; makes_tasks?: number
  created_at: string; updated_at: string
}

function inline(content: Inline[] | undefined, base: string): string {
  if (!Array.isArray(content)) return ''
  return content.map((c) => {
    if (c.type === 'link') return `[${inline(c.content, base)}](${c.href?.startsWith('/') ? base + c.href : c.href})`
    if (c.type === 'mention') {
      const title = `@${String(c.props?.title || 'task').replace(/[\\[\]]/g, '\\$&')}`
      return c.props?.id ? `[${title}](${base}/t/${c.props.id})` : title
    }
    let t = c.text ?? ''
    if (!t) return t
    const s = c.styles ?? {}
    if (s.code) t = '`' + t + '`'
    if (s.bold) t = `**${t}**`
    if (s.italic) t = `_${t}_`
    if (s.strike) t = `~~${t}~~`
    return t
  }).join('')
}

export function diagramToText(d: Diagram): string {
  const name = new Map(d.nodes.map((n) => [n.id, n.label || n.id]))
  const wire = d.kind === 'wireframe'
  // a wireframe is a layout: back to front, each component under the one it sits on, with where it sits and how big it is
  const z = (n: DiagramNode) => Number(n.z) || 0 // spec diagrams aren't normalized
  const nodes = wire ? d.nodes.map((n, i) => [n, i] as const).sort(([a, i], [b, j]) => z(a) - z(b) || i - j).map(([n]) => n) : d.nodes
  const sized = (o: DiagramNode) => o.x != null && o.y != null && !!o.w && !!o.h
  const area = (o: DiagramNode) => o.w! * o.h!
  const kids = new Map<DiagramNode | undefined, DiagramNode[]>()
  nodes.forEach((n, i) => {
    // the smallest component behind it that holds all of it (a tie: the upper one). Diagrams saved before layers have no z
    // and list frames anywhere: a bigger one without z counts as behind
    let on: DiagramNode | undefined
    if (wire && sized(n)) nodes.forEach((o, j) => {
      if (o === n || !sized(o) || !(j < i || (o.z == null && area(o) > area(n)))) return
      if (o.x! <= n.x! && o.y! <= n.y! && o.x! + o.w! >= n.x! + n.w! && o.y! + o.h! >= n.y! + n.h! && (!on || area(o) <= area(on))) on = o
    })
    if (!kids.has(on)) kids.set(on, [])
    kids.get(on)!.push(n)
  })
  const lines = [`Diagram type: ${d.kind}`, wire ? 'Components, back to front (indented: sits on the one above), @ x,y w×h:' : 'Nodes:']
  const put = (n: DiagramNode, pad: string) => {
    const extra = [n.tag && `tag: ${n.tag}`, n.accent && 'highlighted', n.fill && `fill: ${n.fill}`].filter(Boolean).join(', ')
    const at = wire && n.x != null && n.y != null ? ` @ ${n.x},${n.y}${n.w && n.h ? ` ${n.w}×${n.h}` : ''}` : ''
    lines.push(`${pad}- [${n.shape}] ${n.label || n.id}${extra ? ` (${extra})` : ''}${at}`)
    if (n.sub) for (const l of n.sub.split('\n')) lines.push(`${pad}    ${l}`)
    for (const c of kids.get(n) ?? []) put(c, pad + '  ')
  }
  for (const n of kids.get(undefined) ?? []) put(n, '')
  if (d.edges.length) lines.push('Edges:')
  for (const e of d.edges) {
    const arrow = e.dashed ? '-->' : '->'
    lines.push(`- ${name.get(e.from) ?? e.from} ${arrow} ${name.get(e.to) ?? e.to}${e.label ? ` : ${e.label}` : ''}`)
  }
  return lines.join('\n')
}

function block(b: Block, depth: number, n: number, base: string): string {
  const pad = '  '.repeat(depth)
  const p = b.props ?? {}
  const text = inline(Array.isArray(b.content) ? b.content : undefined, base)
  const url = typeof p.url === 'string' && p.url.startsWith('/') ? base + p.url : p.url
  let out: string
  switch (b.type) {
    case 'heading': out = `${'#'.repeat(Math.min(6, (p.level ?? 1) + 2))} ${text}`; break
    case 'bulletListItem': out = `${pad}- ${text}`; break
    case 'numberedListItem': out = `${pad}${n}. ${text}`; break
    case 'checkListItem': out = `${pad}- [${p.checked ? 'x' : ' '}] ${text}`; break
    case 'quote': out = `> ${text}`; break
    case 'divider': out = '---'; break
    case 'codeBlock': out = '```' + (p.language ?? '') + '\n' + text + '\n```'; break
    case 'image': out = `![${p.caption || p.name || 'image'}](${url})`; break
    case 'file': case 'video': case 'audio': out = `Attachment: [${p.name || 'file'}](${url})${p.caption ? ` — ${p.caption}` : ''}`; break
    case 'table': {
      const rows = ((b.content as any)?.rows ?? []).map((r: any) =>
        '| ' + r.cells.map((c: any) => inline(Array.isArray(c) ? c : c.content, base).replace(/\|/g, '\\|')).join(' | ') + ' |')
      if (rows.length) rows.splice(1, 0, '|' + ' --- |'.repeat(rows[0].split(' | ').length))
      out = rows.join('\n'); break
    }
    case 'diagram': {
      let d: Diagram | null = null
      try { d = JSON.parse(p.data) } catch {}
      out = d ? '```text\n' + diagramToText(d) + '\n```' : ''
      if (p.png) out += `\nDiagram image: ${base}${p.png}`
      break
    }
    case 'sketch': {
      let texts: string[] = [], photo = false
      try { const d = JSON.parse(p.data); photo = !!d.bg; texts = d.shapes.filter((x: any) => x.t === 'text').map((x: any) => x.text) } catch {}
      out = p.png ? `Sketch (hand drawing${photo ? ' over a photo' : ''}): ${base}${p.png}` : ''
      if (out && texts.length) out += `\nText in sketch: ${texts.join(' · ')}`
      break
    }
    default: out = pad + text
  }
  const kids = childBlocks(b.children ?? [], depth + 1, base)
  return kids ? `${out}\n${kids}` : out
}

function childBlocks(blocks: Block[], depth: number, base: string): string {
  let n = 0
  return blocks.map((b) => block(b, depth, b.type === 'numberedListItem' ? ++n : (n = 0), base)).join('\n')
}

export function blocksToMarkdown(blocks: Block[], base = ''): string {
  let n = 0
  const parts: string[] = []
  let prev = ''
  for (const b of blocks) {
    const md = block(b, 0, b.type === 'numberedListItem' ? ++n : (n = 0), base)
    // list items stay tight, everything else separated by blank line
    if (parts.length && !(/ListItem$/.test(b.type) && /ListItem$/.test(prev))) parts.push('')
    parts.push(md)
    prev = b.type
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// Agent Markdown → editor inline content: **bold**, *italic*, ~~strike~~, `code`, [links](https://…), bare and <https://…> URLs, \escapes.
// Spans are capped at 500 chars so an unclosed marker can't make parsing quadratic.
// Link targets must be http(s), mailto: or a site path: block JSON reaches the editor, which renders them.
const INLINE = /\\([\\`*_~[\]()#>!|{}.+-])|`([^`]{1,500})`|!?\[([^\]]{0,500})\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+"[^"]*")?\s*\)|\*\*(.{1,500}?)\*\*|__(.{1,500}?)__|~~(.{1,500}?)~~|\*(?!\s)(.{1,500}?)\*|(?<!\w)_(?!\s)(.{1,500}?)_(?!\w)|<(https?:\/\/[^\s>]+)>|(https?:\/\/[^\s<]*[^\s<.,:;!?"')\]*_~])/g
const safeHref = (u: string) => /^(https?:\/\/|mailto:|\/(?![\/\\]))/i.test(u) ? u : ''
function inlineMd(s: string, styles: Record<string, true> = {}): Inline[] {
  const out: Inline[] = []
  const text = (t: string, st = styles) => {
    const prev = out[out.length - 1]
    if (!t) return
    if (prev?.type === 'text' && JSON.stringify(prev.styles) === JSON.stringify(st)) prev.text += t
    else out.push({ type: 'text', text: t, styles: { ...st } })
  }
  let last = 0
  for (const m of s.matchAll(INLINE)) {
    text(s.slice(last, m.index))
    last = m.index + m[0].length
    const [, esc, code, label, href, b1, b2, strike, i1, i2, auto = m[11]] = m
    if (esc) text(esc)
    else if (code) text(code, { ...styles, code: true })
    else if (href !== undefined) {
      const content = inlineMd(label || href, styles).flatMap((c) => c.type === 'link' ? c.content ?? [] : [c])
      if (safeHref(href)) out.push({ type: 'link', href, content })
      else for (const c of content) text(c.text!, c.styles as Record<string, true>)
    } else if (auto) out.push({ type: 'link', href: auto, content: [{ type: 'text', text: auto, styles: { ...styles } }] })
    else {
      const style = b1 || b2 ? 'bold' : strike ? 'strike' : 'italic'
      for (const c of inlineMd(b1 || b2 || strike || i1 || i2, { ...styles, [style]: true })) {
        if (c.type === 'text') text(c.text!, c.styles as Record<string, true>)
        else out.push(c)
      }
    }
  }
  text(s.slice(last))
  return out
}

const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim())

// what MAX_TASK_BLOCKS caps: every block, nested ones and table cells included
export const countBlocks = (bs: Block[]): number => bs.reduce((n, b) =>
  n + 1 + countBlocks(b.children ?? []) + ((b.content as any)?.rows ?? []).reduce((k: number, r: any) => k + (r.cells?.length ?? 0), 0), 0)

// Agent-written Markdown (CommonMark + GFM tables, task lists and strikethrough) → BlockNote blocks for tasks created over
// the API: headings, paragraphs (wrapped lines join), lists nested by indent, checklists, quotes, fenced code, tables,
// images (http(s) or /files/), --- dividers and inline styles/links. Raw HTML stays text.
// ponytail: line-based, not a full CommonMark parser (no setext headings, reference links or multi-paragraph list items)
export function markdownToBlocks(md: string): Block[] {
  const blocks: Block[] = []
  const raw = new Map<Block, string>()
  let list: { indent: number; b: Block }[] = []
  let open = null as Block | null // the paragraph, quote or list item that wrapped lines continue
  // a line ending in two spaces or \ breaks the line; otherwise wrapped lines join with a space
  const join = (b: Block, t: string, sep = ' ') => { const p = raw.get(b)!; raw.set(b, /( {2,}|\\)$/.test(p) ? p.replace(/( +|\\)$/, '') + '\n' + t : p + (p.endsWith('\n') ? '' : sep) + t) }
  const add = (type: string, text: string | null, props: Record<string, unknown> = {}, indent = -1) => {
    const b: Block = { type, props, children: [] }
    if (text !== null) raw.set(b, text)
    while (list.length && list[list.length - 1].indent >= indent) list.pop()
    if (indent >= 0 && list.length) list[list.length - 1].b.children!.push(b)
    else blocks.push(b)
    if (indent >= 0) list.push({ indent, b })
    else list = []
    open = type === 'paragraph' || type === 'quote' || /ListItem$/.test(type) ? b : null
    return b
  }
  const lines = md.replace(/\r/g, '').replace(/\t/g, '    ').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const indent = l.match(/^ */)![0].length
    const fence = l.match(/^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/)
    let m
    if (fence) {
      const code: string[] = []
      while (++i < lines.length && !lines[i].trimStart().startsWith(fence[1])) code.push(lines[i].slice(Math.min(indent, lines[i].match(/^ */)![0].length)))
      const b = add('codeBlock', null, { language: fence[2] || 'text' })
      b.content = code.length ? [{ type: 'text', text: code.join('\n'), styles: {} }] : []
    } else if (!l.trim()) open = null
    else if (/^ {0,3}([-*_])( *\1){2,} *$/.test(l)) add('divider', null)
    else if ((m = l.match(/^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/))) add('heading', m[2], { level: Math.min(3, m[1].length) })
    else if ((m = l.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+|$)(.*)/))) add('checkListItem', m[2], { checked: m[1] !== ' ' }, indent)
    else if ((m = l.match(/^\s*[-*+]\s+(.*)/))) add('bulletListItem', m[1], {}, indent)
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) add('numberedListItem', m[1], {}, indent)
    else if ((m = l.match(/^ {0,3}>\s?(.*)/))) {
      if (open?.type === 'quote') join(open, m[1], m[1].trim() ? ' ' : '\n')
      else add('quote', m[1])
    } else if ((m = l.match(/^\s*!\[([^\]]*)\]\(\s*<?((?:https?:\/\/|\/files\/)[^\s)>]+)>?\s*\)\s*$/))) add('image', null, { url: m[2], name: m[1], caption: m[1] })
    else if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && cells(lines[i + 1]).length === cells(l).length) {
      const rows = [cells(l)]
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]))
      i--
      const width = rows[0].length
      const b = add('table', null)
      b.content = { type: 'tableContent', headerRows: 1, rows: rows.map((r) => ({
        cells: Array.from({ length: width }, (_, k) => ({ type: 'tableCell', content: inlineMd(r[k] ?? '') })),
      })) } as Block['content']
    } else if (open) join(open, l.trimStart())
    else add('paragraph', l.trimStart(), {}, list.length && indent > 0 ? indent : -1)
  }
  for (const [b, t] of raw) b.content = inlineMd(t.trim())
  return blocks
}

// an in_progress run with no item or PATCH for this long shows as stale (db.ts getRuns)
// not a positive number (typo, '1h'): the default, since a NaN cutoff would break every task page
export const STALE_MINUTES = Number(process.env.STALE_MINUTES) > 0 ? Number(process.env.STALE_MINUTES) : 60

// context: the project's "agent context" (repo, stack, commands, rules), put in front of every spec of the project
// children: tasks created from this one, by title only (their ids are write keys)
export function taskToMarkdown(task: Task, runs: Run[], base: string, context = '', children: { title: string; status: string }[] = []): string {
  const api = `${base}/api/tasks/${task.id}`
  const lines = [
    `# ${task.title || 'Untitled task'}`,
    '',
    `Task ID: ${task.id}  `,
    `Status: ${task.status}  `,
    ...(task.brainstorm ? ['Type: brainstorm  '] : task.makes_tasks ? ['Outcome: tasks  '] : []),
    `Page: ${base}/t/${task.id}`,
    ...(context.trim() ? ['', '## Project context', '', context.trim()] : []),
    ...(task.brainstorm ? ['', '## Brainstorm', '',
      'This is a brainstorm, not a build task: explore the idea and post options. Don’t change code or open PRs unless the input asks for it.',
      '- Post alternatives as separate items, so the author can keep some and delete the rest: `markdown` write-ups, `html` mockups or landing pages (one self-contained page per option), `diagram`s.',
      '- Map the idea as a `mindmap` item. Every node can hold Markdown `content` (details, pros/cons, how it would work) that the author opens by clicking the node:',
      '  `{"kind":"mindmap","title":"Login page","root":{"label":"Login page","children":[{"label":"Magic link","content":"## How it works\\n...","children":[]}]}}`',
      '- Ask the author when the direction depends on them (audience, constraints, which option to take further): post a `question`, with `options` for quick answers they tap, and keep exploring while you wait.',
      '- The author edits the results (adds and removes nodes, deletes items) and turns the parts they like into tasks.'] : []),
    ...(task.makes_tasks && !task.brainstorm ? ['', '## Outcome: tasks', '',
      'The author wants tasks, not the work itself: split the input into one or more tasks and add each to this project as a draft. ' +
      'Don’t change code or open PRs unless the input asks for it.',
      `- Add each one: \`curl -s -X POST ${api}/tasks -H 'content-type: application/json' -d '{"title":"...","text":"Markdown spec"}'\` → \`{"id","url"}\`. ` +
      'It opens with a link back to this task, and this task lists it.',
      '- Write every spec so an agent can do it on its own, laid out in blocks, not one long paragraph: `## Goal`, `## Context`, `## Steps` as a `- [ ]` checklist ' +
      '(one item per step), `## How to verify`, and `## Depends on` when another task comes first; one idea per paragraph or list item, commands in fenced code.',
      '- Unsure how to split it (scope, order, what to leave out)? Ask the author with a `question` first.',
      '- Finish with a `markdown` item: the tasks you added (title and url) and why you split it that way.'] : []),
    '',
    '## Input',
    '',
    blocksToMarkdown(task.input, base) || '_(empty)_',
  ]
  const maps = runs.flatMap((r) => r.items).filter((i) => i.kind === 'mindmap' && i.data?.root)
  if (JSON.stringify(task.brainstorm ? [task.input, maps] : task.input).includes('"type":"mention"'))
    lines.push('', '_@links are other specdrop tasks given as context: read each one at its link (it returns Markdown). Report results only to this task._')
  if (runs.length) {
    lines.push('', '## Previous runs', '')
    for (const r of runs) {
      lines.push(`- ${r.created_at} — ${r.status}${r.summary ? `: ${r.summary}` : ''}`)
      for (const i of r.items) {
        if (i.kind === 'comment') lines.push(`  - Author's comment: ${String(i.data?.text ?? '').replace(/\n/g, '\n    ')}`)
        // PRs, commits, deploys: a rerun continues on them
        if (i.kind === 'link') {
          const url = String(i.data?.url ?? '')
          lines.push(`  - Link: [${String(i.data?.title || url).replace(/[[\]\s]+/g, ' ').trim()}](<${url.startsWith('/') ? base + url : url}>)`)
        }
        if (i.kind === 'html') lines.push(`  - HTML page “${String(i.data?.title || 'HTML').replace(/\s+/g, ' ')}”: \`curl -s ${api}/items/${i.id}/html\``)
      }
    }
  }
  if (children.length) {
    lines.push('', '## Tasks created from this one', '', 'Already in the project: don’t add them again.', '')
    for (const k of children) lines.push(`- ${k.title || 'Untitled task'} (${k.status.replace('_', ' ')})`)
  }
  // the owner edits brainstorm output: a rerun continues from the maps as they are now
  if (task.brainstorm && maps.length) {
    lines.push('', '## Current mind maps', '', `As the author left them (nodes with their notes). Every output item as JSON: \`curl -s ${api}\`.`)
    for (const m of maps) lines.push('', `### ${m.data.title || m.data.root.label || 'Mind map'}`, '', mindmapOutline(m.data.root, base))
  }
  lines.push('', '## Reporting results (specdrop API)', '',
    'Can you name your session (a rename / set-title tool)? Call it `specdrop: <task title>` so the user can find it.', '', '```bash',
    `# 1. start a run (sets task to in_progress), returns {"id": "<run>"}`,
    `curl -s -X POST ${api}/runs -H 'content-type: application/json' -d '{}'`,
    `# 2. add output items while working`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"log","text":"10% · Cloned repo"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"markdown","text":"## Result\\n..."}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"link","url":"https://github.com/o/r/pull/1","title":"PR"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -F file=@screenshot.png`,
    `curl -s -X POST ${api}/runs/<run>/items -F file=@demo.mp4 -F caption="Screen recording"   # video/* plays inline`,
    `# 3. finish: status done | failed; agent, model, tokens (or input_tokens + output_tokens), cost are optional (also accepted when starting the run)`,
    `curl -s -X PATCH ${api}/runs/<run> -H 'content-type: application/json' -d '{"status":"done","summary":"One line summary","agent":"claude-code","model":"<model id>","input_tokens":100000,"output_tokens":20000,"cost":1.25}'`,
    '```',
    '',
    `A run with no item or PATCH for ${STALE_MINUTES} minutes shows as stale; during a long silent step, post a \`log\` item or \`PATCH\` the run with \`{}\`. ` +
    'Start each log line with your estimate of how far along the task is (`40% · …`); each round of code review counts as 10%.',
    '',
    'Blocked on a question only the author can answer? Post `{"kind":"question","text":"..."}`: the run shows as `waiting` and the author answers on the task page. ' +
    `Poll \`curl -s ${api}/runs/<run>\` (every 30 s or so) until that item's \`data.answer\` is set, then continue. ` +
    'Add `"options":["Postgres","SQLite"]` for answers the author can tap.',
    '',
    'The author may comment while you work: the response to your next item post or `PATCH` then carries `"comments":[{"id":1,"text":"..."}]`. ' +
    'Read every response and follow the comments like the spec.',
    '',
    'Other item kinds: `{"kind":"html","title":"...","html":"<!doctype html>..."}` (an interactive prototype or report: one self-contained page, ' +
    `rendered in a sandboxed iframe 560px tall; earlier ones come back as text from \`${api}/items/<item>/html\`), `,
    '`{"kind":"diagram","diagram":{"kind":"flowchart","nodes":[{"id":"a","shape":"process","label":"A"}],"edges":[{"from":"a","to":"b","label":"yes"}]}}`, ',
    '`{"kind":"mindmap","title":"...","root":{"label":"Idea","content":"Markdown notes (optional)","children":[{"label":"Branch","children":[]}]}}`.',
    `Full diagram format: ${base}/skill/SKILL.md`,
    '', 'Published an artifact, gist, deploy, PR or hosted file for this task? Post its URL as a `link` item: links show at the top of the run. ' +
      'Opened pull requests: one `link` per PR. Pushed commits: a `link` to each commit (or the compare view when there are many). Nothing opened or pushed: no such link.',
    '', `Asked to create another task (follow-up)? \`curl -s -X POST ${api}/tasks -H 'content-type: application/json' -d '{"title":"...","text":"Markdown spec"}'\` adds a draft to this task's project, linked to this task, and returns \`{"id","url"}\`. ` +
      'Write `text` in blocks, not one long paragraph: `##` sections (Goal, Context, Steps as a `- [ ]` checklist, How to verify), one idea per paragraph or list item. ' +
      '`text` is Markdown (GitHub flavour: nested lists, tables, fenced code, **bold**, `code`, [links](https://…)); build the JSON with `jq --rawfile` so it stays intact. ' +
      `Attach a screenshot or file to that draft: \`curl -s -X POST ${base}/api/tasks/<new id>/attachments -F file=@shot.png -F caption="..."\` ` +
      '(or JSON `{"url":"https://...","caption":"..."}` to link a file hosted elsewhere).',
    '', 'Default limits (the server may differ): JSON bodies up to 1 MB, files up to 10 MB, videos up to 50 MB; `413` = too large, `409` = task has too many runs or items.',
  )
  return lines.join('\n') + '\n'
}
