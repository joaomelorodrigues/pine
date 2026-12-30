# Developer docs

What only a contributor needs: how pine and its apps are built, packed, signed, tested and
released, and how parts work inside. The manual (`docs/SKILL.md` and `docs/references/`) is
what owners and agents read; the `manual` tool does not index this folder. The repository's
[AGENTS.md](../../AGENTS.md) has the concise commands, layout, invariants summary and routing
table.

| File | What it holds |
|---|---|
| [invariants.md](invariants.md) | All 18 security and safety invariants in full detail (the rules that keep pine safe) |
| [security.md](security.md) | Where security mechanisms live in code: gate order, action classes, levels/variants, sandbox, owner-behalf writes |
| [testing.md](testing.md) | Test harnesses, scripted mock server, subsystem stand-ins, and test-only environment flags (companion to [TESTS.md](../../TESTS.md)) |
| [releasing.md](releasing.md) | Releasing pine and its apps: versioning, branches, macOS/Linux/Windows/Android/Play/iOS/TestFlight, npm publishing |
| [overview.md](overview.md) | Inside the daemon: an event's fields, topics only a UI uses |
| [operations.md](operations.md) | Running pine from a checkout, `pine dev-model`, how a version reaches an owner |
| [stack.md](stack.md) | The libraries, how pi is embedded, what the baseline found, the request pi sends |
| [pi-behaviours.md](pi-behaviours.md) | pi SDK behaviours pine relies on and their mitigations (re-check on pi upgrades) |
| [acp.md](acp.md) | ACP programs as models: the provider, the bridge, lining up two loops, the stand-in |
| [agents.md](agents.md) | Tool families, a request that begins the same, llama.cpp slots |
| [boards.md](boards.md) | Where boards live in the code; the pool benchmark |
| [coding.md](coding.md) | Folders, worktrees, background commands and undo inside |
| [tui.md](tui.md) | The terminal UI's files, the `dev` provider, the voice helpers, its tests |
| [desktop.md](desktop.md) | The Pine app from a checkout, the page in a browser, packing and signing, updates, its layout, how the page is drawn |
| [mobile.md](mobile.md) | Building, testing and releasing the Android and iOS app |
| [web.md](web.md) | The web client's parts, deploying it, previews, working on it |
| [source-types.md](source-types.md) | Where a source type lives, what types share, the `system` helpers, Slack's SDK, mail's Microsoft sign-in |
| [chrome.md](chrome.md) | The owner's own browser: the extension, the host, their protocol, the id and key, trying and publishing it |
| [computer.md](computer.md) | App control's helpers on macOS, Windows and Linux |
