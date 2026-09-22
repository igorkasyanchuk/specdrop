import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocksToMarkdown, taskToMarkdown } from './markdown.ts'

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
})
