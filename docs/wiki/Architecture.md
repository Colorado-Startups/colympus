# Architecture

`Colorado-Startups/colympus` builds cleanly on `@colorado-startups/character-kit` (`v1.8.1` across JS/CLI/UI and the Linux Rust shell), `@colorado-startups/cloudflare-free-tier-guard` (`^1.0.0`), and `@colorado-startups/startup-legal-templates` (`^0.2.2`) while keeping all Colympus-specific roster definitions, multi-character coworking UI, Legallas Data Room Setup Wizard, Hermes-first host recipes, CLI auto-wiring, and Free Linux packaging inside one public Apache-2.0 repository.

```mermaid
flowchart LR
  subgraph UI["WebView UI (ui/src-ts -> ui/dist)"]
    M["main.ts<br/>Boot, Roster, RecallQueue, State Persistence, Store Adapter Slot"]
    S["npc-stage.ts + npc-stage-3d.ts + npc-props.ts<br/>Lazy Three.js Stage, 15 IK Props, Poster Fallback"]
    D["desk.ts<br/>Direct Character Desk, UTF-8 Caps, BYOK Consent"]
    W["wizard.ts<br/>Hermes #1 + 22 Host Drawer, URL Validator"]
    H["handoffs.ts<br/>Cross-Character Routing & Recalled Drafts"]
    A["approve.ts<br/>Isolated Wax Seal Window (approve-*)"]
  end
  subgraph IPC["Native Tauri 2 Shell (desktop-linux/src-tauri)"]
    L["src/lib.rs<br/>EntitlementsMode::AlwaysUnlocked, writable_secrets"]
    C["capabilities/{default,approve}.json<br/>main vs approve-* isolation"]
  end
  subgraph CLI["Node ESM Package & CLI (cli/ + roster/)"]
    R["roster/index.ts + characters.json"]
    CC["cli/colympus-connect.ts + cli/bin.ts<br/>dist-pkg/colympus-connect.mjs"]
  end
  M <-->|"createCharacterKitIpc()"| L
  M -. "dynamic import()" .-> S
  D -->|"characterDeskChat / secretSet"| L
  A -->|"approveReady / approveAnswer"| C
  CC --> R
```

## Source & Build Layout

| Path | Role | Output / Notes |
| --- | --- | --- |
| `roster/characters.json` | Canonical manifest for all 15 Hero Agents (`10` Hall + `5` Creative Studio Terrace), top-level `characterNpcSchema: "colorado-startups.character-npc/v1"`, validated `stage.npc` metadata (preserving legacy `stage.*` fields for `colympus-app` compatibility), `featuredOssClientId` (`"hermes"`), `endowedXp` (`850`), `xpPerLevel` (`500`), trigger-tagged quests (`desk_turn` / `handoff_complete`), sample replies, and handoff targets | Copied to `ui/dist/roster/characters.json` |
| `roster/character-npc/` | Retired in `CK-1`; imported directly from `@colorado-startups/character-kit/game/character-npc` (`character-kit@^1.8.1`) | Zero Three.js, zero `node:` deps |
| `policy/`, `runtime/crusoe.ts` | Pragmatic Open-Source licence policy (`licence_classes.json`, `licence-policy.ts`) and Crusoe Cloud `l40s-48gb.1x` disk/cost helpers (synced from `Colorado-Startups/character-kit`) | Enforces Decision 36 defaults and disqualified models |
| `ui/src-ts/creative-terrace.ts` | Sunlit Studio Terrace UI: 5 interactive Sample-Mode mini-games (0 XP), Vidionys Clause 5 AI disclosure lock, Vocalrie Decision 30 opt-in cloning gate, and 7-stage GitHub + Crusoe onboarding stepper | Bundled into `ui/dist/main.js` |
| `ui/src-ts/legallas-setup-contract.ts`, `ui/src-ts/legallas-vault-meta.ts` | Pure LG-3 Data Room setup contract schemas (`colorado-startups.legallas-setup/v1`, `-room-bundle/v1`, `-invites/v1`), least-privilege PQ secret and OIDC env contracts, `CfRoomDeployRequest` builder, `$0` free-tier guards from `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, verbatim non-lawyer disclosures from `@colorado-startups/startup-legal-templates@^0.2.2` (`/notices`), and drift-tested 10-folder / 123-item starter vault metadata | Bundled into `ui/dist/main.js` (zero `node:*`, zero secrets) |
| `ui/src-ts/legallas-room-wizard.ts` | 6-step Legallas Data Room Setup Wizard on the Legallas desk: 1-login Cloudflare PKCE OAuth with auto-revocation, write-only OS Keychain secret entry (sync DOM clear + busy lock), Wax Seal multi-worker `cf_deploy_room` (gated on `bundlesConfigured`) with `/health` probes, PQ Auth (`Sign Out` included) + `/api/auth/passkey/register/*` + `/api/auth/status` strong-factor gate before marking `REQUIRE_MFA=1` ready, role-scoped `/api/invites` (`deal -> investor`, `matter -> counsel`, instant revoke UI sync), and Legal-Hold-safe Worker teardown | Bundled into `ui/dist/main.js` |
| `roster/index.ts` | Frozen ESM exports (`ROSTER_MANIFEST`, `CHARACTERS`, `CHARACTER_NPC_CATALOG`, `CHARACTER_NPC_SCHEMA_ID`, `ENDOWED_XP`, `XP_PER_LEVEL`, `getCharacterBySlug`, `getSampleReply`, `validateCharacterNpc`) with load-time `stage.npc` validation and drift checks | Bundled to `dist-pkg/roster.mjs` |
| `ui/src-ts/main.ts` | Boot sequence, roster rail, `createRecallQueue({ countdownSeconds: 10 })`, `createColympusQuestController` wired to live desk turns and handoffs, `#xpBadge` updates, `handoffDraftsBySlug`, `recalledDrafts`, `createStatePersistence` hydration, and optional `window.__COLYMPUS_STORE_ADAPTER__` mount (Brand `v6.1.0` Light-Only) | Bundled to `ui/dist/main.js` |
| `ui/src-ts/quests.ts` | Live quest and XP progression controller wrapping `createQuestEngine` and `levelFromXp` with strict anti-Sample-Mode guards, verified `live-desk:` / `live-handoff:` evidence checks, and `#xpBadge` renderer | Bundled into `ui/dist/main.js` |
| `ui/src-ts/state.ts` | `state_load`/`state_save` persistence with strict 10-field allowlist (including durable `questProgress`), zero secrets, URL validation, and `120_000`-byte UTF-8 eviction budget across draft pools | Bundled into `ui/dist/main.js` |
| `ui/src-ts/handoff-state.ts` | Pure helpers (`createHandoffDraftState`, `saveCharacterHandoffDraft`, `restoreRecalledHandoffDraft`) isolating per-slug handoff and recalled drafts | Bundled into `ui/dist/main.js` |
| `ui/src-ts/desk.ts` | Direct Character Desk (`sample`, `ollama_local`, `anthropic`, `openai`, `gemini`, `openrouter`), `DEFAULT_MODEL_BY_PROVIDER` defaults, `consentedProviders` isolation, `SpeechRecognition` feature-detection (`#micBtn` hidden/disabled when absent, `rec.onerror` handling), UTF-8 byte clipping (`16000` / `32768`), Keychain write-only save | Bundled into `ui/dist/main.js` |
| `ui/src-ts/wizard.ts` | Tier 0 (`Local, 0 accounts`) -> Tier 1 (`Cloudflare, 1 login`) -> Tier 2 (`HF ZeroGPU, Creative only`) `#wizardTierList`, strict `https://` endpoint validator (`buildValidatedRecipes`), one-click Copy buttons (disabled until URL validates), optional native `Connect Hermes` (including loopback `loopbackCommand` status/tooltip) and `Export Teammate Pack (.zip)` controls, featured Hermes Desktop (`MIT`) card, OAuth vs MCP-Guided / DCR auth capability badges (`formatAuthCapabilityBadge`), and 22-host expandable drawer from `AI_CLIENTS` (`23` total) | Bundled into `ui/dist/main.js` |
| `ui/src-ts/teammate-pack.ts` | Browser-safe deterministic STORE ZIP builder producing `README.md`, `SKILL.md`, `agent-card.json` (`a2a/1.0`), and `mcp-recipes.json` (declaring canonical 5-version `DUAL_SPEC_PROTOCOL_VERSIONS` incl. `2026-07-28`) for `save_download` | Bundled into `ui/dist/main.js` |
| `brand.lock.json` | Deterministic pin to `Colorado-Startups/brand` `v6.1.0` (`ec0ea29829a71c7e277a208892fbb94a8151aa49`, Decisions 147, 151, 154, and Calendriel Portrait A override `771eb5f` Decision 155) with SHA-256 token, `dist/brand.json`, and portrait digests | Verified in `test/colympus.test.ts` |
| `ui/src-ts/handoffs.ts` | Target sort (`active.handoffTargets` first), recalled draft restore/dismiss actions, and `Open in Desk` | Bundled into `ui/dist/main.js` |
| `ui/src-ts/approve.ts` | Isolated Wax Seal human approval window verifying `SHA-256` payload digest via `verifyApprovalEnvelope` before enabling `Approve & Seal` | Bundled to `ui/dist/approve.js` |
| `runtime/local-mcp.ts` | Tier 0 local-first MCP server (`COLYMPUS_LOCAL_MIGRATIONS`, `startColympusLocalMcp`) with unlock guard and `hero_profile`, `desk_note_save`, `desk_note_list`, and `handoff_record` tools backed by `character-kit`'s portable SQLite seam | Bundled to `dist-pkg/local-mcp.mjs` (`target: ['node26']`) |
| `cli/colympus-connect.ts`, `cli/bin.ts` | Tier 5 local MCP config auto-wirer (`writeClientConfig`, `removeClientConfig` at mode `0600`) plus Tier 0 `--local-url`, `--local-stdio`, and `--serve-local` (persistent `~/.local/share/colympus/tier0/<slug>.sqlite` default, `--db :memory:` opt-in, default loopback port `8787`, strict `--port` check, legacy Antigravity `~/.gemini/config/mcp_config.json` cleanup on `--remove`), including `--client antigravity` (`~/.gemini/antigravity/mcp_config.json`, canonical `mcpServers.<slug>.serverUrl` per `character-kit` `v1.8.1` and `ai-application-connectors` `v0.1.2`, non-destructive deep merge, timestamped `.bak` backups, and `--remove` cleanup without `--mcp-url`), plus A2A v1.0 Teammate Pack ZIP exporter (`exportTeammatePack`) | Bundled to `dist-pkg/colympus-connect.mjs` and `dist-pkg/index.mjs` |
| `ui/src-ts/npc-stage.ts` | Lightweight stage controller (`detectStageCapability`, `createHeroStageController`) emitting `data-npc-schema="colorado-startups.character-npc/v1"`, reading `CHARACTER_NPC_DEFAULTS`, preserving the Decision 147 human-review disclosure on Creative Heroes, with static poster fallback for `prefers-reduced-motion`, low-GPU, or no-WebGL, single-flight `bootingGen` guard, Pause/Resume motion toggle, and keyboard-accessible Guild Hall quest `<dialog>` | Bundled into `ui/dist/main.js` (zero static `three` import) |
| `ui/src-ts/npc-stage-3d.ts` | Lazy Three.js WebGL stage with `cs-csp-texture` `TextureLoader` plugin (including `EXT_texture_webp`) for strict CSP (`img-src blob:` without `fetch(blob:)` or `'wasm-unsafe-eval'`), native embedded mocap clip playback with horizontal root-drift clamping and IK prop fallback, resize re-render guard, and `WEBGL_lose_context` cleanup on dispose | Code-split to `ui/dist/chunks/npc-stage-3d-*.js` |
| `ui/src-ts/npc-props.ts` | All 15 procedural 2-bone IK prop rigs (`10` Hall + `5` Creative Terrace) matching `character-npc.schema.json` (`ocarina`, `ledger`, `astrolabe`, `staff`, `spyglass`, `scroll`, `trident`, `prism`, `scales`, `coin`, `prism_lens`, `zoetrope`, `tuning_fork`, `cittern`, `speaking_horn`) | Code-split into `ui/dist/chunks/npc-stage-3d-*.js` |
| `ui/models/*.glb` | 15 canonical single-buffer glTF 2.0 character models (`<= 1.5 MB` each; 10 Hall models carry real Meshy mocap clips with zero `EXT_meshopt_compression`) bundled offline with zero runtime CDN calls | Copied to `ui/dist/models/*.glb` |
| `scripts/build-ui.ts` | `esbuild` bundler (`splitting: true`, `chunkNames: 'chunks/[name]-[hash]'`) for `ui/dist/` and `dist-pkg/`, copying `ui/models/*.glb`, `ui/avatars/*.png`, and `roster/characters.json` (`prepare`, `prepack`, and `npm test` all run it) | Marks `dist-pkg/colympus-connect.mjs` executable (`0755`) |
| `desktop-linux/src-tauri/` | Free `$0` Linux Tauri 2 shell (`org.coloradostartups.colympus.oss`, `EntitlementsMode::AlwaysUnlocked`) pinned to `character-kit` `v1.8.1` (`CK-8` + `pq-auth-tauri` `v0.2.0`), 18 write-only Keychain secrets (4 BYOK + 14 optional Legallas room secrets; `readable_secrets` empty), `COLYMPUS_CLOUDFLARE_OAUTH_CLIENT_ID` and `COLYMPUS_LEGALLAS_BUNDLE_DIR` env loaders (zero hardcoded IDs or artifacts), plus `src/hermes.rs` (`wire_hermes_config`) | Built via `.github/workflows/linux-build.yml` |
| `tools/check-dashes.ts` | Repository gate failing on Unicode em dashes (`U+2014`) or spaced en dashes (` U+2013 `) across source, config, and docs | Executed in `npm test` |
| `test/*.test.ts` | `node:test` suite (`55/55` tests across `colympus.test.ts`, `creative-agents.test.ts`, `install-linux.test.ts`, `legallas-room-wizard.test.ts`, `stage.test.ts`, and `tier0-local-mcp.test.ts`) verifying roster integrity, direct `@colorado-startups/character-kit/game/character-npc` schema validation across all 15 characters, all 15 GLBs, lazy chunk separation, capability detection, unlocked/locked 3D stage states, dialog/Escape/pause/reduced-motion fallbacks, live quest/XP progression, Hermes #1 + copy/validation + native controls, Tier 0 local-first MCP persistence/loopback/wizard ordering, LG-3 Data Room Setup Wizard (free-tier guards, verbatim notices, drift-checked 123-item/10-folder vault metadata, least-privilege PQ deploy request, `/health`, strong-factor MFA gate, legal-hold teardown, `/api/invites`, sync secret clearing, `capabilities/default.json` vs `approve.json` isolation), 23-host auth capability badges, browser Teammate Pack ZIP, Desk defaults, consent isolation, Brand `v6.1.0` lock, state persistence, CSP & public OSS boundary, CLI auto-wirer, installer SHA-256 checks, and `dist-pkg/roster.mjs` | Executed in `npm test` |

## Downstream Extension Seam (`__COLYMPUS_STORE_ADAPTER__`)

Downstream distributions load an optional adapter script ahead of `./main.js` in `ui/dist/index.html` implementing `window.__COLYMPUS_STORE_ADAPTER__.mount({ container, ipc, getActiveSlug, onEntitlementsChange })`.
When `__COLYMPUS_STORE_ADAPTER__` is absent (web preview and Linux `$0` builds), `main.ts` keeps all 15 desks unlocked (`!window.__COLYMPUS_STORE_ADAPTER__ || Boolean(entitlements?.fullTeam)`).
Public `colympus` never hardcodes downstream packaging identifiers, product prices, or proprietary entitlement backends inside `ui/`, `roster/`, `cli/`, `desktop-linux/`, or `docs/`.
