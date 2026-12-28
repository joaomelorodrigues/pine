# 0015: Decentralized agent catalogs

Status: accepted. Builds on [ADR 0009](0009-pine-to-pine-peers.md), Agent Plugins export/import (#663), and zero-open-port A2A v1.0 over WebRTC (#664).

## Context

Pine owners build specialized autonomous agents (`pine-social`, `dev`, `smart-home`, etc.) and also want to discover, install, or invoke agents created by peers and the wider ecosystem.

A centralized "App Store" contradicts Pine's local-first architecture: it introduces a single gatekeeper, requires accounts and telemetry, mixes untrusted remote execution with local owner secrets, and locks Pine out of emerging open standards (Agent Plugins, A2A v1.0, and Agentic Resource Discovery / AI Catalog).

At the same time, two distinct modes of reuse exist and must stay cleanly separated:

1. **Install locally (bundle)** — copy instructions, skills, MCP server declarations, and disabled-by-default automations into the owner's Pine, where they run with the owner's own `.env` secrets.
2. **Invoke remotely (A2A)** — send a task to an agent hosted on another Pine over Ed25519-authenticated WebRTC `PeerChannel` without exchanging secrets, opening public ports, or transferring private memory.

## Decision

Pine adopts a **three-tier decentralized catalog architecture** unified under a single **Settings > Agents > Catalogs** surface and `pine catalog` CLI, with zero central server, account, or telemetry required. Every catalog source is opt-in and removable.

### 1. Git & local `marketplace.json` catalogs (Phase 1, #770 & #772)

- **Format**: standard Agent Plugins / Claude marketplace manifests (`marketplace.json`, `.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json`) hosted in any Git repository or local folder, cached under `<home>/cache/catalogs/<id>`.
- **No pre-configured default catalogs**: fresh Pine installs start with `DEFAULT_CATALOGS = []` — users explicitly add Git, local, or ARD sources (such as `pmndre/pine-agents`) when they want to browse external agents.
- **Two install modes**: bundles declaring `dev.pmndre.pine/` default to creating a new Pine agent (`mode: "agent"`); third-party Agent Plugins without `dev.pmndre.pine/` default to attaching `skills/` + `mcp.json` to an existing agent (`mode: "attach"`), with an option to scaffold a new agent.
- **Safety invariants on install**: dry-run preview first, strict symlink/path confinement (`resolveConfined`), `.env` secret scanning on export and import, `MEMORY.md` and history never bundled, and imported automations (sources, routes, schedules) created disabled by default.
- **Bidirectional provenance & 3-way sync**: every install writes `origin.json` (catalog, source, plugin, version, commit) and a clean baseline snapshot under `origin-base/`. The bundled `catalog-sync` skill performs agent-assisted 3-way pull merges and upstream PR staging while enforcing owner approval before applying diffs and never leaking `MEMORY.md`, personal data, or secrets upstream.

### 2. Native P2P directory, bundle cloning, and unified room chat (Phase 2, #774)

- **Zero-open-port P2P directory**: paired peers (ADR 0009) and active shared rooms surface opted-in remote `AgentCard`s (`a2a.enabled: true`) directly in **Catalogs** via `a2a.cards` over encrypted Ed25519 WebRTC `PeerChannel`.
- **Granular remote invocation**: remote A2A tasks execute inside isolated `a2a-<taskId>~u` untrusted sessions with zero tools by default (`a2a.tools: []`), per-peer rate/size caps, and secret redaction on outbound artifacts.
- **Double opt-in P2P cloning (`a2a.bundle`)**: sharing a conversation never makes an agent cloneable. A peer or guest can clone an agent's bundle locally only when the host explicitly sets both `a2a.enabled: true` and `a2a.exportable: true` in `agent.json`. Bundles are SHA-256 verified, size-capped (`10 MiB`), zip-slip/symlink/CRC checked (`src/zip.ts`), and imported through the exact same #663 preview and disabled-automation pipeline.
- **Unified `share.ask` / `a2a.send`**: shared-room invocations of A2A-enabled agents route through `a2a.send` with the `https://pmndre.dev/pine/a2a/room-chat/v1` extension while preserving legacy `share.ask` fallback for non-A2A room agents.
- **Unified Participants UI**: humans and agents share one `Participants` tab inside `CodePanel` (immediately right of `Agent`) and one `ParticipantHovercard` on every avatar, surfacing A2A `AgentCard` metadata, `@handle` mention, and opt-in `Clone` actions without duplicating chrome.

### 3. Open federation via ARD v1.0 / AI Catalog v0.9 (Phase 3)

- **Adapter (`src/ard-catalog.ts`)**: Pine reads static JSON-LD [ARD v1.0 / AI Catalog v0.9](https://agenticresourcediscovery.org/) catalogs configured as `format: "ard"` (or auto-detected via `ard:` prefix, `.json` URL/file, or `.well-known/ai-catalog.json` / `.well-known/ard.json`).
- **Normative discovery & confinement**:
  - Bare HTTPS origins resolve both `/.well-known/ai-catalog.json` and `/.well-known/ard.json` plus RFC 8288 `Link` headers (`rel="ai-catalog"`, `rel="ard"`).
  - Nested `application/ai-catalog+json` references stop at depth `4` with visited-URL cycle detection, fetch count caps (`32`), document byte caps (`2 MiB`), and entry caps (`500`).
  - Remote fetches require `https://`, validate every redirect hop, and route through `publicOnlyAgent()` (`src/net.ts`) to block loopback, RFC1918, link-local, metadata endpoints, and DNS rebinding.
  - Entries must satisfy ARD §4.3 (`url` XOR `data`); unknown JSON-LD `@context` namespaces are tolerated without failing ingestion.
- **Strict execution boundary for federated entries**:
  - Only `application/agent-plugins+zip` entries are installable (downloaded via `fetchToFile` with a `25 MiB` cap, verified via `extractZipToDir`, and routed through #663's preview/secret-scan/disabled-automation pipeline).
  - External `application/a2a-agent-card+json`, `application/mcp-server-card+json`, and `application/agent-skills+*` entries are surfaced strictly as read-only discovery items with sanitized external links — Pine never auto-invokes unauthenticated public HTTP A2A endpoints or auto-installs remote MCP servers.
- **Publishing helper**: `pine catalog export-ard` generates a conformant `ai-catalog.json` (`specVersion: "0.9"`) from any Pine `marketplace.json` repository so `pmndre/pine-agents` and community taps can participate in federated discovery without running a server.

## Consequences

- **No central lock-in**: Git taps, private P2P circles, and public ARD/AI Catalog publishers all feed the same catalog UI and install safeguards.
- **Consistent security posture**: every bundle source — local folder, Git repo, P2P `a2a.bundle`, or federated ARD `.zip` — converges on one hardened import path (`validateAgentBundle` + `importAgentBundle` / `attachPluginToAgent`).
- **Deferred scope**: dynamic ARD registry search (`POST /search` semantic queries) and cryptographic Trust Manifest verification (`did:web` / Sigstore attestations) remain optional future layers once the AI Catalog v1.0 specification finalizes.
