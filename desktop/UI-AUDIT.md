# Pine desktop UI audit

## Review after fixes

**13 December 2026 · No findings remain open in this review.** Reviewers confirmed fixes for all 215 original issues. The [eight interaction checks](#follow-up-results) and [six additional cases](#window-search-and-composer) passed. The active agent’s hint now clears the sidebar toolbar. All 26 interrupted Storybook actions finished on targeted replay, and all three layouts now fit their hosts.

[Sidebar activity and Storybook widths](#sidebar-activity-and-storybook-widths) · [Coverage and suites](#coverage-after-fixes) · [Original findings](#original-audit) · [Design rules](DESIGN.md)

**Local evidence:** Open `.scratch/ui-audit/EVIDENCE.md` in the audit worktree for screenshots, measurements and logs. In that folder, `final/584/comparison.png` shows seven comparisons at 1:1. See `close/activity.md` and `close/stories.md` for the last four cases. These files aren’t in Git.

**Results by area:** [BASE](#base-results) · [SHELL](#shell-results) · [NAV](#nav-results) · [FILES](#files-results) · [WRITE](#write-results) · [READ](#read-results) · [PREFS](#prefs-results) · [ACCESS](#access-results) · [TOOLS](#tools-results) · [WORK](#work-results)

The ten results tables account for **215 issues + 43 shared sightings = 258 original IDs**. Results apply to the cases shown. Later checks don’t change the [original counts or priorities](#index-and-ownership).

### Sidebar activity and Storybook widths

**Sidebar activity (`C/activity-row`).** At 440×480 on macOS, press ⌘B from the draft, then Tab from Hide to the working agent. The first review found the `main · working` hint over Search, New and View at x222–328, y46–74. It checked the targets without clicking. A separate run recorded the hint taking **all 12 first clicks**: three buttons, two ID lengths and two themes.

After the fix, the intended button got the press, release and click **in all 12 cases**. Search focused the field, New opened a draft and View opened the grouping menu. The short hint now sits at x149–255, y12–40, 10px above the toolbar. The 54-character ID wraps outside the sheet at x329–433. View ends at x321. All six clicks directly from [Hide](#window-search-and-composer) worked too. Escape dismissed the avatar hint first, then the sheet, and returned focus to the draft.

**Storybook only.** All three documents now match the viewport at 1280×820 and 360×780 in `pmndre` and `github-light`. None defines a `play` action. These were fixture problems, not evidence of overflow in the app.

| Story | Before → after |
|---|---|
| #228 · Activity matrix | The document measured 1,536px at both sizes, but the previews were narrower than their labels. All 24 now keep their stated widths: 240, 280, 340 or 420px. At 360 only the 420px group scrolls sideways, with the controls in view. |
| #278 · Event row | At 360 the document shrank from 406px to 360px. The full event fits on one line without an ellipsis. |
| #361 · SideSheet Card | At 360 the document shrank from 480px to 360px. Close moved from x441–465 to x321–345 and now works. Enter moves focus to Reopen browser, then back to Close on reopening. Mouse and emulated touch worked too. The earlier Sheet replay covered a different story. |

For #278 and #361, all four 1280×820 frames at rest matched their pre-fix PNGs byte for byte.

### Window, search and composer

| Case | Before → after |
|---|---|
| Title bar · P1 regression, SHELL-02 | Open main, Settings, Manual, Events and Files. Focus Files, press Home then End and switch to Settings with ⌘2. At 440 on macOS, Settings moved from x−175.7 to x131.3. The tab and Close stay visible through Tab. Without native insets it starts at x48 instead of x−210 at 440 and x−290 at 360. The original showed it at x40. |
| Sidebar · P1, pre-existing | At 440×480 after ⌘B, the Hide hint took View’s first click at (305, 66). It moved from y44–76 to y10–42. Search, New and View each got the first click on separate openings. |
| Palette · P2, WORK-21 | At 440×480 a failed Manual lookup for `branch` left three Settings matches without a retry. Try again now appears below them. Retrying adds four Manual matches. The Settings rows work throughout. |
| Attention · P3, pre-existing | At 640 on macOS, the bell moved from x73, 3px inside the green button’s bounds, to x93. It also starts at x93 at 639, 643, 659 and 660. No action was blocked. |
| Approval · #043 | At 720×720 the scroll edge at y302 cut both 28px buttons in half. Cancel and Save and allow fit at y288–316 before Tab. Both also fit in the composer. In the 1024 split, two rows of decisions fit above Show all. |
| Outside content | At 440×480, Tab from Attach to the eye. The hint moved from the last answer and its actions at y106–166 to y316–392 beside the three draft lines. Escape restores the full 392px draft. The decision buttons stayed clear. |

For all six comparisons, see “Window, search and composer” in `.scratch/ui-audit/EVIDENCE.md`.

### Follow-up results

The combined preview repeated these eight checks. Five cover WORK-15, FILES-08 and TOOLS-19. The other three cover short transcripts, Markdown mode and rule entry.

#### Tabs and hints

| Case | Before → after |
|---|---|
| INT-01 · WORK-15 | At 360, select All, dismiss the hint, scroll right and press Questions at (262, 62). Tokens used to get the release. The strip now stays at 42px and Questions gets the click. |
| INT-02 · WORK-15 | After ⇧⌘N, the Close hint sits beside the button at y5–37, above the filters. Questions opens on the first click without Escape. Its label also stays clear at 440. |
| INT-03 · FILES-08 | Changes → Output → Agent leaves keyboard focus on Changes. Instead of starting offscreen at x411, Agent and its underline fit at x260–313 at 360 and x340–393 at 440. |
| Code pointer · FILES-08 | Scroll left from Agent and press Files. The 39–42px jump is gone. The strip stays at zero through release at 360, 440 and in the 1024 split. |
| Browser · TOOLS-19 | Scroll left from North Quay, the ninth tab. At 360×680, the strip stays at zero instead of jumping back to 633. Tab two opens Map of nearby stations. Its separate Close stays put through the press too. |

[Six panel strips](DESIGN.md#revealing-tabs) now share `useTabStrip`. Checks also covered changes to badge widths, Settings and instruction tabs, and the Design inspector across 256px. The window strip has its own logic.

#### Transcript, Markdown and fields

| Case | Before → after |
|---|---|
| INT-04 · transcript | With a request at 440×480, bottom padding in the 96px transcript fell from 48 to 20px. The last paragraph ends at y131 instead of y103, clear of the top fade. Actions stay 24px. New replies preserve the reader’s place. Jump resumes live updates. |
| INT-05 · Markdown | Edit now survives 1024 → 1023 → 1024 and the reverse sheet transition. The dirty dot, Save and unsent reply survive too. An explicit Preview choice also sticks. Back or a different file resets the mode. |
| Rule entry · separate from PREFS-07 | Rule action and Rule target now use 16/24 instead of 12/16 below 768. At 768 and above they use 14/20. Both stay 32px high and monospaced. Saved rows keep 12/16. |

#### Search and composer hints

These two checks were separate from the eight above.

- **WORK-32:** Palette and Manual share `useManualSearch`. Both show the literal bar in `/branch [--worktree|-w] [name]` and open the matching row at y239 instead of y727 at 440×480. Manual preserves code in excerpts. See [Palette retry](#window-search-and-composer) for failed lookups.
- **WRITE-10 / BASE-18:** At 360 the original Attach hint covered the draft. Moving it below the button hid Folder and Checkout. It now sits beside Attach at y700–728, clear of both draft lines and all four footer controls. Folder and Checkout open on the first click. Stash, Dictate and Send clear the footer too.

### Coverage after fixes

- **App:** the combined Chromium pass matched **314/314** views at their original sizes and themes and added **368** interaction frames. Later reviews covered specific cases, not another full app replay. For capture counts and source snapshots, see “Coverage and logs” in `.scratch/ui-audit/EVIDENCE.md`.
- **Area reviews:** 4,796 PNG/measurement pairs include intermediate and extra views. **3,208/3,213** targeted originals have a same-path pair. The five exceptions are a removed action, two superseded zoom steps and two interrupted Events runs.
- **Full Storybook replay:** **607/607** filenames and settings matched across all 444 original IDs. Of those PNGs, 145 were byte-identical. Actions finished without error in 166 frames, stopped in 26, were skipped in 28 and weren’t defined in 387. The 35 new stories brought the catalog to 479 IDs in 73 files. They added 105 frames at three sizes, separate from 24 direct views. Matching settings don’t guarantee identical fixtures.
- **Targeted replay:** **26/26 interrupted actions** reached `played` and `finished` without `errored`: 24 desktop and two phone runs across 25 IDs (#126 at both sizes). The 26 included 24 of the original 31 errors plus #067 and #142. The development 404 for `vite-inject-mocker-entry.js` persists. It isn’t a play error. After the separate [width checks](#sidebar-activity-and-storybook-widths), seven renderer files and 18 story files differ from the full replay. No single run covered the final tree at all 607 settings.
- **Native:** the macOS reviews used isolated Electron windows with fixture data, not a packaged launch. The first 100 captures included inactive windows, vibrancy and fullscreen. With the display locked, the next review used renderer captures, separate native button measurements and emulated focus. It exercised ⌘2 through the fixture menu and simple fullscreen, not Spaces fullscreen, native focus changes or composited vibrancy. The activity check also used emulated focus and 2× renderer captures. None covered window transfers, platform dialogs, embedded browser stacking, other platforms, physical touch or screen readers.
- **Checks:** all seven commands exited 0, including both TypeScript checks and `git diff --check`. Rules: 170 passed, 3 skipped (27.11s). Root: 865 passed, 18 skipped (58.78s). Desktop: 214 passed, 1 skipped (4.81s). No failures or cancellations. Rules overlap the root suite. Both exceeded their local budgets of 10s and 30s. The earlier Impeccable scan returned `[]` and missed the pointer failures. It wasn’t repeated.

## Original audit

**Before fixes · `03e24abd` · 13 December 2026**

The findings, recommendations and area introductions below describe the original build. Each area’s **results** table records later observations. [DESIGN.md](DESIGN.md) sets the current rules.

**215 issues: 0 P0 · 64 P1 · 115 P2 · 36 P3** from 258 observations and 4,134 screenshot/measurement pairs.

At the smallest supported desktop window, Pine can show four approval buttons with **5px left to read the request**. In Trash, a long filename pushes both deletion labels offscreen. At 1024px, opening Attention can erase the active tab. These failures call for better use of space and clearer control states, not a restyle.

## Where to start

1. **Decisions.** Check the target, scope, consequences and exits together. Start with confirmations (ACCESS-02/03), the request rail (WRITE-01), individual permissions (WORK-03) and setup and review forms (ACCESS-06/09, PREFS-05/06). Switch boards while the next response is pending: old tasks and Clear can remain live under the new name (WORK-05).
2. **Wrong or missing actions.** Tap a blank tab end (SHELL-03), the edge of More (NAV-05) and a pinned paragraph in Preview (TOOLS-04). Follow a link inside a summary (READ-06). Type in Events one character at a time (WORK-01). Pasting the same string misses the crash.
3. **State and space.** Tab through dark selected controls and Settings results, then hover the neighbor of a selected option (BASE-03/04/05). Open Code beside a conversation and repeat with Attention. Check the active tab, path, attached references and Send, not just the width of the pane (SHELL-01/02, FILES-01, WRITE-03/04, READ-03).

## Index and ownership

**One row, one fix owner:** the section heading assigns every ID in that row. The first ID is the tracking key. Other IDs are the original sightings, with their original priorities. Use the highest impact for the row. For example, WORK reported WORK-27 as P3. Its shared fix belongs to BASE at P2 because SHELL-23 had the higher priority. The index separates observations **reported by** each area from fixes **assigned to** it. Cross-area sightings appear under the owner of the shared fix, not a second time under the caller.

| Fix owner | Surface | Targeted pairs | Reported IDs (P1 / P2 / P3) | Assigned P1 | P2 | P3 | Total |
|---|---|---:|---:|---:|---:|---:|---:|
| [BASE](#base) | Shared controls and theme | 320 | 26 (7 / 16 / 3) | 7 | 16 | 3 | **26** |
| [SHELL](#shell) | Window, dock and launch | 173 | 27 (5 / 14 / 8) | 4 | 10 | 7 | **21** |
| [NAV](#nav) | Sidebar and identities | 291 | 23 (5 / 12 / 6) | 5 | 13 | 3 | **21** |
| [FILES](#files) | Files, changes, editor and terminal | 343 | 23 (7 / 15 / 1) | 5 | 9 | 1 | **15** |
| [WRITE](#write) | Composer, rail and footer | 169 | 22 (6 / 13 / 3) | 6 | 7 | 3 | **16** |
| [READ](#read) | Conversation, Markdown and media | 254 | 30 (8 / 17 / 5) | 7 | 16 | 3 | **26** |
| [PREFS](#prefs) | Settings and Trash | 255 | 24 (9 / 7 / 8) | 7 | 6 | 7 | **20** |
| [ACCESS](#access) | Setup, access and decisions | 430 | 23 (10 / 10 / 3) | 8 | 9 | 1 | **18** |
| [TOOLS](#tools) | Design and Browser | 645 | 27 (6 / 17 / 4) | 5 | 15 | 4 | **24** |
| [WORK](#work) | Attention, boards, views, Events and Manual | 333 | 33 (10 / 16 / 7) | 10 | 14 | 4 | **28** |
| **Total** | | **3,213** | **258 (73 / 137 / 48)** | **64** | **115** | **36** | **215** |

**P0** blocks the overall task with no workable route or confirmed irreversible impact. None established. **P1** loses an action, important information or keyboard position, risks a wrong action, or breaks a specific flow. **P2** obstructs use, obscures state or makes information difficult to recover. **P3** is local inconsistency or friction with a working alternative. Priority sets order, not scope.

**Counting rule.** The same long-name confirmation in four places is one issue (ACCESS-02). A similar symptom with a different cause stays separate: mandatory snapping hides draft chips (WRITE-03), while end alignment puts sent references before the scroll origin (READ-03). Where one sighting contains two problems, the row points to the other fix. For instance, BASE-07 covers floating Copy everywhere; READ-16 counts only the remaining jump-button collision. The 43 merged sightings identify other places to check the shared fix. They aren’t 43 more issues.

## Decisions across surfaces

Keep Pine’s existing Base Nova components, Base UI behavior, Tailwind v4 scale, Lucide icons and theme roles. [DESIGN.md](DESIGN.md) sets the rules for changes. These comparisons explain which peer to follow. Values here are CSS pixels at 100% zoom; `x/y` for padding means horizontal/vertical, and type pairs mean size/line height.

| Same job | Decision and reference |
|---|---|
| Reading vs editing vs controls | Keep root 16, UI 14/20 and secondary 12/16. Transcript, setup prose, file Markdown and Manual use 15/24.375. Draft and editable quote share 15/20.625 on desktop, 16/22 below 768. Narrow editable fields use 16, including picker searches. This doesn’t change the 14px mono editor or xterm. |
| Buttons, rows and badges | Match the job, not every rectangle: 32 default, 28 compact, 24 inline, 36 large. Title-bar Show/Hide matches the 28px Menu, not the 32px lens toolbar. File and event rows stay 24, conversation rows 32. Keep 20px quiet tags, compact counters and the solid unread dot distinct. A small glyph or badge can sit in a larger hit area. |
| Spacing and edges | Use the parent’s stock gaps on the 4px scale, including half steps. Keep 1px lines, radius 6 for keys, 8 for compact controls and menu rows, 10 for fields and popups, 14 for panes/cards/dialogs. Joined actions share a seam and 10px outer ends. Remove empty wrappers rather than compensating with child margins. |
| Menus and pickers | Match Environments and ordinary Select: frame 6, rows 10/6, gap 8, separator spacing 6. A 24px avatar raises the row height from 32 to 36; it doesn’t change the inset or highlight. Reserve checks, shortcuts and arrows. Cap the **scrolling viewport** after search, preview, footer and edges. Test End, wraparound and Escape. |
| Focus, hover, press, open and selection | A check marks the choice. A highlight follows the pointer or arrow keys. One complete 1px `--ring` edge identifies keyboard focus. Use a stronger momentary press without moving the control. Keep expansion and selection visible after pointer exit. Match the rendered state, including renamed slots. Disabled controls dim once and don’t react to a press. |
| Tabs vs choices | Tabs change panels. Use the 32px list with room for a 25px trigger and separate underline clearance. Settings measured 22 after padding, not the intended 25. Use 28px pressed choices for modes: spaced for Preview/Edit and ranges, joined for effort, checkout, Details/JSON and drawing tools. Reveal active and focused tabs locally on open, navigation and resize, without undoing deliberate scroll. |
| Narrow panes | At 1440 Code gets 420; at 1024 it gets 365.5 and the composer gets 331.5. At 900 Code opens as a 576px sheet. A wider window can give a control **less** room. Measure the pane. Reserve identity, state and actions before metadata. Wrap groups, not targets. Use an existing sheet or single group before reducing a workspace to a sliver. |
| Names and decisions | Truncate secondary display text first; preserve a distinguishing suffix and a keyboard/touch route to the full value. In a warning, permission or confirmation, wrap the full target and consequences. Leave 16px dialog clearance where possible. Scroll the body or the whole decision if the fixed parts won’t fit. Keep focus, action order and dismissal policy. |
| Pointer, keyboard and touch | Give ordinary icon actions separate, named targets, normally at least 24×24. Check actual hit areas, including extensions. More mirrors right-click. Hover actions appear on focus and persist without hover even on wide screens. A control hidden from sight mustn’t take a tap. Separate nested actions; focused controls get keys before global shortcuts. |
| Contrast, loading and motion | Check enabled text against its actual fill (aim for 4.5:1) and essential boundaries or state marks against their neighbors (3:1). These aren’t thresholds for every wash. Match skeleton to loaded geometry. Preserve old results only during refresh of the same subject. Distinguish pending, failure, empty and disabled. Keep a static progress cue under reduced motion. |

### Shared changes and local checks

- **BASE** owns `index.css`, `theme.ts`, Palette, PageMenu and HoverTooltip. Match real UI states without editing `components/ui/`. The shared interactive-row fix is tracked as **WORK-27** under BASE. Each caller checks its own aliases, including custom triggers, swatches, plain release tiles and subscribed-agent wrappers. If a hook must change, the caller owns that markup. Don’t duplicate the common CSS.
- **WRITE** leads WRITE-01/04. **READ** gives `Conversation` a bounded lower stack while preserving the 96px transcript minimum. **ACCESS** makes the request itself readable on short cards. WRITE owns rail headers, chips and draft limits. For WRITE-10 and READ-25, callers choose the side away from their text; BASE supplies shared tooltip behavior. **READ** owns WRITE-19 in Welcome; **NAV** checks AgentFacts there and in the agent pane.
- **ACCESS** owns ConfirmContent and PickDialog. Files, Trash and Design verify their own destructive prompts. **PREFS** owns the shared machine action layout, sticky instructions bar and file selection class. **SHELL** removes duplicate Gate recovery, and **FILES** owns the path, file tabs and the shared instruction skeleton. PREFS stacks the Trash preview when its own split is too small.
- **SHELL** owns dock fit; **WORK** checks Attention’s sheet fallback. **NAV** owns shared conversation previews, including SHELL-08. WORK owns the ordering menu used by NAV. Check Manual search changes against Palette. The fixes concern presentation and direct interaction, not policy, storage, permissions, content sanitization, frame isolation or which operations are allowed.

## Coverage and limits

The source inventory covers **51 registry modules** (50 with direct callers; Toggle supplies ToggleGroup) and **102 other non-story TSX files**, including 46 compositions. The 420 Button tags are source sites, not distinct controls. In the 415 desktop stories without recorded action errors, 152 command items, 36 context items and 17 dropdown items measured 32px high with 14px text. Eleven agent options were 36px high. Those samples support the menu comparison; they aren’t a usage survey.

| Capture set | Pairs | What the count means |
|---|---:|---|
| Storybook | 607 | All 444 stories in 72 files at 1280×820 pmndre; one per file at 720×720 pmndre without play actions, and one per file at 360×780 GitHub Light with emulated touch; 19 additional states with adjusted hosts or interactions. |
| Integrated preview | 314 | Both themes at 1440×900, 1024×720, 900×680 and 360×780. Mouse and keyboard. Thirty-nine shared states per combination plus the sidebar sheet at 360 in each theme. Chat, tabs, menus, draft, files, edits, terminal, changes, output, agent, Design, settings, Manual, palette, Attention and Events. |
| Targeted area work | 3,213 | Per-owner totals in the index. Includes component crops, controlled local states, failed or delayed responses, long text, selected, hover, held press, keyboard, touch, disabled, busy, empty and error cases. Counts exclude derived contact sheets. They don’t imply every state ran at every size. |

**What the evidence establishes.** English, Chromium on macOS, DPR 1, with real renderer components in Storybook or a disposable preview. The preview used an isolated home, local files and a scripted model. The Electron default is 1280×820 and the minimum is 440×480. A 360px frame exercises the shared narrow renderer, not a native desktop window. Heights such as 340 or 410 are stress cases. Touch means emulation, not a physical device.

A capture count isn’t a test result. All shared stories loaded, but existing actions logged errors in 29 desktop and two phone frames. Missing bridge responses, collapsed story hosts, intentional empty rows and missing-media fixtures aren’t app defects. Browser, Terminal and View stories show skeletons; the targeted checks use actual components with supplied data. The reviews compared pixels with element bounds, clipping, hit tests, focus, state attributes and, where relevant, intercepted actions. Color ratios use computed ink and sampled or modeled backgrounds, not antialiased glyph edges. Source-only risks and deliberate fixtures are identified separately from reproduced failures.

**Outside the baseline:** native title bars, traffic lights, OS menus, tray or Dock, vibrancy, platform dialogs, actual Electron browser stacking, native WebKit scroll behavior, physical touch, screen readers, forced colors, IME, software keyboards, arbitrary zoom, custom themes or arbitrary embedded content. The [later macOS review](#coverage-after-fixes) covers the window frame and vibrancy only, not every native surface. The app owns the frame, not the colors inside a QR code, image, site, terminal, author’s artboard or custom view. No owner session, real credentials, live trust change, approval, deletion, installation or external delivery was needed.

**How to read the evidence.** Locations start in `desktop/src/`; `.tsx` is implied, `C/` means `components/`, `S/` means `sidebar/`, and CSS means `index.css`. The monospace names under each observation are local evidence identifiers, not links. In the audit album `.scratch/ui-audit/`, read them as `before/<owner>/<name>.png` using the lowercase section owner. A prefix such as `@read/` replaces the owner with that area. `@app/` means the integrated `app/before/` set. Originals have same-stem JSON measurements. Comparison sheets combine several originals; use the recorded bounds, not thumbnail scale. The findings below don’t require the album.

To compare a fix, use the same story or a disposable `desktop/scripts/preview.ts` session, never a personal home. Match the recorded width, pane, theme and interaction, including the held state before release. Check the entire pane and a 1:1 crop against the unaffected peer. Compare the **baseline** table in each section with the results immediately below it.

## BASE

**Shared controls and theme · 26 assigned.** Reviewed the registry against callers and the global stylesheet. Targeted checks cover actions, groups, tabs, fields, chips, scrolling, feedback, window opacity, motion and overlays. Escape restored focus from Palette and PageMenu. Touch correctly suppressed hover tips. Rendered pmndre, GitHub Light, GitHub Dark and Solarized Light; modeled all 13 bundled themes on opaque backgrounds. No claim about arbitrary backdrops. Most other areas used the first two themes.

**Verify here; fix elsewhere:** [WRITE](#write): BASE-18 → WRITE-10.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · BASE-01**<br>Palette · CommandDialog | End selects Environments at y460–492 in a 480px window. At 640×360 the dialog loses 98px.<br>`app-440/end` · `light/palette-640-key` | Keep the wide upper-third position only where it fits. Move up and cap the list at the smaller of 288 and the space below search. |
| **P1 · BASE-02**<br>main · Toaster / C/side-sheet | A short Cut toast fits the 1280 split but disappears under Files at 900 and 360. Hit testing Close finds the sheet first.<br>`compare-toast` | Render feedback in the active layer. Check dismissal and keyboard scope there, not just the child's stacking order. |
| **P1 · BASE-03**<br>CSS · Button, TabsTrigger, ButtonGroup<br>Also: FILES-09 (P2), READ-30 (P3), TOOLS-18 (P2) | Focus changes zero pixels on dark active Files tabs vs 158–160 in light. Browser loses its edge; dark outline buttons barely change. Joined Zoom lacks a left edge.<br>`compare-focus` · `@read/zoom-space-360` · `@tools/wide/b12-tab-selected` · `@files/1024-dark/last-tab-key` | Use one complete inset focus line, including seams. Keep the selected underline. For the opposite problem on canvas modes see BASE-09. |
| **P1 · BASE-04**<br>CSS · Item / Settings.Found<br>Also: PREFS-08 (P1) | Down moves focus from y125 to 198.25. Neither 694px result changes a pixel in either theme.<br>`dark/result` · `dark/result2` · `@prefs/navigation/second` | Match Manual’s keyboard line. Target the focused interactive row, not its nested actions. Retain resultKeys and the jump marker. |
| **P1 · BASE-05**<br>CSS · ToggleGroup and pressed controls<br>Also: READ-08 (P1), WRITE-07 (P2), FILES-10 (P2), TOOLS-17 (P2), WORK-14 (P2) | Hover, hold and selection give Arrow identical pixels. Edit looks selected beside Preview. The range, Goal/Swarm, checkout, effort, alignment and Details/JSON controls repeat this. Selected fills differ from their background by only 1.05–1.06:1 in Files.<br>`compare-state` · `@read/galleries-720` · `@tools/wide/x11-align-hover` · `@work/details-pair` · `@write/menus-1280/draft-goal-hover` · `@files/1024-dark/grep-blurred` | Follow radio menus: separate a persistent mark from moving highlight, press and focus. Cover icon-only content search, drawing tools and swatches, including white. Keep single seams and real pressed state. |
| **P1 · BASE-06**<br>theme.ts · applyAppearance / CSS Tooltip, Kbd | At 70% opacity the pane alpha is .219. Tooltip ink falls from 16.02 to 1.61:1 in GitHub Dark and 15.80 to 2.04 in Light. Palette text stays opaque.<br>`compare-material` | Use opaque inverse ink over solid tips, including keys. Check active Find separately; its risk is inferred. Keep pane transparency. |
| **P1 · BASE-07**<br>CSS · CodeBlockActions / C/printed, C/diff-block<br>Also: ACCESS-05 (P1), FILES-18 (P2) | The 24px Copy hides command characters at x301–325 and a diff extension at x319–343. Even a transparent action can intercept a hit. Tool results and READ-16 repeat this.<br>`@access/more/360-command` · `@files/360-light/turn-copy` · `dark/failed-copy` | As in headed blocks, reserve a clear action area before hover. Keep touch Copy visible, text selectable and code columns aligned. Check Gate logs too. |
| **P2 · BASE-08**<br>C/page-menu · PageMenu, entry | An unbroken label widens both menus to 584 at 360, losing the disclosure. Ordinary 192/176px menus fit.<br>`light/long` · `dark/long-sub` | Bound both levels by available width. Wrap a flexible label between fixed checks, keys and arrow. Keep one-level Escape and focus return. |
| **P2 · BASE-09**<br>CSS · tab and sidebar roles<br>Also: SHELL-09 (P2), NAV-19 (P3), WORK-30 (P3) | Dock and canvas modes get a 3px shadow plus outline; agent, project, list, service and filter triggers get 2px vs 1px on their neighbors.<br>`compare-focus` · `@shell/service-focus` · `@work/order-focus` · `@tools/wide/d36b-mode-focus` · `@nav/sheets/dark-focus` | Match by stable sidebar or tab role, including renamed and tooltip triggers. Use one edge, including the subscription wrapper. Preserve drag feedback. |
| **P2 · BASE-10**<br>CSS · InputGroup, CommandInput<br>Also: PREFS-12 (P2), WORK-20 (P2), WRITE-18 (P2), ACCESS-20 (P2) | Stock focus changes 428 pixels vs 22 for a renamed control. Provider search shows the intended edge. Settings, Manual, sidebar and picker shells lack a visible edge. Command fields stay 14/20 at 360 vs 16/24 in ordinary fields.<br>`compare-focus` · `@prefs/compare-focus` · `@access/states/360-picker-next` · `@work/query-1280-field` · `@write/menus-360/model-long` | Match stock group focus on the editable child only. Use 16 below 768 in the same 32px shell. Keep independent action focus and touch initial focus. NAV-11 and READ-10 have local symptoms too. |
| **P2 · BASE-11**<br>CSS · Slider, invalid Input, AttachmentTrigger<br>Also: WRITE-09 (P2), READ-17 (P2) | The focused thumb changes at most two RGB levels. Error fields keep only the error edge. Escape returns to an unmarked file face; Enlarge and dark Play look idle.<br>`compare-fields` · `@write/edge-440/min-file-esc` · `@read/picture-next-360` · `@read/sound-focus-1280` | As on Remove, outline the actual focused face, thumb or button once. Keep the invalid cue and separate chip actions. Cover renamed triggers and stationary face press. |
| **P2 · BASE-12**<br>CSS · Button and sidebar triggers<br>Also: SHELL-10 (P2), READ-28 (P3) | Dark ghost hover measures 1.02:1 against idle. Menu and Search tabs show identical hover, held and open states; Plus, Hide and message Copy move down 1px.<br>`compare-state` · `@shell/bar-idle` · `@read/copy-down-360` · `@shell/compare-bar` | Match the visible menu highlight. Use different neutral fills for hover, hold and open without translation. Preserve semantic colors and link underlines. |
| **P2 · BASE-13**<br>CSS · Checkbox, Button / Composer<br>Also: WRITE-08 (P2) | A disabled checkbox matches an enabled one pixel for pixel, unlike the switch. Empty Send takes the hover fill and drops from y91 to 92. No send observed.<br>`light/matrix` · `@write/details/disabled-down` | Honor native, ARIA and Base UI disabled states, including Stash. Suppress interactive paint and motion; dim once, retaining explanations and deliberate keyboard reach. |
| **P2 · BASE-14**<br>CSS / theme.ts · button and menu roles | Hover takes light primary from 4.52 to 3.22:1. Destructive drops from 3.67 to 3.13 dark and 4.54 to 3.87 light. Outline stays above 11.<br>`compare-fields` | Pair enabled ink with actual fills, including destructive menu highlights. Calculations flag destructive hover in all 13 bundled themes. Preserve hue, syntax and avatar colors. |
| **P2 · BASE-15**<br>CSS · CommandInput, diff and secondary ink | The half-strength palette hint measures 3.94:1 dark and 3.11 light; diff metadata 3.51 vs 6.23 for the file line. Faint/page falls short in nine modeled themes.<br>`dark/palette-1280` · `@files/1024-dark/base-diff` | Match ordinary muted field hints. Check metadata on the hunk wash. Supply readable roles; leave decorative and disabled marks alone. Callers choose these roles locally. |
| **P2 · BASE-16**<br>CSS · unchecked Checkbox, Switch, Slider | The unchecked edge measures 1.23/1.26:1 and off track 1.18/1.26 against dark/light pages. Active checks and ranges are clear.<br>`compare-fields` | Strengthen essential off-state boundaries toward 3:1 locally. Keep larger hit areas and the compact pinned switch; leave card borders alone. |
| **P2 · BASE-17**<br>CSS / C/hover-tooltip · toast and tip text<br>Also: FILES-20 (P2), WRITE-11 (P2) | 733px of text crosses Close in 254. A key lands at x664. Model and file hints need 661–672 in 320.<br>`dark/feedback` · `@files/1024-light/cut` · `@write/menus-360/model-tip` | Wrap tokens like the quote hint, cap tips by viewport and 320, reserve key and action columns. Keep full copied values. For hidden toasts see BASE-02. |
| **P2 · BASE-19**<br>CSS · ScrollArea and message track | Hovering the resting 7px thumb hits content: the 10px track is transparent and inert. After a 72px wheel step the same hit finds the thumb.<br>`compare-scroll` | Reveal from a reachable edge or parent. Keep the track interactive while engaged without intercepting row actions. Preserve follow and WebKit anchoring. |
| **P2 · BASE-20**<br>CSS · C/scroll-content, C/message-scroll-area, C/chat-scroll<br>Also: READ-24 (P2) | Thought’s 272×320 mask erases the ends of the focus line. Messages uses a half-opacity native outline.<br>`@read/thinking-focus-360` · `@read/printed-viewport-360` | Like Printed, put a complete inset line on the unmasked frame when its own viewport has focus. Keep fades; exclude nested links and inner scrollers. |
| **P2 · BASE-21**<br>CSS · motion preference / C/pulse, C/activity-row<br>Also: WORK-29 (P3) | Reduced motion still lets dots change opacity .50→.833. Computed styles retain 2s pulses, 1s spins and 100–500ms travel in popups, sheets, toasts and jump controls.<br>`dark/reduce-pulse` · `@work/motion-reduce` | Follow Swirl and the pinned outline. Keep static, distinct progress and queue marks, skeleton delay, swipe and dismissal. Exclude media and design content. |
| **P2 · BASE-22**<br>Palette · CommandShortcut | “just now” wraps in 26.75px, raising a result to 44. Snippet and title both truncate. The initial hint ends mid-word.<br>`app-360/search` · `app-1024/search` | Use ordinary single-line metadata, not shortcut spacing. Yield the snippet first and fit the narrow hint. Reserve key styling for actual shortcuts. |
| **P2 · BASE-23**<br>CSS · EmptyHeader / EmptyDescription<br>Also: FILES-19 (P2) | Centered unbroken failure needs 444 in 359 and loses both ends; short errors fit.<br>`@files/360-dark/read-error` · `@files/360-light/diff-error` | Cap at the inner width as well as the usual maximum. Break long diagnostics as directory errors do. Keep 24px insets and short-message alignment. |
| **P2 · WORK-27** (owner: BASE)<br>CSS · interactive Item / questionnaire and release TileButton<br>Also: ACCESS-22 (P3), PREFS-24 (P3), SHELL-23 (P2) | Welcome, Nearby, agent details, Manual results and release rows lack pointer feedback. Settings agent rows respond to hover, but holding the 704×98 row changes nothing. Radio hover matches hold. Large release tiles have a weak hover but no distinct press.<br>`@access/more/720-try-down` · `@work/window-1280-held` · `@shell/compare-patch` · `@prefs/navigation/agent-down` | Follow actionable feed rows: visible hover then stationary press on the actual interactive surface. Keep radio dots, keyboard lines, static rows and skeletons distinct. |
| **P3 · BASE-24**<br>CSS · MachineMenuContent, WindowControls, C/agent-picker<br>Also: SHELL-12 (P3), NAV-18 (P3) | Disconnect and App menu use height 28, padding 6/4, gap 6 vs 32, 10/6, 8. Agent options change to radius 6, inset 8 and sunk fill vs radius 8, inset 10 and neutral highlight.<br>`dark/disconnect` · `dark/environments` · `dark/agents` · `@nav/sheets/peer-pick` · `@shell/menu-win` | Restore the menu role for renamed slots only. Keep avatar rows 36 and checks independent of highlight. Exclude Settings’ Disconnect button. |
| **P3 · BASE-25**<br>CSS · Badge / BrowserAccess, C/agent-facts, CodePanel<br>Also: ACCESS-21 (P3), NAV-21 (P3) | Waiting is solid while Connected is quiet. A clickable 80×20 fact stays transparent on press and its value is weight 700 vs 500.<br>`@access/crop-badges` · `dark/facts-hover` · `@nav/sheets/facts` | Apply quiet badge roles to aliases, including PR state. Give only actionable facts hover and press. Preserve the unread dot, count alignment and Git meaning. |
| **P3 · BASE-26**<br>CSS · CommandItem in Palette | A 564×32 palette row has 10px corners vs 8 in Select and popover commands.<br>`dark/palette-1280` · `dark/selected` | Use 8 for inner menu rows throughout. Keep outer dialogs at 14 and popovers at 10. |

### BASE results

| Original IDs | Observed result |
|---|---|
| BASE-01 | Palette’s last row moved from y460–492 to y426–458 at 440×480. For Manual results see [WORK-21 and WORK-32](#work-results). |
| BASE-02 | Cut feedback sits above Files. F6 and Tab reach Close. Enter dismisses the toast and returns focus to Files. |
| BASE-03, FILES-09, READ-30, TOOLS-18 | Keyboard focus changed 158 pixels on each selected dark tab instead of zero. Zoom’s edge closes at the seam. |
| BASE-04, PREFS-08 | Down moves the outline from the first Settings result to the second in both themes. |
| BASE-05, READ-08, WRITE-07, FILES-10, TOOLS-17, WORK-14 | Preview, effort, content search, alignment, drawing tools and JSON keep their mark while a neighbor responds to hover or press. |
| BASE-06 | At 70% window opacity, tips and keys keep solid ink. Find uses contrasting ink on the current match. |
| BASE-07, ACCESS-05, FILES-18 | Floating Copy has a 32px column in Printed, approvals and diffs. Hidden Copy no longer takes clicks. |
| BASE-08 | Both menu levels fit x5–355 at 360. Escape returns to the parent. |
| BASE-09, SHELL-09, NAV-19, WORK-30 | Dock, sidebar and filter triggers show one 1px edge instead of stacked rings. |
| BASE-10, PREFS-12, WORK-20, WRITE-18, ACCESS-20 | Renamed search groups show the same focus edge as stock. Narrow command searches use 16/24 in a 32px group. |
| BASE-11, WRITE-09, READ-17 | Slider thumbs and attachment faces show focus. Invalid inputs keep their error edge. Remove has its own focus. |
| BASE-12, SHELL-10, READ-28 | Menu stayed at y12, Search tabs at y14 and Copy at y114.75 as the fills changed. |
| BASE-13, WRITE-08 | Disabled Send stays at y91 and half opacity when held. Disabled checks differ from enabled ones. |
| BASE-14 | Light primary hover contrast rose from 3.22 to 5.40:1. Destructive hover reached 5.46:1 dark and 5.75:1 light. |
| BASE-15 | Placeholder contrast reached 6.09:1 dark and 4.90:1 light. Diff metadata and hunk labels use theme ink. |
| BASE-16 | Off tracks and unchecked boxes measured 4.51:1 dark and 4.96:1 light against the page. |
| BASE-17, FILES-20, WRITE-11 | Long filenames wrap clear of Close. The shortcut ends at x319 instead of starting at x664. |
| BASE-19 | Hover exposes a draggable thumb before any wheel input. Drag moved the viewport from 0 to 98. |
| BASE-20, READ-24 | Focus marks the frame outside the fade in messages, thoughts and output. |
| BASE-21, WORK-29 | Reduced motion stops pulse, spin and travel. Working stays hollow and queued solid. |
| BASE-22 | Single-line times bring search rows back from 44 to 32px. |
| BASE-23, FILES-19 | The long error fits x24–336 at 360. Both ends are readable. |
| WORK-27, ACCESS-22, PREFS-24, SHELL-23 | Agent and Manual rows, Welcome choices and release tiles show separate hover and held fills. |
| BASE-24, SHELL-12, NAV-18 | Disconnect is 32px high, avatar options 36px. Both use 10/6 padding, an 8px gap and 8px corners. |
| BASE-25, ACCESS-21, NAV-21 | Renamed badges match stock. Interactive facts respond to press. Static values use weight 500. |
| BASE-26 | Command rows have 8px corners inside a dialog with 14px corners. |

[Back to index](#index-and-ownership)

## SHELL

**Window, dock and launch · 21 assigned.** Checked main and secondary windows, drag, splits, resizing, tabs, menus, empty states, machines, Gate, Help, startup notices, four update phases and release cards. The 48px bar, 6px gutter, normal insertion markers, keyboard resize, reset and logo sizes held up. Mac and Windows branches, changed insets, remote hosts and releases used fixtures. No native transfer or separate Linux run. Some images crop to the bar.

**Verify here; fix elsewhere:** [NAV](#nav): SHELL-08 · [BASE](#base): SHELL-09 → BASE-09, SHELL-10 → BASE-12, SHELL-12 → BASE-24, SHELL-23 → WORK-27 · [PREFS](#prefs): SHELL-16 → PREFS-03.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · SHELL-01**<br>App · DockArea, GroupBar / dock.ts · spans | At 1024×720 Attention cuts two 365.5px panes to 141.5. With three, tab strips measure 12.3, 12.3 and 0; Menu covers the bell. Three stacked panes at 480 high leave 106/118/118 below the bars.<br>`dock-narrow` · `three-attention` · `stack-short` | Use the existing sheet or single-group view when actual remaining width or height cannot fit the groups. Coordinate Attention with WORK. Keep the tree, active body and native drag areas. |
| **P1 · SHELL-02**<br>App · DockTab, TabRow | Opening Code leaves 172, 12 then 0px visible of a 220px selected tab at 1440, 1280 and 1024. A secondary window loses Settings at an unchanged offset of 229.<br>`compare-tabs` · `dock-narrow` | Recheck on geometry changes as well as selection. Reveal locally, protecting Close before truncating the label. Respect manual scroll. |
| **P1 · SHELL-03**<br>App · DockTab | A transparent 20px Close wins a tap at (251,26). Twelve tabs become eleven. Keyboard focus also hides the glyph.<br>`compare-close` · `focus-inactive` | Reveal on keyboard focus and no-hover devices, and never leave an invisible action live. Match the adjacent 24px Plus where possible. Preserve shortcut and roving focus. |
| **P1 · SHELL-15**<br>App · MachineMenuContent, MachineButton | Two hosts with different suffixes and ports both display “research@compute-st…” in 226px rows. Their adjacent window actions look alike too.<br>`host-twins` · `host-twins-sheet` | Wrap ambiguous names as Gate does, reserving check and window action. Keep paired display names, not raw IDs. |
| **P2 · SHELL-04**<br>App · DockTab, DockArea | Switching front groups changes data-focus but zero header pixels. Only the sidebar identifies the current conversation.<br>`compare-groups` | Keep each front tab selected; mark the group receiving commands with a quiet edge or fill distinct from keyboard focus. Include pane-only groups. |
| **P2 · SHELL-05**<br>App · NewConversationButton | Both pluses promise scout; the left actually opens main. With no tabs the label promises a choice.<br>`group-agent-tooltip` · `group-agent-new` · `empty-plus` | As with a scoped sidebar plus, name the real destination in the tip and accessible label, or use a neutral action name. Leave routing intact. |
| **P2 · SHELL-06**<br>App · DockTab / C/tab-menu | Close to the Right is disabled on the last chat until a nonclosable pane follows it. Source confirms the command excludes that pane.<br>`last-plain` · `dock-last-menu` | Use the action’s eligible sibling list for availability. No bulk close was run. |
| **P2 · SHELL-07**<br>App · TabRow, DropZones, NoTab | The wide 4px marker falls outside the clip at x952 vs x826 at 1024. Reorder works. A narrow foreign drop shows only a 7% wash.<br>`compare-ends` · `end-1024-mark` · `foreign-drag-mini` | Keep insertion inside the visible end. Match the full empty target’s wash and 2px inset edge without changing transfer behavior. |
| **P2 · SHELL-11**<br>App · WindowControls | The menu looks identical with Code hidden, shown or behind chat. An open pane behind a chat comes forward on click.<br>`menu-code-active` · `menu-behind` | Use machine-style checks for visible Code, View and Attention, distinct from highlight. Code was compared in all states; View shares the source path. |
| **P2 · SHELL-17**<br>App · Gate / Settings.MachineList | The fingerprint repeats within the message and machine row. Trust and Retry appear twice, at y334 and 646 with 32 and 28px controls.<br>`gate-web` · `s-360-gate--host-key-to-confirm` | Show one recovery group for the current error with full selectable fingerprint. Keep changed-key handling, other machine actions and standalone Settings intact. |
| **P2 · SHELL-18**<br>App · StartNotice | At 440×480 the idle notice fits. A busy log makes the dialog 573 high starting at −46.5, cutting the heading and Not now.<br>`notice` · `notice-busy` | Like Help, bound the frame with 16px clearance and scroll the log or body. Keep the footer visible and busy actions disabled. |
| **P2 · SHELL-19**<br>App · TabBoundary, PaneFrame | A forced error centers a 1083px description at x−321.5 in 440. Both ends disappear; Close fits.<br>`boundary-long` | Use BASE-23 for shared wrapping. As in Gate, allow text selection and vertical scroll for a long failure. This was an injected exception. |
| **P2 · SHELL-21**<br>App · NoTab | Actions span x272–579 inside x281–570. The short Mac row fits 360 but a long agent name pushes both ends outside the screen.<br>`no-tab-attention` · `no-tab-long-agent` | Wrap between the split button and Open. Bound the label, keep its accessible name and drop only the shortcut if necessary. |
| **P2 · SHELL-22**<br>C/whats-new · WhatsNewView | A patch needs 554 in 314, drops the PR number and widens a 348px page to 571.<br>`no-tab-patch` · `patch-wide` | Let ItemContent and the title shrink and wrap. Keep kind and action aligned as in the wide row; do not clip the page. |
| **P3 · SHELL-13**<br>App · Sidebar, GroupBar, TitleBar | Hide is 32/r10, Show 28/r8. Both center the same 16px glyph at y26.<br>`bar-idle` · `s-440-app--title-bar-with-many-tabs` | Use Menu’s 28px icon-sm in both title-bar positions. Keep the separate lens toolbar at 32. |
| **P3 · SHELL-14**<br>App · ResizableHandle, Edge | The sidebar divider shows no hover or held cue while dragging from x280 to 401. Dock edges show a 2px line in a 6px gap.<br>`compare-resize` | Match that line, retaining the 1px separator and hit areas. Give the dock separator a value like the sidebar. Preserve keyboard resize and reset. |
| **P3 · SHELL-20**<br>App · UpdateAsk | The selectable 12px URL measures 3.60:1 vs 6.39 for the description. The pictured path fits.<br>`update-link-small` · `update-long-path` | Use the description’s muted ink. Keep monospace and allow long tokens to break. |
| **P3 · SHELL-24**<br>C/whats-new · formatReleaseMeta, WhatsNewView | Two changelog links coexist. “1 change” and “1 changes” disagree. The middle layout counts five highlights while showing four.<br>`single-tight` · `change-mid` | Show one link, share the singular/plural formatter and count visible highlights only, or omit an ambiguous remainder. |
| **P3 · SHELL-25**<br>C/whats-new · WhatsNew | After choosing v0.87.2, Dismiss and Restore name v0.87.3. Restore actually reopens v0.87.2.<br>`single-dismiss` · `single-restore` | Match the label to the actual restore destination. Describe dismissal accurately without altering per-latest storage. |
| **P3 · SHELL-26**<br>C/whats-new · WhatsNewView | Loading stacks media at 648px tall vs a 501px loaded split. At 1280 the actions jump from y237 to 193.<br>`compare-release` · `no-tab-load` | Use the loaded grid’s container breakpoints and reserve the common compact row. Remove the reservation for empty results. |
| **P3 · SHELL-27**<br>App · NoTab / C/whats-new | Growing from 770 to 900 cuts title space from 293 to 125 vs 208 on the single feature. A self-query leaves the wide inset at 16 rather than 32.<br>`no-tab-tight` · `no-tab-mid` · `no-tab-wide` | Put the wide inset on a child. Drop metadata below the title or defer Featured until it fits. |

### SHELL results

| Original IDs | Observed result |
|---|---|
| SHELL-01 | WORK’s replay and the native check show a 576px Attention sheet at 1024. Both groups keep 365.5px instead of 141.5px. Three groups share one strip. A single group at 1440 still docks Attention. The [640px sheet](#window-search-and-composer) clears the native buttons. |
| SHELL-02 | The full 220px selected tab stays visible when Code opens in the split. Refresh leaves manual scroll alone. [⌘2](#window-search-and-composer) reveals Settings even with focus on Files. |
| SHELL-03 | Hidden Close ignores taps. A swipe kept all 12 tabs. The visible 24px button closed only tab two. |
| SHELL-15 | Long machine names wrap through the suffix and port. New-window buttons name their destinations. |
| SHELL-04 | An inset line identifies the group receiving commands without deselecting other tabs. |
| SHELL-05 | Each Plus names its own destination: main on the left, scout on the right. |
| SHELL-06 | Close to the Right stays disabled on the last chat even with Code to its right. |
| SHELL-07 | The 4px drop marker stays visible at either edge. Dropping reordered tabs. |
| SHELL-11 | Menu checks track visible panels. Choosing hidden Code brings it forward. |
| SHELL-17 | Gate shows one fingerprint and one recovery group. A changed key offers retry without Trust. |
| SHELL-18 | The busy notice fits y16–464 at minimum height with output and footer visible. |
| SHELL-19 | The injected Events error wraps in 378px instead of running to 1083px. |
| SHELL-21 | The empty window wraps Open below the split button at 360. |
| SHELL-22 | Release details wrap. Page scroll width fell from 571 to 348px. |
| SHELL-13 | Show and Hide both measure 28px with a 16px icon centered at y26. The [Hide hint](#window-search-and-composer) clears the toolbar below. |
| SHELL-14 | Both dividers show a 2px hover line. Drag moved the sidebar from 280 to 401. Reset restored 280. |
| SHELL-20 | The update URL wraps in selectable 12px muted monospace. |
| SHELL-24 | One changelog link and one singular form remain. Four visible highlights out of five leave one more. |
| SHELL-25 | Dismiss and Restore both refer to the displayed version. Restore reopened v0.87.2. |
| SHELL-26 | Loading and ready heights differed by 1.1px at 569 and 0.2px at 896. |
| SHELL-27 | Featured waits for three columns. At 900 the title gets 184px instead of 125px. |

[Back to index](#index-and-ownership)

## NAV

**Sidebar and identities · 21 assigned.** 187 story and 104 app captures. All 16 ordered Agent/Folder/Time groupings at the 240px minimum, plus 280 and 460px comparisons, scopes, pins, rename, search, drag, filters and sampled sort orders. Work and Automations covered flat, Kind, Agent and both paired orders. Rails, status marks, lens labels and selection toolbar held up. Hit maps are Chromium observations. Over-limit group names were excluded from the sizing decision.

**Verify here; fix elsewhere:** [BASE](#base): NAV-18 → BASE-24, NAV-19 → BASE-09, NAV-21 → BASE-25.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · NAV-01**<br>S/header · LensToolbar / C/lens-bar, C/agent-picker | At 240 the paused pill starts at x579 inside a chevron ending at 589. At 280 filtered scope gets only 21.91. A 40px avatar stack gets 24.14.<br>`sheets/min` · `solo-pause-focus` | Protect a 32px scope target. Collapse to one count or avatar and move Resume to the agent menu when needed, retaining a visible paused cue. Keep the wide toolbar. |
| **P1 · NAV-02**<br>S/rows · Row / S/git · GitCounts | Git details leave 0/7/107px for the title at 240/280/460. The 360 sheet also loses it. Grouped by agent, a compact chip leaves 63.5 at 240.<br>`sheets/base` | Budget after indentation, time, status and actions. Keep title first. Use the CI/dirty dot and compact lifetime badge before adding PR, stack and counts. Preserve full details in preview. |
| **P1 · NAV-03**<br>C/agent-picker · AgentPicker / S/header | At 440×480 New agent starts at y512 even with two agents. With twelve, Arrow Up selects it at y664–696. The wide popup fits.<br>`app-440-single-picker` · `peer-440-picker-last` | Cap by available height after search. Scroll list and actions together when a fixed footer cannot fit. Reveal the highlighted command on wraparound. |
| **P1 · NAV-05**<br>S/agents, S/projects, S/rows · More and New | 20px actions on 24px centers with 8px extensions overlap by 12. At y186 part of More hits New. At 1024 touch, More still takes hits while invisible.<br>`sheets/peer-touch` · `tablet-picker` | Split hit areas including pseudo-elements. As in the picker, reveal on keyboard focus and persist without hover, regardless of width. |
| **P1 · NAV-13**<br>S/rows · EntryRows, Row | At 360 two same-title rows at y486 and 518 belong to different agents. More displaces the identifying avatar. Group headings normally disambiguate.<br>`sheets/mobile` · `phone-agent-states` | Retain a leading avatar/status or short agent prefix in mixed and pinned lists. Keep More and title usable. |
| **P2 · NAV-04**<br>S/work · WorkRow | At 240 a 126/138 badge overlaps the title by 12.11px; 8/11 fits. The fixed 64px allowance also affects goals.<br>`dark-work-none` | Size the trailing cell to content with an 8px gap. Yield optional owner or step first. Automations uses the same rule but its sampled trails fit. |
| **P2 · NAV-06**<br>S/work · WorkRow / S/automations · AutomationRow | Right-click offers actions that focus and hover never reveal. Conversations expose the same 14 commands both ways.<br>`app-1280-goal-menu` · `app-1280-source-menu` | Provide a named More action for every board, loop or automation with secondary commands. Reuse the trailing cell in NAV-04. |
| **P2 · NAV-07**<br>S/all, S/section · AgentLabel / C/agent-picker | A top-level agent has More and New; under Folder only fold remains. The picker offers a checkbox. The inline menu omits Open a Folder.<br>`peer-1280-agent-before` · `peer-1280-nested-hover` | Use S/agent-menu for real agents in every grouping and picker. Keep scope, folder defaults and main-agent restrictions separate. |
| **P2 · NAV-08**<br>S/projects, S/agents / C/section-color-picker | A folder makes a 481px popover in 440, leaving under 4px of Other. A valid group also clips in 360. Short names fit.<br>`peer-440-folder-color` · `peer-360-valid-color` | Cap width as in BASE-08, wrap headings and reserve arrows and color entry. Check avatar headings too. Don’t size from over-limit fixtures. |
| **P2 · NAV-09**<br>C/conversation-preview · PreviewFooter | Even at 1280 a 280px model badge crosses counts in a 209px column. Branch has zero width but still paints.<br>`app-1280-long-preview` | Match the PR row’s flexible label. Bound the model and yield base/branch first. Keep diff and message counts separate across sidebar, tab and chip. |
| **P2 · NAV-10**<br>C/conversation-preview · ConversationPreviewHoverHost | A mouse preview begins at y−20 or −46 with a PR at 440×480. At 360 it loses the right gutter. The wider side placement fits.<br>`app-440-preview` · `app-440-long-preview` | Fit the excerpt to actual space or suppress the preview when neither side fits. A pointer-transparent card cannot rely on scrolling. Preserve trigger names. |
| **P2 · SHELL-08** (owner: NAV)<br>C/conversation-preview · ConversationPreviewHoverHost / App.DockTab | Only pointer hover shows a preview after 1050ms on the same chat.<br>`@shell/preview-keyboard` · `@shell/preview-pointer` | Open for deliberate keyboard focus too, not touch or routine programmatic focus. Dismiss on Escape, blur, scroll or drag. SHELL-03 handles Close. |
| **P2 · NAV-11**<br>S/search · SidebarSearchField | The 264×32 group stays unchanged; only a zero-width border changes. Two Escapes clear then close, leaving focus on body.<br>`sheets/light-fields` · `peer-1280-search-next` | Use BASE-10 for field focus. Return keyboard focus to Search as the picker and rename do. Keep Clear independent. |
| **P2 · NAV-14**<br>S/agents, S/projects, S/section · folds | A normal agent fold moves the next section from y470 to 242. During search the same active-looking button cannot fold. Other headings share this source path.<br>`peer-1280-search-after-click` | Use static headings while search forces expansion. Preserve saved folds and normal controls outside search. |
| **P2 · NAV-15**<br>S/rows · conversationItems | Select on the external fixture closes the menu without selection. A regular row shows the bar.<br>`peer-1280-external-menu` · `peer-1280-one` | Apply modifier-click eligibility before offering Select. Don’t broaden eligibility. |
| **P2 · NAV-16**<br>S/rows · ephemeral Row | Even focused, an enabled title measures 2.25:1 dark and 2.19 light vs ordinary 7.23/4.97. Hover restores foreground.<br>`focused-ephemeral` · `hover-ephemeral` | Use normal sidebar ink. Let the badge communicate lifetime, not disabled-looking text. |
| **P2 · NAV-17**<br>S/header · LensHeader, SelectionBar | First selection shifts the row from y330 to 370. A second selection stays still. With worktree actions the count gets 64px and clips.<br>`sheets/peer-key` · `selected-worktree` | Swap toolbar actions in place or otherwise hold the row still. Keep the count and keyboard Clear visible. Leave the text-selection toolbar alone. |
| **P2 · NAV-20**<br>C/agent-avatar · AgentAvatar | Two valid emoji stack to heights 22/28/36 in 16/24/32px circles. Two Latin initials fit.<br>`sheets/letters` | Keep graphemes together and fit the fallback inside the circle. Don’t crop the outer activity badge or lose the accessible name. |
| **P3 · NAV-12**<br>S/rows · LensEmpty | 58 unbroken characters span 631px from x−176 in a 280px sidebar. Ordinary queries wrap inside 192.<br>`peer-1280-nomatch` | Apply BASE-23 to all three lenses. Wrap the echoed value inside its header, keeping Clear separate. |
| **P3 · NAV-22**<br>C/section-color-picker / C/agent-identity | Chosen Violet and hovered Pink have identical fill and border. The light avatar pair repeats this despite distinct pressed values.<br>`pmndre-section-hover` · `github-light-avatar-hover` | Use a persistent check or inset mark separate from focus as in BASE-05. Keep 36×28 color and 46×28 avatar previews. |
| **P3 · NAV-23**<br>S/all · AllNew / S/add-menu · StartWith | With several agents the toolbar opens a 192×104 chooser. Source shows the empty action defaults directly into a switchable draft.<br>`peer-1280-add` · `peer-1280-folder-add` | Use the documented switchable draft for unscoped New. Retain explicit agent, group and folder context. This is a routing comparison, not a sent draft. |

### NAV results

| Original IDs | Observed result |
|---|---|
| NAV-01 | Scope has 57px at minimum width. A count replaces clipped avatars. Pause remains visible and the menu offers Resume. |
| NAV-02 | At widths 240/280/460 the title gets 64/59/107px instead of 0/7/107px beside Git. |
| NAV-03 | Search stays fixed. New agent ends at y469 in a 480px window. |
| NAV-05 | More and New have separate 24px targets. Each sampled point hit its own button, including on wide touch. |
| NAV-13 | Leading avatars distinguish two `main` conversations while More stays visible. |
| NAV-04 | The board title ends 8px before the full `126/138` count. |
| NAV-06 | Opening More by keyboard offers the same goal and source commands as right-click. |
| NAV-07 | Nested agents offer Open a folder. Shift+F10 opens the highlighted agent’s menu without changing scope. |
| NAV-08 | Both color panels fit the custom field and wrap long headings. |
| NAV-09 | Branch and model shorten independently of the diff and count. |
| NAV-10 | The long preview starts at y74 instead of −46. The latest exchange and footer fit. |
| SHELL-08 | Keyboard and pointer open the same 356×135 tab preview. Escape, blur and wheel dismiss it. |
| NAV-11 | Escape clears the query, then restores focus to Search. |
| NAV-14 | Search opens matching sections without a dead fold button or changes to saved folds. |
| NAV-15 | The menu omits Select for ineligible rows. Ordinary selection still works. |
| NAV-16 | Temporary titles keep normal ink. A timer replaces the lifetime label when space runs out. |
| NAV-17 | Selection replaces the toolbar. The row stays at x53, y330 through a range pick. |
| NAV-20 | Two emoji fit one line at all four avatar sizes. |
| NAV-12 | The 58-character query wraps in 232px instead of spanning 631px. |
| NAV-22 | The chosen color keeps its check while focus moves. |
| NAV-23 | Toolbar New opens an editable draft like the empty state. |

[Back to index](#index-and-ownership)

## FILES

**Files, changes, editor and terminal · 15 assigned.** Targeted 1280×800, 1024×720, 1024×480 and 360×780. Compared the same Markdown file in Home and Code, tree/search, protected, binary and locked states, preview, editing, history, diffs, agent files, media, Running and Output. Normal icons, locks, Shift selection and short errors fit. Conflicts, ports, worktrees, protected data and some history were supplied. Terminal startup failure is the preview response; loading, output and exit use real xterm with replayed data, not a PTY or live Git mutation.

**Verify here; fix elsewhere:** [ACCESS](#access): FILES-02 → ACCESS-02 · [PREFS](#prefs): FILES-04 → PREFS-09, FILES-11 → PREFS-16 · [BASE](#base): FILES-09 → BASE-03, FILES-10 → BASE-05, FILES-18 → BASE-07, FILES-19 → BASE-23, FILES-20 → BASE-17.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · FILES-01**<br>CodePanel · PathCrumbs, FileView, Changes / HomeFiles | Home’s path crosses Preview at 1024 and Edit/Reveal at 360. Code wraps a folder into a 53px bar and gives a 615px filename zero width. Even README can lose its dirty dot; size warnings clip Save.<br>`@app/crop-51-home-markdown` · `@app/crop-23-markdown` · `360-light/cm-tab` · `1024-dark/dirty-short` | Constrain the entire trail like the Home root. Collapse middle ancestors before the filename. Reserve dirty dot, actions and badges; move controls to a second line if needed. Keep the full path available in all modes and Trash. |
| **P1 · FILES-03**<br>CodePanel · FileView disk warning | The message reaches x936; Load the new version starts at x860. A 72px reserve cannot fit a 140px action.<br>`1024-dark/conflict` · `1280-dark/conflict` | Like WRITE-05, put this 24px action in flow with an 8px gap and wrap below as needed. Keep reload and save behavior. |
| **P1 · FILES-05**<br>CodePanel · Running | A long command stretches 364 to 712px. Three port links put Stop at x354 on a 360px screen. Single-port rows fit.<br>`1024-dark/running` · `360-light/running` | Wrap the command like its output, retaining the dot. Wrap ports and actions independently. Keep the full Stop target and confirmation. |
| **P1 · FILES-06**<br>CodePanel · ChangesGitDetail, Changes | Expanding 14 branches leaves 42px for files at 720 high. At 480 even the last branches disappear, unlike a short stack.<br>`1024-dark/long-stack` · `1024-dark/long-stack-short` | Keep range and branch controls fixed. Scroll details and files together or bound details so both remain reachable by keyboard too. |
| **P1 · FILES-07**<br>CodePanel · MediaFile, PICTURE, Output | A 364px desktop pane clips 448px images and 512px video. Narrow mode fits media within 331 of 359.<br>`1024-light/image` · `1024-dark/video-wide` · `360-dark/image` | Limit each to the lesser of the padded pane width and its existing cap. Preserve aspect, height and Home fill. Output shares the class by source. |
| **P2 · FILES-08**<br>CodePanel / AgentFiles · FileTabs | A store-driven open puts Agent at x1063 beyond x1003. Only 4 of 60px of Output and the tail of AGENTS.md show. End reveals the tab correctly.<br>`1024-dark/agent-natural` · `1024-dark/output-shortcut` | Reveal selected triggers in their own strip on mount, view change and resize. Leave vertical position, focus and deliberate manual scroll alone. Apply to Settings and Agent callers. |
| **P2 · FILES-12**<br>CodePanel · DirRow / HomeFiles · HomeDir | After seven folders, 14px depth steps widen a 180px tree to 207. Rows lose names, then sizes. The wider tree fits.<br>`1024-dark/deep-tree` · `360-light/deep-tree` | Cap depth by available width, including secret, failure and skeleton rows. Drop optional size first. Keep locks, chevrons and full paths accessible. |
| **P2 · FILES-13**<br>CodePanel · Files search | Rejection looks like no results. Holding a new query leaves the previous matches actionable after 600ms.<br>`360-light/file-search-error` · `360-light/pending-search` | Use distinct pending and failure states like tree loading and error. Bind results to query and scope, retaining refresh of the same request. Keep this local. |
| **P2 · FILES-14**<br>Editor · look / CodeMirror Find | Holding Next drops text contrast from 11.97 to 1.29:1 on a light gradient. Light theme’s dark ink still reaches 9.12.<br>`1024-dark/cm-focus` · `1024-dark/cm-held` | Remove the active gradient in the editor theme. Use the shared stationary hover, press and 1px focus cues. |
| **P2 · FILES-15**<br>Editor · Find and Replace | Close is 9×20, labels 11.2, checks 13 and narrow fields 14 vs Files’ 16. Wrapped controls take 139–159px.<br>`360-light/cm-tab` · `1024-dark/cm-close` | Match panel Close at 24 square, checks 16, labels at least 12, fields 16 below 768. Group related controls with gaps. Keep compact 28px actions and keyboard behavior. |
| **P2 · FILES-16**<br>Terminal · TerminalView | Preview failure still says Starting. A replayed path and exit status need 615 in 294; the code disappears.<br>`@app/360-dark/30-terminal-error` · `1024-dark/terminal-exit9` | Distinguish startup, failure and exit. Shorten only the path with full value available; reserve the code beside it or in the footer. Keep Restart and xterm sizing. |
| **P2 · FILES-17**<br>CodePanel · Output | Full width plus margin needs 372 in 364 vs Diff’s 348 with two 8px insets. A 661px tool name crowds out subject and duration.<br>`1024-dark/output-view` · `1024-dark/tool-long` | Use Diff’s parent padding. Bound the name in rows and header, preserve its full value on demand and protect Back and duration. |
| **P2 · FILES-21**<br>CodePanel · DirRow, ChangeRow, Files, Output, ChangesGitDetail | Faint results and paths measure 3.73:1 on the page and 3.34 selected. Light hunk text reaches 4.46 vs additions at 5.31.<br>`1024-dark/file-grep` · `1024-dark/base-diff` | Use muted ink for identifying values. BASE-15 covers shared diff metadata and hunk washes. Keep signs, stripes and decorative icons. |
| **P2 · FILES-22**<br>CodePanel · Changes, ChangesGitDetail | A 419px Show since button spans x626–1045 inside x653–1017. A long PR base cuts off; the parent crowds out the current branch.<br>`1024-dark/clean-ahead` · `360-light/base-stack` | Keep the action prefix and truncate the ref only. Prioritize current branch over parent as in short stacks. Expose full values and keep PR/CI marks. |
| **P3 · FILES-23**<br>AgentFiles · FilesSkeleton, FileTabs | Agent loading starts the editor at y409 vs 477. Shared moves 405→453 and grows 288→384. The loader assumes three tabs and no description.<br>`1024-dark/agent-wait` · `1024-dark/agent-ready` · `360-light/shared-ready` | Like the tree skeleton, match the loaded frame. Accept caller-specific height and tab count, reserve description and 8px gap. Preserve delay. |

### FILES results

| Original IDs | Observed result |
|---|---|
| FILES-01 | At 360 the filename gets 83px instead of zero. The bar in Code shrank from 53 to 41px. In Home, actions wrap below the name. See [INT-05](#transcript-markdown-and-fields) for switching between dock and sheet. |
| FILES-03 | Reload starts 8px below the warning. Loading the disk version disabled Save. |
| FILES-05 | Running shrank from 712 to 364px. Both Stop buttons stayed 45×24. |
| FILES-06 | Tab reached the last file below 14 branches at 480px high. |
| FILES-07 | A 336px preview fits the 364px pane with both edges visible. |
| FILES-08 | Output shows all 60px in the split. Agent stays in view even with focus on Changes. Files stays at x88–133 through release at 360. See [both Code checks](#tabs-and-hints). |
| FILES-12 | At seven levels the 180px tree needs 180px instead of 207. Names take priority over sizes. |
| FILES-13 | A new scope or query replaces old hits with a loading cue. Failed searches show a reason. |
| FILES-14 | Dark Next contrast rose from 1.29 to 6.68:1 on press. The 46×28 button stays put. |
| FILES-15 | Find and Replace take 100px instead of 139 at 360. Escape returns to the document without closing the sheet. |
| FILES-16 | Startup failure differs from loading. The full path opens on tap. The exit code stays visible in the replay. |
| FILES-17 | The 348px output fits between 8px insets. Long tool names leave room for the subject and Back. |
| FILES-21 | Paths and metadata use muted ink. Diff signs, stripes and icons remain. |
| FILES-22 | Show since fits x25–336 instead of −29–390. The full branch pair opens on demand. |
| FILES-23 | Waiting and loaded frames match: four tabs and 288px for Agent, three and 384px for shared instructions. See PREFS-21. |

[Back to index](#index-and-ownership)

## WRITE

**Composer, rail and footer · 16 assigned.** 112 app and 57 story captures. Draft and ongoing footers, references, quotes, mixed attachments, stashes, suggestions, drag hints, queueing, dictation, running, Stop, approvals, questions, Goal/Swarm, worktrees, bookmarks, folder, model and reasoning pickers. Normal strips and branch checks held up, including the 440×480 minimum. Voice, model lists and requests used fixtures. The short 720×340 picker is a stress case. The dormant bypass banner wasn’t reachable.

**Verify here; fix elsewhere:** [BASE](#base): WRITE-07 → BASE-05, WRITE-08 → BASE-13, WRITE-09 → BASE-11, WRITE-11 → BASE-17, WRITE-18 → BASE-10 · [READ](#read): WRITE-19.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · WRITE-01**<br>ComposerDock · ComposerRailView / ApprovalDialog / Conversation<br>Also: ACCESS-01 (P1) | At 440×480 a 394×128 card leaves 5px for 200px of detail vs 163 available in the isolated critical card. With four requests the rail ends at y313 and Deny starts at y432. Even the split loses Show all.<br>`rails-440/rail-four` · `@access/live/440-approval` · `split-1024/split-rail` · `@access/decisions` | Reveal the active row, fold control and remaining requests. ACCESS lets a short request scroll with its decisions. READ bounds the lower stack. Keep wide behavior, order, shortcuts, masking and scope. |
| **P1 · WRITE-02**<br>ComposerDock · ComposerRailView | Two marks need 396 in 314. Hide starts at x395, or 510 with a long tool. Even folded, outside-content text and chevron vanish.<br>`sheet-rails-360` · `extras/mixed-closed` | Reserve the 24px fold control. Wrap names and put warning badges below when a short one-warning row no longer fits. Preserve both warnings. |
| **P1 · WRITE-03**<br>Composer · AttachmentGroup | Mixed chips need 869 in 310. Scrolling to zero snaps back to 533, leaving a focused quote at x−224. Remove runs 19px past the row. File-only rows work.<br>`split-1024/split-chips` · `split-1024/split-first-focus` · `details/file-remove-end` | Remove mandatory snap locally or cover every direct chip, including renamed slots. Reveal the full focused action. READ-03 is a different scroll-origin defect. |
| **P1 · WRITE-04**<br>Composer / C/quote-chip · QuoteReply | Four stashes take 206 at 440×480, pushing the footer to y515. The 160 and 192px field caps together can put Send at y660. Normal short drafts fit.<br>`edge-440/min-stash` · `files-360/quote-max-440` | Bound stashes and share remaining height between draft and reply. Preserve every chip and action. Use READ’s lower-stack fallback from WRITE-01. |
| **P1 · WRITE-05**<br>C/model-notice / Composer · goal and swarm alerts | Set up starts at x777 over text ending at 827. A 114px action gets 72 reserved. Resume also collides; a model ID needs 782 in 288.<br>`extras/model-alert` · `sheet-details-alert` · `nudge-360/model-error` | Use the draft strip’s in-flow layout with a new action row when narrow. Wrap unbroken notes. Fix ModelNotice once for Welcome and Settings too. |
| **P1 · WRITE-06**<br>C/worktree-nudge · WorktreeNudgeBar | At 440 the explanation gets 26px. At 360, the actions alone take all 314px. In the split Dismiss reaches x655 beyond x630. Long menu options also escape.<br>`sheet-nudge-360` · `split-1024/split-nudge` | Use the draft strip’s two rows. Keep repo or branch context, shrink the select and wrap options. Preserve both 28px actions. |
| **P2 · WRITE-10**<br>Composer · toolbar / C/hover-tooltip<br>Also: BASE-18 (P2) | Tab to Attach: the hint covers y668–696 over a draft ending at 694. Stash and trust repeat it; the short Mic hint clears the words.<br>`@app/crop-11-draft-focus` · `files-360/plus-tip` · `files-360/mic-tool` | Prefer the side away from the draft. On collision use the edit region, not just the trigger. Preserve shortcut, keyboard hint, Escape and touch suppression. READ-25 covers answer actions. |
| **P2 · WRITE-12**<br>C/stash-chip · StashChip | Preview and instruction form two columns. One word fits per line, the box ends at x365 in 360, and inverse contrast is 1.87/3.01:1.<br>`details/stash-long` · `details/stash-light` | Stack both in one bounded wrapper with a gap and 240px preview cap. Inherit tip ink like QuoteText. Apply BASE-17. |
| **P2 · WRITE-13**<br>Composer · suggestion combobox | File and skill rows need 726–903 in 302; endings vanish without ellipses. The project path still needs 726 in 382 at minimum desktop.<br>`files-360/at-real` · `files-360/skill` | Use flexible labels as for conversation and branch results. Keep basename or suffix, truncate secondary text first and reveal the full value on focus/hover. |
| **P2 · WRITE-14**<br>Composer · composer-ghost | The 64px layer clips 113px of suggestion. Tab starts at y711 below the bottom at 694. Wide shows it all.<br>`files-360/ghost-empty` · `edge-440/min-suggest` | Fit whole lines or let the field grow to its normal cap. Reserve the key. Match typed text, prefix, caret, wrap width and scroll offset. |
| **P2 · WRITE-15**<br>Composer · hint and placeholder | Enabled hints measure 3.51–3.56:1 dark vs 4.55 light.<br>`files-360/ghost-empty` · `files-360/busy-stop` | Use readable muted ink (6.23 on the narrow dark field) as in BASE-15. Keep entered text stronger. |
| **P2 · WRITE-16**<br>C/quote-chip · QuoteReply / Composer | Reply text matches its placeholder at 15/24.375 vs the draft’s 15/20.625. Narrow leading is 24 vs 22. Both field groups show focus at once.<br>`split-1024/split-quote` · `files-360/quote-default` | Use draft ink and leading for replies; keep source text muted. Limit the outer focus selector to the main field and retain the reply marker. |
| **P2 · WRITE-17**<br>C/bookmark-list · BookmarkList | The first jump loses top and left focus edges at the scroll origin. The next loses its left edge. Hover and hold match.<br>`extras/book-open` · `extras/book-next` | Inset focus like the visible 24px Remove control. Use BASE’s stationary press. Keep the two actions independent. |
| **P3 · WRITE-20**<br>C/composer-footer-bar · ComposerFooterBar | Guidance needs 392 in 272 and ends mid-instruction. Unlike adjacent triggers it has no full-value popup.<br>`menus-360/board` | Let the explanation wrap like the strip above. Use a 24px minimum rather than fixed height. Preserve the destination. |
| **P3 · WRITE-21**<br>C/model-effort-picker · ModelEffortBody | The checked 372×32 row reads “default default”. The checkout picker separates its current marker.<br>`extras/providers-on` | Separate model ID and status visually or qualify the colliding marker. Preserve checked vs default. |
| **P3 · WRITE-22**<br>C/model-effort-picker · ModelEffortPicker | At 720×340 only, a 419px popup puts reasoning at y347. Checkout fits at 329 and the native minimum works.<br>`short-720/short-model` · `edge-440/min-model` | Reserve the controls before capping the list to available height. Allow whole-popup scroll as a last resort. |

### WRITE results

| Original IDs | Observed result |
|---|---|
| WRITE-01, ACCESS-01 | At 440×480 the request gets 163px instead of 5px. The sixth set of decisions is reachable. [INT-04](#transcript-markdown-and-fields) restored the last line above the request. [Wrapped decisions](#window-search-and-composer) fit above Show all in the split. |
| WRITE-02 | Long tool names and warnings wrap. Hide approval stays inside the 314px card. |
| WRITE-03 | The strip returns to zero instead of snapping to 533. Focus reveals the whole 288px quote and Remove. |
| WRITE-04 | Four stashes take 106px instead of 206. With six requests and a draft, typing brings Send to y396–428 and the footer ends at y465. |
| WRITE-05 | The model ID fits 288px. Long notices wrap clear of their actions. |
| WRITE-06 | Both worktree actions stay 28px high. Dismiss ends at x326 instead of x380. |
| WRITE-10, BASE-18 | Attach clears both draft lines and the footer at 360. [Folder and Checkout](#search-and-composer-hints) open on the first click. The [outside-content hint](#window-search-and-composer) fits beside the draft. |
| WRITE-12 | The stash hint puts instructions below the preview and fits x5–325 in light mode. |
| WRITE-13 | File and skill names wrap in 302px. Tab inserts the full value. |
| WRITE-14 | Five lines and the Tab hint fit in 134px. Longer suggestions stop at a whole line. |
| WRITE-15 | Busy hints match placeholder ink at about 6.2:1 on the sampled dark field. |
| WRITE-16 | Reply and draft match at 15/20.625 or 16/22. Escape restores draft focus. |
| WRITE-17 | Jump has an inset edge. Remove stays separate. Keyboard navigation reached bookmark 16. |
| WRITE-20 | Board task instructions fit two lines in 38px. The ordinary footer stays 24px high. |
| WRITE-21 | The check follows the chosen model. The default badge stays put. |
| WRITE-22 | At 720×340 results scroll in 135px above reasoning and Reset. End and wraparound work in both pickers. |

[Back to index](#index-and-ownership)

## READ

**Conversation, Markdown and media · 26 assigned.** 144 app and 110 story captures. Tested the 363.5px inner chat at 1024, wide and narrow turns, Find, traces, references, selection, queue, headings, tables, nested links, video captions, audio, gallery, annotations and Mermaid. Wide code scrolled locally with title and Copy intact. Mermaid zoom, checkpoint, Undo and end arrows worked. Intercepted link calls and supplied image bytes isolate gestures; no live fetch, upload, shell Run or video decoding claim.

**Verify here; fix elsewhere:** [BASE](#base): READ-08 → BASE-05, READ-17 → BASE-11, READ-24 → BASE-20, READ-28 → BASE-12, READ-30 → BASE-03.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · READ-01**<br>Conversation · ConvHead, ContextUsage / C/steps-capsule | Bookmarks and Steps leave a zero-width title. The jump at x130 overlaps Steps at x110–204. Quota needs 394 in 346; even wide can leave 22px for the title.<br>`app-360-bookmark` · `app-360-quota` · `headers-1024` | Like FILES-01 and the composer footer, adapt to the pane. Reserve current title, jump and warning. Condense Steps, disclose ancestors and move optional usage into its card. |
| **P1 · READ-02**<br>Conversation · FindBar | At 360, the no-match count pushes the bar to x−64 and the query to −39. The split loses its start too. At 440 it fits. The bar covers 10px of the first message.<br>`find-no-360` · `app-1024-find-none` | Bound both edges, shrink the 220px field before the three 24px actions and reserve the count. Keep the current match clear of the bar. |
| **P1 · READ-03**<br>Conversation · OwnerTurn, SentReferenceChip | The first two references start at x−410 and −149. Focus cannot recover them: the 290px row reports no overflow vs 504px scroll width for files.<br>`app-360-references` · `app-360-refs-tab` | End-align only when everything fits. Start overflow at the reachable edge as in files and reveal focus. Preserve attachment order. |
| **P1 · READ-04**<br>Conversation · ApprovalCard, Child, Work, Call, CompactionRow | Explanations take 261 and 317px, leaving approval titles 15 and 0. Subtask name gets 7 beside 220px of stats. At 360 all three titles vanish.<br>`app-1024-trace` · `pending-360` | Prioritize decision, tool and subject. Stack long details beneath the title. Keep short durations inline and Review independent. ACCESS-12 covers questions. |
| **P1 · READ-05**<br>markdown · Details | Details without a summary renders a 290×2 border with no trigger or body.<br>`no-summary-360` · `details-style-360` | Like native details, provide an accessible fallback trigger or show the body. Preserve authored open state and user toggles when a summary exists, including during streaming. |
| **P1 · READ-06**<br>markdown · Link, Summary, Remote, Player | Intercepted clicks show a link also toggles its summary, and Load picture also requests the parent link. Enlarge ends up inside a link.<br>`summary-link-360` · `link-image-360` | Render independent sibling targets like an ordinary link and visible address. Each gesture performs one action. Preserve sanitization, explicit loading, routing and menus. |
| **P1 · READ-07**<br>C/image-lightbox · LightboxDialog | Right on Red advances 2/4→3/4. Filmstrip focus stays on 1 while 4 becomes selected. Space on Zoom leaves 100% vs Enter’s 150%.<br>`color-right-720` · `filmstrip-right-720` · `zoom-space-360` | Give focused controls their normal Space and arrow/Home/End behavior before gallery shortcuts. Keep thumbnail focus with selection and hold-to-pan on the image. |
| **P2 · READ-09**<br>C/image-lightbox · footer | Attach ends at x357 beyond the dialog at 352, or 367 on a broken slide. The visible annotation palette already wraps.<br>`broken-360` · `annotated-360` | Wrap by actual available space in Pan too. Keep Attach usable for other marked slides and Copy disabled on the broken slide. |
| **P2 · READ-10**<br>Conversation · FindBar | Focus leaves the group edge unchanged. At zero matches Tab still reaches Earlier and both directions do nothing.<br>`find-no-360` · `find-next-360` | Remove local focus suppression; use BASE-10. Disable unavailable directions like gallery endpoints. Keep Close and Escape. |
| **P2 · READ-11**<br>Conversation · OwnerTurn / C/quote-chip | A 243px quote reaches x349 beyond the bubble at x325. The wide case keeps both edges.<br>`quoted-touch-360` · `quotes-1280` | Cap sent chips to the bubble interior as well as 288. Shorten the label, not the border. Include replied quotes. |
| **P2 · READ-12**<br>Conversation · ContextUsage | An emulated tap on the 78×24 trigger leaves hover but no card after 820ms. Keyboard and mouse reveal the breakdown.<br>`usage-tap-360` · `usage-tab-360` | Support tap like Steps. Keep dismissal, focus and lazy quota lookup. |
| **P2 · READ-13**<br>C/steps-capsule / Conversation · Steps | After 14 completed steps the current one starts at y452 below y425. Its title needs 563 in 298. The wide card shows the whole task.<br>`many-pinned-360` · `app-360-steps-pinned` | Reveal current once on open and wrap expanded text. Retain the compact capsule and subsequent manual scroll. |
| **P2 · READ-14**<br>Conversation · Call, Thought, Work | The failed 210×20 disclosure looks identical on hover and hold. Only release changes the chevron.<br>`error-hover-360` · `error-pressed-360` | Use stationary press with failure ink and existing focus. Give the 20px line at least a 24px target without overlap. |
| **P2 · READ-15**<br>Conversation · ApprovalCard, Child, Steps / C/steps-capsule | Trace ink at 70% measures 3.93/2.88:1. Pending steps at 60% reach 3.25/2.42; even current inherits the dimming.<br>`app-360-trace` · `app-360-steps-pinned` | Match full muted labels at 6.62/5.25. Distinguish progress by weight and icons, not reduced text opacity. BASE covers shared roles. |
| **P2 · READ-16**<br>C/chat-scroll · ChatScrollButton / C/printed, Conversation.ThoughtText | In scrolled output the jump at x188–212 hides digits. Floating Copy also covers the first line of the 234px block.<br>`app-360-trace-copy-focus` · `thinking-focus-360` · `app-360-trace-scroll` | Move the nested jump into a clear gutter or fade area. BASE-07 alone handles Copy. Keep scroll position, wrapping and follow behavior. |
| **P2 · READ-18**<br>C/markdown-block · MarkdownBlock | Two Tabs scroll a collapsed 384px preview from 0 to 854 of 1238. Show more still says collapsed.<br>`app-360-preview-focus` · `expanded-end-360` | Expand when focus enters clipped content or keep hidden actions out of tab order. Match the expanded label to the visible state and reset scroll on collapse. |
| **P2 · READ-19**<br>markdown · Summary | “Read” stacks one letter per line. The trigger grows to 113.5px vs 40.38 plain. Wide reads normally.<br>`details-style-360` · `details-style-1280` | Use one flexible inline text wrapper beside the chevron. Keep independent actions separate per READ-06. |
| **P2 · READ-20**<br>markdown · AnswerTable, AnswerCell, Link | A destination is 43×254 even in an already scrolling table. One row grows to 337. Wide uses two lines.<br>`app-360-code` · `app-1280-code` | Give link/code cells a modest minimum reading width. Wrap prose and keep horizontal scrolling inside the table. Preserve the address. |
| **P2 · READ-21**<br>markdown · Link, HighlightedCode, MEDIA / C/sound, lib/code-theme.ts | Comments measure 2.42:1 dark vs 4.55 light. Actual destinations, names and times reach 3.73 dark.<br>`media-error-360` · `live-shell-360` | Use readable semantic ink like ordinary muted labels. Keep links and syntax distinct. Coordinate theme roles with BASE; do not brighten disabled controls. |
| **P2 · READ-22**<br>Conversation · rowContent / markdown · Player | A video fits 290px but its caption needs 662 and runs past the gutter. The adjacent still caption fits.<br>`app-360-captions` | Match Picture’s bounded caption and offer the full name or wrap it. Verify Player separately; the measured failure was in the transcript. |
| **P2 · READ-23**<br>markdown · Remote | A 290×24 retry button shows a URL prefix instead of the failure reason. Even 712px clips it; only title has all the text.<br>`media-error-360` · `media-error-1280` | Give the reason a wrapping line like the broken-image description. Keep URL, explicit retry and disabled loading state. |
| **P2 · READ-25**<br>Conversation · CopyMessageButton, AnswerActions | A 53×28 Copy hint covers a word; Quote covers the last link.<br>`picture-three-360` · `quote-focus-360` | Apply WRITE-10’s outward placement to answers using the source bounds, not just the trigger. Keep keyboard hints and touch suppression. |
| **P2 · WRITE-19** (owner: READ)<br>Conversation · WelcomeCard / C/agent-facts | A long model pushes both ends of the centered facts rows offscreen. The footer contains it in 218px.<br>`@write/menus-360/draft-long` | Bound the welcome column and wrapping row before shortening badge values. Check long agent and group names. No footer patch needed. |
| **P3 · READ-26**<br>markdown · HEADING | H4 and H5 share size 15/24.375, weight 600, ink and 24px top margin. H6 changes ink only.<br>`app-360-headings` | Restore a visible step like H2/H3 by weight or ink. Keep the reading floor in previews too. |
| **P3 · READ-27**<br>Conversation · ApprovalCard, TranscriptRow | A hidden choice leaves a zero-height item and a 48px gap instead of 24 in the transcript fixture.<br>`open-pick-360` | Skip the empty wrapper like absorbed replies. Preserve checkpoint and settled trace. This doesn’t imply a missing dock. |
| **P3 · READ-29**<br>C/sound · SoundLine | In a 288px player time grows from 30 to 72px while bars hold 119. Only one letter of the name remains.<br>`crop-audio-360` · `crop-audio-1280` | Reserve time and let the decorative bars yield as in the no-bars variant. Keep the name recognizable. |

### READ results

| Original IDs | Observed result |
|---|---|
| READ-01 | The title gets 100px at 360 and 117px in the split. The path menu keeps the ancestors. |
| READ-02 | Find has its own 32px row. The field starts at x48 instead of −39. |
| READ-03 | The first sent chip starts at x35 instead of −410. Shift+Tab returns to zero. |
| READ-04 | Both decision labels get 266px instead of zero. The subject wraps with the decision. |
| READ-05 | Space opens the fallback Details button. A reader’s choice survives streaming. |
| READ-06 | A summary link requests one address without folding. Load, Retry and Enlarge don’t open the enclosing link. |
| READ-07 | Arrow keys move between tools and swatches. Space and Enter on Zoom reach 150% and 200%. |
| READ-09 | Attach wraps below the tools. A broken slide disables Copy but keeps drawings on other slides available. |
| READ-10 | Focus marks Find. With no hits, Tab skips both directions and reaches Close. |
| READ-11 | Sent quotes end at x312 inside the bubble at x325. |
| READ-12 | Hover, focus and tap open usage. Escape and a second tap dismiss it. |
| READ-13 | Step 15 opens at y264 instead of y452. Home and End still scroll away. |
| READ-14 | The disclosure grew from 20 to 24px. Hover and press differ without losing the error color. |
| READ-15 | Trace notes and pending steps use full muted ink. |
| READ-16 | Jump starts where output ends at x284. It resumes following new lines. |
| READ-18 | Focusing a clipped link expands the preview. Show less restores the 384px cap. |
| READ-19 | Formatted summaries keep emphasis and links inline instead of stacking letters. |
| READ-20 | The address gets 159px instead of 43. Row height fell from 337 to 157px. |
| READ-21 | Comments, destinations, captions and times use muted ink. Comments stay italic. |
| READ-22 | The long caption wraps in 290px. Local WebM playback kept that width. |
| READ-23 | The full error sits below Retry. The button disables while loading. |
| READ-25 | Quote opens below the answer at y660, clear of the last link. |
| WRITE-19 | The long agent name fits a 242px trigger. Escape returns focus from the picker. |
| READ-26 | H4 and H5 keep 15px reading type at weights 600 and 500. H6 uses muted ink. |
| READ-27 | Omitting the hidden prompt cuts the gap from 48 to 24px and keeps the checkpoint. |
| READ-29 | Waveform bars shrink first. The 288px player keeps the name recognizable and the full time visible. |

[Back to index](#index-and-ownership)

## PREFS

**Settings and Trash · 20 assigned.** 205 story and 50 app captures. General, search and outline, models, providers, coding agents, decision models, all five agent tabs, tools, web, skills, extensions, events, safety, limits, storage, cleanup, Trash, Environments and access. Update actions wrapped correctly. App captures supplied the New agent and model dialogs missing from isolated hosts. Read-only conclusions use the locked fixture, not earlier incomplete session data. Missing story keys aren’t evidence of a permanent loader.

**Verify here; fix elsewhere:** [ACCESS](#access): PREFS-01 → ACCESS-02 · [BASE](#base): PREFS-08 → BASE-04, PREFS-12 → BASE-10, PREFS-24 → WORK-27.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · PREFS-02**<br>settings-parts · Section / TrashSection / Settings · SkillList, Sources | Delete all starts at x330 beyond x327. A long root path pushes both actions out of view even at 1280. New skill and New source run beyond their cards.<br>`detail/trash` · `names/root` · `agent/skills` | As on the wider capabilities page, protect the action group. Wrap paths in a shrinkable heading and move actions below at an 8px gap. Keep card clipping. |
| **P1 · PREFS-03**<br>Settings · SettingsItem, MachineList, AcpProgramRow / App.Gate<br>Also: SHELL-16 (P1) | At 360 the machine row needs 623 in 326. Forget starts at x578. Gate has 438px of actions in 298. ACP Remove loses letters.<br>`host/confirm` · `models/acp` · `@shell/gate-web` | The fingerprint already wraps. Let ItemActions wrap below with an 8px gap and full-width cap. Preserve every recovery action in Gate and Settings. SHELL-17 handles repetition. |
| **P1 · PREFS-04**<br>Settings · ProviderRow, Sources, SearchKeyRow, McpList | Ordinary OpenRouter text is 10×919. Reports reaches 10×1364, a source failure 10×1469. Some labels wrap one character at a time.<br>`models/providers` · `tools/events` · `agent/sources` | As in expanded models, give text a useful basis and stack multi-action groups before words collapse. Keep a lone chevron inline. Button wrapping alone is insufficient. |
| **P1 · PREFS-05**<br>Settings · NewDecision, InstallExtensionDialog | At 360 the address form starts at −67; focused Cancel is at y799. Install starts at 787. Wheel input changes neither. At 440×480 Add starts at 588.<br>`bounds/tab` · `bounds/short` · `forms/review-end` | Use a bounded frame with a scrollable middle like RouteForm and NewAgent. Preserve warnings in reading order and keyboard reach after expansion. |
| **P1 · PREFS-06**<br>Settings · SkillDialog, ExtensionDialog, ThingDialog | Even with a 65vh scrolling body, two dialogs reach 549px in 480. Titles start at −18; Cancel or Remove at 467. Route fits at y12–469.<br>`forms/skill` · `forms/extension` · `forms/route` | Apply the outer budget from PREFS-05. Shrink the middle after counting header and 105/145px stacked footer. Keep editing and the final action reachable. |
| **P1 · PREFS-07**<br>Settings · AgentPage, SavedPermissionsSection | A folder needs 944 in 119, crossing the read-only badge and removal button. A 737px permission target pushes Delete to x333 vs x955.<br>`detail/folders-small` · `detail/permissions-wide` | Wrap the full path within its column. Preserve badge and strikeout and keep the same removal column and rule order for long and short values. |
| **P1 · PREFS-09**<br>Settings · SharedInstructions / AgentFiles.UnsavedBar<br>Also: FILES-04 (P1) | At the end of both scroll areas, line 33 occupies y584–605 under Save at y594. At 1024 the bar overlaps the editor by 15px.<br>`@files/360-light/prefs-shared-bottom` · `detail/shared-three` · `@files/1024-dark/prefs-shared-end` | Match the per-agent page. Reserve the 16px sticky offset plus a visible gap in the column. Let the bar grow in flow. Don’t pad all CodeMirror documents. |
| **P2 · PREFS-10**<br>Settings · SignIn | At 360, Done takes 281px and the next instruction starts at x321 in a scroller ending at 344.<br>`models/login-done` | Stack the hint when needed as in the update row. Wrap automatic-choice model IDs too. |
| **P2 · PREFS-11**<br>settings-parts · PageTabs / Settings · Models, AgentPage | Settings triggers are 22px tall vs 25 for file tabs. After narrowing 1280→360, selected Cleanup starts at x435 outside x33–327. Only 19 of 127px of Decision models show even on focus.<br>`navcheck/cleanup-narrow` · `navcheck/narrow-focused` · `navigation/tabs-next` | Keep bottom clearance outside the trigger. Follow SHELL-02 in this strip, keeping arrow focus distinct from activation. FILES-08 covers inner file tabs. |
| **P2 · PREFS-13**<br>Settings · Models, Choose, AgentPage / settings-parts · Wrapped | A fixture ID needs 792 in a 262 or 672px field. Even the open 350px picker cuts it off under the check.<br>`names/model-small` · `names/model-list` | Let full IDs wrap inside the menu like the ordinary slash-separated peer. Reserve checks. Keep the closed trigger bounded and the full name recoverable. |
| **P2 · PREFS-14**<br>Settings · AgentPage cleanup / AgentFiles.UnsavedBar | Entering −5 disables Save without a field error. The summary gets 64×77, the sticky bar covers the label, and switching tabs hides the cause.<br>`detail/invalid` · `app/light-invalid-away` | Use the existing validation with a FieldError per input. Give the summary its own line and a route back to the first error clear of the bar. |
| **P2 · PREFS-15**<br>TrashSection · preview split | A read-only trail uses 224 in 135 even at 1280. At 640 the 252px preview needs 269 before the path. Reveal ends at x591 past x574.<br>`locked/wide` · `locked/split` | Stack based on available preview space, not Settings width. Use FILES-01’s shared trail and wrapping action row in stacked and single-file views too. |
| **P2 · PREFS-16**<br>lists · rowClass / CodePanel, HomeFiles<br>Also: FILES-11 (P2) | Selected and hovered files both sample #242733 dark and #f7f7f7 light. Real multiple selection looks the same.<br>`compare-tree` · `@files/1024-dark/hover-other` | Give selected/open rows a persistent cue apart from hover and the existing 1px keyboard line. Cover aria-selected and empty data-selected. Keep 24px rows, Git marks and cut opacity. |
| **P3 · PREFS-17**<br>Settings · navigation groups | Folding the current child leaves its parent marked current but transparent like General. The 12% highlight vanishes.<br>`navigation/models` · `navigation/collapsed` | Highlight only the visible current child or, when collapsed, its parent. Keep search dimming. |
| **P3 · PREFS-18**<br>Settings · right outline | A 187px nested item extends beyond x1263. Focusing it shifts the entire outline, including heading, 13px left.<br>`compare-outline` | Fit the nested list and button before truncating the label. Keep the heading still and the vertical jump intact, as for shorter entries. |
| **P3 · PREFS-19**<br>Settings · Found / settings-parts · Page | 75 unbroken characters need 771 in 294 and expand a 326px page to 787. The empty message fits.<br>`navigation/long-search` | Wrap the displayed heading like an empty-state query. Only the input should pan; keep the original value. |
| **P3 · PREFS-20**<br>Settings · SettingsSearch | Chromium offers a native × near x206 and a 24px custom Clear at x220. Both work; the first vanishes on blur.<br>`navcheck/two` · `navcheck/native` · `navcheck/custom` | Keep one labeled Clear and Escape. Suppress only duplicate native decoration. WORK checks the same Manual composition. |
| **P3 · PREFS-21**<br>Settings · AgentPageSkeleton | Overview loads a 328px editor placeholder then removes it. At 360 the first group moves from y282 to 363.<br>`loading/agents-held` · `loading/agents-reply` | Reserve the correct heading, tabs and selected body. Use FILES-23’s editor geometry only for Instructions. |
| **P3 · PREFS-22**<br>TrashSection · failure / Settings · Failed, Listed | The same simulated 503 gets a bare red line in Trash vs a 672×40 alert with icon in Events and Skills.<br>`loading/storage-reply` · `loading/events-reply` | Share the Settings failure alert through settings-parts. Keep held and empty states distinct. |
| **P3 · PREFS-23**<br>C/subscription-pill · SubscriptionPill | Hit testing finds an 18px-high target in both states. Both taps work. Width grows from 36 to 69.23px.<br>`tap/active` · `tap/paused` | Keep the compact badge inside a separate target at least 24px high where space permits. Don’t intrude into NAV-01’s picker. |

### PREFS results

| Original IDs | Observed result |
|---|---|
| PREFS-02 | Long root paths wrap. Both header actions remain available. |
| PREFS-03, SHELL-16 | Machine actions fit the 298px card in two lines with 8px gaps. |
| PREFS-04 | Provider and source rows give text room before stacking controls. |
| PREFS-05 | The decision form spans y16–464 at 440×480. Fields scroll above Cancel and the review actions. |
| PREFS-06 | The skill editor shrinks before the footer. The final route and schedule fields remain reachable. |
| PREFS-07 | Paths wrap clear of badges. Saved rules keep a common removal column. The [two entry fields](#transcript-markdown-and-fields) now match other editable text below 768. |
| PREFS-09, FILES-04 | A 24px gap leaves line 33 clear of Save by 13px at 360 and 11px at 1024. |
| PREFS-10 | The sign-in hint sits below its choice. Automatic selection shows the full model ID. |
| PREFS-11 | The 32px list now holds 25px triggers instead of 22px. Pointer down and up both hit Decisions at scroll offset 88. |
| PREFS-13 | Long options wrap clear of the check. Static IDs fit too. |
| PREFS-14 | The validation summary returns to Cleanup and focuses the first invalid field above Save. |
| PREFS-15 | Trash stacks at 640 and splits at 1280. The read-only preview keeps its controls. |
| PREFS-16, FILES-11 | Selected and hovered rows use different fills in both trees. Rows stay 24px high. |
| PREFS-17 | Only the visible current entry is marked. Expanding restores the child highlight. |
| PREFS-18 | The nested outline button stays at x1089–1231 through a jump. |
| PREFS-19 | The 75-character heading wraps. Only the field scrolls sideways. |
| PREFS-20 | One Clear remains. Escape also clears the query. |
| PREFS-21 | Overview starts at y369 before and after loading. Only Instructions reserves an editor. |
| PREFS-22 | Failed Trash uses the same 672×40 alert as Sources. |
| PREFS-23 | The 18px pill has a 24px target. Two taps paused and resumed it. |

[Back to index](#index-and-ownership)

## ACCESS

**Setup, access and decisions · 18 assigned.** Four setup branches, recommendation, sign-in, provider and local discovery, installation terms, key fields, single and mixed requests, secrets, answered and custom questions, Publish, Share, nearby, relay, browser access, QR and one-time codes. Short labels, masking, missing-field validation, step navigation and Cancel focus held up. The 20 click-through frames used fixture responses; 120 integrated frames used injected state. No camera scan, live pairing, clipboard delivery, login or publication. Oversized device-name fixtures don’t define production limits.

**Verify here; fix elsewhere:** [WRITE](#write): ACCESS-01 → WRITE-01 · [BASE](#base): ACCESS-05 → BASE-07, ACCESS-20 → BASE-10, ACCESS-21 → BASE-25, ACCESS-22 → WORK-27.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · ACCESS-02**<br>C/confirm-dialog · ConfirmContent / PickDialog heading<br>Also: FILES-02 (P1), PREFS-01 (P1), TOOLS-05 (P1) | With an unbroken name, a 320px alert has 1004px-wide buttons. Trash shows two blank actions; Design puts Cancel beyond the 384px dialog. Delete, Leave and the static Rename heading fail too.<br>`states/360-fixture-confirm` · `@files/360-dark/delete-long` · `@prefs/storage/confirm` · `@tools/large/y08-modal-delete` · `@files/360-dark/rename-long` | Match the wrapping hyphenated Leave case. Shrink the grid and wrap full titles and descriptions, preserving suffixes, single-line editing, initial Cancel and protected dismissal. Check all callers. |
| **P1 · ACCESS-03**<br>PickDialog · removal options | A 308px row gives each action 173px and its first warning 83 of 552. Even at 1280 the warning gets only 246px. Conversation removal also hides consequences.<br>`more/440-remove` · `more/1280-remove` · `more/440-delete-chat` | Reserve ellipses for ordinary results. Put each complete consequence below its action and wrap the heading. Keep Cancel and keyboard selection. |
| **P1 · ACCESS-04**<br>ApprovalDialog · Why, ApprovalSections, ApprovalInlineContent | A reason needs 952 in 408; a 713px field name displaces its count in 290. The command wraps correctly.<br>`more/440-why` · `live/360-secret` | Match structured facts: wrap reasons, scope, names and help; move the whole count below as needed. Keep fields full width. |
| **P1 · ACCESS-06**<br>setup/engine · SetupCard | Choose subscription then Send: the next screen starts 299px down in a 138px viewport. Providers starts 416 down; the key label vanishes. Even wide can miss a heading.<br>`flow/440-subscription` · `flow/440-providers` · `flow/440-key` | Like the first step, start each new step and Back at the heading. Reveal focused fields with labels. Don’t reset during typing or progress. |
| **P1 · ACCESS-07**<br>C/question-card · QuestionCard, AskedInFull, AnsweredChoiceList | The message wraps a model ID, but its option needs 846 in 320. Asked history reaches 897; a selected chip takes 797. Typed answers clip too.<br>`live/360-default` · `states/360-fixture-asked` · `states/360-fixture-answered` | Bound fieldsets, rows and chips, wrapping their inner text. Keep numbers, indicators, recommendations, progress and fold actions. Check dock and transcript. |
| **P1 · ACCESS-08**<br>Pairing · NearbyComputers / Settings.PairNearby | A long host leaves only 42 of 126px of explanatory text visible before a direct choice. The two-line clamp drops the service warning.<br>`states/360-fixture-nearby` | Show the full host and warning as PairConfirm does. Keep the short ID and existing pairing flow. |
| **P1 · ACCESS-09**<br>PublishDialog / DevicePairing.AddDeviceDialog / Pairing.PairConfirm | At 440×480 Publish starts at y469 and Cancel at 509. A test-service QR dialog starts at −36.5 vs +21.5 normally. Link pairing clips Cancel at 360×410.<br>`live/440-publish-tall` · `short/devicepairing--add-a-device-test-service` · `states/360-fixture-paired` | Match height-bounded settings dialogs. Scroll the middle or the entire frame if needed. Retain attribution, validation, warnings, QR quiet zone, expiry and shortcuts. |
| **P1 · ACCESS-10**<br>ShareDialog · previewMeta and destinations | A 328px popup takes 949px of content and loses the check. A caption used as title makes the frame 1182 high, Close at −193.<br>`more/360-touch-long` · `more/360-touch-tall` | Like the four-file preview, bound the preview separately. Wrap the filename, preserve extension and leave search and a scrolling list reachable. Keep busy lock and local thumbnails. |
| **P2 · ACCESS-11**<br>PickDialog · CommandList | Arrow Up highlights a row at y456–488 in 480. Its 284px list has no internal overflow to scroll.<br>`more/440-pick-end` | Apply the BASE-01 remaining-height rule to both ordinary and removal choices. Keep upper-third placement when it fits. |
| **P2 · ACCESS-12**<br>setup/local · AskCard / C/field-card, C/question-card.QuestionTrace | The address needs 1094px. A 990px answer wipes out the question; short device answers fit inline.<br>`live/360-local-context` · `live/360-local-ready` | Break long addresses in headings, labels and success rows. Stack the response beneath the question as in READ-04. |
| **P2 · ACCESS-13**<br>C/sign-in-card · SignInCard / setup/subscription | A failed sign-in sits between two Starting messages, one still pulsing.<br>`more/440-sign-failed` · `live/440-sign-error` | Distinguish failed, recoverable and pending states. End both progress messages on terminal failure. Keep the error and Cancel as on key failure. |
| **P2 · ACCESS-14**<br>C/sign-in-card / setup/subscription · Copy | Simulated clipboard rejection shows a success check alongside the failure toast.<br>`flow/1280-copy-denied` | Make the icon agree with the actual outcome. Await success; reset on failure or code change. Keep the code selectable. |
| **P2 · ACCESS-15**<br>BrowserAccess · BrowserAccessView | The password re-entry instruction ends mid-word in 296 and 322px fields. A refusal for the saved relay appears under a different draft.<br>`states/360-relay-moved` · `states/720-relay-moved` | Use a wrapping description like the service note. Identify which saved address failed. Keep the password empty. |
| **P2 · ACCESS-16**<br>C/question-card · AnsweredQuestions | The 272px story leaves Q2 just 78×77 beside Change. Four lines replace one and the summary loses the sender.<br>`more/360-touch-answers` · `more/720-answer-2` | Let the sender wrap. Give topic and Change their own row below the width they need. Keep Change visible on focus and touch. |
| **P2 · ACCESS-17**<br>C/question-card · AnsweredChoiceChip | Hover reveals a recommendation and explanation; Tab skips between Change actions. Touch has no equivalent.<br>`states/720-answer-hover` · `states/360-answers-touch` | Expose AskedInFull’s descriptions through one keyboard and touch disclosure per question, not a tab stop on every chip. |
| **P2 · ACCESS-18**<br>setup/engine · SetupScript, Typed | In the same 712px column Welcome uses 15/24.375, setup prose 14/20. A renamed message slot misses reading rules.<br>`live/1280-welcome` · `live/1280-model` | Keep the message role for setup prose including the no-model branch. Leave controls, questions and traces at stock sizes. |
| **P2 · ACCESS-19**<br>C/question-card · AnsweredChoiceList | After a typed reply, 70% muted alternatives measure 2.88:1 light and 3.85 dark.<br>`more/360-touch-answers` · `more/720-answer-2` | Use full muted ink as on ordinary alternatives (5.25/6.39). Keep the selected mark and custom-answer arrow. |
| **P3 · ACCESS-23**<br>ApprovalDialog · ApprovalInlineContent | Allow once drops beneath Deny at x28. In the narrow command case it ends 72px short of the card edge.<br>`more/440-critical` · `more/360-command` | Wrap the four actions deliberately with the primary action trailing, as in the wide row. Keep order, keycaps and 28px targets. |

### ACCESS results

| Original IDs | Observed result |
|---|---|
| ACCESS-02, FILES-02, PREFS-01, TOOLS-05 | Files, Trash, Board and Design show the full target and both choices. Cancel receives focus. Rename shows the complete name below the field. |
| ACCESS-03 | Each removal option shows what stays and what can’t be undone. |
| ACCESS-04 | Reason, scope and masked fields fit the 328px viewport. Both decisions fit on first open in the [720px single-field story](#window-search-and-composer). |
| ACCESS-06 | New steps start at zero. Typing and refresh preserve deliberate scrolling. |
| ACCESS-07 | Long choices fit 307px beside progress and recommendation cues. |
| ACCESS-08 | The full service name and warning appear before selecting a nearby computer. |
| ACCESS-09 | Publish and Add a device fit y16–464. Scrolling exposes the full 224px QR code and expiry. |
| ACCESS-10 | At 360 the caption gets 240px and destinations keep 288px. End reaches the last choice at 440. |
| ACCESS-11 | The last row ends at y454 instead of y488. Arrow navigation wraps. |
| ACCESS-12 | Long addresses, answers and setup confirmations wrap clear of actions. Short answers stay inline. |
| ACCESS-13 | Failed sign-in shows the error and Cancel without stale progress. |
| ACCESS-14 | Failed Copy leaves the icon and selectable code. A new code clears the success check. |
| ACCESS-15 | The password field has linked instructions. The last check identifies the saved relay. |
| ACCESS-16 | Question two gets 246px instead of 78. Topic and Change move below it. |
| ACCESS-17 | Enter or tap opens Details without changing answers. Space closes it. |
| ACCESS-18 | Setup and no-model replies match Welcome at 15/24.375. Traces stay 14/20. |
| ACCESS-19 | Alternatives after a typed reply use full muted ink, about 5.25:1 on white and 6.39:1 on the dark card. |
| ACCESS-23 | Deny stays separate. The 28px decisions retain order and shortcuts, with Allow once last. |

[Back to index](#index-and-ownership)

## TOOLS

**Design and Browser · 24 assigned.** 269 Design, 197 Browser, 116 edit/error, 45 edge and 18 inline/scroll captures. Spans 360×620 through 1980×1040, including 220/288px inspector widths, a 575px inner sheet and 901px dock. Real temporary HTML artboards, image references, selection, editing, inspector tabs, notes, preview and export progress. Undo/Redo and menu checks worked. Browser used supplied state, inspection replies and a local page bitmap. A saved pin reached the composer. No actual export, external site or native page-layer check.

**Verify here; fix elsewhere:** [ACCESS](#access): TOOLS-05 → ACCESS-02 · [BASE](#base): TOOLS-17 → BASE-05, TOOLS-18 → BASE-03.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · TOOLS-01**<br>Design · DesignPanel.fitAllFrames | A 380×466 board extends 28px past the wide canvas and 126 below the split. Manual Fit changes 95% to 82% there. A two-frame reference loses 258px.<br>`compare-canvas` · `split/x02-initial-full` · `split/x03-fit` · `wide/d02-full` | Use manual-fit geometry once the inspector and notice settle. Never override a saved camera or subsequent pan and zoom. |
| **P1 · TOOLS-02**<br>design/toolbar · DesignToolbar | Ten 32px rows make a 320px viewport in a 240px wrapper. Rows print over New design, Close and the artwork. Filtering clears the collision.<br>`wide/d03-picker` · `phone/d04-picker-focus` | As in the agent list, bound the actual viewport, here by 240 and the space below search and above the footer. Reveal checks and keyboard highlight. |
| **P1 · TOOLS-03**<br>design/pending-pin · PendingPinPopover / DesignPanel | A long note puts Close at y77 and the footer at y293 outside a y115–275 canvas. Even at 1640, a 1018px textarea displaces actions to y972 in 960.<br>`short/d29-long-note` · `wide/d29b-long-note` | Scroll just the bounded text like QuickNoteBar. Keep both exits visible. Use a roomier pane surface when necessary. Preserve Escape and send shortcut. |
| **P1 · TOOLS-04**<br>Design · paintPins, mode effect | Preview hides the selection but leaves a 22px pin over the text. Activating the underlying paragraph reopens Notes on touch and mouse.<br>`phone/d32-preview` · `touch/y06b-preview-center` | Treat pins like selection: exclude them from paint, hit testing and focus in Preview. Repaint on return to editing without losing notes. |
| **P1 · TOOLS-06**<br>Browser · BrowserView empty body | Ten visits need 639 in 440. A 420px wheel gesture leaves offset zero with only five links partly or fully visible. Design’s recent list scrolls.<br>`small/y01c-offers` · `small/y01d-wheel` | Scroll below the fixed address bar, including running programs. Center short states. Only visits were exercised. Preserve explicit link activation. |
| **P2 · TOOLS-07**<br>design-frame.ts · startInlineEdit, finishInlineEdit / Design.paintSelection | Escape without typing changes a supplied dotted 3px outline to none after a double blue edit outline. This is live frame state, not a disk observation.<br>`compare-inline` | Use one external edit cue like selection, or restore exact author declarations and priorities on every exit. Keep commit, cancel and frame isolation intact. |
| **P2 · TOOLS-08**<br>design/frame-header · FrameHeader | At 15%, 49px of usable header falls below the 56px action threshold. The menu returns at 25%. Workspace actions are not equivalent.<br>`short/d11-fit` · `small/y07-frame-menu` | Yield the label first. Keep a 24px trigger or offer the same menu in the Frame inspector. Preserve drag space and full name. |
| **P2 · TOOLS-09**<br>Design · placeScreenBox, paintSelection | A 562px label crosses the adjacent board. On a 7.5px selection, 8px handles begin at y296, 298 and 300. At 100% spacing is clear.<br>`wide/d21-long-label` · `phone/d21-long-label` | Clamp and flip the label, shortening selector before dimensions. Preserve the full selector in the inspector. Hide redundant colliding handles without changing geometry. |
| **P2 · TOOLS-10**<br>design/controls · LayerRows / design/inspector | A layer ID needs 609 in 288, losing L8. A filename takes 495 in 268 and a note 388 in 213. Hyphenated names wrap.<br>`wide/x14-layers` · `wide/x05-tokens` · `large/y06-notes` | Shrink IDs before tag and line number, cap depth as in FILES-12, and wrap prose, code and notes. Retain full values on focus and touch. |
| **P2 · TOOLS-11**<br>design/inspector · DesignInspector tabs | After one pin, Style and Notes clip 7.6px per side at 220 and 3.6 at 288. Without the count they fit.<br>`wide/d37-min` · `wide/d30-pinned` | Budget count before optional icons. Remove redundant count gaps. Use the Code tab scroller if necessary, preserving underline and focus. Keep the inspector minimum. |
| **P2 · TOOLS-12**<br>design/inspector · tab bodies | Scrolling Style to 801 reopens Layers at 65 instead of zero. Even new Tokens opens 74 down without the first color labels.<br>`phone/i07-layers-return` · `phone/i08-tokens` | Give tabs separate positions or start at the top on tab change, as on first Layers open. Don’t reset during field edits. |
| **P2 · TOOLS-13**<br>design/controls · SizeBlock, ColorInput, FourSideInput / FrameHeader | Min/Max and 4 sides are 10px high, swatches 16 square, sections and frame actions 20 vs Move, Duplicate and Delete at 24.<br>`wide/x04-selected` · `phone/x15-sizes` | Keep compact glyphs inside separate 24px or larger targets. Use full section rows and legible labels. Exclude canvas handles. |
| **P2 · TOOLS-14**<br>design/controls · LiveTextInput, SelectField, FourSideInput / Browser and Design notes | The accessible tree lacks a Text name and seven select labels. Three different controls say only “4 sides”. Pin editors rely on placeholders.<br>`wide/x04-selected` · `touch/y10-select-menu` | Associate visible labels like ID and Classes. Name expansions by property and expose expanded state. Give notes persistent names like Address. |
| **P2 · TOOLS-15**<br>design/controls, toolbar, pending-pin / Browser · note | Narrow Address is 16px; workspace search 14, notes and text fields 12, custom CSS 11. Wide Text is 14.<br>`phone/b21-note` · `phone/d19-custom` · `phone/d16-first-field` | Match Address’s 16px narrow editing size. Keep desktop prose at 14 and compact numeric/code styles on desktop. Stack before squeezing fields. |
| **P2 · TOOLS-16**<br>design/controls · QuickNoteBar | Disabled Pin and Send dim the enabled editor and focus to 50%. Typing restores opacity and shrinks height from 50 to 34.<br>`compare-controls` · `phone/d27-pending` | Like pending-pin, keep the editor full strength with stable initial height. Dim actions individually and retain the long-note cap. |
| **P2 · TOOLS-19**<br>Browser · tab strip | The sixth tab starts at x708 beyond x326. New opens at x810 while Address correctly takes focus. The desktop split also loses the active tab.<br>`phone/b07-many-full` · `phone/b13-newtab` | Use SHELL-02’s local reveal rule for tab and Close on mount, change and resize. Keep Address focus and manual scrolling. |
| **P2 · TOOLS-20**<br>Browser · tab Close | Hover reveals inactive Close. Keyboard and touch do not. Unlike SHELL-03 this hidden button is not clickable.<br>`large/y01a-hover` · `large/y01b-focus` · `touch/y01-tabs` | Match the dock’s focus and no-hover reveal behavior. Keep separate 24px actions and allow the strip to scroll. |
| **P2 · TOOLS-21**<br>design/toolbar · Export menu | The 514px heading drives Export from x5 to 531 in a 360px view. Its actions fit.<br>`phone/d09-menu-export` · `phone/d06-menu-add` | Match Add’s 320px cap within available width. Wrap the heading or shorten it with access to the full name. Retain standard rows and collision handling. |
| **P2 · TOOLS-22**<br>Design · script notice / Browser · inspector footer | The script warning needs 458 in 281 and loses the offline remedy. Browser explains what is visible in 553px but has 380 or 321; dark contrast is 3.73:1.<br>`phone/d02-full` · `split/b21-note` | Wrap the full text as in wide Design. Separate shield and dismissal. Use muted explanation and semantic warning colors. Preserve all restrictions. |
| **P2 · TOOLS-23**<br>design/toolbar · DesignToolbar | One pin grows the toolbar from 79 to 109. Export and Inspector jump to a third row. A separator is stranded or vertically off-center.<br>`phone/d26-mode` · `phone/d30-pinned` | Group actions like Browser navigation. Let the picker yield before trailing controls. Budget for status and count. Center the separator or hide it on wrap. |
| **P3 · TOOLS-24**<br>Browser · inspection note | At 418 the note gets 164 and Pin wraps away. At 359 the field gets 229 and both actions fit.<br>`split/b21-note` · `phone/b21-note` | Wrap selector metadata first. Keep note with Pin and Done, prefer a 28–32px field and retain 24px actions. |
| **P3 · TOOLS-25**<br>design/toolbar · Inspector and Fit | A right-panel icon persists when stacked below. The control changes fill but exposes no state. Fit is named only “100%”.<br>`wide/d36-toggle-on` · `phone/d36-toggle-on` | Match icon to placement and expose expansion like Browser’s explicit Inspect state. Include Fit and current percentage in its name. |
| **P3 · TOOLS-26**<br>design/inspector / design/controls · SizeBlock, FourSideInput | 6px and 8px gaps shift adjacent second columns from x1492 to 1493 within the same 268px grid.<br>`wide/x04-selected` | Use the Display/Overflow 8px gap for paired fields. Keep 6 inside compound controls, 28px height and radius 8. |
| **P3 · TOOLS-27**<br>Design · DesignPanel empty state | Both creation buttons start at y276.5 below the canvas edge at 275. The unused inspector takes half the space. Scrolling works.<br>`small/y02b-empty` · `touch/y02b-empty` | Use the compact recent-workspace layout or defer the unused inspector until a frame exists. Preserve saved open state and size. |

### TOOLS results

| Original IDs | Observed result |
|---|---|
| TOOLS-01 | Initial zoom matches Fit: 82% instead of 95% in the split. Manual pan and zoom survive resizing. |
| TOOLS-02 | Search and both footer actions stay outside the 240px list. End and wraparound reach both ends. |
| TOOLS-03 | A 1,016px note scrolls within 160px. Actions end at y360 in the short window. |
| TOOLS-04 | In Preview the pin disappears. Tapping the paragraph leaves Style open. |
| TOOLS-06 | The address stays put while recent pages scroll 199px to the tenth visit. |
| TOOLS-07 | The author’s dotted outline survives editing, Escape and Preview. |
| TOOLS-08 | The 57px header keeps a 24px trigger at 15%. The inspector offers the same menu at 10%. |
| TOOLS-09 | The label shrank from 562 to 234px. Both handles remain on a 7.5px selection. |
| TOOLS-10 | Focused IDs and notes wrap. Filenames fit even in the 220px inspector. |
| TOOLS-11 | Style and Notes clear opposite edges by 3px at minimum width. |
| TOOLS-12 | Layers and Tokens start at zero even after scrolling Style to 899. |
| TOOLS-13 | Inspector actions and swatches have at least 24px targets. |
| TOOLS-14 | Fields and buttons have names. Left Arrow moved the named opacity thumb from 100% to 99%. |
| TOOLS-15 | Narrow searches, notes, Text and CSS use 16px at 360. |
| TOOLS-16 | Only unavailable buttons dim. Empty and filled notes match at 58px desktop and 66px narrow. |
| TOOLS-19 | New and selected tabs show Close. After a manual scroll, [tab two](#tabs-and-hints) gets the press and release without jumping back to North Quay. |
| TOOLS-20 | Keyboard and touch reveal Close on inactive tabs. End, Enter, Tab, Enter closed the last fixture tab. |
| TOOLS-21 | Export fits x5–325 instead of x5–531. Its heading wraps above four actions. |
| TOOLS-22 | Both notices show the full explanation. Footer contrast rose from 3.73 to 6.62:1. |
| TOOLS-23 | Pin count and export progress leave the toolbar at 75px narrow and 45px wide. |
| TOOLS-24 | The note grew from 164 to 288px. Saving added the composer chip. |
| TOOLS-25 | The icon follows inspector position. The button exposes expansion and Fit reports zoom. |
| TOOLS-26 | Paired fields have an 8px gap. Four value columns start at x1493. |
| TOOLS-27 | Both creation actions appear without scrolling. Adding a frame restores the inspector. |

[Back to index](#index-and-ownership)

## WORK

**Attention, boards, views, Events and Manual · 28 assigned.** Mixed and empty requests, bulk and individual choices, tokens, agent details, boards, jobs, tasks, feed, activity, filters, order menus, Events and both Manual rails. Checked loading, failure, pause, follow and query changes. The inspector resized 208→96, reset and saved 258 after drag. Normal answer fields and expanded permissions fit. Data included seeded iframe selections and held replies. The centered activity story’s overflow didn’t reproduce in the real title bar. An injected frame warning alone wasn’t counted.

**Verify here; fix elsewhere:** [BASE](#base): WORK-14 → BASE-05, WORK-20 → BASE-10, WORK-27, WORK-29 → BASE-21, WORK-30 → BASE-09.

| Impact, ID and location | Before · evidence | Peer and remedy |
|---|---|---|
| **P1 · WORK-01**<br>Events · Events filter | Typing agent/main/task letter by letter can replace Events with a maximum-update-depth error. At 1280 the field shows “a” while the tab holds “ag”. Pasting worked. The exact failure point varied.<br>`typing-360-typed` · `replay-letters` · `replay-paste` | Use one controlled value like Manual. Accept external updates without echoing every keystroke. Preserve focus and topic matching. |
| **P1 · WORK-02**<br>Events · payload / C/printed | Full width plus an 80px margin puts Copy at x402 in 360 and x1322 in 1280. The JSON detail peer fits.<br>`events-360-payload` · `edge-1280-copy` | Inset a shrinkable parent rather than offsetting a full-width block. Preserve local code scroll. This is separate from BASE-07’s text overlap. |
| **P1 · WORK-03**<br>Attention · DrawerRow, ProvenanceLine | Collapsed rows need 458 in 359. Deny starts at x354 and Allow at 410 while bulk approval remains visible. Even wide loses part of Allow.<br>`requests-360-permissions` · `requests-360-expanded` | Match expanded permissions. Shrink provenance and preview, prevent second-column wrapping and move the 24px action pair below the summary as needed. Preserve flags and scope. |
| **P1 · WORK-04**<br>Attention · ChoiceBody, QuestionTurnBody | A long trail pushes Continue and Send answer to x395 in 360. Selection pans 35px sideways and clips icons. Short trails fit.<br>`reply-360-arrow` · `reply-360-selected` | Constrain breadcrumbs and body, wrap labels and descriptions and let Back, No answer and Send wrap like the expanded permission footer. |
| **P1 · WORK-05**<br>Board · BoardTab / View · BoardDetail | A held switch to Map notes leaves Safety review task 91 and its menu live after 650ms. Clear opens an unnamed confirmation. After Cancel and release, task 92 replaces it. No removal was confirmed.<br>`stale-strip` · `stale-360-pending` | Check identity like Manual chapters. Show loading on switch, bind actions to matching data and identify the target. Retain same-board refresh. Inspect View’s similar source path separately. |
| **P1 · WORK-06**<br>Board · BoardTab | A 504px trigger puts Clear at x527–575 outside a 359px bar. A 144px option needs 472. Even a 418px split needs 574.<br>`board-360-picker` · `board-360-selected` | Bound the trigger like Manual chapters. Reserve Clear, move counts if necessary and wrap full scope in the popup beside the check. Include single-board labels. |
| **P1 · WORK-07**<br>Board · BoardList, Fields, Note | A 359px list expands to 934 before opening and 1101 after. A note takes 907 in 317. An attachment splits icon and menu onto different rows.<br>`board-strip` | Like EventRow’s field groups, constrain the content column and badges. Wrap task, result and note text between fixed icon and menu. Preserve collapse limit and selection. |
| **P1 · WORK-08**<br>View · JobDetail, BoardDetail | The top Answer fits at x280–341 but the job copy starts at x944. Content needs 1004 in 359 or 418. Task results need 849.<br>`inspect-strip` · `view-360-request` | Use shrinkable value tracks like EventRow. Wrap addresses and subjects; reserve or stack actions. Keep labels and the frame bridge intact. |
| **P1 · WORK-09**<br>View · BoardDetail | A 45px ID crosses a 32px column and 8px gap. A 350px holder status erases the title even on desktop. A detail heading loses its number.<br>`view-360-board` · `view-360-task` | Size IDs to content as in Board. Stack status below the title, protect task number before board name and keep Back and whole-board actions reachable. |
| **P1 · WORK-10**<br>C/view-menu · OrderedCheckItems | Dragging down 48px puts two 164×32 labels at the same position and restores the old order on release. Alt+Down and upward drag work.<br>`order-strip` · `menu-stack` | Resolve nearest slots symmetrically at halfway and move displaced rows. Keep the held surface opaque. Preserve cancellation, checks and keyboard movement. Sort shares Group’s source path. |
| **P2 · WORK-11**<br>Events · payload disclosure | Changing the filter opens event 52 at row zero without a click. Inserting a new first event transfers expansion too.<br>`switch-strip` · `events-360-long-topic` | Key by stable event identity like Board tasks. Close when the event leaves the list so hidden expansion cannot hold follow mode. |
| **P2 · WORK-12**<br>Events · paused log | Clear leaves “1 shown” and the payload until Follow, unlike immediately clearing a filter.<br>`switch-360-clear` · `switch-360-follow` | Clear both displayed snapshots or disable the action with a reason. Keep Follow independent. Don’t change stored events. |
| **P2 · WORK-13**<br>Events · topic row | The trigger needs 508 in 346. Even expanded text omits the complete topic.<br>`events-360-long-topic` | Like EventRow, yield the preview first and show the full topic in details. Preserve time and trust badge. |
| **P2 · WORK-15**<br>Attention · AttentionDrawer tabs | Right twice then Enter leaves Questions at x286–390 in 360. Count, focus and underline remain clipped.<br>`all-picked` | Like SHELL-02, reveal both focus and selection within the strip on navigation and resize. |
| **P2 · WORK-16**<br>Attention · bulk selection | The master stays empty at “1 of 1 selected” though it would deselect. Partial selection looks empty too. A 199px summary clips the exception in 143.<br>`edge-440-picked` · `all-partial` | Match the explicit footer count. Use mixed state, omit or correctly name a redundant guarded-only master and wrap the exception. Preserve eligibility, opt-in and delay. |
| **P2 · WORK-17**<br>Attention · ChoiceBody, QuestionTurnBody | Down does not change the radio; Tab enters its sibling. Report shows a check without checked/pressed state. Custom input has only a placeholder.<br>`reply-360-arrow` · `reply-360-selected` | Use native or Base groups with arrow navigation. Expose multiple-choice state and label the input like permission controls. Keep custom and multi-step answers. |
| **P2 · WORK-18**<br>Manual · chapter rail | A 255px rail holds 295. Focusing a long subchapter shifts origin from x282 to 249 and clips unrelated chapters.<br>`manual-nav` | Like the opposite outline, fit the indented button and shorten its inner label. Keep full text accessible and focus inside. |
| **P2 · WORK-19**<br>Manual · Found | An unbroken query needs 1027 in 298, widening results to 1051. It also exceeds the 688px desktop measure.<br>`manual-360-empty` | Wrap the echo like inline code or PREFS-19. Only the search input should scroll horizontally. |
| **P2 · WORK-21**<br>Manual · Found / hooks/use-manual-search.ts | After 710ms the new permissions query still offers branch matches. Rejection appears empty. Enter in the field already guards against stale results.<br>`slow-440-pending` · `slow-440-focus` · `slow-440-error` | Pair list and heading with the query. Use the pending skeleton, prevent stale activation and distinguish failure from no hits. Check Palette as another consumer. |
| **P2 · WORK-22**<br>View · ViewSelect, ViewFrame | A disabled reason needs 483 in 212. A forced failure needs 633 in 359 and starts its header at x−11.5.<br>`view-360-picker` · `view-360-error` | Keep the name first and wrap reasons like AgentSection. Cap the popup and use BASE-23 for the error header. A hover title alone cannot serve touch. |
| **P2 · WORK-23**<br>AgentView · AgentRow, AgentDetails | A skill needs 461 in 195–200 and ends mid-letter with no full-name hint. Scope and chevron fit.<br>`agent-pair` | Match the workspace path’s flexible inner text. Wrap or truncate with full name on focus and hover. |
| **P2 · WORK-24**<br>C/activity-row · ActivityRow | Two regional-planning agents show identical R avatars and “regional-pl…” in 74px vs 132 and 135 needed. Accessible names differ.<br>`window-440-grid` · `window-1280-grid` | Preserve a suffix or allow two lines. Show full IDs on hover and focus as on direct avatars. Check both sidebar and window hosts. |
| **P2 · WORK-25**<br>Board · BoardList | A blocked task remains a focusable 257×38.5 expanded trigger that cannot close. Real toggles lack disclosure marks.<br>`blocked-enter` · `tasks-360-expanded` | Make the always-open title static. Give genuine disclosures an open and hover cue like Attention. Keep answer and menu reachable. |
| **P2 · WORK-26**<br>View · Feed, Inspector | “Click anything” includes static rows that look enabled. Instructions measure 3.73:1 vs muted 6.62. Buttons are 16px high at 22px pitch.<br>`view-1024-focus` · `inspect-strip` | Distinguish available actions and use readable muted text. Match 24px Events rows with inset focus, taking space from the 6px gap. |
| **P3 · WORK-28**<br>Board · TaskIcon | The working dot moves task 20816 to x40 vs x48 on task 20815.<br>`board-360-normal` | Center the 8px dot in a 16px icon column as in AgentRow. |
| **P3 · WORK-31**<br>Attention · DrawerRow, TokenBody | Token cards leave 74–93px after the action vs 11 in question and permission cards. Reopening retains a 22px scroll range. Exact cause unconfirmed.<br>`slow-440-token` · `requests-360-invalid` | Size to current content including validation. Match peers’ 10px bottom padding plus border. Check column wrapping before changing layout. |
| **P3 · WORK-32**<br>Manual · plainLine, Found | The two-line excerpt prints emphasis delimiters and an escape before a command separator, unlike the rendered chapter.<br>`window-440-result-held` | Convert prose to plain text, preserving escaped command syntax. Keep two lines and do not render arbitrary HTML. |
| **P3 · WORK-33**<br>Events · toolbar | Pause sits at y99 with the count while Publish and Clear restart at y131. All three need about 192px and align at 1280.<br>`switch-360-first` | Keep the 24px actions together as in the wide row. Let the count wrap or yield before the field. |

### WORK results

| Original IDs | Observed result |
|---|---|
| WORK-01 | Typing `agent/main/task` one character at a time kept focus and the full query without a crash at 360 and 1280. |
| WORK-02 | At 360 Copy starts at x306 and stays 24px wide. Only the code scrolls sideways. |
| WORK-03 | Deny and Allow move below the preview. All three Allow buttons end at x335 in the sheet. |
| WORK-04 | The trail wraps. Choosing Report leaves horizontal scroll at zero. Back preserves the previous choice. |
| WORK-05 | Switching boards hides stale tasks and disables Clear until the matching reply arrives. The confirmation names board and scope. |
| WORK-06 | The picker wraps the full scope. Clear ends at x350 inside the 359px bar. |
| WORK-07 | The list stays 359px wide with long titles, attachments and notes. |
| WORK-08 | Job details wrap. Answer moved from x944 to x287–348. |
| WORK-09 | Five-digit IDs keep an 8px gap. Moving status below the title frees 282px. |
| WORK-10 | Dragging Folder down 48px now moves it below Time. Checks survive. Escape cancels. |
| WORK-11 | Expansion stays with the event on insert. Filtering it out leaves the next event closed. |
| WORK-12 | Clear immediately empties paused and live lists without changing stored events. |
| WORK-13 | Time and trust remain visible. Details show the full topic. |
| WORK-15 | Keyboard and resize reveal Questions. The filter stays put through release, and the Close hint clears it. See [INT-01 and INT-02](#tabs-and-hints). |
| WORK-16 | Partial selection exposes mixed state. A lone guarded request has no redundant master. |
| WORK-17 | Down selects West. Tab reaches Cancel. Choices expose state and the custom field has a label. |
| WORK-18 | The 255px chapter rail stays at x282 as focus moves. |
| WORK-19 | The query wraps at 298 and 688px without widening results. |
| WORK-21 | Manual hides stale matches. Palette distinguishes loading, failure and no hits. Both offer Try again, including [when Settings has matches](#window-search-and-composer). |
| WORK-22 | The disabled reason and load error wrap without hover. |
| WORK-23 | Full skill names wrap before the scope and chevron. |
| WORK-24 | East and west are distinguishable. Hover and focus show full IDs. The separate [sidebar hint](#sidebar-activity-and-storybook-widths) now clears the toolbar. |
| WORK-25 | Blocked titles are static. Only genuine disclosures show a chevron. |
| WORK-26 | Only selectable feed lines get buttons. The rows have 24px pitch and inset focus. |
| WORK-28 | All four task titles start at x48, including the one with an 8px working dot. |
| WORK-31 | The action ends 11px above the card edge with no spare scroll range on reopen. |
| WORK-32 | Manual strips emphasis from prose but preserves code. [Both searches](#search-and-composer-hints) show the literal bar and open the same highlighted row, even over an active Manual search. |
| WORK-33 | Pause, Publish and Clear stay together. The count moves above them at 360. |

[Back to index](#index-and-ownership)
