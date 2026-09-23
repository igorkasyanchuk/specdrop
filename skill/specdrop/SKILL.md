---
name: specdrop
description: Execute a task spec shared via a specdrop link and report results back to it. Use when the user gives a URL shaped like https://<host>/t/<uuid> (a specdrop task), says "do this specdrop task", or asks to work on / report results to a specdrop link.
---

# specdrop

A specdrop task is a spec (text, checklists, links, diagrams, attachments) written by a human.
Your job: read it, do the work, and post the results back to the task's **Output** via the API.
Everything is keyed by the task link — no token needed.

## 1. Read the task

Given `https://HOST/t/ID`, fetch Markdown:

```bash
curl -s https://HOST/api/tasks/ID/md
```

- Read all of it. Diagrams are given as text (nodes + edges) plus a PNG URL — open the PNG when layout matters.
- Download attachments / images that matter (`curl -sO <url>`) and look at them.
- "Previous runs" lists earlier attempts; if present, continue from them rather than redoing.
- If the spec is ambiguous in a way that blocks you, ask the user before starting.

## 2. Start a run

```bash
RUN=$(curl -s -X POST https://HOST/api/tasks/ID/runs -H 'content-type: application/json' -d '{}' | sed -E 's/.*"id":"([^"]+)".*/\1/')
```

This marks the task `in_progress`. Use one run per attempt.

## 3. Log progress while working

Post short log lines at meaningful milestones (not every command):

```bash
curl -s -X POST https://HOST/api/tasks/ID/runs/$RUN/items -H 'content-type: application/json' \
  -d '{"kind":"log","text":"Implemented parser, running tests"}'
```

## 4. Post results

Item kinds (JSON body, `content-type: application/json`):

| kind | fields | use for |
|---|---|---|
| `log` | `text` | progress line |
| `markdown` | `text` | main write-up: what was done, decisions, how to verify |
| `link` | `url`, `title` | PR, deployed URL, commit |
| `diagram` | `diagram` (see below) | architecture / flow of what you built |
| `html` | `html`, `title` | self-contained HTML page (report, mockup), rendered in a sandboxed iframe |

Files (screenshots, builds, reports) — multipart upload, becomes an `image` or `file` item:

```bash
curl -s -X POST https://HOST/api/tasks/ID/runs/$RUN/items -F file=@screenshot.png -F caption="Login page"
```

Limits (server defaults): JSON bodies up to 1 MB, files up to 10 MB, 100 MB of files per task, 100 runs and 1000 items per task. `413` = too large (split it or upload as a file), `409` = task is full.

Always post at least one `markdown` item summarising the outcome. Use `jq -Rs` or a heredoc file to JSON-encode long Markdown safely:

```bash
jq -n --rawfile t result.md '{kind:"markdown",text:$t}' | curl -s -X POST https://HOST/api/tasks/ID/runs/$RUN/items -H 'content-type: application/json' -d @-
```

## 5. Finish

```bash
curl -s -X PATCH https://HOST/api/tasks/ID/runs/$RUN -H 'content-type: application/json' \
  -d '{"status":"done","summary":"Added CSV export, PR #42"}'
```

Use `"status":"failed"` with a summary of what blocked you if you could not complete it. Never leave a run `in_progress`.

## Diagram format

```json
{
  "kind": "flowchart",
  "nodes": [
    { "id": "start", "shape": "terminal", "label": "Request" },
    { "id": "auth", "shape": "decision", "label": "Authed?" },
    { "id": "ok", "shape": "process", "label": "Serve page", "sub": "SSR", "accent": true }
  ],
  "edges": [
    { "from": "start", "to": "auth" },
    { "from": "auth", "to": "ok", "label": "yes" }
  ]
}
```

- `kind`: `flowchart` | `architecture` | `state` | `er` | `swimlane`
- `shape` by kind:
  - flowchart: `terminal`, `process`, `decision`, `io`, `note`
  - architecture: `service`, `database`, `queue`, `external`, `zone`
  - state: `initial`, `state`, `final`
  - er: `entity` (put fields in `sub`, one per line: `id uuid PK`)
  - swimlane: `lane`, `process`, `decision`, `terminal`
- Node fields: `label`, optional `sub` (second line, monospace), `tag` (small chip, e.g. `DB`), `accent` (highlight — use on 1–2 nodes max), `x`, `y`, `w`, `h`.
- Edge fields: `from`, `to`, optional `label`, `dashed` (async / return path), `accent`.
- Omit `x`/`y` to get automatic left-to-right layout. `zone` and `lane` are containers: give them `x`,`y`,`w`,`h` and place child nodes inside.
