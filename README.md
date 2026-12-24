# specdrop

Task specs for AI coding agents. If you hand work to Claude Code, Codex or Cursor, write the task in specdrop instead of a chat prompt: a Notion-like page with text, checklists, attachments, diagrams and wireframes. Share its link with the agent; the agent reads the spec from the link and posts its results back into the task: progress logs, a write-up, PR links, files, diagrams, HTML prototypes.

![A task in specdrop: the spec on the left, the agent's run on the right](docs/task.png)

```
you: write spec ──► specdrop link ──► AI agent (specdrop skill) ──► results in Output
```

![specdrop demo: open a task spec, the agent posts progress and a result back into the task's Output](docs/demo.gif)

| Tasks | Spec | Agent result |
|---|---|---|
| ![Project page with a list of tasks and their status](docs/task-list.png) | ![Task spec in the block editor with a checklist](docs/spec-editor.png) | ![Agent's run in the task's Output: progress log, write-up and PR link](docs/agent-result.png) |

## Why

- **A spec as a link, not a chat prompt.** The task lives in one place you can edit, reuse and hand to any agent or computer. Reruns see the previous runs.
- **The agent posts results back.** Logs with progress, a Markdown write-up, PR and commit links, files and screenshots land in the task's Output, and the agent can ask you a question there and wait for the answer.
- **Visual specs agents can read.** Flowcharts, architecture and ER diagrams, wireframes and sketches reach the agent as structured text plus a PNG.
- **Self-hosted and small.** One container, SQLite, no external services required. MIT licensed.

![A wireframe block in a spec](docs/wireframe.png)

## Quick start

```bash
git clone https://github.com/igorkasyanchuk/specdrop && cd specdrop
docker build -t specdrop .
docker run -p 3000:3000 -v specdrop-data:/data -e ADMIN_PASSWORD=change-me specdrop
```

Open http://localhost:3000, sign in as `admin` / `change-me`, create a project and a task. Then install the agent skill (Claude Code, Codex, Cursor) from your server:

```bash
curl -fsSL http://localhost:3000/install.sh | sh
```

and tell your agent: *"Use the specdrop skill to do this task: http://localhost:3000/t/…"* (the task's **Copy prompt for AI** button copies exactly that). Deploying for real: see [Run](#run).

![A project's task list](docs/project.png)

## Features

- Block editor (BlockNote): headings, checklists, code, quotes, tables, images, file attachments — type `/`
- Paste or drop files and screenshots straight into the editor: each becomes an uploaded image/file block. Big images show as a small preview (drag the edge to resize); a click opens the full image
- **Dictate**: speech to text at the cursor (Chrome, Edge, Safari), with a microphone and language picker
- Diagram blocks in seven types — flowchart, architecture, state machine, ER, swimlane, screen flow (UI screens and the actions between them), wireframe: double-click to add, drag to connect, labelled arrows, one-click straighten, box-select + Del, ⌘C / ⌘X / ⌘V copy, cut and paste the selection (with the arrows inside it, into another diagram too), a selected node resizes from any edge or corner; a dragged node snaps to the others' edges and centers (guides show where it lines up), **Front** / **Back** move the selection above or under the rest, and a fill color paints its background
- **Wireframes** (UI mockups, like Balsamiq): a searchable catalog of 100+ web, desktop and mobile components in groups (frames, navigation, inputs, content, feedback, desktop, mobile, system, notes) with live previews; **system** has what sits behind the screen (database, API endpoint, actor, backend service, background job, third-party service, file storage, email, event, rule): an arrow from a form to a database says it is stored there; drag one onto the canvas (or click it), move, resize, double-click to write its text (`*` marks the current item, `|` splits table cells, `[Text]` is a button, **Accent** makes a button primary or a checkbox checked). Agents get the components back to front, each under the one it sits on, with its text, position and size, plus a PNG
- Sketch blocks: freehand pen, lines, arrows, boxes, ellipses, text, eraser, undo; **Photo** (or drop an image on the canvas) puts a photo or screenshot under the drawing to draw over it
- Every task has a public, unguessable link (UUID). The link gives read access and lets anyone post output
- **copy share link** (task or note ⋯ menu) copies a separate read-only link (`/s/<share id>`): spec and output, no posting, the task id never shows
- **Public project page** (project settings → public page, off by default): `/pub/<id>` lists the project's notes and brainstorms for anyone with the link, each opening its read-only share page; tasks stay private. Off stops the link, on again makes a new one
- Type `@` in the spec to link another of your tasks; agents get it as a link they can read for context
- Images in the spec and output open in a full-screen viewer (← →, thumbnail strip); output images show as a grid
- The spec locks while an agent works on it, when it is done and when it is archived; **unlock spec** in the task's ⋯ menu edits it anyway
- **Columns** puts input and output side by side per task, with a draggable divider
- Agents get Markdown: `curl https://HOST/t/<id>` (or `/api/tasks/<id>/md`). Diagrams come as text (nodes + edges) and a PNG
- Agents can add follow-up tasks to the task's project (`POST /api/tasks/<id>/tasks`), which you then edit on the web (the skill has them write each spec in blocks: `##` Goal, Context, Steps as a checklist, How to verify), and attach screenshots and files to a draft's spec (`POST /api/tasks/<id>/attachments`). A new task opens with an @link to the task it came from, and that task lists what was created from it, with status
- **Creates tasks**: tick it on a task (or a template) and its agent splits the spec into one or more draft tasks in the same project instead of doing the work (`Outcome: tasks` in the Markdown); a rerun sees the tasks already made and doesn't repeat them
- With an **agent token** (profile page, one per computer, named) an agent adds tasks without a task link: *"add a specdrop task: …"*. It lists your projects and asks which one when you didn't say, unless the repo's `.env` (or the environment) has `SPECDROP_DEFAULT_PROJECT_UUID=<project id>` (copy the line from the project's settings): then it adds it there
- ⌘K search: status dots and a status label for tasks, a folder for projects, a dashed page for templates and a page for notes; **new note** (titled with what you typed; Enter with no match makes it) and **notes** pinned at the bottom
- ⋯ menus: every item shows a letter on its right and that key clicks it (on a task row `d` deletes)
- Each browser tab is titled after its page (`Fix bug · Alpha · specdrop`), behind the marks for agents that ask or finished
- Output is grouped into runs with status (`in_progress → done | failed`) and updates live
- A run with no activity for `STALE_MINUTES` shows as **stale** (and leaves the quick access bar); the owner can mark it failed
- Agents can ask a question (`question` item, optionally with `options` you tap): the run turns `waiting`, the task lights up in the quick access bar and you answer on the task page
- **add comment** on a running run (it opens a dialog) to add something while the agent works (typed or dictated): the agent gets it in the response to its next update, and the comment shows when it has
- Runs can report `agent`, `model`, `tokens` (and/or `input_tokens` / `output_tokens`) and `cost`, shown on each run in the output; the project page shows tasks done this week, average run time, failure share and a per-agent/model comparison. **Run again** re-copies the prompt for a done or failed task
- Project settings hold an **agent context** (repo, stack, commands, rules), sent as `## Project context` at the top of every task's Markdown
- Templates: reusable specs (blocks + files); start a task from one in the + new task dialog
- **Notes** (account menu → notes): your own pages in the same block editor, for links, commands and code snippets you want to find again (⌘K searches them). Only you see them unless you share one (**copy share link** in its ⋯ menu, or the project's public page); agents never read them. A project has notes of its own too (its **notes** tab, + new note)
- **Files** (a project's fourth tab): upload (button or drop), rename, download, copy a link, delete; capped like a task (`MAX_FILE_MB` each, `MAX_TASK_MB` per project)
- **Project icons**: upload one in project settings, or **from website** fetches the icon the project's website shows (its `<link rel="icon">`, else `/favicon.ico`; the server refuses private and local addresses); shown on the projects page and the project's header
- **Brainstorms** (a project's second tab): a spec for ideas instead of a build. The agent posts options, HTML mockups, diagrams and a **mind map** whose nodes hold notes (a click opens a node in a side panel with the block editor). You edit the output (rename, add and delete nodes, edit write-ups, delete items), pick the items and nodes you like and **create a task** from them: a draft in the same project with their content, mockups attached as `.html` files and an @link back to the brainstorm. **Drill down** into a node to map just its branch, with breadcrumbs back up. The **share** link gives a public, read-only page of the brainstorm (drill-down included)
- Installable as an app (PWA)
- Invite-only accounts (email + password, first/last name), projects with tasks and a settings page (name, description, archive, delete; a new project opens there), breadcrumbs, ⌘K search with each task's status and your last 3 visited tasks on top, an optional quick access bar in the header with every in-progress task, each filled up to the agent's latest `NN%` estimate (profile page); hover or focus a pill for its card: project, run time, last update, progress and the agent's latest log line or its open question
- The projects page shows each project's icon, how many of its tasks agents are on (and how many ask you something), and sorts by last update or by name (remembered per browser; ← / → across projects follows it)
- **Archive** instead of delete: a task's `archived` status hides it from its project (the **archived** status filter shows those), an archived project moves to `/archived`. Nothing is removed and links keep working. **Auto-archive** (project settings) archives done tasks after 1, 2, 3, 5, 7, 10, 14 or 30 days
- When an agent finishes a task (done or failed), a card in the corner of any open specdrop page says so and links to it, until you dismiss it
- Deleting a task, project or user removes its uploaded files too; on boot, files of tasks that no longer exist are cleaned up
- **Profile & settings** page (`/profile`): name, email, password, agent tokens, an OpenRouter API key (stored encrypted, not used yet), log out everywhere, and per-browser preferences: theme, page width, text size (small, normal, large), date & time format (browser default, 24-hour, 12-hour am/pm, EU, US, ISO), quick access bar and its progress fill, sound, desktop notifications, maximize output when a task starts (its first run switches the page to columns with the input narrow, once), ← / → across all projects, debug mode (a **prompt** button on each task shows the prompt you copy and the exact Markdown the agent reads)
- Themes: system, light, dark, one dark, dracula, tokyo night, nord, gruvbox dark, catppuccin mocha, monokai, solarized light, github light, catppuccin latte, rose pine dawn, one light, and twelve creative ones: synthwave 84 (neon on a dusk grid), sakura (cherry-blossom paper), matrix (green phosphor terminal with scanlines), blueprint (white pencil on blueprint blue), newsprint (serif headlines on halftone newsprint), aurora (northern lights over a polar night), risograph (blue and pink two-ink print, misregistered headlines), deep sea (bioluminescent plankton in the dark), amber crt (amber phosphor monitor with scanlines), dune (sand ripples at sunset), cyberpunk (neon night city, glitching headlines, cut-corner buttons) and notebook (blue-ruled paper with a red margin, handwritten headlines); page width normal, wide or full screen
- **Snippets**: tick *snippet* on a template, then type `/snippet` in any spec to pick one or more and insert their blocks (and files) at the cursor
- A chime when an agent asks you something (any open specdrop tab, also in the background; off on the profile page); answer by typing or **dictate**
- The tab title counts the agents asking you (`(2) specdrop`) and shows `✓` / `✗` when a task you watched finishes; optional desktop notifications for both (profile page, while a specdrop tab is open)
- **Labels** per project: add them on a task page (type a new name, or pick one of the project's), filter by one in the project page's funnel next to status, delete unwanted ones in project settings (they come off their tasks)
- Project pages filter by status and label (the funnel next to search, remembered per project) and show each task's checklist progress and last run (summary, cost, duration); ← / → in a task's header step through the project's drafts and in-progress tasks (not shown on done or archived ones; with the profile setting, through every project that isn't archived)
- Phones: a two-line header (crumbs, search, account; then the quick access bar and page actions); swipe left/right in the image viewer
- Archive and **run again** ask for confirmation first
- **Duplicate** a task (the ⋯ menu on its page or its row): a new draft with the same spec and files, no runs. **download .md** (task ⋯ menu) saves the spec alone as a Markdown file (no API section, no task ids). **Archive done** archives every done task of a project at once
- Running runs show `running 12m · last update 40s ago` (amber after 15 quiet minutes), and a running run shows the agent's latest estimate (`40% · …` log lines, 5 less for each comment you add after it, not below 0) as a progress bar on the right of its header, next to **add comment**; the icon next to **output** shows each run's items newest first, links still on top (remembered per project); **copy md** on a run copies its summary, links and write-ups (images and files as links, via the share id) for a PR description or Slack
- ⌘K also finds tasks by words in their spec (title matches first); keys: `n` new task, `c` copy prompt, `j` / `k` move through a list, `⌘⇧D` starts / stops dictation (also while typing), `⌘↵` sends a comment or answer (Ctrl for ⌘ on Windows and Linux), `?` lists them
- Share links (`/s/…`) unfurl in Slack or Telegram with the task's title, status and last run summary (`og:` tags; never on `/t/` pages)
- Admins add users and see a stats dashboard, including disk used by uploads and by spec/output content, total and per user

## Run

```bash
docker build -t specdrop .
docker run -p 3000:3000 -v specdrop-data:/data -e ADMIN_PASSWORD=change-me specdrop
```

| env | default | |
|---|---|---|
| `ADMIN_EMAIL` | `admin` | first admin's login, created on first boot |
| `ADMIN_PASSWORD` | generated | first admin's password, only used while there are no users. Unset: a random one is printed once to the logs |
| `SESSION_SECRET` | random, kept in `DATA_DIR/session.secret` | cookie signing key |
| `ENCRYPTION_KEY` | random, kept in `DATA_DIR/encryption.key` | encrypts the API keys users store (OpenRouter). Not in the app's backups: keep it (or the volume), or users enter their keys again after a restore |
| `PUBLIC_URL` | from request headers | e.g. `https://specdrop.example.com`; used in links given to agents |
| `DATA_DIR` | `/data` | SQLite DB + uploads — mount a volume here |
| `MAX_FILE_MB` / `MAX_TASK_MB` | `10` / `100` | max size of one uploaded file / all files of one task (or of one project: its icon and files tab) |
| `MAX_VIDEO_MB` | `50` | max size of one uploaded video (`video/*`) |
| `MAX_BODY_KB` | `1024` | max JSON request body (run summary, one output item, …) |
| `MAX_RUNS` / `MAX_ITEMS` | `100` / `1000` | max runs per task / output items per task |
| `MAX_PROJECT_TASKS` / `MAX_TASK_BLOCKS` | `1000` / `2000` | no new tasks in a project that has this many / agents can't add tasks with more blocks than this |
| `BACKUP_HOURS` | `24` | how often to back up (DB snapshot + uploads as one `.tar.gz`); `0` turns backups off |
| `BACKUP_KEEP` | `3` | archives kept in `DATA_DIR/backups` |
| `BACKUP_S3_URL` | off | also push each archive here, path-style: `https://<account>.r2.cloudflarestorage.com/<bucket>/<prefix>` or `https://s3.<region>.amazonaws.com/<bucket>/<prefix>` |
| `BACKUP_S3_KEY_ID` / `BACKUP_S3_SECRET` / `BACKUP_S3_REGION` | – / – / `auto` | S3 credentials; use a key that can only write to that bucket. Region `auto` fits R2, use the real one for AWS |
| `STALE_MINUTES` | `60` | an `in_progress` run with no item or PATCH for this long shows as stale |
| `MIN_FREE_MB` | `100` | `GET /healthz` answers `503` when `DATA_DIR` has less free space |
| `BUGSINK_DSN` | off | optional error tracking: server 500s go to this Sentry-compatible DSN (Bugsink, GlitchTip, Sentry). Only the route pattern and stack are sent |

### Lost password

On the server (e.g. a terminal in the container): `npm run reset-password` gives the first admin a new random password, prints it and ends every session of that user; `npm run reset-password -- someone@x.dev` does it for that user.

### Backups

Local archives protect against bad deploys and mistakes, not against losing the disk; set `BACKUP_S3_*` for an off-site copy, or back up the whole `/data` volume with your host (e.g. a Coolify storage backup to S3) — the archives inside it are consistent snapshots. To restore: stop the app, then in `/data`:

```bash
tar xzf backups/specdrop-<date>.tar.gz   # gives backup.db + uploads/
rm -f specdrop.db-wal specdrop.db-shm && mv backup.db specdrop.db
```

### Coolify

New resource → this repo → Build pack **Dockerfile**, port `3000`. Add a persistent storage mount at `/data`, set `ADMIN_PASSWORD` and `PUBLIC_URL`, attach your domain.

## Agent skill

The docs page (`/docs`, account menu → docs; shown on the home page until you have a project) has a one-liner, or:

```bash
curl -fsSL https://HOST/install.sh | sh
```

This puts [`skill/specdrop/SKILL.md`](skill/specdrop/SKILL.md) into `~/.claude/skills/specdrop` (Claude Code, which doesn't read `~/.agents`), `~/.agents/skills/specdrop` (Codex and other [Agent Skills](https://agentskills.io) tools; override with `CLAUDE_SKILLS_DIR` / `AGENTS_SKILLS_DIR`) and, when `~/.cursor` exists, `~/.cursor/skills/specdrop` (Cursor), with the server it was installed from as the default. The agent uses the server from the task link first; for a bare task ID it uses `$SPECDROP_HOST` (e.g. `export SPECDROP_HOST=https://specdrop.example.com`), then a `SPECDROP_HOST=` line in the project's `.env`, and then that default, so one installed skill works with several specdrop servers. Then tell your agent: *"Use the specdrop skill to do this task: https://HOST/t/…"* — the **Copy prompt for AI** button copies exactly that.

## API

Public (anyone with the task id):

| | |
|---|---|
| `GET /api/tasks/:id/md` | task as Markdown, with API instructions; `?plain=1`: just the title and spec, without task ids (mentions as text, files via the share id) |
| `GET /api/tasks/:id` | task + runs as JSON; for the owner also `children`: tasks created from it (`{id, title, status}`), and `nav` (`?nav=all`: across projects) |
| `POST /api/tasks/:id/runs` | start run → `{id}` |
| `PATCH /api/tasks/:id/runs/:run` | `{status: "done" \| "failed", summary, agent, model, tokens, input_tokens, output_tokens, cost}` (all optional; any PATCH, even `{}`, is a heartbeat). `POST …/runs` takes the same metrics. Carries `comments: [{id, text}]` when the owner commented since the agent's last item post or PATCH and the run stays open |
| `GET /api/tasks/:id/runs/:run` | one run with its items; agents poll it for the answer to a `question` |
| `GET /api/tasks/:id/items/:item/html` | an `html` item's page as plain text, so a later run can pick a prototype up again (the task Markdown lists them under Previous runs) |
| `POST /api/tasks/:id/runs/:run/items` | JSON `{kind: log \| markdown \| link \| diagram \| html \| question \| mindmap, ...}` (`mindmap`: `{title, root: {label, content?, children}}`, `content` Markdown) or multipart `file=@x` (becomes `image`, `video` (plays inline) or `file`); `link` items show at the top of their run (agents post each PR they opened and the commits they pushed as links, and `## Previous runs` lists them for a rerun); a `question` (`{text, options?}`, up to 10 options) sets the run to `waiting`; the response carries `comments` like `PATCH` |
| `POST /api/tasks/:id/files` | multipart upload → `{url}` |
| `POST /api/tasks/:id/attachments` | draft tasks only: multipart `file=@x` (`caption` optional) or JSON `{url, name?, caption?, kind?}` (an `http(s)` URL, linked, not downloaded) → appends an image / video / audio / file block to the spec → `{kind, url, name, caption}` |
| `POST /api/tasks/:id/tasks` | `{title, text}` (Markdown: GitHub flavour, so headings, paragraphs, nested lists, checklists, quotes, fenced code, tables, images, `---`, bold / italic / strike / `code` and http(s) links become editor blocks; the skill has the full table) → new draft task in the same project, same owner, opening with an @link back to this task (which lists it) → `{id, url}` |
| `GET /api/share/:shareId` | read-only task, brainstorm or note + runs (task id replaced by the share id, `@mentions` as plain text, no run agent/model/tokens/cost) |
| `GET /api/pub/:shareId` | a project's public page: `{project: {title, description}, notes, brainstorms}`, each `{id: share id, title, …}`; `404` while it is off |

`GET /healthz`: `{ok, free}` (DB answers, free bytes on `DATA_DIR`), `503` when low on disk. The Docker `HEALTHCHECK` uses it; point Coolify's health check or an uptime monitor at it too.

Agent tokens (`authorization: Bearer <token>`, own data only; any number per user, made on the profile page: `GET /api/tokens` lists `{id, name, created_at, last_used_at}`, `POST /api/tokens {name?}` → `{id, name, token}` with the token shown once (blank name: `computer N`), `DELETE /api/tokens/:id` revokes one; log out everywhere and a password change revoke them all), on two routes only:

| | |
|---|---|
| `GET /api/projects` | your projects `[{id, title, description, archived, icon, tasks, in_progress, waiting, updated_at}]`, last updated first |
| `POST /api/projects/:id/tasks` | `{title, text}` (Markdown) → new draft task → `{id, url}` |

Signed in (cookie, own data only): `POST /api/logout`, `POST /api/logout-all` (ends every session of your account and its agent tokens), `GET/POST /api/projects`, `GET/PUT/DELETE /api/projects/:id` (`PUT {archived: true}` archives, `{agent_context}` sets the project context, `{website, github, link}` the project page's links: http(s) URLs or `''`, `{auto_archive: 0|1|2|3|5|7|10|14|30}` archives done tasks after that many days, `0` never; `GET` also lists the project's `notes`), `PUT /api/projects/:id {public: true|false}` (the public page; `→ {share_id}`), `POST /api/projects/:id/icon` (multipart `file` (an image up to 512KB), or `{from: "website"}` → `{icon}`), `DELETE /api/projects/:id/icon`, `POST /api/projects/:id/files` (multipart `file` → `{id, name, url, size, mime}`; `GET /api/projects/:id` lists `files`), `PUT /api/projects/:id/files/:file` (`{name}`), `DELETE /api/projects/:id/files/:file`, `GET /api/projects/:id/stats`, `POST /api/tasks/:id/runs/:run/items/:item/answer` (`{text}`, answers a question), `POST /api/tasks/:id/runs/:run/comments` (`{text}`, a `comment` item for the agent on a run that is `in_progress` or `waiting`, else `409`; ⌘↵ sends it on the page), `POST /api/projects/:id/tasks` (`{template: id}` to copy one, else `{title, text}`; `{brainstorm: true}` makes a brainstorm), `PUT/DELETE /api/tasks/:id/runs/:run/items/:item` (edit an output item with the fields an agent posts, the kind stays; or delete it), `POST /api/tasks/:id/promote` (`{title?, picks: [{item, node?}]}`, up to 50 output items or mind map nodes → a new draft in the same project → `{id, url}`), `GET/POST /api/templates` (each with `snippet: 0|1`), `GET/POST /api/notes` (your notes, edited and deleted like templates through `PUT/DELETE /api/tasks/:id`; `POST {project}` makes one in that project's notes tab), `GET/PUT /api/openrouter` (`{key}`, `''` removes it; stored encrypted, only `…` + its last 4 characters come back), `PUT/DELETE /api/tasks/:id` (`status`: `draft | ready | in_progress | done | failed | archived`; `{labels: [names]}` sets the task's labels, up to 20 of 40 characters, a new name makes a project label (200 per project) → `{labels}`; `{snippet: true|false}` on a template; `{makes_tasks: true|false}`: the agent's outcome is new tasks), `POST /api/tasks/:id/snippets` (`{ids}` of up to 20 of your snippet templates → `{blocks}` to insert, their files copied into this task), `GET /api/search?q=` (titles, then words in specs), `POST /api/tasks/:id/duplicate` (a new draft with the spec and its files, no runs → `{id, url}`), `POST /api/tasks/:id/move` (`{project}`: into another of your projects with its runs, files and labels, `409` when it is full → `{ok, project}`), `POST /api/projects/:id/archive-done` (`{brainstorm?: true}`; archives every done task, or brainstorm → `{archived}`), `DELETE /api/projects/:id/labels/:label` (takes the label off its tasks; `GET /api/projects/:id` lists `labels` `{id, name, tasks}` and each task's label names), `GET /api/active` (the quick access bar: in-progress tasks with `waiting` and `progress`, the agent's latest `NN%`, plus `project`, `started`, `activity`, `last` and `question` for a pill's card); `GET /api/tasks/:id?nav=all&sort=name` steps across projects by name.

Admin: `GET/POST /api/users` (`{email, password, admin, first_name, last_name}`), `PATCH/DELETE /api/users/:id`, `GET /api/admin/stats`. Everyone can `PATCH /api/users/<own id>` with `{password, email, first_name, last_name}`.

Login is throttled per IP + email (1 s after a failure), with at most 20 failures per email and 100 per IP in 10 minutes (`429`). Behind a proxy the IP comes from `cf-connecting-ip` / `x-forwarded-for`. Sessions are rows in the DB: logout, **log out everywhere** and a password change end them for real.

Limits (see env above) answer `413` for a too-large body or file and `409` once a task hits its run or item cap. Uploaded files are served with `Content-Security-Policy: sandbox`, and HTML output is rendered in a sandboxed iframe without same-origin access, so anything an agent posts can't run as the site.

## Develop

```bash
npm install
ADMIN_PASSWORD=dev npm run dev   # API on :3000, Vite on :5173
npm test && npm run typecheck
```

Node ≥ 22.18 (uses built-in `node:sqlite` and TypeScript type stripping — no build step for the server).

## More from the author

- [prunto](https://github.com/igorkasyanchuk/prunto): self-hosted image host so AI agents can put screenshots in PRs.
- [artifacto](https://github.com/igorkasyanchuk/artifacto): drop an HTML file, get a link with comments your agent can read.
- All projects: [igorkasyanchuk.com](https://www.igorkasyanchuk.com/)

## License

MIT
