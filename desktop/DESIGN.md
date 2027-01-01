# Designing pine's page

The Pine app, web client and mobile app draw the same `src/`. Use stock shadcn Base Nova on
Base UI, Tailwind v4 and Lucide. Before changing or reviewing the page, read the shadcn skill
(`.agents/skills/shadcn/SKILL.md` and its `rules/`), then this guide. The skill explains shadcn.
This guide sets the rules for Pine.

**These rules apply to every change to the page.** Match the control that does the same job in
the same amount of room. A 24px file row and a 32px conversation row are both right. Two different
sizes of Close in the same strip aren't. Start with stock, then apply the shared rules and the
specific rule for that surface. If a story, an audit or a nearby screen disagrees, flag the
mismatch. Don't copy it. The examples illustrate the rules; they aren't page code.

[Scale and states](#scale-and-states) · [Controls](#controls) · [Menus and overlays](#menus-and-overlays) · [Review](#before-approval)

[Window](#window-and-side-bar) · [Files](#files-editor-and-terminal) · [Reading](#conversation-and-reading) · [Writing](#composer-and-footer) · [Requests](#questions-approvals-and-setup) · [Settings](#settings-and-manual) · [Work](#work-panes) · [Browser and Design](#browser-and-design)

## Stock is the design

**Compose before you write.** Every part is stock components, composed the way shadcn's docs and
examples compose them, with their own variants, sizes and gaps. A page of a kind (settings, a
list, an empty state as `Empty`, a framed block as `Card`, a conversation) is the stock composition of that kind: find
shadcn's example for it and follow it. A good page reads like a shadcn example with pine's words
in it. Each part keeps its meaning: `Field` and `FieldSet` hold what is filled in, while what is
only read is an `Item` or plain HTML (`dl`, `section`); a dialog's words are its `Description`; a
confirmation's yes is `AlertDialogAction`, with the variant the action calls for, and
`AlertDialogCancel` only ever backs out.

```tsx
// Do: a settings page as shadcn composes a form.
<FieldGroup>
  <FieldSet>
    <FieldLegend>Updates</FieldLegend>
    <Field orientation="horizontal">…</Field>
  </FieldSet>
  <FieldSeparator />
  <FieldSet>…</FieldSet>
</FieldGroup>

// Don't: the same page as headings and boxes of your own.
<div className="flex flex-col gap-6">
  <h3 className="text-sm font-medium">Updates</h3>
  <div className="rounded-lg border p-4">…</div>
</div>
```

**The registry owns `components/ui`.** Its files are what the shadcn CLI writes for
`components.json`, and change only through the CLI. What stock cannot say in place is a
composition in `src/components/` that wraps the stock part; a wrapper that only renames or
bundles stock parts has no place. The chat components come from shadcn's registry too: AI Elements
is shadcn's pages of patterns, to compose in pine's own files, never the `@ai-elements` registry,
which is written on Radix.

**`className` places, the component styles.** A class says what the component cannot know: how
wide, where it aligns, whether it wraps, grows or truncates. Colour, type and spacing inside a
component are the component's: a monospaced value goes in a `code` or `span` inside the part,
not on the part. An icon outside a stock part carries `shrink-0`; inside one, the part sizes it.
Classes are on Tailwind's default scale; an arbitrary value is only for what no utility can say.

**Type has one base.** The root keeps the browser's 16px, each top-level part of the app (the
window, a side bar, a panel, a page) sets `text-sm` once on its root, and nothing below sets a
base size of its own: the stock parts carry their sizes. The one other base is the reading part's,
`text-read` (see "Reading comes first").

**Colour is a role.** Where shadcn has a token for the role, use shadcn's (`bg-muted`, `bg-accent`);
where it has none, add the role to the theme (`src/index.css`), never a colour to the markup, so
that every theme reaches it.

**Space comes from containers, and makes one rhythm.** Vertical rhythm is the stock containers'
own gaps, nested as shadcn nests them: the deeper a level, the tighter its gap, and things at the
same level always stand the same step apart. A gap of your own is for parts no stock container
holds, and takes a step the stock ones use: Tailwind's scale, in `gap-*` on the parent, never a
margin on a child. Edges line up: a page's parts share one column and one inset, the inset its
containers already carry, so that text starts at the same place from top to bottom. A part with
nothing to show is not rendered: an empty wrapper still takes its gap.

```tsx
// Don't: margins that fight it, and steps that differ between equals.
<FieldGroup>
  <Field className="mb-5">…</Field>
  <Field className="mt-1">…</Field>
</FieldGroup>

// Do: one column, the inset the card already has.
<div className="flex w-full max-w-2xl flex-col gap-6">
  <Card>…</Card>
  <Card>…</Card>
</div>

// Don't: a padding of its own on each block, so their text starts at different places.
<Card className="px-6">…</Card>
<Card className="px-3">…</Card>
```

**Loading has the shape of what comes.** While a part waits for what it shows, it draws stock
`Skeleton`s shaped like it, inside the same stock frame, so that nothing jumps when the real part
takes their place and no screen flashes in between. A part whose shape is not known yet, and work
under way, show that something is at work instead: loading and working read apart.

```tsx
// Do: the frame of the screen to come, with skeletons where its text will be.
<Empty>
  <EmptyHeader>
    <Skeleton className="h-5 w-48" />
    <Skeleton className="h-4 w-64" />
  </EmptyHeader>
</Empty>

// Don't: a different screen first ("Starting…"), or a spinner where the shape is known.
<div className="flex h-full items-center justify-center"><Spinner /></div>
```

**The stylesheet is a bridge.** `src/index.css` holds stock Tailwind and shadcn, the theme's
tokens, and what no `className` can reach. A look belongs in the markup.

**Every hand reaches it.** What the pointer can do, the keyboard can do: a control of your own is
the stock part that brings the keyboard with it (a `Button`, `Tabs`, a `Collapsible`, a link), and
shows keyboard focus with the [shared focus styles](#colour-and-interaction). Actions that appear
on hover also appear on keyboard focus. Keep them visible without hover, even on a wide touch
screen. A hint isn't a substitute for an accessible name or a way to open the details.

```tsx
// Do: a stock part with keyboard support and visible focus.
<CollapsibleTrigger render={<Button variant="ghost" />}>Details</CollapsibleTrigger>

// Don't: something only a mouse can use, with a focus of its own.
<div onClick={toggle} className="cursor-pointer focus:outline-2">Details</div>
```

## When pine departs from stock

pine departs from stock only for a reason that holds across the page, never for one screen. These
are the reasons; a departure that fits none of them is not made.

**Valid and usable come before stock structure.** Where stock composition would make invalid HTML
or the wrong behaviour, the HTML and the behaviour win, and the look stays as close to stock as
it can: a row with two actions is two side-by-side buttons, since a button cannot hold a button;
a choice that must not be dismissed by a click outside stays an `AlertDialog`, even where it looks
like a palette.

**Reading comes first.** Text the owner reads at length is at the reading size, `text-read`
(15px, with a relaxed line height: room between its lines, as shadcn's typography gives running
text); the controls around it stay stock. Headings in it follow shadcn's typography (`markdown.tsx`):
each level a clear step above the next, more room above a heading than below it. The reading size is a step of the type scale,
set once in the theme (`src/index.css`), not a size in the markup: the browser's 16px
(`text-base`) reads a size larger than Claude and the apps beside pine, and moving the root
instead would move every stock size with it. The reading part says it on its root, to the stock
parts inside by their slot (`[&_[data-slot=message]]:text-read`), and never in the `className` of
a stock part that has a size of its own: `cn` knows Tailwind's scale and not this step, so it
keeps both sizes and the stock one wins. A stock behaviour that serves the reader is kept
even when it looks like something to fix: fields at 16px on small screens, so that iOS does not
zoom on focus (a field that reads at the reading size takes it from `md:` up, from its group:
`md:[&_[data-slot=input-group-control]]:text-read`). Conversely, where stock cuts reading short —
`MessageScrollerViewport`'s bottom-only `scroll-fade-b` slicing lines hard under a borderless
header — `src/index.css` widens it to `scroll-fade` (top and bottom) without modifying `ui/`.

```tsx
// Do: the reading part sets the reading size once, on its root; the controls in it stay stock.
<section className="text-read">
  <Message>…</Message>
  <Button variant="ghost" size="sm">Copy</Button>
</section>

// Don't: the size written into the markup, the controls grown to match the text, or the text
// shrunk to match the controls.
<section className="text-[15px]">…</section>
<Button variant="ghost" size="sm" className="text-read">Copy</Button>
<Message className="text-xs">…</Message>
```

**Shapes stay put.** A part keeps its shape and its line when its state or its room changes: a
badge does not raise the line it sits on, a button that loses its label stays a button, a field's
text keeps the form's font, items in a row stay apart enough to read as several.

**Quiet over busy.** Use the [shared states](#colour-and-interaction) and [quiet badges](#fields-cards-and-small-parts).
No glow or background-coloured cutout rings. What runs all the time should cost nearly nothing
to draw: prefer a stepped fade to a shimmer that repaints every frame. Measure it.

**Content is not chrome.** The theme colours the app, not what the app shows: a QR code, a web
page or a picture keeps its own colours.

**One menu look everywhere.** The page draws its own right-click menus (`src/components/page-menu.tsx`),
not native OS popups. Use the [same rows and highlights](#menus-and-overlays) in dropdowns,
context menus, selects, comboboxes and searchable pickers. `src/index.css` matches the rendered
slots, groups and roles, including custom triggers.

### Pine extensions over stock shadcn

These extend stock shadcn for Pine's runtime constraints; use them instead of the raw primitive or generic upstream example:

| Stock primitive / pattern | Use in Pine | Why |
|---|---|---|
| `Tooltip` (`ui/tooltip`) | `HoverTooltip` (`src/components/hover-tooltip.tsx`) | Opens only on `(hover: hover)` devices so touch WebViews do not pop tooltips on programmatic focus. |
| `Spinner` / `TraceLine` shimmer | `Pulse` / `STEPPED_TRACE_TITLE` (`src/components/pulse.tsx`) | Stepped fade avoids continuous per-frame repaints while an agent works. |
| Native OS context menu | `PageMenu` (`src/components/page-menu.tsx`) | Keeps menu rows, spacing, and theme identical across desktop, web, and mobile. |
| `BubbleReactions` (cutout-ring overlay on `Bubble`) | Inline controls in `MessageFooter` | Agent answers are unboxed and cutout rings are disabled (`src/index.css`), so controls stay symmetric on every turn without margins. |

## A control means one thing

A list the owner lives in (the side bar first of all) is learnt once. Whatever is changed about how
it is shown (which agents, how it is grouped, what it is narrowed to) changes what is listed, never
what a gesture does. Before a change to such a list is done, walk it as its owner would, in every
grouping and scope it has, and ask of each thing on screen: do I know what this does before I
click, and does it do that everywhere? These are the side bar's answers; a change keeps them, or
changes them everywhere at once.

| What | Means, everywhere |
|---|---|
| A click on a line with a chevron (an agent, a folder, a worktree, a zone, a title) | It folds what is under it. It never opens or starts anything |
| An agent with only its own conversation | One line, without a chevron: there is nothing to fold, so the line is that conversation and a click opens it |
| A click on a row | It opens that conversation, task, board or automation. While searching, show matching sections unfolded without a fold button. Don't change the saved folds. |
| A conversation Plus | Opens an editable draft in that place. Preserve the agent and folder where specified. When several agents (or All agents) are shown in the side bar, both the toolbar Plus and a folder Plus open a menu of the agents in scope first (`StartWith`) so no conversation starts with an agent unseen. In a repository, take the default from Settings → General and offer Local/Worktree in the footer. Name the actual destination in the hint. |
| More (`⋯`), shown with the pointer or the keyboard on a line or a row | That thing's menu, and the same menu as its right click. Nothing is reachable by right click alone |
| A thing's menu | The same wherever the thing shows (an agent on its line, in the picker, as the picker), and never missing in one grouping or scope |
| A star | Pinned by the owner. Nothing else carries one |
| ⌘-click (Ctrl-click), Shift-click | Toggle one eligible row or select a range. The menu's Select follows the same eligibility. One menu serves the selection. Its bar replaces the toolbar without shifting the rows. |
| A drag (a conversation or selection) | Moves what is held to where it is dropped: onto Pinned, Archive, a custom zone, `+ New zone`, or another agent (which asks first, or unzones/unarchives the agent's own threads). A place that takes it shows the stock ring while it is over it, the list scrolls along at its edges, and what a drag does the menu does too |
| The tab in front | The side bar shows it: its agent, its row unfolded, highlighted and in sight. The list never moves for what is already in sight, nor under a click in the list itself |
| Zones, the first sections | Built-in `Pinned` and `Archive` wells plus cross-agent custom zones, all hidden when empty and revealed on drag, and reorderable by header drag or `Alt+↑`/`Alt+↓`. Zones default to `Global defaults` (mirroring the main list's grouping, sort, filters, rails, and alignment). Each zone's `⋯` (and right-click) menu holds per-zone `Group by`, `Sort by`, `Show`, `Layout`, and `Global defaults` (checked by default, greying out those four options; unchecking seeds independent per-zone settings), alongside an independent `Only show in zone` (omitted on Archive), rename, color, and remove. When at least one toggleable zone is populated, the sidebar's global `≡` view menu offers a tri-state `Only show in zones` master toggle (`✓` all / `–` mixed / unchecked none) that updates Pinned and all custom zones at once (and sets the default for new zones) without closing the menu. |
| Ephemeral, the last section | Ephemeral sessions (`_t...`) stay dimmed at rest (`text-faint/60` title and time, `text-faint/45` icon, muted `ephemeral` badge; full ink when active or hovered). They're always grouped into a collapsible `Ephemeral` section, closed by default and placed last underneath all other sessions: inside each agent when grouped by agent, or at the bottom of the list in time, folder, ungrouped, and single-agent views. |
| With whom something is started, where the place does not say | In the side bar, a single shown agent starts directly; several (or All agents) open an agent menu at the Plus (`StartWith`). Keyboard `⌘T` / empty-state New opens the unified draft screen (defaulting to the one agent shown, else the active agent or main, switchable before sending); automations open their form with its agent selector inside |
| An option of a menu | Offered only where it does something: no way to group by what there is one of |
| How the list is shown (the agents shown, grouping, order, filters), a fold, a pin, a name the owner gave | Kept with the window: the side bar comes back as it was left. What is not at its default lights the menu's button, and Reset to defaults undoes it |
| The order (Sort by) | One for the whole list, in every grouping. In `C/view-menu`, reorder checked levels by drag or Alt+↑/↓. Keep the held row opaque, mark the destination and preserve checks. Escape cancels a drag. |

## Explicit over clever

Predictable controls beat smart heuristics. Every visible mode, tab, filter, or range stays where
the owner put it, and follows three tests:

- **One unconditional default.** Pick a clear default rather than switching modes automatically
  based on live data conditions.
- **No hidden state.** A visible control maps one-to-one to stored state: two screens that look
  identical must never behave differently depending on how the owner arrived there.
- **Never move under the owner's feet.** Background updates refresh content, never the active
  mode, tab, or filter. When the chosen view is empty while another view holds data, explain why
  in the empty state and offer a direct action to switch instead of switching on the owner's
  behalf.

## Surface opt-in upgrades in context

Don't hide high-impact, low-cost optional capabilities solely inside Settings. When an opt-in
feature materially improves the workflow at little cost (e.g. an on-device neural voice pack,
`"Hey Pine"` wake word, mobile push alerts, or attaching an edited worktree), offer a one-time,
non-blocking contextual primer above the composer (`Item` `variant="outline"` `size="xs"`,
`@container/nudge bg-card`) at the natural moment the owner uses the related workflow:

- **Trigger in context, never on cold start** unless the platform itself requires an upfront
  permission (like mobile push on first connect).
- **One click to enable, one click to dismiss.** Perform the enable or download inline with live
  progress and error recovery rather than bouncing the owner into Settings.
- **Quiet and one-time.** Never block typing or sending, never re-show once dismissed or once the
  capability is already installed/enabled, and never render on platforms that don't support it.

## In-flow over modals

Keep configuration and multi-step work in-flow. Settings forms, detail editors, import/export,
pairing, and any multi-step or content-rich flow open as a `<Page back>` drill-down
(`settings-parts:Page`) or an inline `Collapsible` / `Disclosure` — matching chat approvals and
questionnaires, which stay inline above the composer.

- **Settings and entry points into Settings.** Build every Settings form (including single-field
  key or folder prompts) as a `<Page back>` sub-page or inline disclosure. Entry points outside
  Settings (sidebar, `AgentView`) navigate to that Settings sub-page with a back target instead of
  stacking a form dialog over chat.
- **Where `Dialog` and `AlertDialog` belong.** Reserve modals for blocking binary confirmations
  (`ConfirmDialog` / `AlertDialog`, `AccessTurnOnDialog`, incoming pairing) and short global
  overlays over the active workspace (`Palette`, media `LightboxDialog`, `Keys and commands`,
  `ShareDialog`, `QuickAskDialog`, `PublishDialog`, `EditFavoriteDialog`, startup notices).
- **Migrate as you touch.** Existing `SettingsDialog` and `ThingDialog` modals in `Settings.tsx`,
  `Peers.tsx`, and `DevicePairing.tsx` are legacy. When adding or editing a flow there, convert it
  to `<Page back>` or an inline disclosure rather than adding or extending a modal.

## When a request and stock disagree

Stock wins, unless one of the reasons above covers the request. Build the stock version and name
the gap in your answer: what was asked, what stock does instead, what departing would cost. When
the owner chooses to depart, the change says which reason it follows, or adds a reason here.

## Scale and states

**Use the named size, not a class that forces the measurement.** Values are CSS pixels at 100%
zoom, borders included. Padding is **horizontal/vertical**, type **size/line height**, `r` radius.
A wrapping row can grow. `@` means **container width**. Unprefixed breakpoints refer to the
viewport. Paths start in `desktop/src/`; `C/` means `components/`.

| Who owns it | What to change there |
|---|---|
| `components.json`, `C/ui/` | Base Nova on Base UI, Lucide. Registry variants, sizes and keyboard behaviour. No hand edits. |
| `index.css`, `theme.ts`, repo `src/theme-colors.ts` | Daemon roles → `cleanLook` / `applyLook` → root tokens. Fix shared focus, menus and badges once in CSS, not per caller. |
| Page or `C/` composition | Layout, names and state. Use Base UI `render` on the real trigger. Keep the stock `data-slot`. If replaced, check the **rendered** slot, group and state attributes. |
| Editor, terminal, browser and frames | Pine owns the frame, not the content. CodeMirror, xterm and Shiki use theme roles. Leave OS window buttons, system menus and native file dialogs to the platform. |

### Type, space and edges

| Use | Size and spacing |
|---|---|
| Root and chrome | Root 16/24. `--font-sans` (system, SF Pro Text, Inter, Segoe UI), `text-sm` 14/20. Secondary `text-xs` 12/16. Regular 400, labels and actions 500, page headings 600. Use tabular figures for counts and times. |
| Reading and writing | `text-read` 15/24.375 (1.625) for prose. Draft and reply 15/20.625 (1.375). Ordinary editable fields 14/20. Below `md` (768 **viewport**) editable text is 16/24, draft and reply 16/22. This includes searches inside pickers and inspectors. It doesn't enlarge code, terminal cells, buttons or Select labels. |
| Code | `--font-mono` (ui-monospace, SF Mono, JetBrains Mono, Menlo, Consolas). Values, paths, shortcuts where specified, code and logs. Keep surrounding labels in sans. See the panel and transcript rows for different leading. |
| Icons beside text | Align leading icons and disclosure arrows with the first line of a wrapped label, not the middle of the whole row. Centre the glyph within that line. |
| Space | Tailwind step 1 = 4px. Rules 1, neighbours 2, toolbar 4, compact groups 6, controls 8, row insets 10–12, card 16, field groups 20, sections 24, reading gutters 28–40. Specific rows below take precedence. |
| Corners | `--radius` 10. `sm/md/lg/xl/2xl/3xl/4xl` = 6/8/10/14/18/22/26. Typical: key 6, compact action or menu row 8, input or popup 10, pane or card 14, toast 18. Round avatars, dots, switch ends and the composer's Attach and Send/Stop. Joined edges are square. |
| Lines and depth | `border`, `input` or `line-soft` 1. Stock card and portal shadows. No hover elevation, local `dark:` colours or per-popup stacking fixes. Portals must clear sheets and native drag regions. |

### Colour and interaction

Read each pair as **surface → ink**. Use `background → foreground`, `card → card-foreground`,
`popover → popover-foreground`, `secondary → secondary-foreground`. `muted` is recessed;
`muted-foreground` is readable secondary text. `sidebar → sidebar-foreground` is the frame.
Send, Allow and New use `add`. Getting or installing a new tool counts as New. If the label
is hard to read on a solid button, use the colour on its border instead. Stop, Deny, Remove
and Delete keep their red text and soft background.

Use the shared styles, not raw theme swatches. `theme.ts` derives `--primary-ink`, `--danger-ink`,
`--destructive-foreground`, `--hunk-ink` and `--on-warn` for their actual fills. `index.css` supplies `--control-hover`,
`--control-open`, `--control-press` and `--control-edge`. Don't change the editor palette or
hard-code light and dark colours to fix one button.

**Marks show the selection.** Use the theme's `info` colour (`--selection-mark`) for a check,
radio dot, switch thumb or selected icon. Give selected tabs and pressed buttons a lighter
neutral background (`--active-fill`). Don't add a border or outline on click. Keep the normal
field border while typing, including in the composer.

**The border alone isn't enough.** When content hides the fill, add a check or a contrasting
`--selection-mark`. Try adjacent identical images, hover a neighbour, then Tab away. Can you
still tell which one is selected? Keep status marks, diffs, drag targets and inspection overlays
distinct from selection.

| State | What must be visible |
|---|---|
| At rest | Don't use `faint` for instructions, paths, destinations, errors or times. Check contrast on the actual surface, including translucent windows. Aim for 4.5:1 for ordinary text, 3:1 for a necessary boundary or state mark, not every divider or wash. |
| Hover / pointer down | Only actionable rows respond. Neutral hover (`accent → accent-foreground` in menus), stronger momentary `press`, no movement. Keep variant ink legible. |
| Open / on / current | Mark the open trigger. A persistent choice needs a mark or distinct fill and ink after the pointer leaves. Hovering its neighbour mustn't suggest a second selection. Distinguish current, selected and focused. |
| Keyboard | Buttons and tabs get a stronger fill on keyboard focus. The caret and a subtle change of fill show where you're typing. In a nested reply, only the field with the caret changes. Keep `--ring` for keyboard navigation on switches, checks, rows and scroll areas. |
| Disabled / busy / invalid | Native, ARIA and Base UI disabled states agree. Dim once (normally 50%). No hover, press or activation. Keep busy width stable. Pair `data-disabled` or `data-invalid` on `Field` with `disabled` or `aria-invalid` on the control. Explain the error beside it. Preserve focus and the destructive edge. |
| Touch and keys | Give icon actions a name and normally at least a 24×24 target. A 16px glyph isn't a target. Keep stock label and hit extensions for small controls. Adjacent hit areas never overlap. Reveal actions on focus and without hover, even on a wide touch screen. Invisible actions don't take taps. No nested buttons or two actions from one click. |
| Waiting and motion | First load: `Skeleton` r8 at the final size (shared delay 300ms, visible by 450ms). Refresh in place only for the same subject, query and scope. Distinguish empty, no matches, failure and work in progress. `Pulse` 8 for ongoing work, `Spinner` 16 for a pending action. Under reduced motion, stop travel, pulse and spin. Keep the working badge hollow and the queued badge solid. |

### What the shared styles match

- Keep `group/button`, `group/toggle` and `group/tabs-list` with their real roles. A toggle uses
  `aria-pressed`; a popup trigger uses `aria-haspopup` with `aria-expanded` or `data-popup-open`.
  A tooltip alone doesn't count. `aria-disabled` changes the paint, not the event handler. Guard
  activation if native `disabled` isn't available.
- Use a button or link for an actionable `Item`. A plain interactive row can use `data-action-row`
  for shared hover, press and focus. Keep static Items, facts and feed lines quiet. Preserve
  `data-sidebar`, `data-active` and `data-picked` on side bar rows. The subscribed agent's
  `agent-line` button sits directly inside `group/menu-button`.
- Keep the input or textarea directly in `group/input-group` (the draft allows one wrapper).
  A nested reply gets its own group. A disabled add-on doesn't dim the editor. Keep the native
  input directly inside `group/questionnaire-choice`. Give `group/attachment` a direct button
  or link for its face, separate from Remove. Match the rendered DOM after `render` or a `data-slot` change.

## Controls

### Buttons, groups and navigation

`Button` has no vertical padding to add. Centre the contents. Use `data-icon="inline-start"` or
`inline-end` beside a label; the component sets that side's inset and sizes the Lucide icon.
`C/bots-icon` for All agents follows Lucide's 24-unit view box, stroke 2 and round caps and joins.

| Size / square peer | Height | Type | Side / icon side | Gap | Inline / lone icon | r | Where |
|---|---:|---|---|---:|---|---:|---|
| `xs` / `icon-xs` | 24 | 12/16 | 8 / 6 | 4 | 12 / 12 | 8 | Inline, row tools, Copy, panel Close, message and footer actions |
| `sm` / `icon-sm` | 28 | 12.8/18.29 | 10 / 6 | 4 | 14 / 16 | 8 | Compact decisions, row actions, title bar tools |
| default / `icon` | 32 | 14/20 | 10 / 8 | 6 | 16 / 16 | 10 | Forms, dialog actions, main toolbar |
| `lg` / `icon-lg` | 36 | 14/20 | 10 / 8 | 6 | 16 / 16 | 10 | Stock large option, not the page default |

| Job | Use |
|---|---|
| Finish or create | Keep Next and Save neutral. Keep the `data-action` or `data-slot` for Send and explicit acceptance (Allow, Pair, Trust this key). Always allow gets an outline. Use `data-action="new-…"`, `data-action="install"` or `data-create` for actions that add something, including Get the extension. Leave Show the folder and ordinary file downloads neutral. |
| Open, change, show | `outline`, with the stock border and neutral hover. `secondary` is a quiet filled alternative on the raised surface. `link` uses foreground ink and underlines on hover. |
| Back, Cancel, tools | `ghost`, clear at rest. Keep Cancel neutral. |
| Stop or reject | Use `destructive` for Stop, Deny, Refuse, Remove and Delete. Keep the background soft, even on the final confirmation. The Bypass picker uses the same warning colours. |
| Related commands | `ButtonGroup`: join matching sizes with a single seam, no inside radii, r10 outer ends even on compact pairs. Leave 8 between groups. Don't join unrelated actions to save space. |
| Choice within a view | `Toggle` default 32, `sm` 28, `lg` 36 (height and minimum width), gap 4. `ToggleGroup` usually `outline sm`: spaced 8 apart, sides 10, r8. Joined (`spacing={0}`): sides 8, r10 ends. Preview/Edit and change ranges are spaced; reasoning, Local/Worktree, Details/JSON and drawing tools are joined. Keep the pressed mark when focus moves. |
| Switch panels | `Tabs` gap 8, `TabsList` 32 high, inset 3, default r10 on muted. Trigger 25 high, 6/2, gap 6, r8, 14/20 medium, icon 16. Fill the current tab in both variants. A `line` list has a transparent background and gap 4, no underline. Leave room below the **list** (6 in a scrolling strip); don't squeeze the trigger. |
| Path or hierarchy | `Breadcrumb` 14/20, gap 6, item gap 4. The last crumb identifies the open item. `Collapsible` takes the host row's size. Chevron and expanded state agree. No disclosure if there's nothing to open. |

### Fields, cards and small parts

| Part | Box and use |
|---|---|
| `FieldGroup` / `FieldSet` / `Field` | Gaps 20 / 16 / 8. Group related checks with a legend. `FieldContent` gap 2. Standalone `Label` 14/14, `FieldLabel` 14/19.25 medium, description 14/21. Link label and control even with a prefix, unit or hidden label. Keep the stock separator's 1px rule in its 20px slot. |
| `Input` / `Textarea` / `Select` | Input 32, 10/4; textarea min 64, 10/8. Both r10, 1px edge. Select 32 r10 (`sm` 28 r8), start 10, end 8, gap 6. Use `items` and `SelectGroup`; `Combobox` for searchable options. |
| `InputGroup` | 32, r10, auto height for textarea or block add-ons. Use `InputGroupInput` or `InputGroupTextarea`. Inline add-on: outer inset 8, vertical 6, gap 8, adjoining field inset 6. Block sides 10. `InputGroupButton` is different: ghost `xs` 24, sides 6, 14/20, gap 4, r7; `icon-xs` 24 with 16 icon, `icon-sm` **32**, not 28. |
| Search | Same 32 group and focus in Files, Find, Settings, Manual, Events, side bar and pickers. Reserve navigation and one Clear. Favour the query over hints. Keep caret, count and disabled directions visible. |
| `Checkbox`, `Switch`, `Slider`, `Progress` | Checkbox 16, r4, check 14. Switch for a setting: 32×18, thumb 14; small 24×14, thumb 10. Off must still show the track or box. Keep the track neutral and colour the thumb. Slider track 4, thumb 12. Progress track 4, label gap 12. |
| `Card` | r14, padding and gap 16 (`sm` 12), header gap 4, title 16/22 medium (`sm` 14/19.25). Don't double the inset. |
| `Item` | r10, plain, outline or muted. Default and `sm` 12/10, gap 10; `xs` 10/8, gap 8, flush inside a menu. `ItemGroup` gaps 16/10/8 respectively. Title 14/19.25 medium, description 14/21 or 12/18 compact; actions gap 8. Only interactive Items take focus and press. |
| `Alert` / `Empty` | Alert r10, 10/8, gap 2, icon 16 with gap 8. Actions wider than the 72 reserve need their own column or line. Empty r14, padding 24, gap 16, icon box 32, title 14/20, description 14/22.75, header/content ≤384, gaps 8/10. Wrap actions and errors. |
| `Badge` / `C/agent-facts` | 20 high, 8/2, gap 4, r26, 12/16 medium, icon 12. Default and secondary use `secondary` with `--primary-ink` and `muted-foreground` respectively. Outline uses a soft line and muted ink; values inside `b` use foreground at 500. Keep Git and subscription colours. Only `StatusMark`'s unread dot gets solid primary. Dense counts may use 16–18 and 10–11px type. |
| `Kbd` | Min 20×20, sides 4, gap 4, r6, 12/16. Inherit button ink on a 16% wash. Use only for keys, not times. Keep key sequences together. |
| `Avatar` / `StatusMark` | `AgentAvatar` 16/24/32/40 rounded blocks (`rounded-[4px]`/`rounded-[6px]`/`rounded-lg`/`rounded-[10px]`), same-size fallback and skeleton. Fit whole initials or emoji. One 1px edge. Status slot 16: wait or failure 16, queued clock / draft pencil / background terminal 14, working or unread dot 8 (every other status mark takes preference over background). Don't move the title when status changes. |
| `ScrollArea` / `Resizable` / `Separator` | Bar 10, padding 1. Reveal a draggable thumb on hover without a wheel step. The empty track passes clicks through. `C/scroll-content` lets the inner column shrink. Splitter line 1, stock hit strip 4, optional grip 4×24. Side bar and dock show a 2px line on hover, stronger on drag. Keep arrow keys and double-click reset where offered. Separator 1. |

## Menus and overlays

| Part | Geometry and constraints |
|---|---|
| All menu families | `DropdownMenu`, `ContextMenu`, `Select`, `Combobox`, `Command`: popup r10, frame 6, groups flush and 6 apart. Rows r8 **also inside dialogs**, 10/6, gap 8, icon 16, 14/20 (32 high). A 24 avatar makes 36. Label 12/16 (28 high). Separators 1 with 6 above/below and −6 at the sides (0 in Command). |
| Choice and highlight | Inset rows start at 32. Reserve 36 at the checked edge, indicator 10 from the end. Use Groups. A checked option keeps its mark when the neutral highlight moves. Keep danger ink and its own soft highlight. Put the distinguishing part of a long name or consequence on another line, not behind an indicator or shortcut. |
| Anchors | Dropdown offset 4, min width 128; context min 144. `C/page-menu` (anchored dropdown) and `C/tab-menu` (context) min 192; page submenus min 176. Select offset 4, min 144; combo offset 6, list ≤252. Fit the available side even if the preferred width won't fit. |
| `Palette` / `PickDialog` | `Command` search 32 with 6 below, list ≤288, empty vertical padding 24. From 640, cap width at 576. Use `command-dialog-fit` only for a direct Command with one search, no preview or footer, no extra inset or vertical translation. It starts a third of the way down when it fits. For irreversible choices use `AlertDialog` and show each consequence under its action. |
| `ShareDialog` and anchored pickers | Subtract search, preview, footer and margins **before** capping the list. Scroll the actual viewport. Share caps at 512 from 640, inset 0 around Command, preview ≤`min(15rem, 32dvh)`. Wrap the caption and expose the destination. Keep the current check distinct from the moving highlight. On touch, don't open the keyboard just to show the choices. |
| `Popover` / `HoverCard` / `Tooltip` | Default offset 4. Popover 288, padding and gap 10; hover card 256, padding 10; r10. Tooltip ≤320, 12/6, gap 6, r8, 12/16, opaque inverse ink. Break long tokens. Keep hints clear of text and nearby actions even when they flip. Check the first click with the hint open, then Escape. `C/hover-tooltip` is for pointers with hover. Provide important details on touch too. |
| `Dialog` / `AlertDialog` | r14, padding and gap 16, header gaps 8 / 6, titles 16/16 and 16/24 medium, body 14/20. Dialog Close 28 inset 8. Footer padding 16, gap 8. Default actions stack below 640; small alert footers keep two columns. Allow 16 at window edges. Dialog usually ≤384 from 640; AlertDialog ≤320 then ≤384 (`sm` stays 320). Give each a Title. |
| Confirmations and forms | Use `C/confirm-dialog` across files, Trash, settings, boards and Design. Wrap the **full** target, scope and consequences, including names without spaces. Focus Cancel first for destructive confirmation. Keep both actions reachable. Cap height at `100dvh - 2rem`. Let the body scroll first, then the whole dialog if the fixed parts won't fit. Preserve dismissal rules and return focus to the trigger. |
| `Sheet` / `C/side-sheet` | Stock side sheet 75%, cap 384 from 640. Pine's right panel takes full width, cap 576 from 640, no extra padding or gap. Same content as its docked peer. No double Close. On macOS below 640 use `pl-window-buttons`. From 640 subtract the exposed window width from the native left inset, keeping at least 8px of padding (12 for View). At 640 with a 92px inset, that's 28px plus the border. On Windows and Linux use `pr-window-controls`. |
| `Toast` | Bottom 16, right 16 from 640, centred with ≥16 either side below. Width ≤384, r18, padding 16, gap 12. Wrap before Close 28. The shared viewport sits above sheets (51 vs 50). Check F6, Tab, dismissal and focus return. Keep the page behind a modal inert. |

## Window and side bar

The window doesn't scroll. Give the flexible child `min-w-0` or `min-h-0` through the whole chain.
Reserve fixed actions, let optional detail go first, then wrap a group or use the existing sheet.
Never shrink every control to rescue one row. A wider window can give a pane **less** room.
Measure the pane. Scroll a strip, code or table locally.

### Revealing tabs

Use `hooks/use-tab-strip` for Code, instruction files, Attention, Browser, Terminal and the Design
inspector. The dock has its own drag and sizing logic in `App:TabRow`. The same rules apply:

- On open, resize or a change of selection, show the selected tab even if a shortcut left focus
  on the old one. In the dock, do the same after reordering. Follow a new keyboard focus without
  changing when the tab activates. Don't steal focus. A growing badge shouldn't hide the focused
  tab or undo a deliberate scroll.
- Keep the target still from pointer down through release, even if the tab activates on press.
  Ignore pointer focus. Wait for release or cancellation before scrolling to the new selection.
- Move only the strip. Include the count and any sibling Close. Allow 3px at each end
  of a plain strip, 12% up to 40 in fading panel strips and 3–8 in the dock.

### Window layout

| Part and source | Rule |
|---|---|
| Window (`App`, `dock.ts`, `electron/main.ts` in `desktop/`) | Native default 1280×820, minimum 440×480. Outer gutter and split gap 6, panes r14 with 1px border. Below 1024 use one strip and sheets. From 1024 up, a split still has to fit. Preserve the saved tree and mounted conversations. |
| `App:DockArea` | Aim for 420 wide per group, allow down to 22rem (352) in a split. Budget 18rem of content plus a 3rem bar per stacked group (336 total). Count gaps, gutters and the side bar. The top right group needs 18rem clear of native captions for chats, 15rem for panes alone. Fall back to one strip if needed. Dock Attention only if the groups still fit. At 1024 two groups can have 365.5 each behind a 576 sheet. |
| Title and group bars | Top 48, top/bottom padding 10/6, centre y26. Internal bar 36, gap 4. Use `pl-window-buttons` / `pr-window-controls` (min 8). Drag space fills only remaining room (`min-w-0`). Actions no-drag. Split band 48. Show/Hide side bar, bell and Menu 28; Back/Forward (`ButtonGroup`), tab picker and New 24. |
| Dock tabs | List 32, inset 3, gap 4. Tabs normally 112–220 wide, down to 96 in a tight scrolling strip. A lone tab can shrink further. Padding 4/2, gap 8 (2/2 and 4 below @320 title), avatar/status slot 20. Chat tabs keep the `AgentAvatar` visible with unified two-corner `TileBadges` (swapping only for active voice bars); Live Share renders an inline `text-info` `RadioIcon` rather than a corner dot. Close 24, glyph 12. Shorten the title first. Mark the group receiving commands separately from each group's selected tab. Keep the 4px insertion mark visible at either end. Tab picker 288; window menu min 208. Check visible panels, not hidden tabs. |
| Side bar (`App`, `sidebar/header`, `sidebar/favorites-rail`, `C/sidebar-toggle`, `C/lens-bar`) | Width 280 (240–460) plus 52px when the favorites rail is open (or 52px standalone in rail-only mode); sheet below 768 (widening to `min(21rem, calc(100vw - 3rem))` when the rail is open inside it). Sides 8. The predictive sidebar toggle stays anchored first beside the window buttons across all states, shows the layout the next click produces (one sidebar division, three divisions, one narrow rail division, no division), and cycles `closed → sidebar → sidebar + favorites rail → favorites rail only → closed` on desktop (right-click jumps directly). Below 768, dismissing the sheet keeps the favorites rail seated behind it (`rail only`), tapping the rail-only button (shown with the single-division open-sidebar icon) reopens the sheet with the rail (`rail only → sidebar + rail`), and tapping inside `sidebar + rail` hides both (`sidebar + rail → closed`). Favorites rail holds draggable 32px rounded-block tiles for agents, folders (folder-eared monograms/emoji), saved sidebar views, and app pages (`Views`, `Events`, `Files`, `Settings`, `Manual`) — each with a preset icon or custom emoji/initials + color — plus draggable 4px horizontal dividers (16px hover/drag hit area), a 3px `selection-mark` left active pill, unified two-corner `TileBadges` (top-right cycling attention ticker: amber `!` for needs input, destructive `×` for failed, primary count for unread; bottom-right independent working/queued dot — shared across Favorites Rail, `C/activity-row`, `C/agent-picker`, sidebar agent headers, and Dock Tabs), and a bottom `+` popover. Toolbar 32, gap 2, joined 48×32 lens and flexible scope, Pause/Search/New/View 32. Lens menu min 240, View min 224. In side bar search, Escape clears the query, then closes and returns focus. |
| Hide hint | Focus Hide first when the side bar opens as a sheet. With no activity, put the hint on the left. Shorten it to Hide in a column with less than 180px of header content. With activity, show the short hint on the right in a macOS sheet and omit it elsewhere. Keep the accessible name. |
| Activity hints (`C/activity-row` in the side bar) | For one agent, put the hint to the left if it's at most 44px high and the activity row has room for its width, a 4px gap and the 32px button. If it doesn't fit, or for multiple agents including `+N`, use the space past Hide on the right of a macOS sheet. Wrap at `min(20rem, 25vw - 6px)`. Elsewhere, place the fallback hint 48px below the trigger to clear the toolbar and let clicks pass through to the list. |
| `C/agent-picker` | Match the trigger, min 224, or 208 wide for a custom trigger. Agent list normally ≤288 high. In short menus with extra commands, keep search fixed and scroll actions with agents. Below @44 in the avatar stack show a count. Below @148 scope show a pause mark instead of the toolbar pause button; keep Resume in the menu. Shift+F10 opens the highlighted agent's menu without toggling its checkbox. |
| Rows (`sidebar/rows`, `section`, `rails.ts`, `git`) | `SidebarMenuButton` 32, padding and gap 8, r8, leading slot 16, time 12/16. Subtask 28. Keep identity and title before optional Git, time and progress. More and New have separate 24 targets. In mixed lists without hover, move the avatar to the leading slot so More doesn't hide identity. Rename 28, sides 6, keep the text start. Use the same grid for Work and Automations. Keep progress counts intact. |
| Nesting and pinning | `rails.ts`: 1px rails, straight folder/agent child offsets 20.5/24.5, curved folder/leaf offset 25.5 (10px gutter with a 7px tail and 4px radius leaving 3px clear of the row highlight; multi-section agent and nested containers stay straight), flush leading slot 24. `section-colors.ts` tints the line, icon and wash without extra inset. `C/section-color-picker` uses 14px swatches in 36×28 targets. `C/agent-identity` uses 24px avatars in 46×28 targets. Wrap around the 40-wide custom field. Keep the check on the chosen colour. Pinned well r10, `Only here` toggle 22 high. Distinguish drop from selection. |
| Activity and machines (`C/activity-row`, `App`, `Settings`) | 24 avatars in a 32 row, gap 4 or overlap 6. Grid popup 288, padding 8, three columns, gap 4, avatars 32, list ≤288 high. Only list an agent when its full active status isn't already clearly in sight elsewhere on screen (favorites rail tile, sidebar agent header, open tab, or visible conversation rows), with a subtle 150ms fade/scale pop-in. Service and machine footer rows 32, gap 0, dot 8 in 16. Expose full agent IDs on focus and hover. Wrap similar machine names through the distinguishing suffix or port in the menu, Gate and Environments. Keep the 24 new-window action clear of the check. |
| `FirstStart` and Gate | Frame inset 6, r14, `Empty`, `C/logo` 36 (normally 18), column ≤384. Start log 12px mono, scroll cap 256. Retry 32. Show one explanation and recovery group per failure. Keep the selectable fingerprint with its decision. A changed host key doesn't offer Trust. |
| No tabs, releases, Help and notices (`App`, `C/whats-new`) | No-tab sides 16, 32 from @512; vertical padding and section gap 24. Release grid ≤896, gaps 8/12, compact Items below @512, version Select 28, dismiss 24. Match the skeleton to the grid. Save Featured for three columns (@768). Keep title before metadata and dismiss/restore tied to the displayed version. Help ≤672, list ≤50vh, 12/16, key column 96, gaps 12 across and 6 down. Notice ≤576, update and home-screen tip ≤512. |

## Files, editor and terminal

| Peer set | Rule |
|---|---|
| Code, View, Attention (`C/side-sheet`) | Bar 40 including soft divider, sides 8, gap 6, Close 24, plus native clearance. Code uses scrolling line tabs. `CodePanel:SUB`, Board and Terminal: min 36, 10/6, gap 6. Controls 24/28/32 give bars 37/41/45 including divider. |
| Files, Home and Changes (`lists.tsx`, `HomeFiles`, `CodePanel`) | Tree and listbox rows 24, sides 10, gap 8. Chevron slot 14, `C/file-icon` or status 16. Indent 14 per level after the first 10, leaving 144 where possible. Apply to locks, errors and skeletons too. A file's size is in its hint. A name takes git's color (`text-changed`, `add`, `del`), with its letter or a folder's dot in a 12 slot at the end; a line guide stands under each open folder. Row actions 24 show under the pointer in place of the line counts, always on touch, and are in the row's menu too. Open file medium, selection `active-fill`, hover `accent`, keyboard line 1 inset. Keep cut and disabled distinct. Home tree 288 (180–640), file min 240, one side with Back below @672. In the panel (`SplitView`) list 272 (180–480), file min 280, one side with Back below @560. Only Files has tabs of open files (36, one looked at in italics); in Changes the list is the way between files. |
| `FileActions` | Use the same menu for the same selection in Files and Home. Keep the full name in rename, deletion and dirty-exit prompts. Don't shorten names before passing them to the shared picker, confirmation or toast. |
| `FileView`, Home, Trash and diff | Collapse middle ancestors first. Keep short extensions and the dirty dot outside the ellipsis. Make the full path selectable by keyboard or touch. Back, Reveal, Reload, Save 24; Preview/Edit or Source and range options 28. Wrap by group. Keep Reload clear of its warning. Scroll Git details with the files below the range and branch controls. |
| Markdown mode | Keep Preview or Edit (Source for locked or truncated files) with the open file across dock and sheet changes. In Code, scope the choice to the host, home, conversation, folder and file. Clear it on Back or a different file. Don't infer the mode from unsaved changes: a dirty file can be in Preview. |
| Preview | Markdown centred ≤768, 20/16, reading type. Media inset 14. In a fixed-height pane, fit both axes. In a scrolling preview, cap pictures at 448×320, video at 512×360 and audio at 448 wide, never wider than the padded pane. Keep native controls. Give binary, read-only, locked and truncated states their own explanation. |
| `Editor` / `AgentFiles` | CodeMirror 14/21 mono, content vertical inset 4, gutter divider 1. Keep active line and gutter, cursor, syntax roles and `select` wash. Agent and shared instruction editors 288 and 384 high, r10 border. Match `FilesSkeleton` to the host: four tabs for Agent, three for shared. Leave 24 before the shared `UnsavedBar` (sticky bottom 16, actions 32) so the last line clears it with Find open. |
| Editor Find / Replace | CodeMirror's own controls, not transcript Find. Panel `secondary`, fields and actions `card`, foreground ink, r8, height 28. Close 24, checks 16, labels 12/16. Fields use the ordinary editing size. Match wash and 1px outline. Wrap related fields and actions together. Escape closes Find and returns focus to the document, not the sheet behind it. Read-only text keeps Find, not Replace. |
| Diff of a file (`C/diff-view`) | Code 14/21 mono, tabs 2 wide, no frame and no git headers. Numbers 12 in one column below @448, else two. 12% wash on a changed line, 30% on its changed words. Unchanged stretches over 3 lines fold to a 28 row. A wrapped line goes on under its own indent. Side by side from 640. |
| Diff in text and Running (`C/diff-block`, `C/printed`, `CodePanel`) | Panel code 14/21 mono, block r10, body 12. Put the 8 inset on the parent in Diff. Running uses compact Items with Stop 24. Add/remove signs, 14% wash and 2px stripe; hunk 11% info wash. Wrap commands and ports before losing Stop or the exit code. |
| `Terminal` | Line strip 41 including top/bottom 4 and divider, sides 8 (matching `Browser`): tab and sibling Close together, basis 176, min 60, Close shown when more than one tab (visible on focus and without hover), New 24. Sub-bar, path in mono, Restart 24. Live xterm 14 mono, line factor 1.35, host inset 10/8 (sharing the 10px edge of `SUB`). Starting skeleton padding 10/8, gap 8. Starting, failed, running and ended are distinct. Shorten only the path, never the exit status. Offer the full path on tap or keyboard activation. Keep shell keys and Run behaviour. |

## Conversation and reading

| Part | Rule |
|---|---|
| `Conversation` head | Height 40, gap 8, left 16 (8 with leading action), right 8. Crumbs 12/16, ancestors ≤160. Collapse ancestors into the path menu before losing the title. Actions ≤⅔ width, gap 4; bookmarks and usage 24, Steps 28, count 18, track 24×4 when it fits. Usage popup 256, gap 12. Hover, focus and tap all reach it. |
| Transcript Find | Own row, sides 16, top 6. Group 32 high, ≤416 wide, actions 24. Use `--find-match` / `--find-match-ink` (chroma-lifted `warn` hue wash + readable ink) for matches, `--find-current` / `--find-current-ink` (solid `warn` in dark, vivid `warn` hue in light) for the current match, `primary` at 30% for bookmarks. Keep the matching line in view after Escape, even in a long paragraph. |
| Transcript (`C/chat-scroll`, `C/message-scroll-area`) | `MessageScroller` column ≤768, sides and top 28, item gap 24, min height 96. That's 712 for text at full width. Size bottom padding to the **transcript**, not the window: 20 at 96 high, one more per extra pixel up to 48 at 124. Keep the last line below the top fade without shrinking the 10px gap or 24px actions. Preserve the reader's place as replies arrive. Jump resumes live follow. Main jump 28, nested jump 24. No empty item for a hidden prompt. |
| Turns | `Message` gap 8, content 10. Owner `Bubble` muted, end aligned, ≤80%, 12/8, r14. Answer unboxed. Footer 12/16, height 24, gap 8 to time, contiguous 24 ghost actions. `Marker` min 16, gap 8, icon 16; status min 24, gap 6, icon 14. Checkpoint 24, `C/swirl-marker` tile 24×12, one pass. |
| `Trace` | Group consecutive activity, not pending decisions. 14/20, icon 16, gap 8, disclosure gap 4. Child offset 24 (7 + 1 rail + 16), top 8, bottom and right 4. Disclosure target min 24. Keep tool calls and sub-tasks on one line. Shorten the command or sub-task label with an ellipsis before the duration and chevron/icon. Show the full command or label on hover. Keep Thought on one line too, shortening the timing and speed before the label. Wrap a decision with its subject. Thought cap 320, output 256. Keep expanded text selectable. |
| `CodeBlock` / `C/markdown-block` / `C/mermaid-block` | r10, mono 14/22.75, padding 12; small 12/19.5, padding 10. Header gap 8, body top with header 8/6 respectively. Actions 24 with 12 icons. Put multiple actions in the header. A direct `code-block-actions` reserves 32 for a floating Copy in Printed, diffs, events and approvals. Keep Jump in that gutter. Markdown preview 16/12, cap 384; expand when a clipped link gains focus. Diagram ≤512 high, skeleton 144; retain source and error. |
| `markdown` in chat, files and Manual | Prose (`p`, `ul`, `ol`, `blockquote`) capped at `65ch` with `text-wrap: pretty`, dark-only micro-tracking and grayscale smoothing; code blocks, diffs, diagrams and tables span the full column. Inline code `0.86em` mono with a subtle border. H1–3 24/30, 20/25, 18/24.75 semibold; H4–6 reading size, weights 600/500/500, H6 muted. Space above 40/40/32/24/24/24; H2 bottom 8 and a rule. List indent 24, item gap 8. Quote upright (`text-foreground/85`), start 24, rule 2. `Table` 14/20, `tabular-nums`, header 40, sides 8, cells 8, caption margin 16. Scroll wide content locally. Keep destinations readable (12 mono), tasks read-only. |
| Disclosure and linked media | Give a missing summary a Details button. Honour authored open state, then the reader's choice as the answer streams. A summary link opens the address without folding. Never fetch remote media automatically. Load, Retry and Enlarge don't follow an enclosing link. Show the failure reason below Retry and return focus after viewing. |
| Previews (`C/conversation-preview`, `C/steps-capsule`) | Conversation ≤356, r10, frame flush, sections 12/10, gap 10, bubble ≤86%. Delays side bar/tab/chip 850/500/350ms. Show the latest exchange and footer before older messages. Shorten branch and model independently. Keyboard and pointer open the same tab preview; Escape, blur or wheel dismiss it. Steps popup padding 12, window sides ≥8, list ≤288, gap 6, labels 12/16.5. Reveal the current step once on open. Reserve the frosted treatment for these previews. |
| Selection and bookmarks | `C/selection-toolbar` offset 8, padding and gap 2, `sm` actions; docks as a bordered strip above the composer on coarse pointers (`(pointer: coarse)`). `C/bookmark-list` 320, padding 6, list ≤320, rows 2 apart, jump 10/6, up to two lines; independent Remove 24. Don't steal the selection. |
| Media (`C/sound`, `C/image-lightbox`) | Image/audio ≤448, video ≤512×360. Caption 12/16, 4 above. Play/Pause 28, gap 10, waveform 24 high, bars up to 4 wide with 1px gaps. Shrink bars before the name, never the time. Gallery inset 16 (narrow 8/12), padding 16, stage inset 12, thumbnails 48 (44 narrow). Zoom, Close, Copy, Attach 24; navigation and drawing groups 28, swatches 14. Frame the current thumbnail with a 2px `selection-mark` and a 2px gap inside it. Keep the outer size fixed. Focused controls get keys before gallery shortcuts. |

## Composer and footer

| Part | Rule |
|---|---|
| `Conversation` bottom column | Centre ≤800 including sides 16 (≤768 inside), bottom 8. Gap 8 from requests, 4 between status, input and footer. When the transcript reaches 96, scroll the lower column. Keep the request in view until focus or typing calls for the draft. Send and the footer must be reachable without folding a request. |
| `Composer` draft and quote reply | `InputGroup` r10, border 1. Draft padding 12, height 64–192. Ghost text shares the draft's grid cell, font, leading and inset. Show whole lines; accept via Tab or the 24px Tab button in the action bar. Wrap file and skill suggestions. Reply 10/8, same editable ink and leading, muted excerpt, Done 24. While replying, cap draft at `clamp(4rem, 50dvh - 12rem, 12rem)` and reply at `clamp(2.5rem, 50dvh - 12.5rem, 10rem)`. Escape returns to the draft. |
| Action bar | Bottom add-on 46 high: sides 10, top 6, bottom 8, gap 8, related actions 4 apart. `InputGroupButton` 32 with icon 16. Below @384 composer: 42 high, sides 8, controls 28, gaps 6/2. Attach and Send/Stop round; Stash and Dictate keep input action corners. Trust and Tab accept 24. Disabled Send stays still. |
| Action hints | Anchor Attach, Share, Stash, Read Aloud, Dictate, Stop, Send, and footer hints directly above their own trigger (`side="top"`), keeping Folder and Checkout reachable on the first click. Send uses a surface `HoverCard` (`align="end"`) listing Send/Steer, Queue (`--warn` + `ListEnd`, busy only), and Side question `/btw` (`--merged` + `ArrowUpRight`). Holding `⌥` (while busy) or `⌘`/`Ctrl` (or typing `/btw `) shifts the Send button color/icon and opens the focused confirmation card without stealing focus; disabled Send stays still. |
| Outside content and Trust thread | Hint width: half the draft width minus 8, up to 320. Place it 8px to the right of the group if it fits there and is no taller than 44. Otherwise let the draft wrap beside it. While open, reserve the hint width plus 12 on the left and its height plus 12 as the draft minimum. Keep the trigger still and the last answer, decisions and footer clear. Escape restores the full draft width. |
| `AttachmentGroup` and chips | `Attachment sm` r14, padding 6, gap 10, media 32 r10 with icon 16, text 12/16, detail 2 below title, actions 24 with icon 12. Usually 46–47 high. File min 160; quote, reference and stash ≤288, all bounded by their lane. Row gap 12, vertical padding 4. `C/stash-chip` rows 6 apart, 8 before input, list ≤`min(9.625rem, 22dvh)`, tip preview ≤240. Preserve drop, progress, error and reply cues. Use `C/quote-chip` and `C/conversation-chip` before and after sending. Reveal the full chip and its actions at either end by Tab, Shift+Tab and swipe. |
| `C/composer-footer-bar` | Height 24, sides and gap 4. `xs` 12/16, r8, glyph 12. Folder ≤176; checkout and model ≤224. Below @576 hide branch detail, @512 collapse checkout, @448 collapse mode and hide effort detail, @384 collapse folder, @240 hide model name. Keep accessible names. Board task guidance can wrap. |
| Pickers (`C/model-effort-picker`) | Folder/repository 288, mode/checkout 304, model 384, fit to the window. Branch list ≤208, model list ≤224. Reasoning and checkout section padding 8, gap 6, label 12/16, joined choices 28. Reserve these before sizing results. Check the current model, badge the default and keep unavailable options distinct from the moving highlight. |
| Draft mode, worktree and notices | Goal/Swarm/Board task Alert 10/8, 14/20, joined 28 choices, Close 24. Contextual primers (`C/worktree-nudge`, `C/push-primer`, `C/voice-model-primer`, `C/wake-word-primer`) use `Item xs` (`@container/nudge bg-card`), Select ≤208, controls 28. All put actions below the text under @512 in their own containers. `C/model-notice` uses an Alert with a 24 action below the message under @448. Keep voice and trust warnings clear of actions too. |

## Questions, approvals and setup

| Part | Rule |
|---|---|
| `ComposerDock` | `Card sm`. Single approval header 12/8; mixed 12/6, gap 8, fold 24. Rows about 36, folded summary about 56. Offer three rows before Show all. Reserve the chevron first. Wrap critical and outside-content labels intact. Reveal the expanded row. |
| Height budget | Cap the mixed rail at `clamp(10rem, 100dvh - 16rem, 36rem)` and shrink it to fit the dock body. Keep the header and Show all outside its scrolling list. Single question ≤`min(28rem, 45dvh)`, rail question ≤`min(18rem, 30dvh)`, inline approval body ≤`min(20rem, 34dvh)`. Keep docked questionnaire and form actions pinned in a `CardFooter` outside their scrolling body. At viewport heights ≤48rem, lift the approval body cap only inside the mixed rail. |
| Approval footer | Pin the approval footer outside the scrolling body in single-card mode and keep it in view inside the mixed rail whenever at least 56px remain for details above wrapped actions. Otherwise let the list scroll the request and decisions together. Check the first view before pressing Tab, then resize with a field focused. |
| `ApprovalDialog` | Inline bands vertical 10, footer vertical 8, action gap 8. Decisions 28, no single-key shortcuts or keycaps (inline above a live composer). Keep Deny separate, primary last, wrap in reading order. Show reason, scope, source, command and required fields. With fields, keep masking and field counts, use Cancel and Save and allow, no persistent choices. Attention shares the request details. |
| `Questionnaire`, `C/question-card`, `C/field-card` | Section gap 16, title 16/22 medium, choices gap 8, min height 44, 12/10, gap 10, r10. Indicator 16, shortcut 20. Below 640, questionnaire input and actions min 44; otherwise input and action row 32, small actions 28. Wrap options, explanations and answered values. Keep radio and checkbox semantics. Let keyboard and touch open Details for answered questions without changing the answer. |
| `WelcomeLetter`, `setup/`, `C/sign-in-card` | Transcript type, welcome gap 12. One current card above the composer. Start each new step at the top, but keep the scroll position through typing and refresh. In setup and Settings, replace pending sign-in progress with the error on failure. Keep the code selectable. Confirm Copy only after success and clear the check when the code changes. |
| `BrowserAccess`, `Pairing`, `DevicePairing` | Relay fields gap 12, height 32. Inline Pair and service Save 24, Add a device 28, relay Save, Copy link and confirmation actions 32. Wrap service names and warnings. Link credential instructions to the field and identify which saved relay was checked. `C/qr-code` square, ≤224, black on white, four quiet modules. Scroll to expiry without cutting the code. Incoming request below the 48 bar; four joined `InputOTP` cells 32 square, r10 ends. Refuse and Allow 28. Preserve the delay and invalid state. Don't steal focus. |

## Settings and Manual

| Part | Rule |
|---|---|
| Navigation | At @768 show a 212 px Settings rail with grouped pages. Manual keeps its 256 px rail and adds a 224 px outline at @1024. Below @768 put search and the grouped page picker above the page, gap 8. In Settings use two equal columns, stacked below @304. Keep search highlights, current page and keyboard focus separate. Mark only the visible current entry. Up from the first result returns to search. |
| `settings-parts:Page` | Centre a column up to 760 wide. Sides 16, then 32 at @512 Settings. Bottom 24. Title 20/28 semibold, header 62 minimum, sections 18 apart. In Models and General put tabs beside the title. Keep the 60px hit area around each 28px tab. Below @768 the page picker supplies the visible title. Wrap whole tabs rather than scrolling sideways. Keep counts and dirty dots with their labels and leave 8 between lines for the underline. |
| `Section`, `SettingsRows`, `Disclosure` | Group headings and actions sit 8 above the card. Inset rows 14 and separate them with hairlines. Minimum height 44 for fields, 52 for providers and local servers. Align controls across cards: at @448 **field group** use a 192 px column. `ACTION_GRID` splits it into two 92 px buttons with an 8 px gap. `SELECT_ACTION_GRID` pairs a 192 px selector with a 92 px action on one line from @576 **page**, folding into `ACTION_GRID` below. `SECTION_ACTION` holds repeated section header buttons on a shared 160 px column. On narrow screens use half the row for short choices and stack longer controls below their labels. Put explanations beside labels in accessible popovers. Keep warnings and errors visible. |
| `Settings` | `C/subscription-pill` 18 high, sides 6, gap 4, 11/11 with 6px dot; hit area ≥24. Use `LIST` and `Wrapped` for long options. Paths and saved permission rules wrap clear of the removal column. Keep saved rules at 12/16. Rule action and Rule target use monospace at the [ordinary editing size](#type-space-and-edges): 16/24 below 768, 14/20 from 768. Link errors to their fields. A validation summary must reopen the right tab and focus the first invalid field above Save. |
| `TrashSection` | Browser 460 high. Split at @672 **Trash**, list 256 wide; otherwise stack with list ≤192 high. Records 12/10, gap 10; locked folder entries 12/8, gap 8, type 12/16. These aren't tree rows. Use the shared file preview, `Failed` Alert and destructive confirmation. |
| Add, edit, publish and sign-in | Follow [In-flow over modals](#in-flow-over-modals): build Settings create, edit, import, export, and pairing flows as `<Page back>` drill-downs or inline `Collapsible` disclosures, shared with sidebar and `AgentView` entry points. For `PublishDialog` (≤512, payload 96–240) and legacy `SettingsDialog` / `DialogFields` not yet migrated (common width caps 512/576, complex source and route forms 672/768), reserve at least 96 for the field viewport so lists capped at 50–65vh still fit **with** header, validation, actions and margins, and keep Back, Cancel and Save reachable. |
| `Manual` | Chapter ≤768 including sides 24, 40 at @512, top 32, bottom 40. Section gap 32, results 24. Use the shared reading, search and table rules. Show a two-line plain excerpt. Strip emphasis from prose but keep literal bars and double underscores in code. Keep anchors and previous/next chapter controls reachable. |
| Manual search in `Manual` and `Palette` | Use `hooks/use-manual-search` and the same plain title for display and row lookup. Undo table escapes. A Palette choice replaces any open Manual search and highlights the requested row. While waiting, don't offer stale results or show No matches. If the lookup fails, offer Try again. In Palette, put it after any other matches as a normal command row. Keep those matches usable during retry and scroll back to the first row. |

## Work panes

| Part | Rule |
|---|---|
| `AgentView` | Padding 6, bottom 16, sections 16 apart. Heading row 28, sides 10, gap 8, then 4 to compact Items. Fixed icon slot 16. Use the same facts as Welcome. Wrap skill names before the scope and chevron. Only rows that open something get a chevron. |
| `Board` | Sub-bar as in Code. List and add-task footer padding 8; tasks gap 12, notes sides and gap 8. Note rail 2, start inset 8. Input 32, action 24. Centre status in a 16 slot. Fold only clipped titles or hidden details. Show full board name and scope in the picker and confirmation. On a switch, withhold stale tasks, menus and Clear until the response matches the board, in both tab and inspector. |
| `Attention` | Bell preview 320, gap 10. Dock 448, max 44vw, outer right and vertical inset 6; otherwise sheet. Header count 20. Put the Close hint to the left of its button, above the filters. Filter bar and selection strip 12/6. Filter tabs 12/16, sides 8, gap between tabs 4, counts 16. List padding 12, gap 8. Items 12/10, detail indent 24 from @320 request. Compact Deny/Allow 24, wrap below the preview. Expanded and bulk decisions 28, bulk footer 12/10, gap 8. Show partial selection, explain exclusions and preserve individual opt-in for guarded requests. |
| `View` | Header left 12, small Select menu min 224. Request strip 8/6, gap 4. Stage min 120, inspector 208 high, min 96, padding 12. Job title 14/20; definitions 12/16, gaps 8 across, 4 down. Feed rows 24; only selectable lines get buttons. Start a different record at the top. Wrap results clear of Answer. Show disabled reasons without hover. The sandboxed view draws its own contents. |
| `Events` / `C/event-row` | Log bar 16/10, gap 8, filter ≤360. Keep Pause, Publish and Clear together (24). Rows 24 high, 16/2, gap 12, mono 12/16, trust column 56. Drop preview text before topic, time and trust. Indent detail **inside** available width. Preserve the open event's identity as rows arrive. Clear affects the view, including paused rows. Conversation event details use joined 28 choices, labels and values 12/19.5, gaps 12 across and 4 down. |

## Browser and Design

| Part | Rule |
|---|---|
| `Browser` | Line strip 41 including top/bottom 4 and divider, sides 8. Tab and sibling Close together: basis 176, min 60. Keep Close visible on focus and without hover. Navigation 8/6, gap 2, height 45, address 32. Close, New and navigation actions 24. Inspect strip 10/6, gap 6, selector ≤176; group the 32 note field with Pin and Done. Status 10/4, gap 6, 12/16. Wrap the guard message. Scroll recent pages below the address. |
| Browser host | Keep the native page or fallback canvas inside the measured host. Menus, dialogs, tips and toasts must appear above it. Loading, blank, error and live page keep their own states. A preview isn't proof of native stacking. |
| `Design`, `design/toolbar` | Bar 10/6, gap 6, 45 high on one line. Group modes, zoom, history and export by job. Workspace trigger 28 high, ≤208. Popup 288, padding 6, list ≤240, with its own scrolling space above New and Close. Mode list 90×32, triggers 28×25, glyph 14. Zoom 10–400%. Keep status, export progress and pin counts from displacing commands on either line. Wrap the full export heading above the actions. Keep the fullscreen toggle at the bar's trailing edge (even with no workspace open); in fullscreen, lift the panel to fill the window without remounting frames, stay opaque in translucent mode, reserve native window insets (`pl-window-buttons` / `pr-window-controls`) with a `min-h-12` draggable top bar, and exit on `Esc` after closing any open popup, pending pin or selection. |
| `design/inspector`, `types.ts` | At @640 panel, inspector on the side: 288 wide, min 220, max 60%. Below, at the bottom: 260 high, min 140, max 70%. Canvas min 160 along the split. Keep drag and reset. Line strip 43, tabs 12/16. Below @256 inspector, drop the strip's side padding and use 4 at each trigger edge. Start a new tab at the top, not each refresh. Don't reserve an empty inspector for an empty workspace. |
| `design/controls` | Style, Layers, Tokens, Notes: section padding 10–12, paired fields gap 8. Dense fields and selects 28, r8, mono values 12/16, affixed text sides 6. Labels 12, interactive targets ≥24. Name each field and slider thumb. Align values with and without units, checks or reset. Let selected and focused layer IDs wrap. Apply the small-screen editing rule. In Tokens, keep Import and Export (`.tokens.json`, W3C DTCG 2025.10) together at the top, keep Import reachable inside `Empty` when no `:root` tokens exist, and report parse/import errors in an inline `Alert` without clearing existing tokens. |
| Canvas, `design/frame-header`, `pending-pin`, `design-frame.ts` | Fit the first view to the measured canvas, up to 100%, with 28 sides, 52 above and 36 below. Preserve manual pan and zoom. Frame bars 24 high, 28 above; offer the same menu in the inspector when the header can't fit it. Keep marks in screen pixels: dashed hover 1.5, solid selection 2, handles 8, pins 22. Contrast against the art. Keep labels inside and handles separate. Note ≤320, inset and padding 12, r14, textarea 56–160. Keep both exits reachable. Interactive Preview hides pins and passes input through without changing the author's styles. |

## Before approval

**Don't approve a visible change from the diff alone.** Use the real part in Storybook and its
page in a disposable preview. Use fixture data, not the owner's conversations or credentials.
Use the part's story or the host that exercises it. If a fixture can't show the interaction, record
it in the disposable preview. A failed story action isn't evidence that the interaction works.
These are manual checks, not browser tests or new CI. See [AGENTS.md](AGENTS.md) and
[TESTS.md](../TESTS.md).

- [ ] Name the peer and the rule above. Capture before and after at the same zoom, dimensions,
  theme and state. Include the whole pane and a 1:1 crop of the controls. Inspect the pictures,
  not just DOM bounds. Record the story or route and the measurements that decide the comparison.
- [ ] Check `pmndre` and `github-light`, 1280×820 or wider, a 1024 split, below 1024 with a sheet,
  440×480 and the shared renderer at 360×780. Resize through the affected container threshold.
  For frame changes also check native insets, background windows, transparency and fullscreen.
- [ ] Check the story's document width at 360 and 1280. Count Storybook's padding once. Let a
  docked preview shrink with its host. If you're comparing widths, keep each example at its
  labelled width and scroll only the oversized group. Start with the controls in view. Try Close
  and reopen in the same story and check where focus lands.
- [ ] Compare box, text baseline, ink, gap, inset, radius, glyph **and hit area**. Try hover,
  pointer held, release, open, selected with another row hovered, disabled, invalid and busy.
  Tab and arrow through both ends, activate, Escape and check focus return. Try touch without hover.
- [ ] With one agent working, try Search, New and View immediately after ⌘B, then repeat after
  Tab to the avatar. Reopen the sheet for each first click. Use short and long IDs. Neither hint
  should cover the toolbar. Escape dismisses the hint before the sheet. Without hover, keep the
  accessible names but don't show either hint.
- [ ] Scroll away from the selected tab. Press near the edge of another, hold, then release. Did
  the same target receive both events? Try a shortcut while the old tab has focus, then press
  Tab. Is the new selection still visible? Check any sibling Close and any hint above the strip.
- [ ] Check shared parts in their other hosts. Compare Copy in chat, diffs, Events and
  approvals; fields in setup, Settings and sheets; confirmations in Files, Trash, Board and Design.
  For a request, check Attention and the composer with a long draft, stashes and attachments.
- [ ] Use long unbroken names, multiple badges, a wrapped warning, first load, refresh, no results,
  failure and success. Scroll to the last line and action. Check overlays inside sheets, keyboard
  focus at faded edges, reduced motion, and changes of tab or subject while data arrives. Try a
  failed search with and without matches from other sources. Cross 1024 in both directions with
  a Markdown edit and an unsent reply.
- [ ] Block on a missing label, collision, invisible target, lost focus, ambiguous choice or
  unreachable action. Fix the owning part and recheck its peers. Record any native or fixture-only
  gap explicitly. A new exception needs the reason here and a comparison showing why stock fails.
