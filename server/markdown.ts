// Renders a task as Markdown for AI agents. Input blocks are BlockNote JSON.

type Inline = { type: string; text?: string; href?: string; styles?: Record<string, unknown>; content?: Inline[]; props?: Record<string, any> }
type Block = { type: string; props?: Record<string, any>; content?: Inline[] | { rows?: { cells: any[] }[] }; children?: Block[] }

export type DiagramNode = { id: string; shape: string; label: string; sub?: string; tag?: string; accent?: boolean; x?: number; y?: number; w?: number; h?: number }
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
      accent: n.accent === true || undefined, x: num(n.x), y: num(n.y), w: num(n.w), h: num(n.h),
    })),
    edges: objects(d.edges).filter((e) => text(e.from) && text(e.to)).map((e) => ({
      id: text(e.id), from: String(e.from), to: String(e.to), label: text(e.label),
      dashed: e.dashed === true || undefined, accent: e.accent === true || undefined, fromSide: side(e.fromSide), toSide: side(e.toSide),
    })),
  }
}

export type Item = { id: number; kind: string; data: any; created_at: string }
export type Run = {
  id: string; status: string; summary: string; created_at: string; finished_at: string | null; last_activity_at?: string; stale?: boolean
  agent?: string | null; model?: string | null; tokens?: number | null; cost?: number | null
  input_tokens?: number | null; output_tokens?: number | null; items: Item[]
}
export type Task = { id: string; title: string; status: string; input: Block[]; template?: number; snippet?: number; created_at: string; updated_at: string }

function inline(content: Inline[] | undefined, base: string): string {
  if (!Array.isArray(content)) return ''
  return content.map((c) => {
    if (c.type === 'link') return `[${inline(c.content, base)}](${c.href})`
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
  const lines = [`Diagram type: ${d.kind}`, 'Nodes:']
  for (const n of d.nodes) {
    const extra = [n.tag && `tag: ${n.tag}`, n.accent && 'highlighted'].filter(Boolean).join(', ')
    lines.push(`- [${n.shape}] ${n.label || n.id}${extra ? ` (${extra})` : ''}`)
    if (n.sub) for (const l of n.sub.split('\n')) lines.push(`    ${l}`)
  }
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
    case 'codeBlock': out = '```' + (p.language ?? '') + '\n' + text + '\n```'; break
    case 'image': out = `![${p.caption || p.name || 'image'}](${url})`; break
    case 'file': case 'video': case 'audio': out = `Attachment: [${p.name || 'file'}](${url})${p.caption ? ` — ${p.caption}` : ''}`; break
    case 'table': {
      const rows = ((b.content as any)?.rows ?? []).map((r: any) =>
        '| ' + r.cells.map((c: any) => inline(Array.isArray(c) ? c : c.content, base)).join(' | ') + ' |')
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
      let texts: string[] = []
      try { texts = JSON.parse(p.data).shapes.filter((x: any) => x.t === 'text').map((x: any) => x.text) } catch {}
      out = p.png ? `Sketch (hand drawing): ${base}${p.png}` : ''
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

// Agent-written Markdown → BlockNote blocks for tasks created over the API: headings, lists, checklists, fenced code,
// quotes; everything else is a plain paragraph per line.
// ponytail: line-based, no inline styles, links or nesting; use BlockNote's parser client-side if agents need more
export function markdownToBlocks(md: string): Block[] {
  const blocks: Block[] = []
  const para = (type: string, text: string, props: Record<string, unknown> = {}) =>
    blocks.push({ type, props, content: text ? [{ type: 'text', text, styles: {} }] : [], children: [] })
  const lines = md.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const fence = l.match(/^```\s*([\w+-]*)/)
    if (fence) {
      const code: string[] = []
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i])
      para('codeBlock', code.join('\n'), { language: fence[1] || 'text' })
      continue
    }
    let m
    if (!l.trim()) continue
    else if ((m = l.match(/^(#{1,6})\s+(.*)/))) para('heading', m[2], { level: Math.min(3, m[1].length) })
    else if ((m = l.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)/))) para('checkListItem', m[2], { checked: m[1] !== ' ' })
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) para('bulletListItem', m[1])
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) para('numberedListItem', m[1])
    else if ((m = l.match(/^>\s?(.*)/))) para('quote', m[1])
    else para('paragraph', l)
  }
  return blocks
}

// an in_progress run with no item or PATCH for this long shows as stale (db.ts getRuns)
// not a positive number (typo, '1h'): the default, since a NaN cutoff would break every task page
export const STALE_MINUTES = Number(process.env.STALE_MINUTES) > 0 ? Number(process.env.STALE_MINUTES) : 60

// context: the project's "agent context" (repo, stack, commands, rules), put in front of every spec of the project
export function taskToMarkdown(task: Task, runs: Run[], base: string, context = ''): string {
  const api = `${base}/api/tasks/${task.id}`
  const lines = [
    `# ${task.title || 'Untitled task'}`,
    '',
    `Task ID: ${task.id}  `,
    `Status: ${task.status}  `,
    `Page: ${base}/t/${task.id}`,
    ...(context.trim() ? ['', '## Project context', '', context.trim()] : []),
    '',
    '## Input',
    '',
    blocksToMarkdown(task.input, base) || '_(empty)_',
  ]
  if (JSON.stringify(task.input).includes('"type":"mention"'))
    lines.push('', '_@links are other specdrop tasks given as context: read each one at its link (it returns Markdown). Report results only to this task._')
  if (runs.length) {
    lines.push('', '## Previous runs', '')
    for (const r of runs) lines.push(`- ${r.created_at} — ${r.status}${r.summary ? `: ${r.summary}` : ''}`)
  }
  lines.push('', '## Reporting results (specdrop API)', '',
    'Can you name your session (a rename / set-title tool)? Call it `specdrop: <task title>` so the user can find it.', '', '```bash',
    `# 1. start a run (sets task to in_progress), returns {"id": "<run>"}`,
    `curl -s -X POST ${api}/runs -H 'content-type: application/json' -d '{}'`,
    `# 2. add output items while working`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"log","text":"Cloned repo"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"markdown","text":"## Result\\n..."}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"link","url":"https://github.com/o/r/pull/1","title":"PR"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -F file=@screenshot.png`,
    `curl -s -X POST ${api}/runs/<run>/items -F file=@demo.mp4 -F caption="Screen recording"   # video/* plays inline`,
    `# 3. finish: status done | failed; agent, model, tokens (or input_tokens + output_tokens), cost are optional (also accepted when starting the run)`,
    `curl -s -X PATCH ${api}/runs/<run> -H 'content-type: application/json' -d '{"status":"done","summary":"One line summary","agent":"claude-code","model":"<model id>","input_tokens":100000,"output_tokens":20000,"cost":1.25}'`,
    '```',
    '',
    `A run with no item or PATCH for ${STALE_MINUTES} minutes shows as stale; during a long silent step, post a \`log\` item or \`PATCH\` the run with \`{}\`.`,
    '',
    'Blocked on a question only the author can answer? Post `{"kind":"question","text":"..."}`: the run shows as `waiting` and the author answers on the task page. ' +
    `Poll \`curl -s ${api}/runs/<run>\` (every 30 s or so) until that item's \`data.answer\` is set, then continue.`,
    '',
    'Other item kinds: `{"kind":"html","title":"...","html":"<!doctype html>..."}` (rendered in a sandboxed iframe), ',
    '`{"kind":"diagram","diagram":{"kind":"flowchart","nodes":[{"id":"a","shape":"process","label":"A"}],"edges":[{"from":"a","to":"b","label":"yes"}]}}`.',
    `Full diagram format: ${base}/skill/SKILL.md`,
    '', 'Published an artifact, gist, deploy, PR or hosted file for this task? Post its URL as a `link` item: links show at the top of the run.',
    '', `Asked to create another task (follow-up)? \`curl -s -X POST ${api}/tasks -H 'content-type: application/json' -d '{"title":"...","text":"Markdown spec"}'\` adds a draft to this task's project and returns \`{"id","url"}\`. ` +
      `Attach a screenshot or file to that draft: \`curl -s -X POST ${base}/api/tasks/<new id>/attachments -F file=@shot.png -F caption="..."\` ` +
      '(or JSON `{"url":"https://...","caption":"..."}` to link a file hosted elsewhere).',
    '', 'Default limits (the server may differ): JSON bodies up to 1 MB, files up to 10 MB, videos up to 50 MB; `413` = too large, `409` = task has too many runs or items.',
  )
  return lines.join('\n') + '\n'
}
