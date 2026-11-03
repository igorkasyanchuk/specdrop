---
name: specdrop
description: Execute a task spec shared via a specdrop link and report results back to it, or add a new task to one of the user's specdrop projects. Use when the user gives a URL shaped like https://<host>/t/<uuid> (a specdrop task), a specdrop task ID, says "do this specdrop task", asks to work on / report results to a specdrop link, or asks to add / create a specdrop task.
---

# specdrop

A specdrop task is a spec (text, checklists, links, diagrams, attachments) written by a human.
Your job: read it, do the work, and post the results back to the task's **Output** via the API.
Everything is keyed by the task link — no token needed (only adding a task *without* a link takes the user's agent token, see below).

## 0. Which server

specdrop is self-hosted, so pick the server (`H`, an origin like `https://specdrop.example.com`) in this order:

1. the origin of the task link the user gave (`https://<host>/t/<id>` → `https://<host>`);
2. when the user gave only a task ID, or no task at all: `$SPECDROP_HOST`, else a `SPECDROP_HOST=` line in `.env` in the current project;
3. the server this skill was installed from: `{{DEFAULT_HOST}}` (skip this if it is not a URL, e.g. the file was copied from the repo);
4. otherwise ask the user.

```bash
# rule 2: the env var wins, then the project's .env (plain, quoted or `export` lines)
SPECDROP_HOST=${SPECDROP_HOST:-$(sed -nE "s/^(export +)?SPECDROP_HOST=[\"']?([^\"' #]+).*/\2/p" .env 2>/dev/null | tr -d '\r' | tail -1)}
H=https://<host>   # from the rules above, no trailing slash
ID=<task uuid>
```

## 1. Read the task

```bash
curl -s $H/api/tasks/$ID/md
```

- Read all of it. Diagrams are given as text (nodes + edges) plus a PNG URL — open the PNG when layout matters. See "Reading diagrams" below.
- Download attachments / images that matter (`curl -sO <url>`) and look at them.
- "Previous runs" lists earlier attempts; if present, continue from them rather than redoing.
- `@Title` links (`$H/t/<other id>`) are other specdrop tasks the author mentioned as context: read the relevant ones with `curl -s $H/api/tasks/<other id>/md`. Only read them; post results to this task only.
- If the spec is ambiguous in a way that blocks you, ask the user before starting.
- Name your session after the task, so the user can find it among their agents: `specdrop: <task title>`
  (the title is the first `# ` line). Use whatever your environment offers: a set-session-title / rename tool,
  or `/rename` if you can run it. Skip this when there is no such thing.

## 2. Start a run

```bash
RUN=$(curl -s -X POST $H/api/tasks/$ID/runs -H 'content-type: application/json' -d '{}' | jq -er .id)
```

This marks the task `in_progress`. Use one run per attempt. You may send `agent` and `model` here already (see Finish).

The task Markdown may start with a `## Project context` section (repo, stack, commands, rules for the whole project): follow it.

`Type: brainstorm` under the title (and a `## Brainstorm` section) means the author wants ideas, not a build: explore the
idea and post options as separate items (write-ups, one `html` prototype per option (see 4b), diagrams, a `mindmap`); don't change
code unless the input asks for it. When the direction depends on the author (audience, constraints, which option to take
further), ask (3b), with `options` they can tap, and keep exploring while you wait. The author deletes what they don't like
and turns the rest into tasks. A rerun lists the mind maps as the author left them under `## Current mind maps`: build on those.

`Outcome: tasks` under the title (and a `## Outcome: tasks` section) means the author wants tasks, not the work: split the
input into one or more tasks and add each as a draft (see "Create follow-up tasks"), each spec complete enough for an agent
to do alone (goal, context, `- [ ]` checklist, how to verify, what must be done first) and laid out in blocks, as shown there. Don't change code unless the input
asks for it. Unsure how to split it? Ask (3b) first. Finish with a `markdown` item listing the tasks (title + url).
`## Tasks created from this one` lists the tasks earlier runs added: don't add them again.

## 3. Log progress while working

Post short log lines at meaningful milestones (not every command), each starting with how far along the whole task is:

```bash
curl -s -X POST $H/api/tasks/$ID/runs/$RUN/items -H 'content-type: application/json' \
  -d '{"kind":"log","text":"40% · Implemented parser, running tests"}'
```

The percentage is your estimate of the time spent so far against the whole run. Plan the steps first and weigh each by
how long it takes; every round of code review the spec asks for (e.g. `/code-review`, including its fixes) counts as 10%,
so with two rounds the work before them ends at 80%. It only goes up; 100% is the finishing `PATCH`.

A run with no item or PATCH for an hour (server `STALE_MINUTES`) shows as **stale** and its owner may mark it failed.
During a long silent step, post a `log` item or send a heartbeat: `curl -s -X PATCH $H/api/tasks/$ID/runs/$RUN -H 'content-type: application/json' -d '{}'`.

**Comments from the author.** While you work, the author can add a comment to the run (more detail, a change of course).
The response to your next item post or `PATCH` then carries it, once: `"comments":[{"id":12,"text":"..."}]`. Read those
responses (don't send them to `/dev/null`) and follow comments like the spec. Comments that came in after you finished
are listed under `## Previous runs` for the next run.

## 3b. Ask the author (instead of stalling)

Blocked on something only the author can decide? Ask on the task instead of in your terminal. The run turns `waiting`,
the task lights up (with a chime) in the author's quick access bar, and they answer on the task page, by typing or
by voice (often from a phone):

```bash
# jq -e: no id (409 item cap, 413, network) stops here instead of polling forever
Q=$(jq -n --arg t "Postgres or SQLite for the cache?" '{kind:"question",text:$t,options:["Postgres","SQLite"]}' |
  curl -s -X POST $H/api/tasks/$ID/runs/$RUN/items -H 'content-type: application/json' -d @- | jq -er .id) &&
until A=$(curl -s $H/api/tasks/$ID/runs/$RUN | jq -er --argjson q "$Q" '.items[] | select(.id == $q) | .data.answer'); do sleep 30; done
echo "$A"
```

`options` (optional, up to 10) show as buttons: one tap answers with that text; the author can still type another answer.
Keep working on anything the question doesn't block while you wait. Don't wait forever: after a few hours without an
answer (or at once, if your environment can't wait), finish the run as `failed` with the question in the summary. The
author then answers in a new spec or reruns the task.

## 4. Post results

Item kinds (JSON body, `content-type: application/json`):

| kind | fields | use for |
|---|---|---|
| `log` | `text` | progress line |
| `markdown` | `text` | main write-up: what was done, decisions, how to verify |
| `link` | `url`, `title` | PR, deployed URL, commit |
| `diagram` | `diagram` (see below) | architecture / flow of what you built |
| `html` | `html`, `title` | self-contained HTML page (report, mockup), rendered in a sandboxed iframe |
| `question` | `text`, `options?` | ask the author and wait for `data.answer` (see 3b) |
| `mindmap` | `title`, `root` (see below) | map of an idea (brainstorms): the author opens a node to read its notes |

Files (screenshots, screen recordings, builds, reports) — multipart upload, becomes an `image`, `video` (plays inline) or `file` item:

```bash
curl -s -X POST $H/api/tasks/$ID/runs/$RUN/items -F file=@screenshot.png -F caption="Login page"
```

Limits (server defaults): JSON bodies up to 1 MB, files up to 10 MB (videos 50 MB), 100 MB of files per task, 100 runs and 1000 items per task. `413` = too large (split it or upload as a file), `409` = task is full.

Anything you publish or upload elsewhere for the task (an artifact, gist, deployed page, PR, hosted file): post its URL as a `link` item as soon as it exists. The page shows a run's links at the top of its output, above logs and write-ups.

Code changes: opened one or more pull requests? Post each as a `link` item (`{"kind":"link","url":"https://github.com/o/r/pull/42","title":"PR #42: Add CSV export"}`).
Pushed commits (with or without a PR)? Post a `link` to each commit, or one to the compare / branch view when there are many.
Nothing opened or pushed: post no such link. A rerun finds these links under `## Previous runs` and continues on the same PR or branch.

Always post at least one `markdown` item summarising the outcome. Use `jq -Rs` or a heredoc file to JSON-encode long Markdown safely:

```bash
jq -n --rawfile t result.md '{kind:"markdown",text:$t}' | curl -s -X POST $H/api/tasks/$ID/runs/$RUN/items -H 'content-type: application/json' -d @-
```

## 4b. Interactive prototypes (`html` items)

Authors like clickable prototypes: in a brainstorm, one per option; in a task, when a UI change needs a decision (post the
options, then ask (3b) which one), or as a report. How to make them good:

- **One self-contained page per idea.** Inline `<style>` and `<script>`; from outside only fonts (Google Fonts) or a CDN
  script. The title names the idea (`Prototype · 15 kanban board`); the `markdown` summary and mind map nodes refer to it by it.
- **Look like the product.** Read the project's design tokens (CSS variables, fonts, radii, the status colors) and copy
  them into a `:root` block; fill it with realistic data from the project (its real names, statuses, costs), not lorem ipsum.
- **A note banner on top:** which idea, what changes for the user, and what it takes on the server (routes, columns), so
  the author judges the scope from the picture.
- **Interactive where the interaction is the idea:** drag and drop, toggles, hover tooltips, shift-click ranges, an open
  popover. Fake the effect (a toast with the API call it would make); nothing talks to a server.
- **The frame:** a sandboxed iframe (`allow-scripts allow-popups`, opaque origin), about 900px wide on desktop and 560px
  tall (the author can drag it taller), white underneath. Put the key content in the first 560px, set your own `body`
  background, make it work at phone width (~360px). `localStorage`, cookies, `alert()`, form submits and requests to
  specdrop don't work in it. Images: upload them as files first (section 4) and use the absolute `$H/files/...` URL.
- **Build a set from one stylesheet:** shared CSS in `base.css`, each page's body in `<name>.body.html`, and a few lines
  of Node or shell that wrap every body into `<!doctype html>…<style>` + base.css + `</style>…`: each page stays
  self-contained and they all match.
- **Look before posting:** screenshot each page, look at it, fix overlaps and clipping:

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"   # Linux: google-chrome or chromium
"$CHROME" --headless=new --hide-scrollbars --window-size=900,600 --screenshot=$PWD/kanban.png file://$PWD/kanban.html
```

- **Post** (JSON bodies are capped at 1 MB, so keep pages lean):

```bash
jq -n --rawfile h kanban.html --arg t "Prototype · kanban board" '{kind:"html",title:$t,html:$h}' |
  curl -s -X POST $H/api/tasks/$ID/runs/$RUN/items -H 'content-type: application/json' -d @-
```

- **Pick them up again:** `## Previous runs` in the task Markdown lists earlier pages; fetch one as plain text with
  `curl -s $H/api/tasks/$ID/items/<item>/html > kanban.html`, iterate on the file and post the new version as a new item
  (only the author edits or deletes old ones). A task made from a brainstorm's picks has the picked prototypes attached as
  `.html` files: download them and build to that look.

## 5. Finish

```bash
curl -s -X PATCH $H/api/tasks/$ID/runs/$RUN -H 'content-type: application/json' \
  -d '{"status":"done","summary":"Added CSV export, PR #42","agent":"claude-code","model":"<model id>","input_tokens":150000,"output_tokens":34000,"cost":2.1}'
```

`agent` (your tool, e.g. `claude-code`, `codex`, `cursor`), `model`, `input_tokens` / `output_tokens` (integers; or just
`tokens` when you only know the total) and `cost` (USD) are optional; send what you know. Each run shows them in the
task's output, the project page compares agents and models by them; duration is measured by the server.

Use `"status":"failed"` with a summary of what blocked you if you could not complete it. Never leave a run `in_progress`.

## Create follow-up tasks

When the user asks you to create a specdrop task (or the work turns up something that deserves its own spec), add it to
the same project as the task you were given. `text` is Markdown (CommonMark + GitHub tables, task lists and
strikethrough), turned into editor blocks:

| Write | Becomes |
|---|---|
| `#` / `##` / `###` headings (`####`+ count as `###`) | headings |
| lines separated by a blank line | paragraphs; lines without a blank line between them join into one (end a line with two spaces or `\` to break it) |
| `- item`, `1. item`, `- [ ] step` / `- [x] done` | bullet, numbered and checklist items; indent 2+ spaces to nest |
| `> text` | quote |
| fenced code (```` ```lang ```` or `~~~`) | code block |
| `\| a \| b \|` + a `\|---\|---\|` line | table (first row is the header) |
| `![alt](https://…)` alone on a line | image (http(s) or `/files/…` URLs) |
| `---` | divider |
| `**bold**`, `*italic*` / `_italic_`, `~~strike~~`, `` `code` `` | inline styles (nest them: `**see [docs](https://…)**`) |
| `[text](https://…)`, `<https://…>`, bare `https://…` | links (http(s), `mailto:` or a `/path` on the host; other links keep only their text) |

Write plain Markdown, not HTML (raw tags stay as text) and not JSON-escaped text: build the request body with `jq`
(below) so newlines, quotes and backticks survive. Escape a literal `*`, `_`, `` ` `` or `|` with `\`.

Lay the spec out in several blocks, organized the way a person would write it, never as one long paragraph: a `##` heading
per section, one idea per paragraph or list item, one `- [ ]` item per step that can be checked off, commands and snippets
in fenced code. A good default:

```markdown
## Goal
Users can export a project's tasks as CSV.

## Context
- Why: the owner reports weekly from a spreadsheet.
- The project page lists the tasks; the export uses the same columns.

## Steps
- [ ] Add GET /api/projects/:id/export.csv (owner only)
- [ ] Add an "export CSV" button next to the project's search

## How to verify
- npm test passes
- A project with 3 tasks downloads a CSV with a header and 3 rows

## Depends on
- Nothing (or the task that must be done first)
```

```bash
jq -n --arg title "Add CSV import" --rawfile text spec.md '{title:$title,text:$text}' |
  curl -s -X POST $H/api/tasks/$ID/tasks -H 'content-type: application/json' -d @-
# → {"id":"<new id>","url":"$H/t/<new id>"}
```

The new task is a `draft` owned by the project's owner, who edits it on the web. Its spec opens with an @link back to
this task, and this task's page lists it (with its status) for the owner. Give the user its `url`, and post it
as a `link` item if you have a run open. Don't start working on it unless asked. `409` = the project is full, `413` = the spec is too long (over 2000 blocks by default).

### Attach screenshots and files

A draft (one you just created, either way) takes attachments: each call appends an image, video, audio or file block
to the end of its spec. Send a local file, or link one that is already hosted (the server links the URL, it doesn't
download it; to keep a copy on the server, download it yourself and send the file).

```bash
NEW=<new task id>
curl -s -X POST $H/api/tasks/$NEW/attachments -F file=@screenshot.png -F caption="Login page"
curl -s -X POST $H/api/tasks/$NEW/attachments -H 'content-type: application/json' \
  -d '{"url":"https://example.com/mockup.png","caption":"Mockup"}'   # optional: "name", "kind": image|video|audio|file
# → {"kind":"image","url":"…","name":"…","caption":"…"}
```

`409` = the task is not a draft any more (its spec is the owner's now), `413` = file too large or spec too long.

## Add a task without a task link

When the user asks you to add a specdrop task (“add a specdrop task: fix the login redirect”) and gave no task link,
use their **agent token**. It can only list their projects and add tasks to them.

```bash
# env var first, then the project's .env (like SPECDROP_HOST); never print it or write it into files or commits
SPECDROP_TOKEN=${SPECDROP_TOKEN:-$(sed -nE "s/^(export +)?SPECDROP_TOKEN=[\"']?([^\"' #]+).*/\2/p" .env 2>/dev/null | tr -d '\r' | tail -1)}
# the project to add to when the user names none (copied from the project's settings page), same lookup
SPECDROP_DEFAULT_PROJECT_UUID=${SPECDROP_DEFAULT_PROJECT_UUID:-$(sed -nE "s/^(export +)?SPECDROP_DEFAULT_PROJECT_UUID=[\"']?([^\"' #]+).*/\2/p" .env 2>/dev/null | tr -d '\r' | tail -1)}
curl -s $H/api/projects -H "authorization: Bearer $SPECDROP_TOKEN"
# → [{"id","title","description","archived","icon","tasks","in_progress","waiting","updated_at"}], last updated first
```

- No token, or `401`: tell the user to make one on `$H` (account menu → **profile & settings** → agent tokens, one per computer, or `$H/profile`) and put the
  `export SPECDROP_TOKEN=…` line it shows in their shell profile or the project's gitignored `.env`. Stop there.
- Pick the project the user named (match titles loosely). If they named none and `$SPECDROP_DEFAULT_PROJECT_UUID` is set,
  add it there without asking, and name that project (its title from the list) when you report the task (a `404` means
  it is not their project: tell them, then ask as below). Otherwise, when they named none, or the name matches no project
  or several, **ask the user which one**: list the titles of the projects that are not archived, numbered, and wait
  for the answer. Without that variable, never pick one silently; one project whose title plainly matches the current
  repo is fine to suggest, but still ask.
- Then write the spec (`text` is Markdown, same rules as follow-up tasks above) and add it:

```bash
PROJECT=<id of the chosen project>   # or $SPECDROP_DEFAULT_PROJECT_UUID
jq -n --arg title "Fix login redirect" --rawfile text spec.md '{title:$title,text:$text}' |
  curl -s -X POST $H/api/projects/$PROJECT/tasks -H "authorization: Bearer $SPECDROP_TOKEN" -H 'content-type: application/json' -d @-
# → {"id":"<new id>","url":"$H/t/<new id>"}
```

The task is a `draft` the user edits on the web. Screenshots or files the user gave you: attach them (see
"Attach screenshots and files" above). Give them its `url`; don't start working on it unless asked.
`404` = no such project of theirs, `409` = the project is full, `413` = the spec is too long.

## Reading diagrams

A diagram in the spec comes as a text block, then `Diagram image: <png url>`:

```text
Diagram type: flowchart
Nodes:
- [decision] Authed? (tag: AUTH, highlighted, fill: yellow)
    lines of the node's sub, indented under it
Edges:
- Request -> Authed?
- Authed? -> Serve page : yes
- Worker --> Queue : retry
```

- `[shape]` is the node's kind (see the shapes by kind below), then its label. `highlighted` is what the author marked as
  important; `fill: <color>` is a background color they picked to group or flag nodes (the spec's text usually says what it means).
- Edges are `from -> to : label` by the nodes' labels; `-->` is dashed: async, optional or a return path.
- **Wireframes** are UI mockups: read them as a screen, not a graph. They list components back to front, and a component
  indented under another one sits on it (a button on a card on a browser window), with `@ x,y w×h`: its position and size
  in px, y growing down. Things further down the list are drawn on top: a `dialog` or `toast` listed after the page covers it.
  - The label is the component's own text (button caption, field label, title, the address in a `window`); its lines are
    its items: links, list rows, tabs, options, chat messages, menu entries.
  - In those lines `*` marks the current / picked / selected one (the open tab, the current page, a checked option, the
    current step), `[Text]` is a button, `|` splits cells (`table` rows, the first one the header) or `name | value`
    (`properties`, `settings`, `menu` shortcuts), `-` in a `menu` is a separator, leading spaces in a `tree` are its levels.
  - `highlighted` on a component: a primary button, a checked checkbox, a switch that is on, a warning alert, a highlighted pricing plan or banner.
  - The system components (`db`, `api`, `actor`, `server`, `job`, `thirdparty`, `bucket`, `mail`, `event`, `rule`) are not UI:
    they say what sits behind the screen. An arrow from a form to a `db` means the form is stored there (its lines: the fields),
    to an `api` the endpoint it calls, to a `job` / `mail` / `event` what happens after; an `actor` is who uses the screen, a `rule` a check to enforce.
  - Build what it shows with the project's real components and styles, not a copy of the wireframe look; ask (3b) when the
    wireframe and the text disagree.

## Mind map format

```json
{ "kind": "mindmap", "title": "Login page", "root": { "label": "Login page", "children": [
  { "label": "Magic link", "content": "## How it works\n- email a one-time link\n- expires in 15 min", "children": [] },
  { "label": "Passkeys", "children": [{ "label": "Face ID / Touch ID" }] }
] } }
```

- A node has a `label`, optional `content` (its notes as Markdown, same rules as a task's `text`: headings, lists,
  checklists, quotes, code, tables, bold/italic/code and links) and `children`. Up to 500 nodes, 8 levels deep.
- Keep labels short (a few words) and put the detail in `content`: the author picks nodes to turn into tasks, and a node's
  notes and branch go into that task.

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

- `kind`: `flowchart` | `architecture` | `state` | `er` | `swimlane` | `screenflow` | `wireframe`
- `shape` by kind:
  - flowchart: `terminal`, `process`, `decision`, `io`, `note`
  - architecture: `service`, `database`, `queue`, `external`, `zone`
  - state: `initial`, `state`, `final`
  - er: `entity` (put fields in `sub`, one per line: `id uuid PK`)
  - swimlane: `lane`, `process`, `decision`, `terminal`
  - screenflow (UI screens and the user actions between them): `screen` (desktop window), `phone`, `action` (a click / tap, as a pill), `note`; put what is on a screen in `sub`, one line per element
  - wireframe (a UI mockup, laid out like Balsamiq; give every node `x`, `y`, `w`, `h`):
    frames `window` (label: the address), `appwindow` (desktop app, label: its title), `mobile`, `tablet`, `dialog`, `card`, `panel`, `drawer`, `box`;
    navigation `navbar`, `sidebar`, `tabs`, `breadcrumbs` (label `Home / Docs`), `pagination` (label `‹ 1 *2 3 ›`), `footer`, `stepper` (sub: steps, `*` the current one), `link`;
    inputs `button`, `iconbutton` (label: a glyph like `☰`), `input`, `password`, `date`, `textarea`, `select`, `checkbox`, `checklist`, `radio`, `toggle`, `search`,
    `calendar` (label: the month, sub: picked days `3 17`), `slider` (sub `40%`), `rating` (label: stars out of 5), `chips`, `buttongroup`, `upload`,
    `combobox` (sub: what is typed, then suggestions, `*` the highlighted one), `numberfield` (sub: the value), `timepicker` (sub `09:30`), `colorpicker` (sub: `red` `orange` `yellow` `green` `blue` `purple` `gray`, one per line, `*` the picked one);
    content `heading`, `text`, `image`, `avatar`, `list`, `table`, `chart` (sub: bar heights `4 7 5`), `linechart` (sub: values), `piechart` (sub: slices), `video`,
    `hero` (sub: text lines then `[Buttons]`), `stat` (sub: value, then a change like `+8%`), `accordion` (`*` the open section), `pricing` (sub: price, features, `[Button]`),
    `product` (sub: price, `[Button]`), `post` (label: the author), `chat` (sub: messages, `*` yours), `timeline`, `kanban` (label: the column, sub: cards), `codeblock`, `divider`,
    `carousel` (label `2 / 5`: the slide shown of how many), `avatars` (sub: names, label: more like `+3`), `map` (label: the place), `audio` (sub `1:24 / 3:05`);
    feedback `alert`, `badge`, `progressbar` (label `60%`), `tooltip`, `toast` (sub: its action), `banner` (sub: buttons), `spinner`, `skeleton`, `emptystate` (sub: text, `[Button]`), `ring` (label `72%`), `coachmark` (an onboarding tip; sub: text, the step `1/3`, `[Buttons]`);
    desktop `menubar`, `menu` (sub `Copy | ⌘C`, `-` a separator), `toolstrip` (sub: buttons, `|` a separator), `tree` (two spaces per level), `properties` (sub `Width | 120`), `statusbar`, `console`;
    mobile `appbar` (sub: actions on the right), `tabbar`, `bottomsheet`, `actionsheet` (sub: options, `*` destructive, the last one Cancel), `fab`, `settings` (sub `Wi-Fi | Home`, `on`/`off` draws a switch),
    `notification` (label: the app, sub: title then text), `otp` (label: digits typed), `keyboard`;
    system (what sits behind the screen; connect it with arrows) `db` (label: the table, sub: its fields), `api` (label `POST /api/signup`), `actor`, `server`, `job`, `thirdparty`, `bucket` (file storage), `mail` (an email sent), `event` (label `user.signed_up`), `rule` (a validation or permission);
    notes `callout` (label: a number), `note`.
    `label` is the component's own text (caption, field label, title); `sub` holds its lines, one per line (links, list items, tabs, options; table rows with `|` between cells, the first row the header), a leading `*` marks the current / picked one and `[Text]` is a button; `accent` makes a button primary, a checkbox checked, a toggle on. Frames sit behind what you place on them.
- Node fields: `label`, optional `sub` (second line, monospace), `tag` (small chip, e.g. `DB`), `accent` (highlight — use on 1–2 nodes max),
  `fill` (background: `red`, `orange`, `yellow`, `green`, `blue`, `purple` or `gray`), `x`, `y`, `w`, `h`, `z` (layer: higher is on top; frames default to -1, the rest to 0).
- Edge fields: `from`, `to`, optional `label`, `dashed` (async / return path), `accent`.
- Omit `x`/`y` to get automatic left-to-right layout. `zone` and `lane` are containers: give them `x`,`y`,`w`,`h` and place child nodes inside.
