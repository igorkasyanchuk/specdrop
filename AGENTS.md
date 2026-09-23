# specdrop

Task specs for AI agents. A user writes a Notion-like spec (text, checklists, links, attachments, diagrams), shares the task link, and an AI agent reads the spec from that link and posts results back into the task's **Output**.

- Repo: `igorkasyanchuk/specdrop` (private for now, open source later, MIT)
- Production: https://specdrop.igorkasyanchuk.com, deployed with Coolify from `Dockerfile`. DNS is on Cloudflare.

## Stack

- **Server:** Node + Hono (`@hono/node-server`), built-in `node:sqlite`. It runs `.ts` directly through Node type stripping, so the server has no build step.
- **Web:** Vite + React 19, BlockNote (Mantine UI) for the editor, `@xyflow/react` for diagrams, `react-markdown` + `remark-gfm` for output. No router: `web/main.tsx` switches on `location.pathname` (`/`, `/p/:id`, `/t/:id`, `/templates[/:id]`, `/admin`, `/login`).
- Frontend packages are `devDependencies`, because they are bundled into `dist/` and pruned from the image.

## Layout

```
server/index.ts        starts the server
server/app.ts          all routes, auth, uploads, static serving (exports `app` for tests)
server/db.ts           schema + migrations, password hashing, first-boot bootstrap, task/run helpers
server/markdown.ts     BlockNote JSON → Markdown for agents; shared Diagram/Task/Run types
server/*.test.ts, web/*.test.tsx   vitest; web/test-setup.ts holds jsdom polyfills
web/main.tsx           router: loads /api/me, redirects to /login unless the page is a public /t/:id
web/shell.tsx          page frame: logo + breadcrumbs, account menu, ⌘K search palette
web/pages.tsx          Landing (logged-out /), Projects, ProjectPage (⋯ template menu), Templates, Admin dashboard, Login
web/task.tsx           task page: title/status, input editor, output runs, 5s polling
web/editor.tsx         BlockNote setup, `modalBlock` (diagram + sketch blocks), slash menu items
web/diagram.tsx        diagram editor/viewer, shapes, labelled edges, straighten, auto-layout, PNG export
web/sketch.tsx         freehand sketch editor/viewer (pen, line, arrow, box, ellipse, text, eraser), PNG export
web/api.ts, web/ui.tsx small helpers
web/styles.css         design tokens: indie-terminal look, Geist + Geist Mono, one orange accent, light/dark
public/                PWA manifest + icons (copied into dist/ by Vite)
skill/specdrop/SKILL.md  agent skill, served at /skill/SKILL.md, installed by /install.sh
```

## Commands

```bash
ADMIN_PASSWORD=dev npm run dev   # API on :3000 (PORT pinned), Vite on :5173 with proxy
npm test                         # vitest: server (node) + web (jsdom) projects
npm run coverage                 # fails under 90% lines/statements/functions, 80% branches
npm run typecheck
npm run build                    # vite → dist/
docker build -t specdrop . && docker run -p 3000:3000 -v specdrop-data:/data -e ADMIN_PASSWORD=x specdrop
```

Local dev data lives in `./data` (gitignored). On first boot (no users) the server creates admin `ADMIN_EMAIL` (default `admin`) with `ADMIN_PASSWORD` (`dev` in `.claude/launch.json`; if unset, a random password is printed once to the logs); after that users live in the DB.

## Code rules

- The server runs under type stripping: relative imports need the `.ts` extension, use `import type` for types, and no `enum`, `namespace` or parameter properties (`erasableSyntaxOnly`).
- Keep it small: few files, no new dependencies when a few lines do the job. Mark deliberate shortcuts with `// ponytail:` comments that name the limit.
- Match the existing terse style: no comments that restate the code.

## Domain model

- `users(id, email unique nocase, password scrypt salt:hash, admin 0|1)`. Invite-only: admins create users at `/admin`; there is no signup.
- `projects(id, user_id, title, description)`. User → Projects → Tasks, User → Templates.
- `tasks(id uuid, user_id, project_id, title, status, input JSON, template 0|1, …)`. Tasks always have a project; templates never do. `status` is one of `draft | ready | in_progress | done | failed`. `input` is the BlockNote document.
- **Templates** are rows with `template = 1`: same editor (`/templates/:id`, `TaskPage template`), owner-only (public routes 404 them), listed at `/api/templates`. `POST /api/projects/:id/tasks {template}` copies title, blocks and the template's upload dir, rewriting `/files/<tpl>/` URLs to the new task.
- `runs(id, task_id, status, summary, created_at, finished_at)`. Each agent attempt is one run. Starting a run sets the task to `in_progress`; finishing it sets the task to the run's status.
- `items(id, run_id, kind, data JSON)`. `kind` is one of `log | markdown | link | file | image | diagram | html`.
- Uploads go to `DATA_DIR/uploads/<taskId>/<uuid>/<name>` and are served at `/files/...`. Limits come from `MAX_FILE_MB` (default 10) and `MAX_TASK_MB` (default 100).
- Everything writable through a task link is capped (constants at the top of `server/app.ts`, env overrides): JSON bodies `MAX_BODY_KB` (1024) via one `/api/*` `bodyLimit` that only lets multipart through at file size on the two upload routes; `MAX_RUNS` (100) and `MAX_ITEMS` (1000) per task.
- Backups: `server/backup.ts`, scheduled from `server/index.ts` every `BACKUP_HOURS` (24, measured from the newest archive since deploys restart often). `vacuum into` snapshot + `uploads/` → `DATA_DIR/backups/*.tar.gz`, newest `BACKUP_KEEP` (3) kept, pushed to S3/R2 when `BACKUP_S3_URL` is set (SigV4 signed by hand, no SDK).
- Sketch block data: `{w, h, shapes[{t: pen|line|arrow|rect|ellipse|text, c: palette key, w, p: number[], text?}]}`; agents get its PNG + any text.
- Diagram format `{kind, nodes[{id, shape, label, sub?, tag?, accent?, x?, y?, w?, h?}], edges[{from, to, label?, dashed?, accent?, fromSide?, toSide?}]}`:
  - `kind` is one of `flowchart | architecture | state | er | swimlane`, with shapes per kind listed in `KINDS` in `web/diagram.tsx`;
  - nodes without `x`/`y` are auto-laid out.

## Access model (deliberate)

- **Users:** email + password. Session is an HMAC-signed `sid` cookie `userId:stamp`, where the stamp is derived from the password hash, so changing a password ends the other sessions. The key is `SESSION_SECRET` or a random one in `DATA_DIR/session.secret`. Each user sees and edits only their own projects, tasks and templates; `owned()` in `server/app.ts` 404s anything else.
- **Admins:** additionally manage users (`/api/users`) and see `/api/admin/stats`. An admin can't change their own role or delete themselves.
- Upgrading a pre-users DB: bootstrap gives all existing tasks to the first admin and moves loose tasks into an "Inbox" project.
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
- Login is throttled globally (one failed attempt per second); the throttle check runs after the body is read so parallel requests can't slip past it.
- `secureHeaders` on every response (`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` so task UUIDs never leak via Referer, HSTS). HTML is `no-cache`, hashed `/assets/*` are immutable.
- Output diagrams go through `normalizeDiagram` (server) and every output item renders inside its own `ErrorBoundary` (client).

## Keep in sync

The agent API is documented in three places. Update all of them when routes or item kinds change:
- `skill/specdrop/SKILL.md`
- the "Reporting results" section in `server/markdown.ts#taskToMarkdown`
- `README.md`

## Deploy (Coolify)

Coolify project `specdrop` (GitHub App source, branch `main`, auto-deploy on push). Deploy settings: Dockerfile build pack, port `3000`, persistent storage at `/data`. Environment variables:
- `PUBLIC_URL=https://specdrop.igorkasyanchuk.com` (the only one set in prod)
- optional: `ADMIN_EMAIL` / `ADMIN_PASSWORD` (first admin, only when the DB has no users; unset → random password in the logs), `SESSION_SECRET` (default: random, in `/data`), `BACKUP_S3_URL` / `BACKUP_S3_KEY_ID` / `BACKUP_S3_SECRET` (off-site backups), `BUGSINK_DSN` (Sentry-compatible DSN; 500s are reported from `report()` in `server/app.ts` with the route pattern only, never the task UUID; set in prod, keep it out of the repo)

Cloudflare SSL mode must be Full or Full (strict).

Off-site backups in prod: a Coolify storage backup of the `/data` volume, daily, to the `backblazeb2` S3 storage (7 kept locally and 7 in S3). `BACKUP_S3_*` stays unset. The app's own daily `backups/*.tar.gz` inside the volume is the consistent copy to restore from; the raw live `specdrop.db` in Coolify's archive may be mid-write.
