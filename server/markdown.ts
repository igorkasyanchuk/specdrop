// Renders a task as Markdown for AI agents. Input blocks are BlockNote JSON.

type Inline = { type: string; text?: string; href?: string; styles?: Record<string, unknown>; content?: Inline[] }
type Block = { type: string; props?: Record<string, any>; content?: Inline[] | { rows?: { cells: any[] }[] }; children?: Block[] }

export type DiagramNode = { id: string; shape: string; label: string; sub?: string; tag?: string; accent?: boolean; x?: number; y?: number; w?: number; h?: number }
export type DiagramEdge = { id?: string; from: string; to: string; label?: string; dashed?: boolean; accent?: boolean; fromSide?: string; toSide?: string }
export type Diagram = { kind: string; nodes: DiagramNode[]; edges: DiagramEdge[] }

export type Item = { id: number; kind: string; data: any; created_at: string }
export type Run = { id: string; status: string; summary: string; created_at: string; finished_at: string | null; items: Item[] }
export type Task = { id: string; title: string; status: string; input: Block[]; template?: number; created_at: string; updated_at: string }

function inline(content: Inline[] | undefined): string {
  if (!Array.isArray(content)) return ''
  return content.map((c) => {
    if (c.type === 'link') return `[${inline(c.content)}](${c.href})`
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
  const text = inline(Array.isArray(b.content) ? b.content : undefined)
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
        '| ' + r.cells.map((c: any) => inline(Array.isArray(c) ? c : c.content)).join(' | ') + ' |')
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

export function taskToMarkdown(task: Task, runs: Run[], base: string): string {
  const api = `${base}/api/tasks/${task.id}`
  const lines = [
    `# ${task.title || 'Untitled task'}`,
    '',
    `Task ID: ${task.id}  `,
    `Status: ${task.status}  `,
    `Page: ${base}/t/${task.id}`,
    '',
    '## Input',
    '',
    blocksToMarkdown(task.input, base) || '_(empty)_',
  ]
  if (runs.length) {
    lines.push('', '## Previous runs', '')
    for (const r of runs) lines.push(`- ${r.created_at} — ${r.status}${r.summary ? `: ${r.summary}` : ''}`)
  }
  lines.push('', '## Reporting results (specdrop API)', '', '```bash',
    `# 1. start a run (sets task to in_progress), returns {"id": "<run>"}`,
    `curl -s -X POST ${api}/runs -H 'content-type: application/json' -d '{}'`,
    `# 2. add output items while working`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"log","text":"Cloned repo"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"markdown","text":"## Result\\n..."}'`,
    `curl -s -X POST ${api}/runs/<run>/items -H 'content-type: application/json' -d '{"kind":"link","url":"https://github.com/o/r/pull/1","title":"PR"}'`,
    `curl -s -X POST ${api}/runs/<run>/items -F file=@screenshot.png`,
    `# 3. finish: status done | failed`,
    `curl -s -X PATCH ${api}/runs/<run> -H 'content-type: application/json' -d '{"status":"done","summary":"One line summary"}'`,
    '```',
    '',
    'Other item kinds: `{"kind":"html","title":"...","html":"<!doctype html>..."}` (rendered in a sandboxed iframe), ',
    '`{"kind":"diagram","diagram":{"kind":"flowchart","nodes":[{"id":"a","shape":"process","label":"A"}],"edges":[{"from":"a","to":"b","label":"yes"}]}}`.',
    `Full diagram format: ${base}/skill/SKILL.md`,
  )
  return lines.join('\n') + '\n'
}
