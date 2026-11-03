import { expect, test } from 'vitest'
import assert from 'node:assert/strict'
import { blocksToMarkdown, countBlocks, diagramToText, markdownToBlocks, normalizeDiagram, taskToMarkdown } from './markdown.ts'

const t = (text: string, styles = {}) => ({ type: 'text', text, styles })

test('blocks to markdown', () => {
  const md = blocksToMarkdown([
    { type: 'heading', props: { level: 1 }, content: [t('Goal')] },
    { type: 'paragraph', content: [t('Use '), t('Postgres', { bold: true }), { type: 'link', href: 'https://x.dev', content: [t('docs')] }] },
    { type: 'checkListItem', props: { checked: true }, content: [t('done')] },
    { type: 'checkListItem', props: { checked: false }, content: [t('todo')], children: [{ type: 'bulletListItem', content: [t('nested')] }] },
    { type: 'numberedListItem', content: [t('one')] },
    { type: 'numberedListItem', content: [t('two')] },
    { type: 'image', props: { url: '/files/a/b/c.png', name: 'c.png' } },
    { type: 'sketch', props: { png: '/files/s.png', data: JSON.stringify({ shapes: [{ t: 'pen', p: [1, 2] }, { t: 'text', p: [0, 0], text: 'login' }] }) } },
    { type: 'diagram', props: { data: JSON.stringify({ kind: 'flowchart', nodes: [{ id: 'a', shape: 'process', label: 'A' }, { id: 'b', shape: 'decision', label: 'B?' }], edges: [{ from: 'a', to: 'b', label: 'go' }] }), png: '/files/d.png' } },
  ] as any, 'https://h')
  assert.equal(md, [
    '### Goal',
    '',
    'Use **Postgres**[docs](https://x.dev)',
    '',
    '- [x] done',
    '- [ ] todo',
    '  - nested',
    '1. one',
    '2. two',
    '',
    '![c.png](https://h/files/a/b/c.png)',
    '',
    'Sketch (hand drawing): https://h/files/s.png\nText in sketch: login',
    '',
    '```text\nDiagram type: flowchart\nNodes:\n- [process] A\n- [decision] B?\nEdges:\n- A -> B? : go\n```\nDiagram image: https://h/files/d.png',
  ].join('\n'))
})

test('task markdown includes API instructions with absolute urls', () => {
  const md = taskToMarkdown({ id: 'abc', title: 'T', status: 'draft', input: [], created_at: '', updated_at: '' }, [], 'https://h')
  assert.match(md, /^# T\n/)
  assert.match(md, /curl -s -X POST https:\/\/h\/api\/tasks\/abc\/runs/)
  assert.match(md, /POST https:\/\/h\/api\/tasks\/abc\/tasks /)
})

test('every block type and edge case', () => {
  const md = blocksToMarkdown([
    { type: 'heading', content: [t('c', { code: true }), t('i', { italic: true }), t('s', { strike: true }), t(''), { type: 'text' }] },
    { type: 'quote', content: [t('q')] },
    { type: 'codeBlock', props: { language: 'js' }, content: [t('x()')] },
    { type: 'codeBlock', content: [t('y')] },
    { type: 'image', props: { url: 'https://e/i.png' } },
    { type: 'image', props: { url: '/i.png', caption: 'cap' } },
    { type: 'file', props: { url: '/f', name: 'f.pdf', caption: 'spec' } },
    { type: 'video', props: { url: 'https://e/v' } },
    { type: 'audio' },
    { type: 'table', content: { rows: [{ cells: [[t('a')], { content: [t('b')] }] }, { cells: [[t('1')], [t('2')]] }] } },
    { type: 'table', content: {} },
    { type: 'table' },
    { type: 'diagram', props: { data: 'not json' } },
    { type: 'diagram', props: { data: JSON.stringify({ kind: 'state', nodes: [{ id: 'a', shape: 's', label: '', tag: 'T', accent: true, sub: 'l1\nl2' }, { id: 'b', shape: 's', label: 'B' }], edges: [{ from: 'a', to: 'b', dashed: true }, { from: 'a', to: 'zz' }] }) } },
    { type: 'diagram', props: { data: JSON.stringify({ kind: 'er', nodes: [{ id: 'n', shape: 'x', label: 'N' }], edges: [] }) } },
    { type: 'sketch', props: { data: 'bad', png: '/p.png' } },
    { type: 'sketch', props: { data: JSON.stringify({ shapes: [] }) } },
    { type: 'paragraph', content: { rows: [] }, children: [
      { type: 'numberedListItem', content: [t('a')] },
      { type: 'numberedListItem', content: [t('b')] },
      { type: 'paragraph', content: [t('p')] },
      { type: 'numberedListItem', content: [t('c')] },
    ] },
  ] as any, 'https://h')
  assert.equal(md, [
    '### `c`_i_~~s~~',
    '',
    '> q',
    '',
    '```js\nx()\n```',
    '',
    '```\ny\n```',
    '',
    '![image](https://e/i.png)',
    '',
    '![cap](https://h/i.png)',
    '',
    'Attachment: [f.pdf](https://h/f) — spec',
    '',
    'Attachment: [file](https://e/v)',
    '',
    'Attachment: [file](undefined)',
    '',
    '| a | b |\n| --- | --- |\n| 1 | 2 |',
    '',
    '```text\nDiagram type: state\nNodes:\n- [s] a (tag: T, highlighted)\n    l1\n    l2\n- [s] B\nEdges:\n- a --> B\n- a -> zz\n```',
    '',
    '```text\nDiagram type: er\nNodes:\n- [x] N\n```',
    '',
    'Sketch (hand drawing): https://h/p.png',
    '',
    '  1. a\n  2. b\n  p\n  1. c',
  ].join('\n'))
})

test('task markdown lists previous runs with the author\'s comments', () => {
  const comment = { id: 1, kind: 'comment', data: { text: 'also\nthis' }, created_at: '' }
  const md = taskToMarkdown({ id: 'abc', title: '', status: 'done', input: [], created_at: '', updated_at: '' }, [
    { id: 'r1', status: 'done', summary: 'shipped', created_at: '2026-01-01', finished_at: null, items: [comment, { ...comment, kind: 'log' },
      { id: 2, kind: 'link', data: { url: 'https://github.com/o/r/pull/4', title: 'PR #4 [wip]' }, created_at: '' },
      { id: 3, kind: 'link', data: { url: '/files/abc/d/x.zip' }, created_at: '' }] },
    { id: 'r2', status: 'failed', summary: '', created_at: '2026-01-02', finished_at: null,
      items: [{ id: 7, kind: 'html', data: { title: 'Kanban\r\nboard', html: '<b>x</b>' }, created_at: '' }, { id: 8, kind: 'html', data: {}, created_at: '' }] },
  ], 'https://h')
  assert.match(md, /^# Untitled task\n/)
  assert.match(md, /_\(empty\)_/)
  assert.match(md, /- 2026-01-01 — done: shipped\n  - Author's comment: also\n    this\n  - Link: \[PR #4 wip\]\(<https:\/\/github.com\/o\/r\/pull\/4>\)\n  - Link: \[\/files\/abc\/d\/x.zip\]\(<https:\/\/h\/files\/abc\/d\/x.zip>\)\n- 2026-01-02 — failed\n/)
  assert.match(md, /- 2026-01-02 — failed\n  - HTML page “Kanban board”: `curl -s https:\/\/h\/api\/tasks\/abc\/items\/7\/html`\n  - HTML page “HTML”: `curl -s https:\/\/h\/api\/tasks\/abc\/items\/8\/html`\n/)
})

test('outcome: tasks adds its section and lists the tasks made so far; a brainstorm stays a brainstorm', () => {
  const task = { id: 'abc', title: 'Plan', status: 'ready', input: [], makes_tasks: 1, created_at: '', updated_at: '' }
  const md = taskToMarkdown(task, [], 'https://h', '', [{ title: 'Upload', status: 'in_progress' }, { title: '', status: 'draft' }])
  assert.match(md, /Status: ready {2}\nOutcome: tasks {2}\nPage:/)
  assert.match(md, /## Outcome: tasks\n\nThe author wants tasks/)
  assert.match(md, /- Upload \(in progress\)\n- Untitled task \(draft\)\n/)
  const ideas = taskToMarkdown({ ...task, brainstorm: 1 }, [], 'https://h')
  assert.match(ideas, /Type: brainstorm/)
  assert.doesNotMatch(ideas, /Outcome: tasks|Tasks created from this one/)
})

test('normalizeDiagram keeps only well-typed nodes and edges', () => {
  assert.equal(normalizeDiagram({ nodes: 'x' }), null)
  assert.equal(normalizeDiagram(null), null)
  const d = JSON.parse(JSON.stringify(normalizeDiagram({
    nodes: [null, 3, [1], { id: 7, label: { x: 1 }, x: 'NaN', y: 5, accent: 'yes', fill: 'url(x)', z: '9' }, { label: 'no id', fill: 'blue', z: -2 }, { id: 'n0', label: 'taken' }],
    edges: [null, { from: 7, to: 'b', label: 2, fromSide: 'zz', toSide: 'l', dashed: true }, { from: 'a' }],
  })))
  assert.deepEqual(d, {
    kind: 'flowchart',
    nodes: [
      { id: '7', shape: 'process', label: '[object Object]', y: 5 },
      { id: 'n1', shape: 'process', label: 'no id', fill: 'blue', z: -2 },
      { id: 'n0', shape: 'process', label: 'taken' },
    ],
    edges: [{ from: '7', to: 'b', label: '2', toSide: 'l', dashed: true }],
  })
})

test('mentions become task links; brackets in titles are escaped', () => {
  const md = blocksToMarkdown([{ type: 'paragraph', content: [
    { type: 'mention', props: { id: 'a1', title: 'Fix [auth]' } }, t(' and '), { type: 'mention', props: { id: 'b2' } }, t(' '), { type: 'mention', props: { title: 'Gone' } },
  ] } as any], 'https://h')
  assert.equal(md, '[@Fix \\[auth\\]](https://h/t/a1) and [@task](https://h/t/b2) @Gone')
})

test('markdownToBlocks: agent Markdown round-trips through the editor format', () => {
  const md = '# Title\r\n\nintro line\n- [ ] todo\n* [x] done\n- bullet\n1. one\n2) two\n> quoted\n```ts\nconst a = 1\n\n```\n```\nopen fence'
  const blocks = markdownToBlocks(md)
  expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'checkListItem', 'checkListItem', 'bulletListItem',
    'numberedListItem', 'numberedListItem', 'quote', 'codeBlock', 'codeBlock'])
  expect(blocks[3].props).toEqual({ checked: true })
  expect(blocks[8]).toMatchObject({ props: { language: 'ts' }, content: [{ text: 'const a = 1\n' }] })
  expect(blocks[9].props).toEqual({ language: 'text' })
  expect(blocksToMarkdown(blocks)).toContain('- [ ] todo\n- [x] done\n- bullet\n1. one\n2. two')
  expect(markdownToBlocks('#### deep')[0].props).toEqual({ level: 3 })
  expect(markdownToBlocks('```\n```')[0].content).toEqual([])
  expect(markdownToBlocks('')).toEqual([])
})

test('markdownToBlocks: inline styles, links, nesting, tables, wrapped lines', () => {
  const md = [
    '## 7. Hide *tagged* workspaces ##',
    '- **What the user gets:** tag `private` ones, see [docs](https://x.dev/a_b) or https://github.com/o/r/pull/1.',
    '  - nested _item_ with ~~old~~ and \\*stars\\*',
    '    1. deeper',
    '- [bad](javascript:alert(1)) [rel](/t/abc) <https://a.b> **bold [in](https://l)**',
    '',
    'first line',
    'wrapped  ',
    'broken',
    '',
    '> quote one',
    '> still one',
    '',
    '---',
    '![shot](https://i.dev/s.png)',
    '| A | B |',
    '|:--|--:|',
    '| **x** | a \\| b |',
    '| only |',
    '~~~js',
    '  x',
    '~~~',
    '  indented para',
  ].join('\n')
  const b = markdownToBlocks(md)
  expect(b.map((x) => x.type)).toEqual(['heading', 'bulletListItem', 'bulletListItem', 'paragraph', 'quote', 'divider', 'image', 'table', 'codeBlock', 'paragraph'])
  expect(b[0].content).toEqual([{ type: 'text', text: '7. Hide ', styles: {} }, { type: 'text', text: 'tagged', styles: { italic: true } }, { type: 'text', text: ' workspaces', styles: {} }])
  expect(b[1].content).toEqual([
    { type: 'text', text: 'What the user gets:', styles: { bold: true } },
    { type: 'text', text: ' tag ', styles: {} },
    { type: 'text', text: 'private', styles: { code: true } },
    { type: 'text', text: ' ones, see ', styles: {} },
    { type: 'link', href: 'https://x.dev/a_b', content: [{ type: 'text', text: 'docs', styles: {} }] },
    { type: 'text', text: ' or ', styles: {} },
    { type: 'link', href: 'https://github.com/o/r/pull/1', content: [{ type: 'text', text: 'https://github.com/o/r/pull/1', styles: {} }] },
    { type: 'text', text: '.', styles: {} },
  ])
  const nested = b[1].children![0]
  expect(nested.content).toEqual([
    { type: 'text', text: 'nested ', styles: {} }, { type: 'text', text: 'item', styles: { italic: true } },
    { type: 'text', text: ' with ', styles: {} }, { type: 'text', text: 'old', styles: { strike: true } },
    { type: 'text', text: ' and *stars*', styles: {} },
  ])
  expect(nested.children!.map((x) => x.type)).toEqual(['numberedListItem'])
  expect(b[2].content).toEqual([
    { type: 'text', text: 'bad ', styles: {} },
    { type: 'link', href: '/t/abc', content: [{ type: 'text', text: 'rel', styles: {} }] },
    { type: 'text', text: ' ', styles: {} },
    { type: 'link', href: 'https://a.b', content: [{ type: 'text', text: 'https://a.b', styles: {} }] },
    { type: 'text', text: ' ', styles: {} },
    { type: 'text', text: 'bold ', styles: { bold: true } },
    { type: 'link', href: 'https://l', content: [{ type: 'text', text: 'in', styles: { bold: true } }] },
  ])
  expect(b[3].content).toEqual([{ type: 'text', text: 'first line wrapped\nbroken', styles: {} }])
  expect(b[4].content).toEqual([{ type: 'text', text: 'quote one still one', styles: {} }])
  expect(b[6].props).toEqual({ url: 'https://i.dev/s.png', name: 'shot', caption: 'shot' })
  const rows = (b[7].content as any).rows
  expect(rows.length).toBe(3)
  expect(rows[1].cells[0].content).toEqual([{ type: 'text', text: 'x', styles: { bold: true } }])
  expect(rows[1].cells[1].content).toEqual([{ type: 'text', text: 'a | b', styles: {} }])
  expect(rows[2].cells[1]).toEqual({ type: 'tableCell', content: [] })
  expect(b[8]).toMatchObject({ props: { language: 'js' }, content: [{ text: '  x' }] })
  expect(markdownToBlocks('![x](javascript:1)')[0].type).toBe('paragraph')
  expect(markdownToBlocks('[a](/\\evil.x)')[0].content).toEqual([{ type: 'text', text: 'a', styles: {} }])
  expect(markdownToBlocks('~~~not a fence~~~ x\nnext').map((x) => x.type)).toEqual(['paragraph'])
  expect(markdownToBlocks('- [x](https://a.com) docs')[0].type).toBe('bulletListItem')
  expect(markdownToBlocks('Use a | b to pipe\n---').map((x) => x.type)).toEqual(['paragraph', 'divider'])
  expect(blocksToMarkdown(markdownToBlocks('see [log](/files/a/b.txt)'), 'https://h')).toBe('see [log](https://h/files/a/b.txt)')
  expect(blocksToMarkdown(markdownToBlocks('| a \\| b | c |\n|-|-|'))).toBe('| a \\| b | c |\n| --- | --- |')
  expect(countBlocks(markdownToBlocks('- a\n  - b\n\n| x | y |\n|-|-|\n| 1 | 2 |'))).toBe(7)
  const t0 = Date.now()
  markdownToBlocks('_a '.repeat(40000) + '[' .repeat(40000))
  expect(Date.now() - t0).toBeLessThan(1000)
  const back = blocksToMarkdown(b, 'https://h')
  expect(back).toContain('- **What the user gets:** tag `private` ones, see [docs](https://x.dev/a_b)')
  expect(back).toContain('  - nested _item_ with ~~old~~ and *stars*\n    1. deeper')
  expect(back).toContain('---\n\n![shot](https://i.dev/s.png)\n\n| A | B |\n| --- | --- |\n| **x** | a \\| b |')
})

test('a sketch over a photo says so', () => {
  const sketch = (data: object) => ({ type: 'sketch', props: { data: JSON.stringify(data), png: '/p.png' } })
  expect(blocksToMarkdown([sketch({ bg: '/files/t/u/a.png', shapes: [] })], 'https://h')).toBe('Sketch (hand drawing over a photo): https://h/p.png')
  expect(blocksToMarkdown([sketch({ shapes: [] })], 'https://h')).toBe('Sketch (hand drawing): https://h/p.png')
})

test('a wireframe lists its components back to front, each under the one it sits on', () => {
  const md = diagramToText({ kind: 'wireframe', nodes: [
    { id: 'b', shape: 'button', label: 'Pay', accent: true, fill: 'green', x: 20, y: 400, w: 160, h: 38 },
    { id: 't', shape: 'table', label: '', sub: 'A | B\n1 | 2', x: 0, y: 0 },
    { id: 'n', shape: 'note', label: 'loose' },
    { id: 'w', shape: 'window', label: 'shop.com', x: 0, y: 0, w: 640, h: 480, z: -1 },
    { id: 'c', shape: 'card', label: 'Cart', x: 10, y: 380, w: 300, h: 90, z: -1 },
    // on top of the card by layer, though listed first, and wider than the button: not the button's frame
    { id: 'd', shape: 'dialog', label: 'Sure?', x: 0, y: 390, w: 400, h: 60, z: 5 },
  ], edges: [] })
  expect(md).toBe([
    'Diagram type: wireframe',
    'Components, back to front (indented: sits on the one above), @ x,y w×h:',
    '- [window] shop.com @ 0,0 640×480',
    '  - [card] Cart @ 10,380 300×90',
    '    - [button] Pay (highlighted, fill: green) @ 20,400 160×38',
    '  - [dialog] Sure? @ 0,390 400×60',
    '- [table] t @ 0,0',
    '    A | B',
    '    1 | 2',
    '- [note] loose',
  ].join('\n'))
})

test('a wireframe saved without layers still nests components in their frame, whatever the list order', () => {
  const md = diagramToText({ kind: 'wireframe', nodes: [
    { id: 'b', shape: 'button', label: 'Go', x: 10, y: 10, w: 50, h: 20, z: 'x' as any },
    { id: 'w', shape: 'window', label: 'site', x: 0, y: 0, w: 300, h: 200 },
    { id: 'c', shape: 'box', label: 'twin', x: 0, y: 0, w: 300, h: 200 },
  ], edges: [] })
  expect(md.split('\n').slice(2)).toEqual(['- [window] site @ 0,0 300×200', '  - [box] twin @ 0,0 300×200', '    - [button] Go @ 10,10 50×20'])
})
