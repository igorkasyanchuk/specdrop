# specdrop

Task specs for AI agents. The admin writes a Notion-like spec (text, checklists, links, attachments, diagrams), shares the task link, and an AI agent reads the spec from that link and posts results back into the task's **Output**.

- Repo: `igorkasyanchuk/specdrop` (private for now, open source later, MIT)
- Production: https://specdrop.igorkasyanchuk.com, deployed with Coolify from `Dockerfile`. DNS is on Cloudflare.

## Stack

- **Server:** Node + Hono (`@hono/node-server`), built-in `node:sqlite`. It runs `.ts` directly through Node type stripping, so the server has no build step.
- **Web:** Vite + React 19, BlockNote (Mantine UI) for the editor, `@xyflow/react` for diagrams, `react-markdown` + `remark-gfm` for output. No router: `web/main.tsx` switches on `location.pathname`.
- Frontend packages are `devDependencies`, because they are bundled into `dist/` and pruned from the image.

## Layout

```
server/index.ts        all routes, DB schema, auth, uploads, static serving
server/markdown.ts     BlockNote JSON → Markdown for agents; shared Diagram/Task/Run types
server/markdown.test.ts
web/main.tsx           List (tasks or templates), ⋯ template menu, Login, router
web/task.tsx           task page: title/status, input editor, output runs, 5s polling
web/editor.tsx         BlockNote setup, `modalBlock` (diagram + sketch blocks), slash menu items
web/diagram.tsx        diagram editor/viewer, shapes, labelled edges, straighten, auto-layout, PNG export
web/sketch.tsx         freehand sketch editor/viewer (pen, line, arrow, box, ellipse, text, eraser), PNG export
web/api.ts, web/ui.tsx small helpers
web/styles.css         design tokens: indie-terminal look, Geist + Geist Mono, one orange accent, light/dark
skill/specdrop/SKILL.md  agent skill, served at /skill/SKILL.md, installed by /install.sh
```

## Commands

```bash
ADMIN_PASSWORD=dev npm run dev   # API on :3000 (PORT pinned), Vite on :5173 with proxy
npm test                         # node:test, server/*.test.ts
npm run typecheck
npm run build                    # vite → dist/
docker build -t specdrop . && docker run -p 3000:3000 -v specdrop-data:/data -e ADMIN_PASSWORD=x specdrop
```

Local dev data lives in `./data` (gitignored). The local admin password is whatever `ADMIN_PASSWORD` is set to (`dev` in `.claude/launch.json`).

## Code rules

- The server runs under type stripping: relative imports need the `.ts` extension, use `import type` for types, and no `enum`, `namespace` or parameter properties (`erasableSyntaxOnly`).
- Keep it small: few files, no new dependencies when a few lines do the job. Mark deliberate shortcuts with `// ponytail:` comments that name the limit.
- Match the existing terse style: no comments that restate the code.

## Domain model

- `tasks(id uuid, title, status, input JSON, template 0|1, …)`. `status` is one of `draft | ready | in_progress | done | failed`. `input` is the BlockNote document.
- **Templates** are rows with `template = 1`: same editor (`/templates/:id`, `TaskPage template`), admin-only (public routes 404 them), listed at `/api/templates`. `POST /api/tasks {template}` copies title, blocks and the template's upload dir, rewriting `/files/<tpl>/` URLs to the new task.
- `runs(id, task_id, status, summary, created_at, finished_at)`. Each agent attempt is one run. Starting a run sets the task to `in_progress`; finishing it sets the task to the run's status.
- `items(id, run_id, kind, data JSON)`. `kind` is one of `log | markdown | link | file | image | diagram | html`.
- Uploads go to `DATA_DIR/uploads/<taskId>/<uuid>/<name>` and are served at `/files/...`. Limits come from `MAX_FILE_MB` (default 50) and `MAX_TASK_MB` (default 500).
- Sketch block data: `{w, h, shapes[{t: pen|line|arrow|rect|ellipse|text, c: palette key, w, p: number[], text?}]}`; agents get its PNG + any text.
- Diagram format `{kind, nodes[{id, shape, label, sub?, tag?, accent?, x?, y?, w?, h?}], edges[{from, to, label?, dashed?, accent?, fromSide?, toSide?}]}`:
  - `kind` is one of `flowchart | architecture | state | er | swimlane`, with shapes per kind listed in `KINDS` in `web/diagram.tsx`;
  - nodes without `x`/`y` are auto-laid out.

## Access model (deliberate)

- **Admin:** one password (`ADMIN_PASSWORD`), stored as an HMAC-signed `sid` cookie. Only the admin can list, create, edit or delete tasks.
- **Anyone with the task UUID:** can read the task and write output (runs, items, uploads), with no tokens. This is the product decision; don't add write tokens unless asked.
- **Agent-facing Markdown:** available at `GET /api/tasks/:id/md` or `GET /t/:id` with a non-HTML `Accept`.

## Security invariants — keep them

- Everything under `/files/*` is served with `Content-Security-Policy: sandbox` + `nosniff`, so uploaded HTML/SVG can't run on this origin.
- HTML output renders in `<iframe sandbox="allow-scripts allow-popups">` and must never get `allow-same-origin`.
- Output is written by untrusted callers:
  - validate kinds and URLs server-side (`http(s)` or `/files/`);
  - normalize diagrams;
  - Markdown stays through `react-markdown` without raw HTML;
  - client code must tolerate malformed rows.
- Login is throttled globally (one failed attempt per second).

## Keep in sync

The agent API is documented in three places. Update all of them when routes or item kinds change:
- `skill/specdrop/SKILL.md`
- the "Reporting results" section in `server/markdown.ts#taskToMarkdown`
- `README.md`

## Deploy (Coolify)

Deploy settings: Dockerfile build pack, port `3000`, persistent storage at `/data`. Environment variables:
- `ADMIN_PASSWORD`
- `SESSION_SECRET`
- `PUBLIC_URL=https://specdrop.igorkasyanchuk.com`

Cloudflare SSL mode must be Full or Full (strict).
