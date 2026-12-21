# Remote Render Node (`reel-render` Pine Peer)

Offload heavy Blender 5.2 Cycles renders (`1080p60`, 32 samples, 10-bit HEVC `crf 8`) to a faster paired Pine machine (such as an 80-core Mac Studio) over Pine-to-Pine `delegate`, while keeping the orchestrator as an automatic local fallback.

## Trust & Responsibility Boundary

| Role | Agent | Responsibilities | Long-lived secrets |
| --- | --- | --- | --- |
| **Orchestrator(s)** | `pine-social` (or any contributor machine) | UI capture, `build_scene.py`, `pack-render-bundle.mjs --stage-r2`, QA, R2/PR/Gist/social publishing, local fallback | GitHub, R2 S3 keys, X, LinkedIn, YouTube |
| **Render node** | `reel-render` | Download bundle, run `reel-render-shot` + `reel-assemble`, upload `output.mp4` via presigned PUT | **None** (short-lived presigned R2 URLs only) |

Because every job runs in an isolated `jobs/<jobId>/` directory and Pine's task queue serializes incoming delegations, **multiple orchestrators** can safely share the same stateless `reel-render` node.

---

## 1. Render Node Setup (Once)

### Prerequisites

Install the render toolchain on the Mac Studio / render node:

1. **Blender 5.2+** with Metal GPU + OIDN enabled (Blender Preferences -> System -> Cycles Render Devices -> Metal -> enable Apple GPU).
2. **`ffmpeg` / `ffprobe`** (`brew install ffmpeg`) and **`curl`**.
3. **Node.js 22+** and the pinned **`device-reel`** skill (`~/.agents/skills/device-reel` + `~/.local/bin/reel-render-shot`, `~/.local/bin/reel-assemble`):

```sh
npx --yes skills install abernier/dotagents --skill device-reel -a universal -g
mkdir -p ~/.local/bin
ln -sf ~/.agents/skills/device-reel/bin/reel-render-shot ~/.local/bin/reel-render-shot
ln -sf ~/.agents/skills/device-reel/bin/reel-assemble ~/.local/bin/reel-assemble
```

Verify the node in one command:

```sh
/Applications/Blender.app/Contents/MacOS/Blender --version && \
  ffmpeg -version | head -n 1 && \
  ~/.local/bin/reel-render-shot --help | head -n 1 && \
  ~/.local/bin/reel-assemble --help | head -n 1
```

### Dedicated `reel-render` Agent

Create a dedicated `reel-render` agent on the render node whose `AGENTS.md` scopes it strictly to rendering staged bundles under `jobs/<jobId>/` inside its workspace.

Choose the pairing trust mode on the render node:

- **Option A — Sandboxed (`--trust untrusted`, default for third-party / shared Studios):**
  Incoming delegations run in `~u` sandbox (`safe`). In `reel-render`'s `agent.json`, configure:
  - `untrusted.tools`: include `"bash"`, `"read"`, `"write"`, `"ls"` (default `untrusted.tools` omits `bash`).
  - `sandbox.network`: `true` (required for `curl` against presigned R2 URLs).
  - `bashTimeoutSec`: `7200` (`background: true` is refused on untrusted runs per Rule 12, and the default `900 s` is too tight for 720-frame Cycles).
  - Keep `TMPDIR` and `BLENDER_USER_CACHE` inside `jobs/<jobId>/` so macOS `sandbox-exec` does not block Blender shader/cache writes (verify Metal GPU OIDN works under `sandbox-exec` on your first smoke test).
- **Option B — Owner-controlled Studio (`--trust owner`):**
  If the render node belongs to the same owner, pairing with `--trust owner` runs `reel-render` unsandboxed in `auto` mode with full Metal GPU/cache access and still requires **zero** external secrets on the node.

Generate a single-use pairing invite on the render node:

```sh
# Sandboxed render node (Option A):
pine peer invite mbp2 --trust untrusted --agents reel-render --auto --rate 0

# Owner-controlled Studio (Option B):
pine peer invite mbp2 --trust owner --agents reel-render --auto --rate 0
```

---

## 2. Orchestrator Setup (Once)

1. Join the peer using the invite URI printed by the render node:

   ```sh
   pine peer join "pine://peer#..." --name paul-studio --trust owner --agents "" --auto
   ```

   > **Asymmetric trust note:** `--trust` on `pine peer join` controls how *this* machine classifies replies from `paul-studio` (and any reverse calls; `--agents ""` exposes zero local agents back to the render node). Setting `--trust untrusted` on the orchestrator marks `pine-social` turns as tainted upon return and classifies `delegate` as `send`.

2. Grant `pine-social` (and any other orchestrator agent) permission to delegate to the remote render agent in its `agent.json`:

   ```json
   {
     "delegates": ["*", "reel-render@paul-studio"]
   }
   ```

   (`"*"` stays strictly local for non-`main` agents.)

3. Ensure the `pine-reels` R2 bucket has the 24-hour auto-expiration lifecycle rule on `jobs/` (already configured on `pine-reels` as `expire-render-jobs`):

   ```sh
   CLOUDFLARE_ACCOUNT_ID=f1f62e2e13ad729f2ffaa4d0b54ee89a \
     wrangler r2 bucket lifecycle add pine-reels expire-render-jobs jobs/ --expire-days 1 -y
   ```

---

## 3. Dispatch, Verification & Fallback Workflow

### Step 1 — Check Peer Availability

Run `pine_list(what: ["peers"])`. A peer is eligible if:
- status is `online`,
- its cached remote agents include `reel-render@<peer>`, and
- no active `remote-render.lock` is held for that peer (or an existing lock is stale / past timeout).

If no render peer is online and idle, **immediately fall back to local rendering** (`reel-render-shot`).

### Step 2 — Pack & Stage Self-Contained Bundle

```sh
node .agents/skills/pr-reel/scripts/pack-render-bundle.mjs \
  --reel reel/<slug> \
  --samples 32 --percent 100 --codec hevc --crf 8 \
  --stage-r2 --expires 14400
```

This command:
1. Audits `shots/<name>/shot.blend` in headless Blender 5.2, copying any external assets (wallpapers, textures, fonts, `IMAGE_SEQUENCE` frames) into the bundle and rewriting all datablock paths to `//`-relative paths with `relative_remap=False`.
2. Packs an uncompressed `.tar` (avoids burning CPU re-compressing PNGs) alongside `brief.json`, `cuts.json`, optional `audio.*`, and `render-spec.json`.
3. Uploads the archive to `jobs/<jobId>/<bundle>.tar` on R2 (`cache-control: no-store`) and mints short-lived AWS SigV4 presigned URLs (`bundleGetUrl`, `outputPutUrl`, `outputGetUrl`) plus a ready-to-send `delegateTask`.

Record `remote-render.lock` (`{ jobId, peer, pr, slug, startedAt, expiresAt, outputGetUrl, jobPrefix }`).

### Step 3 — Delegate Asynchronously

Call `delegate(agent: "reel-render@<peer>", wait: false, task: <delegateTask>)`.

- The orchestrator stays free to capture the next PR or render another reel locally in parallel.
- **WebRTC disconnect / transient failure:** because `reel-render` renders into the deterministic folder `jobs/<jobId>/` without `--fresh`, a single retry with the same `delegateTask` resumes from the first missing frame.
- **Hard fallback:** if `reel-render` returns `{"ok":false,...}`, goes offline, or exceeds the stall timeout (90 min), clear `remote-render.lock`, clean `jobs/<jobId>/` on R2, and fall back to local `reel-render-shot`.

### Step 4 — Download, Verify & Clean Up

When `reel-render` returns `{"ok":true,"jobId":"...","sha256":"...","bytes":...}`:

```sh
curl -4 -fsSL -o "reel/<slug>/<slug>.mp4" "<outputGetUrl>"

node .agents/skills/pr-reel/scripts/pack-render-bundle.mjs \
  --verify-output "reel/<slug>/<slug>.mp4" \
  --spec "reel/<slug>/render-spec.json" \
  --expected-sha256 "<sha256>"

node .agents/skills/pr-reel/scripts/upload-r2.mjs \
  --delete-prefix "jobs/<jobId>/"
```

Then proceed with standard post-render QA (`sheet.jpg`, `>= 2` full-res frames, `preview.gif < 5 MB`, `poster.png`), public upload to `reels/pr-<N>/<rev>/`, and PR/gallery updates. Remove `remote-render.lock` and the local temporary bundle `.tar`.

> **Raw PNG retention note:** Remote Phase 1 uploads only `output.mp4` (~25–40 MiB), so `shots/<name>/graded/*.png` are not transferred back to the orchestrator. Re-rendering on an 80-core Studio takes ~15–20 min if an encode tweak is later needed.
