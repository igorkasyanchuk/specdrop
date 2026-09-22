# specdrop

Write a task spec like a Notion page — text, checklists, links, attachments, diagrams — get a link, hand it to your AI agent. The agent reads the spec from the link and posts its results (logs, write-ups, files, PR links, diagrams, HTML reports) back into the task's **Output**.

```
you: write spec ──► specdrop link ──► AI agent (specdrop skill) ──► results in Output
```

## Features

- Block editor (BlockNote): headings, checklists, code, quotes, tables, images, file attachments — type `/`
- Diagram blocks in five types — flowchart, architecture, state machine, ER, swimlane: double-click to add, drag to connect, labelled arrows, one-click straighten, box-select + Del
- Sketch blocks: freehand pen, lines, arrows, boxes, ellipses, text, eraser, undo
- Every task has a public, unguessable link (UUID). The link gives read access and lets anyone post output
- Agents get Markdown: `curl https://HOST/t/<id>` (or `/api/tasks/<id>/md`). Diagrams come as text (nodes + edges) and a PNG
- Output is grouped into runs with status (`in_progress → done | failed`) and updates live
- Templates: reusable specs (blocks + files); start a task from one via the ⋯ menu
- One admin (password from env) creates and edits tasks

## Run

```bash
docker build -t specdrop .
docker run -p 3000:3000 -v specdrop-data:/data -e ADMIN_PASSWORD=change-me specdrop
```

| env | default | |
|---|---|---|
| `ADMIN_PASSWORD` | — | required to log in |
| `SESSION_SECRET` | derived from password | set it so changing the password doesn't have to log you out |
| `PUBLIC_URL` | from request headers | e.g. `https://specdrop.example.com`; used in links given to agents |
| `DATA_DIR` | `/data` | SQLite DB + uploads — mount a volume here |
| `MAX_FILE_MB` / `MAX_TASK_MB` | `50` / `500` | upload limits |

### Coolify

New resource → this repo → Build pack **Dockerfile**, port `3000`. Add a persistent storage mount at `/data`, set `ADMIN_PASSWORD` and `PUBLIC_URL`, attach your domain.

## Agent skill

On the home page there is a one-liner, or:

```bash
curl -fsSL https://HOST/install.sh | sh
```

This puts [`skill/specdrop/SKILL.md`](skill/specdrop/SKILL.md) into `~/.claude/skills/specdrop`. Then tell your agent: *"Use the specdrop skill to do this task: https://HOST/t/…"* — the **Copy prompt for AI** button copies exactly that.

## API

Public (anyone with the task id):

| | |
|---|---|
| `GET /api/tasks/:id/md` | task as Markdown, with API instructions |
| `GET /api/tasks/:id` | task + runs as JSON |
| `POST /api/tasks/:id/runs` | start run → `{id}` |
| `PATCH /api/tasks/:id/runs/:run` | `{status: "done" \| "failed", summary}` |
| `POST /api/tasks/:id/runs/:run/items` | JSON `{kind: log \| markdown \| link \| diagram \| html, ...}` or multipart `file=@x` |
| `POST /api/tasks/:id/files` | multipart upload → `{url}` |

Admin (cookie): `GET/POST /api/tasks` (`{template: id}` to copy one), `GET/POST /api/templates`, `PUT/DELETE /api/tasks/:id` (tasks and templates).

Uploaded files are served with `Content-Security-Policy: sandbox`, and HTML output is rendered in a sandboxed iframe without same-origin access, so anything an agent posts can't run as the site.

## Develop

```bash
npm install
ADMIN_PASSWORD=dev npm run dev   # API on :3000, Vite on :5173
npm test && npm run typecheck
```

Node ≥ 22.18 (uses built-in `node:sqlite` and TypeScript type stripping — no build step for the server).

## License

MIT
