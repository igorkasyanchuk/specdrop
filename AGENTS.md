# specdrop

Task specs for AI agents. A user writes a Notion-like spec (text, checklists, links, attachments, diagrams), shares the task link, and an AI agent reads the spec from that link and posts results back into the task's **Output**.

- License: MIT.

## Stack

- **Server:** Node + Hono (`@hono/node-server`), built-in `node:sqlite`. It runs `.ts` directly through Node type stripping, so the server has no build step.
- **Web:** Vite + React 19, BlockNote (Mantine UI) for the editor, `@xyflow/react` for diagrams, `react-markdown` + `remark-gfm` for output. No router: `web/main.tsx` switches on `location.pathname` (`/`, `/p/:id[/settings]`, `/archived`, `/t/:id`, `/s/:id`, `/templates[/:id]`, `/notes[/:id]`, `/admin`, `/profile`, `/docs` (public), `/login`).
- Frontend packages are `devDependencies`, because they are bundled into `dist/` and pruned from the image.

## Layout

```
server/index.ts        starts the server, backup schedule, graceful SIGTERM shutdown
server/reset-password.ts  `npm run reset-password [-- email]`: new random password for a user (first admin by default), printed; ends all their sessions
server/backup.ts       daily DB snapshot + uploads archive, optional S3 push (hand-rolled SigV4)
server/app.ts          all routes, auth, uploads, static serving (exports `app` for tests)
server/db.ts           schema + migrations, password hashing, `seal`/`unseal` (stored API keys), first-boot bootstrap, task/run helpers, `autoArchive`
server/markdown.ts     BlockNote JSON → Markdown for agents, agent Markdown → blocks (`markdownToBlocks`); shared Diagram/Task/Run types
server/*.test.ts, web/*.test.tsx   vitest; web/test-setup.ts holds jsdom polyfills
web/main.tsx           router: loads /api/me, redirects to /login unless the page is a public /t/:id
web/shell.tsx          page frame: logo + breadcrumbs, quick access bar (in-progress tasks, each pill filled up to the agent's latest `NN%` from `/api/active`, 5 less per owner comment after that log, ≥ 0 (the number only in its tooltip), bar and fill toggles on /profile), the chime and desktop notifications when a task starts asking or leaves the list done/failed (plus a card in the corner for done/failed, `.finished`, until dismissed or the next page), and the tab title (`(2)` asking, `✓`/`✗` finished, then the page: `title`, else the crumbs last first, `· specdrop`; `tabTitle`/`useTitle` in ui.tsx for pages without a Shell) (`useActive`), account menu (links only; phones get a two-line header in styles.css), ⌘K search palette (last 3 visited tasks first, kept in localStorage; status dots and labels for tasks, folder / dashed-page / page icons for projects / templates / notes; **new note** and **notes** rows always at the bottom), ⌘⇧D clicks the page's dictate button (the listening one, else the focused form's, else the first; `aria-keyshortcuts` marks them), single-key shortcuts (`?` lists them; pages pass their own via `keys`, e.g. `n` on a project, `c` on a task; skipped in fields, the editor and dialogs)
web/pages.tsx          Landing (logged-out /), Projects (+ archived; row ⋯: settings, archive; + new project opens its settings), ProjectPage (tabs tasks | brainstorms | notes, + new task dialog: blank or template, archived toggle, ⋯ menu: settings, archive done), ProjectSettings (name, description, links, agent context, auto-archive, archive, delete), ProfilePage, Docs, Templates (+ Notes), Admin dashboard, Login; archive asks first
web/task.tsx           task page: title/status, labels (owner: chips, add by name or from the project's), input editor, output runs (live clock, progress bar from the last `NN% ·` log line (5 less per comment since, like `/api/active`) on the right of a live run's header, ⋯ with copy md, comments and answers send with ⌘↵), an order icon next to “output” (each run's items oldest or newest first, links stay on top; per project, localStorage), columns icon (profile → maximize output: the first run starting while the page is open, draft/ready → in progress, sets columns at 20%), ⋯ menu (unlock/lock spec, download .md, duplicate, copy share link, creates tasks (drafts and templates only), debug prompt), 5s polling
web/editor.tsx         BlockNote setup, `modalBlock` (diagram + sketch blocks), slash menu items, `/snippet` picker, dictation
web/diagram.tsx        diagram editor/viewer, read mode (click an output diagram), shapes, labelled edges, straighten, snap guides while dragging (`snap`), Front / Back (node `zIndex` = `z`), fill swatches (`FILLS`), auto-layout, PNG export; wireframes: `WIRES` (82 UI components drawn from their text by `WireArt`) and the `Catalog` side panel (drag or click to add)
web/sketch.tsx         freehand sketch editor/viewer (pen, line, arrow, box, ellipse, text, eraser), a photo to draw over (uploaded through the block's editor), PNG export
web/mindmap.tsx        mind map output: two-sided tree layout on the diagram viewer, node side panel (label, block notes, branches; a backdrop click or a delete closes it), `Picks` context
web/api.ts, web/ui.tsx small helpers: fetch, dates (`fmtDate`/`fmtTime` + format pref), dialogs and forms, `Popover` menus (each item gets a letter key: its `data-key`, else the first free letter of its text), lightbox (swipe), themes, per-browser prefs (`flag`), `chime`, `notify`, `useVoice`
web/styles.css         design tokens: indie-terminal look, Geist + Geist Mono, one orange accent, light/dark
public/                PWA manifest + icons (copied into dist/ by Vite)
skill/specdrop/SKILL.md  agent skill, served at /skill/SKILL.md (with `{{DEFAULT_HOST}}` filled in from the serving host), installed by /install.sh into `~/.claude/skills` (Claude Code reads only this one), `~/.agents/skills` (Codex, other Agent Skills tools) and `~/.cursor/skills` when `~/.cursor` exists; setup lives on `/docs`, the Projects page shows the install block only while there are no projects; server order: task link → `$SPECDROP_HOST` → `SPECDROP_HOST=` in the project's `.env` → that default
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

- `users(id, email unique nocase, first_name, last_name, password scrypt salt:hash, admin 0|1, api_token (legacy, always null), openrouter_key)`. `openrouter_key` is sealed with AES-256-GCM (`seal`/`unseal` in `db.ts`, key `ENCRYPTION_KEY` or `DATA_DIR/encryption.key`, not in the app's backups); `GET/PUT /api/openrouter` (`/profile`) reads and sets your own, answering only `…` + its last 4 characters (an unreadable one reads as unset); nothing uses it yet. `tokens(id, user_id, name, hash sha256 unique, created_at, last_used_at)`. Invite-only: admins create users at `/admin`; there is no signup. Everyone edits their own name/email/password/agent tokens on `/profile` (also log out everywhere; theme, width, text size (fonts are `rem`, diagram canvases stay `px`), date format, quick bar (+ its progress fill), sound, desktop notifications, maximize output, ←/→ across projects and debug mode (a task-page `prompt` button showing the copied prompt + `/api/tasks/:id/md`) are per browser, localStorage), admins anyone's.
- `labels(id, project_id, name nocase, unique per project)`, `task_labels(task_id, label_id)`, both cascading. `PUT /api/tasks/:id {labels: [names]}` (owner, ≤ 20 names of ≤ 40 chars) makes unknown names (≤ 200 per project, `409` past that) and keeps a name's first spelling; `DELETE /api/projects/:id/labels/:label` (project settings) takes one off its tasks. Labels are the owner's: `GET /api/tasks/:id` sends `labels`/`project_labels` to the owner only, never to a task link or share; duplicates keep them. The project page filters by one label next to the status (both in the funnel, remembered per project, localStorage).
- `projects(id, user_id, title, description, archived 0|1, agent_context, website, github, link, auto_archive)`. `auto_archive` (project settings, days: 0 = never, or 1, 2, 3, 5, 7, 10, 14, 30): `autoArchive()` in `db.ts` archives done tasks (and brainstorms) whose `updated_at` is older, every 10 minutes (`server/index.ts`) and when the setting is saved. The three links (http(s) or `''`, checked on `PUT`) show as buttons under the description on the project page. Archived projects leave `/` for `/archived`; nothing else changes. `agent_context` goes into every task's Markdown as `## Project context` (`taskToMarkdown(…, context)`); `description` does not. User → Projects → Tasks, User → Templates. The project page filters by status (a funnel popover next to search, remembered per project, localStorage) and each row shows the last run's summary, cost and duration plus the spec's checklist progress (`checks` in `GET /api/projects/:id`, parsed from `input` on every load). The owner's `GET /api/tasks/:id` carries `nav` `{prev, next}`: the project's drafts and in-progress tasks, for the ←/→ in the task header (`null` on a done or archived task); `?nav=all` (profile setting) takes every project that isn't archived, in the projects page's order, and a neighbour from another project carries its title as `project`.
- `tasks(id uuid, user_id, project_id, title, status, input JSON, template 0|1, makes_tasks 0|1, parent_id, …)`. Tasks always have a project; templates never do. `status` is one of `draft | ready | in_progress | done | failed | archived`; archived tasks are hidden in their project's list behind a toggle and lock the spec like `in_progress`/`done`. Archiving never deletes. `input` is the BlockNote document.
- **Notes** are rows with `template = 1` and `note = 1`: owner-only like templates (public routes 404 them), no `project_id`; a project's note has `note_project_id` (its **notes** tab: `POST /api/notes {project}`, listed as `notes` in `GET /api/projects/:id`, not at `/api/notes`, breadcrumb back to `/p/:id#notes`, deleted with the project), the same editor at `/notes/:id` (`TaskPage template`, which tells a note by its row), listed and made at `/api/notes` (`GET/POST`, account menu → notes), edited and deleted through `PUT/DELETE /api/tasks/:id`. Never templates: `/api/templates`, the new task dialog, `{template}` and `snippet` refuse them. ⌘K finds them (type `note`).
- **Brainstorms** are rows with `brainstorm = 1` (`POST /api/projects/:id/tasks {brainstorm: true}`, never from a template): same page and agent API at `/t/:id`, the project's second tab (`#brainstorms`), not counted as tasks in the projects list. Their Markdown adds `Type: brainstorm`, a `## Brainstorm` section and `## Current mind maps` (as the owner left them). The owner edits output items (`PUT …/items/:item`, the fields an agent posts; questions can't be edited) or deletes them (`DELETE`; uploaded files stay until the task goes), and `POST /api/tasks/:id/promote {title?, picks: [{item, node?}]}` makes one draft task in the project from picked items and mind map nodes (node + its branch, `html` → attached `.html` file, this task's `/files/` dirs copied, an @mention back).
- **Tasks from tasks:** `POST /api/tasks/:id/tasks` and `promote` set the new task's `parent_id` (`on delete set null`); an agent-made one opens with `From task @mention` (`From brainstorm` for a brainstorm), which hands the child's holder the parent's link, like promote does. `GET /api/tasks/:id` returns `children` `{id, title, status}` to the owner only, and `taskToMarkdown` lists them as `## Tasks created from this one` by title (ids are write keys; `parent_id` is stripped from task and share JSON). `makes_tasks = 1` (task page checkbox **creates tasks**, offered on drafts and templates, `PUT {makes_tasks}`, copied from a template) adds `Outcome: tasks` and a `## Outcome: tasks` section telling the agent to split the spec into drafts instead of doing the work; brainstorms ignore it.
- **Templates** are rows with `template = 1`: same editor (`/templates/:id`, `TaskPage template`), owner-only (public routes 404 them), listed at `/api/templates`. `POST /api/projects/:id/tasks {template}` copies title, blocks and the template's upload dir, rewriting `/files/<tpl>/` URLs to the new task. `snippet = 1` (template page checkbox, `PUT {snippet}`, templates only) also offers it under `/snippet` in the editor: `POST /api/tasks/:id/snippets {ids}` (owner) returns the blocks without block ids and copies the upload dirs the same way.
- `runs(id, task_id, status, summary, created_at, finished_at, last_activity_at, agent, model, tokens, input_tokens, output_tokens, cost)`. Each agent attempt is one run. Starting a run sets the task to `in_progress`; finishing it sets the task to the run's status. Metrics are optional on `POST`/`PATCH` (blank strings keep the stored value); a run with only `input_tokens`/`output_tokens` counts their sum as its tokens (run header, stats); duration is `finished_at - created_at`, where the first done/failed sets `finished_at` and going back to `in_progress` clears it; `GET /api/projects/:id/stats` aggregates finished runs.
  - Every item and every `PATCH` bumps `last_activity_at`. `getRuns` flags `in_progress` runs idle longer than `STALE_MINUTES` (60) as `stale`; `/api/active` drops tasks whose runs are all stale; the owner's "mark failed" is a plain `PATCH {status: failed}`. Nothing fails runs automatically.
  - Run status `waiting` is server-set: a `question` item moves an `in_progress` run to it, and the owner's answer (`POST …/items/:item/answer`, `json_set` into the item's data) moves it back once no question is open; an answer also bumps `last_activity_at`. `PATCH` can't set `waiting`, so a task never gets that status.
- `items(id, run_id, kind, data JSON)`. `kind` is one of `log | markdown | link | file | image | video | diagram | html | question | mindmap`, plus owner-only `comment`; multipart uploads become `image`/`video`/`file` by MIME type (octet-stream `.mp4/.m4v/.mov/.webm` count as video). A posted `question` keeps only `text` and `options` (≤ 10 strings, tapped as the answer): `answer` comes from the owner.
- **Comments:** the owner posts `POST …/runs/:run/comments {text}` while the run is `in_progress`/`waiting`; `deliver()` returns unseen ones as `comments` in the agent's next item-post or `PATCH` response (not a `PATCH` that ends the run: the owner's "mark failed" goes through it too) and sets `data.seen_at` (the page shows "the agent has it"). `taskToMarkdown` lists them under each previous run. Comments and questions can't be `PUT`.
- Uploads go to `DATA_DIR/uploads/<taskId>/<uuid>/<name>` and are served at `/files/...`. Deleting a task/project/user removes its dirs; `db.ts` also removes dirs of missing tasks on boot. `/api/admin/stats` and `/api/users` report upload bytes (`storage`/`files`) and spec + output JSON bytes (`content`). Limits come from `MAX_FILE_MB` (default 10), `MAX_VIDEO_MB` (default 50, for `video/*`) and `MAX_TASK_MB` (default 100).
- Everything writable through a task link is capped (constants at the top of `server/app.ts`, env overrides): JSON bodies `MAX_BODY_KB` (1024) via one `/api/*` `bodyLimit` that only lets multipart through at file size on the upload routes (`files`, `attachments`, run items); `MAX_RUNS` (100) and `MAX_ITEMS` (1000) per task; `MAX_PROJECT_TASKS` (1000) per project (every task insert, `insertTask`) and `MAX_TASK_BLOCKS` (2000, block JSON is ~20x the Markdown) per agent-written task (`agentSpec`).
- The item cap is enforced inside the insert (`insert … select … where count < MAX_ITEMS`) so parallel posts can't pass it; a rejected multipart upload deletes its file.
- Backups: `server/backup.ts`, checked every 10 min from `server/index.ts`, due every `BACKUP_HOURS` (24) since the last *fully successful* backup (`backups/last-ok` marker; deploys restart often, and failures retry on the next tick). `vacuum into` snapshot + `uploads/` → `DATA_DIR/backups/*.tar.gz` (written as `.part`, renamed when tar finishes), newest `BACKUP_KEEP` (3) kept, pushed to S3/R2/B2 when `BACKUP_S3_URL` is set (SigV4 signed by hand, no SDK; tested against the AWS reference vector). Restore steps are in the README.
- SQLite: WAL + `busy_timeout = 5000` (set first) because during a deploy the old and new containers share the file for a few seconds.
- Same overlap for the frontend: each boot copies `dist/assets` to `DATA_DIR/assets` (pruned after 7 days) and `/assets/*` falls back to it, so a page from one container can load its hashed CSS/JS from the other. Without it a deploy briefly shows unstyled pages. `server/index.ts` closes the server and DB on SIGTERM.
- Mind map item data: `{title, root: MindNode}`, `MindNode = {id, label, blocks?, children}` (`normalizeMindmap`: ≤ 500 nodes, 8 levels, ids made unique). "Drill down" (node panel) shows one branch with breadcrumbs, client-side only, also on share pages. Agents send notes as Markdown `content` (→ `markdownToBlocks`); only the owner's `PUT` may send `blocks`, since block JSON from a task link could carry links the editor renders.
- Sketch block data: `{w, h, bg?, shapes[{t: pen|line|arrow|rect|ellipse|text, c: palette key, w, p: number[], text?}]}`; `bg` is a photo URL (an upload, `/files/…`; anything else is ignored) under the shapes, and the canvas takes its aspect ratio; agents get its PNG (photo included) + any text.
- Diagram format `{kind, nodes[{id, shape, label, sub?, tag?, accent?, fill?, x?, y?, w?, h?, z?}], edges[{from, to, label?, dashed?, accent?, fromSide?, toSide?}]}`:
  - `fill` is a `FILLS` palette name (the server keeps only `[a-z]` names, the client draws only known ones), tinted into the theme's paper; `z` is the layer (React Flow `zIndex`; frames and containers default to -1, the rest to 0), saved for every node;
  - `kind` is one of `flowchart | architecture | state | er | swimlane | screenflow | wireframe`, with shapes per kind listed in `KINDS` in `web/diagram.tsx`;
  - a wireframe's shapes are the `WIRES` components (+ `note`): `label` is the component's text, `sub` its lines (`*` marks the current one, `|` splits table cells), `accent` = primary / checked / on; `diagramToText` lists this kind back to front (by `z`), each component nested under the smallest one behind it that holds it, with its `@ x,y w×h`;
  - a shape names the node's CSS class, so an unknown one (output is untrusted) renders as `process` (`Object.hasOwn`, never `SIZE['constructor']`);
  - nodes without `x`/`y` are auto-laid out.

## Access model (deliberate)

- **Users:** email + password. Session is an HMAC-signed `sid` cookie holding a `sessions(id, user_id, created_at)` row id, valid 30 days. Logout deletes the row, "log out everywhere" (`/api/logout-all`) all of the user's rows, a password change all rows but the current one, `npm run reset-password` all of them. The key is `SESSION_SECRET` or a random one in `DATA_DIR/session.secret`. Each user sees and edits only their own projects, tasks and templates; `owned()` in `server/app.ts` 404s anything else.
- **Agent tokens:** any number per user, one per computer (`/profile` → agent tokens, `GET/POST /api/tokens` `{name?}` (blank: `computer N`), `DELETE /api/tokens/:id`, shown once, only its sha256 stored in `tokens`, `last_used_at` bumped on each use; a single pre-existing `users.api_token` is moved there on boot). `authorization: Bearer` works only where `agentAuth` is used: `GET /api/projects` and `POST /api/projects/:id/tasks` (`{title, text}` Markdown), so an agent can add a task without a task link and asks which project when unsure (unless `SPECDROP_DEFAULT_PROJECT_UUID`, from its env or the repo's `.env`, names one; project settings show that line to copy). Log out everywhere, a password change and `reset-password` delete all of the user's tokens.
- **Admins:** additionally manage users (`/api/users`) and see `/api/admin/stats`. An admin can't change their own role or delete themselves.
- Upgrading a pre-users DB: bootstrap gives all existing tasks to the first admin and moves loose tasks into an "Inbox" project.
- **Anyone with the task UUID:** can read the task, write output (runs, items, uploads) and add draft tasks to its project (`POST /api/tasks/:id/tasks`, `{title, text}` Markdown → blocks via `markdownToBlocks`, owned by the project owner) and append attachment blocks to a *draft's* spec (`POST /api/tasks/:id/attachments`: a multipart file, or an `http(s)` URL that is linked, never fetched server-side, so no SSRF), with no tokens. This is the product decision; don't add write tokens unless asked.
- **Agent-facing Markdown:** available at `GET /api/tasks/:id/md` or `GET /t/:id` with a non-HTML `Accept`. Previous runs list each `html` item with `GET /api/tasks/:id/items/:item/html` (the page as `text/plain` + `CSP: sandbox`, never `text/html`), so a later run can iterate on a prototype. `@mentions` (inline `mention` content `{id, title}`) become `[@title](<base>/t/<id>)` links, so they hand out that task's link too.
- **Read-only share:** runs come without `agent`/`model`/`tokens`/`input_tokens`/`output_tokens`/`cost`. `tasks.share_id` (set on insert, backfilled on boot, not for templates), page `/s/:shareId`, `GET /api/share/:shareId`. The response replaces the task id with the share id (`/t/<id>` links become `/s/<shareId>`), turns mentions into plain text, and blanks mentioned ids and every `/t/`, `/api/tasks/`, `/files/` UUID link (other tasks' write keys); `/files/<shareId>/…` maps to the task's uploads. The task id must never reach a share viewer. The same scrub (`scrubIds`) covers the share page's link preview (`og:` tags, injected by the `*` route on `/s/` pages only, never `/t/`) and the plain spec download (`/api/tasks/:id/md?plain=1`: title + spec, no API section). **Duplicate** (`POST /api/tasks/:id/duplicate`, owner) copies title + " (copy)", spec, flags and the upload dirs the spec links to, no runs; **archive done** (`POST /api/projects/:id/archive-done {brainstorm?}`) archives a project's done tasks or brainstorms. ⌘K (`/api/search`) also matches spec text (`json_tree` text runs, `json_valid` first), title hits first.

## Security invariants — keep them

- Everything under `/files/*` is served with `Content-Security-Policy: sandbox` + `nosniff`, so uploaded HTML/SVG can't run on this origin.
- HTML output renders in `<iframe sandbox="allow-scripts allow-popups">` and must never get `allow-same-origin`.
- Output is written by untrusted callers:
  - validate kinds and URLs server-side (`http(s)` or `/files/`);
  - normalize diagrams;
  - Markdown stays through `react-markdown` without raw HTML;
  - client code must tolerate malformed rows.
- Login is throttled per IP + email (one failed attempt per second), plus at most 20 failures per email (all IPs) and 100 per IP (all emails) per 10 minutes; a successful login doesn't reset the per-email count. The throttle check runs after the body is read so parallel requests can't slip past it. The IP is `cf-connecting-ip`, else the first `x-forwarded-for` entry, else the socket address.
- `secureHeaders` on every response (`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` so task UUIDs never leak via Referer, HSTS). HTML is `no-cache`, hashed `/assets/*` are immutable.
- Output diagrams go through `normalizeDiagram` (server) and every output item renders inside its own `ErrorBoundary` (client).
- `Cross-Origin-Resource-Policy` is deliberately off: HTML output runs in a sandboxed iframe with an opaque origin and must still load `/files` images.
- Error reports (`report()` in `server/app.ts`) send only the route pattern and stack, never the path or body: task UUIDs are access keys.

## Product decisions

- PWA is install-only (manifest + icons in `public/`), no service worker: offline mode is not wanted, and no SW means no stale build after a deploy.
- No write tokens on task links (see Access model).

## Known gaps (from the pre-production audit, accepted for now)

- Container runs as root; `node:24-alpine` tag is not pinned (prod is Node 24, the README says ≥ 22.18).
- Uploads are buffered in memory (capped by the larger of `MAX_FILE_MB` / `MAX_VIDEO_MB`, since the type is known only after reading the body); parallel uploads can overshoot `MAX_TASK_MB`.
- JSON is parsed regardless of `content-type`; `SameSite=Lax` is what blocks cross-site posts.
- Proxy headers are trusted when present: a client reaching the app directly can forge them to dodge the per-IP cap, leaving only the per-email cap (and 20 bad guesses lock that email for 10 minutes). The throttle is in memory, per process.
- `/healthz` answers 503 below `MIN_FREE_MB`, which also marks the container unhealthy; a proxy that routes only healthy containers then stops serving it. Point the Docker `HEALTHCHECK` at `/api/me` if low disk should alert rather than take the site down.
- A stale run marked failed gets `finished_at` = when it was marked, so its idle time counts in the project's average run time.
- Browser errors and crashes outside HTTP requests (except backup failures) are not reported.

## Testing notes

- `server/app.test.ts` is one sequential story sharing state (ids created in earlier tests are reused later) and sets small limits in env before importing the app (`MAX_FILE_MB`, `MAX_BODY_KB`, `MAX_RUNS`, `MAX_ITEMS`). Each test file gets its own `DATA_DIR` and module graph.
- `server/isolation.test.ts` aims every owner route at another user's rows (as another user, as an admin, signed out) and checks lists, search, tokens, task-link and share scope: add new owner routes to its `OWNER_ROUTES`.
- `web/task.test.tsx` mocks `./editor.tsx` and `./diagram.tsx`; the diagram mock throws on a `null` node like the real `layout()`.
- Local Node may differ from prod. For runtime-specific changes (tar, signals, headers) build and run the Docker image locally; `node:24-alpine` has busybox `tar`.

## Keep in sync

The agent API is documented in three places. Update all of them when routes or item kinds change:
- `skill/specdrop/SKILL.md`
- the "Reporting results" section in `server/markdown.ts#taskToMarkdown`
- `README.md`

## Deploy (generic)

- One container from `Dockerfile` (port `3000`) with a persistent volume at `/data`; env vars are listed in the README. Behind a TLS proxy set `PUBLIC_URL` to the `https://` origin (links for agents and the `Secure` cookie flag depend on it). With Cloudflare in front, SSL mode must be Full or Full (strict).
- Off-site backups: either `BACKUP_S3_*`, or a host-level backup of the whole `/data` volume. Restore from the app's `backups/*.tar.gz` inside it; a raw copy of the live `specdrop.db` may be mid-write.
- Health: `GET /healthz` (DB `select 1` + free space on `DATA_DIR` ≥ `MIN_FREE_MB`); the Dockerfile `HEALTHCHECK` calls it.
- After a deploy the runtime log starts with `specdrop on …, error reporting on|off`; backups log `backup written: …` or `backup failed` (failures also go to the error tracker).
- Quick live checks: `curl -sI <host>/` shows the security and cache headers; an oversized JSON body to `/api/login` must get `413`.
- Never commit or echo secret values (DSN, S3 keys, passwords). Environment-specific deploy notes (prod host, hosting setup) belong in the gitignored `CLAUDE.local.md`, not here.
