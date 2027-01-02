# Views for the Pine app

A view is a TypeScript or JavaScript script that draws all of pine inside the Pine desktop app's
View panel ([desktop.md](desktop.md), "The view"): agents, active work, hand-offs, sub-agents,
tools, MCP servers, skills, sources, schedules, conversations, boards, and pending approvals.

## Built-in views

| View | Description |
|---|---|
| `overview` | Default. Built-in internal view: live grid of active and recent sessions. While working, cards show live tooling (browser, app control, diffs, terminal/test output, and progress bars). When idle, cards switch to visual impression grids (Design artboards, Canvas playgrounds, session images), PR/code summaries, visited site strips, terminal receipts, and a unique geometric sigil and short ID per session. Rendered directly in the app (desktop, web, and mobile). |
| `agents` | Built-in internal view: live agent operations and topology view with full task/tool/conversation context, active delegation & sub-agent trees, triggers (sources & schedules), live boards with task text, and MCP/skill wiring. Rendered directly in the app (desktop, web, and mobile). |
| `office` | User-folder script (`~/.pine/views/office.ts`). Pixel-art tower house with a room per agent, at work in it in the shape and color of its avatar (a robot for one with initials) (main under the roof), day/night sky, and animated hand-offs. |
| `workshop` | User-folder script (`~/.pine/views/workshop.ts`). North Pole workshop: main agent is Santa, other agents are elves. |

`overview` and `agents` live inside the Pine app itself (never stored in `~/.pine/views/`) so they
can render live session previews, real task/tool details, and one-click actions. On upgrade from an
older Pine, an unmodified `~/.pine/views/overview.ts` is retired automatically; if you customized
it, your copy is kept beside it as `overview-mine.ts` (reported in startup notices).

Pine keeps `office.ts` and `workshop.ts` up to date on startup. To customize one, copy it to your
own filename (`my-office.ts`). Editing a bundled script directly causes pine to restore its version
and keep yours beside it as `<name>-mine.ts`. Deleting a bundled script keeps it deleted.

| Setting / Rule | Details |
|---|---|
| Location | `~/.pine/views/<name>.ts` or `.js` (`.ts` wins over `.js`) for custom script views. |
| Naming & size | `^[a-z0-9][a-z0-9._-]{0,63}$` (max 64 chars, max 1 MB). |
| `ui.view` | Selected view name in `pine.json`, also switchable at the top of the View panel (`⇧⌘O`, `☰ > View`, or `View > Toggle View`) or via `set_setting`. Default `overview`; `"off"` hides the panel and menu item. |
| Platforms | Built-in views (`overview`, `agents`) work on desktop, web, and mobile. Custom script views (`office`, `workshop`, and your own `.ts`/`.js` files) run on desktop only in a sandboxed iframe with structure-only state. |
| Reloading edits | Close and reopen the View panel to reload a changed script file. |

## Writing a view

A view is a single file importing only from `"pine/view"` with a `defineView` default export. The
daemon strips TypeScript types via Node's `stripTypeScriptTypes` (`mode: "strip"`), so use erasable
syntax only (no `enum`, `namespace`, or parameter properties).

```ts
import { defineView, running } from "pine/view";

export default defineView((host) => {
	const list = document.createElement("ul");
	host.root.append(list);
	const draw = () => {
		const s = host.state();
		list.replaceChildren(
			...s.agents.map((a) => {
				const li = document.createElement("li");
				const busy = running(s.work).filter((w) => w.agent === a.id).length;
				li.textContent = `${a.id} (${a.mode}): ${busy ? `${busy} working` : "idle"}`;
				li.style.color = a.color;
				li.onclick = () => host.select({ agent: a.id });
				return li;
			}),
		);
	};
	draw();
	const stop = host.on("state", draw);
	return () => stop();
});
```

On startup, pine keeps `views/.pine/view.ts` (module types) and `views/tsconfig.json` up to date,
plus `views/AGENTS.md` (guide for you or a coding agent opened there; pine's own agents never read
or write it; if pine updates an edited guide, yours is saved as `AGENTS.before.md`).

### Exports from `pine/view`

| Export | What it does |
|---|---|
| `defineView` | `defineView((host) => cleanup?)` — default export. Runs once when the panel opens; optional cleanup runs on close. |
| `ViewHost` | Passed to `defineView`: `root` (empty container), `state()` (current `ViewState`), `on("state", fn)` (throttled updates while active, periodic while idle; returns unsubscribe), `on("happening", fn)` (per-event stream; returns unsubscribe), `select(target?)` (inspect `{ agent }`, `{ work }`, or `{ board, task? }` below the view; empty shows log), `open(target)` (opens `{ agent }` or `{ work }` in a tab; ignores `{ board }`). |
| `Detail`, `detailAt` | `detailAt(zoom, was?, at?)` returns `"far"` (`< 0.5`), `"mid"`, or `"near"` (`> 1.2`). Passing `was` adds hysteresis so zoom levels do not flicker. |
| `running`, `unsettled`, `progress`, `tasksOf` | `running(work)` filters active work; `unsettled(board)` counts open + taken + blocked tasks; `progress(board)` returns `0..1` completion; `tasksOf(board)` returns the newest 200 tasks. |
| `tiling`, `stages` | Board layouts: `tiling(board, width, height, sizes, between?)` packs tasks into columns of square tiles (picking the largest `[size, gap]` that fits) returning `{ size, gap, tiles: [{ task, x, y }], height, more }`; `stages(board)` groups tasks into dependency rows (max depth 8). |
| `frame`, `ease` | Camera math: `frame(aim, view, whole, { zMax, min, step?, zMin? })` computes `{ x, y, z }` (`step: 1` for pixel art); `ease(cam, target, dtMs)` smoothly interpolates position and log-zoom. |
| `union`, `inside`, `along`, `lengthOf` | Geometry helpers for `Box` (`{ x, y, w, h }`) and `Pt` (`{ x, y }`) paths. |
| `seeded`, `hashOf`, `mix`, `shade`, `rgb` | Deterministic PRNG (`seeded`), FNV-1a string hash (`hashOf`), and `#rrggbb` color helpers (`mix`, `shade`, `rgb`). |

## Data exposed to a view

Views receive structure and status only — never prompts, answers, task/board text, errors, tool
arguments, file paths, conversation/branch names, models, secrets, goal/swarm objectives, to-do
text, or event payloads. When you select a task, the panel renders its text outside the view frame.

| Type | Shape |
|---|---|
| `ViewState` | `{ at, agents, work, inputs, schedules, boards, selected?, dark, focused }`. Times are page-clock `Date.now()` ms. `dark`: dark theme active. `focused`: app window is in front (throttle animations when `false`). |
| `ViewAgent` | `{ id, name, main, color, face?, mode, mcp, skills, sources, schedules, conversations }` (main agent first; `name` is what the owner calls it, else the id; `color` is `#rrggbb`; `face`: `{ d, x, y, gap }`, the avatar's shape as an SVG path on a 100×100 grid to fill and stroke 10 wide, with where its eyes are; none for an avatar with initials). |
| `ViewConversation` | `{ id, main, branchOf?, worktree, busy, outside, goal?, swarm? }`. `id` is a session-stable number (never the name). `goal`: `"active" \| "waiting" \| "paused" \| "met" \| "blocked" \| "limit"`. `swarm`: `{ status: "active" \| "waiting" \| "done" \| "paused" \| "limit", round, until, checking }`. |
| `ViewWork` | Active runs and runs ended within 30 minutes: `id`, `agent`, `copy` (sub-agent), `parent?`, `depth`, `from` (`ViewFrom`), `doing` (`ViewDoing`), `tool?`, `mcp?`, `skill?`, `steps?` (`{ done, total }`), `round?`, `board?`, `waitingOn`, `started`, `finished?`, `tools` (count), `calls?` (last 12 `ViewCall`: `{ tool, mcp?, at, ms?, ok? }`), `asking`, `mode?`, `held` (stricter than agent mode), `outside`, `conversation?`, `branch`, `worktree`, `swarm?` (`"lead" \| "check"`). |
| `ViewFrom` | `{ k: "you" }`, `{ k: "clock", name? }`, `{ k: "source", name }`, `{ k: "outside", name }`, `{ k: "agent", id }`, `{ k: "copy", id }`, `{ k: "pine" }`. |
| `ViewDoing` | `"thinking" \| "tool" \| "writing" \| "waiting" \| "asking" \| "done" \| "failed" \| "cancelled"`. |
| `ViewInput` | `{ id, kind, name, type?, count, last?, agents, failing }` (`kind`: `"you" \| "clock" \| "source" \| "outside"`). |
| `ViewSchedule` | `{ name, agent?, when?, next?, last? }`, ordered by next run (`last` tracks runs while panel is open). |
| `ViewBoard` | `{ id, scope, name?, agent?, conversation?, open, taken, done, failed, blocked, notes, workers, tasks }` (`scope`: `"conversation" \| "agent" \| "all"`, active boards first). |
| `ViewTask` | `{ id, state, after, worker?, agent?, by?, posted?, since?, notes?, asked?, outside? }`. `state`: `"open" \| "waiting" \| "taken" \| "blocked" \| "done" \| "failed"`. `by`: agent id or `"you"`. `asked`: `"open" \| "answered"`. |
| `ViewHappening` | Event stream (`k`): `started`, `ended` (`failed`), `tool` (`mcp`), `toolEnded` (`ok`), `skill`, `steps`, `event`, `scheduled`, `said`, `branched`, `worktree`, `goal`, `swarm`, `outside`, `handed`, `answered`, `copied`, `asked`, `decided` (`allowed`), `sent`, `board` (`change`: `posted \| taken \| released \| settled \| removed`). |

## What a view cannot do

A view runs in an opaque-origin `<iframe sandbox="allow-scripts">` under `VIEW_CSP`
(`default-src 'none'`, `script-src 'self' blob:`, `style-src 'self' 'unsafe-inline'`,
`img-src data: blob:`, `font-src 'self' data:`, `connect-src 'none'`, `media-src 'none'`,
`worker-src 'none'`, `frame-src 'none'`, `object-src 'none'`, `form-action 'none'`). It has no
network access, no storage or cookies, no access to the app bridge or daemon, and no imports
outside `"pine/view"`. The panel rejects unknown `select`/`open` targets. `~/.pine/views` is inside
pine's home and closed to agents.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Panel reports view stopped with error | Runtime exception in the script. Fix the file, then close and reopen the panel. |
| View greyed out in picker | Invalid filename (uppercase/spaces/> 64 chars) or file over 1 MB. |
| "Could not show the view" | Non-erasable TypeScript (`enum`, `namespace`, parameter properties). |
| View panel button missing | No valid views in `~/.pine/views`, or `ui.view` is `"off"`. |
| Edits to `office.ts` disappeared after update | Restored by pine; your copy is kept as `office-mine.ts`. |
