# Security and Privacy

Colympus is built around fail-closed security controls enforced in both TypeScript UI code and the native Rust Tauri 2 shell (`desktop-linux/src-tauri`).

```mermaid
flowchart TB
  W["WebView (main)<br/>Strict CSP + Zero Readable Keys"] -->|"IPC: secretSet only"| K["OS Keychain<br/>writable_secrets only"]
  W -->|"IPC: characterDeskChat"| G{"Consent + Host Gate"}
  G -->|"ollama_local"| OL["Loopback Only<br/>127.0.0.1 / localhost / [::1]"]
  G -->|"Cloud BYOK + cloudConsentGranted=true"| BY["Direct Official Provider HTTPS<br/>No HTTP Redirects"]
  W -->|"Privileged External Action"| AP["Isolated Window (approve-*)<br/>SHA-256 Digest Verification"]
```

## Implemented Controls

| Control | Enforcement | Files |
| --- | --- | --- |
| Strict WebView CSP | `default-src 'self' ipc: http://ipc.localhost; connect-src 'self' ipc: http://ipc.localhost; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'` | `ui/index.html`, `ui/approve.html`, `desktop-linux/src-tauri/tauri.conf.json` |
| Write-only BYOK Keychain | `writable_secrets` holds `anthropic_api_key`, `openai_api_key`, `gemini_api_key`, `openrouter_api_key`; `readable_secrets` is empty (`Vec::new()`) | `desktop-linux/src-tauri/src/lib.rs`, `ui/src-ts/desk.ts` |
| Isolated Approval Window | `desktop-linux/src-tauri/build.rs` enforces an explicit `AppManifest::new().commands(&["wire_hermes_config"])` per-command ACL (`PR #47`, Issue `#39`); `capabilities/default.json` binds strictly to `windows: ["main"]`, grants `allow-wire-hermes-config`, trims unused `cf-*`/`gh-*`/`oauth-loopback-*` and IAP write/catalog permissions (keeping `character-kit:allow-iap-entitlements`), and omits `allow-approve-*`; `capabilities/approve.json` binds strictly to `windows: ["approve-*"]` and verifies SHA-256 digests | `desktop-linux/src-tauri/build.rs`, `desktop-linux/src-tauri/capabilities/{default,approve}.json`, `ui/src-ts/approve.ts` |
| Explicit Cloud BYOK Consent | `consentedProviders` tracks consent independently per cloud provider; `#byokConsentBox` dynamically names the selected vendor and official API hostname (including OpenRouter upstream model-provider forwarding), lists exact transmitted data (prompts, active conversation history, teammate system instructions), explains revocation by unchecking, and links to `https://coloradostartups.org/privacy`; `isCloudProvider` uses `Object.hasOwn`; live cloud inference fails closed unless `#cloudConsentCheck` is checked (`PR #26`, Issue `#24` closed) | `ui/index.html`, `ui/src-ts/desk.ts`, `test/colympus.test.ts` |
| Loopback-Only Local Inference | `ollama_local` communicates strictly with user-hosted loopback (`127.0.0.1`) | `ui/src-ts/desk.ts`, `character-kit-core` |
| Tier 0 Local-First MCP | `startColympusLocalMcp` binds strictly to `127.0.0.1` loopback or stdio (`assertStrictLoopbackHost`) and fails closed for locked Sample Mode desks when `unlockedSlugs` is passed (defaulting `dbPath` to `:memory:` and `port` to `0`); `colympus-connect --serve-local` persists local SQLite state (`~/.local/share/colympus/tier0/<slug>.sqlite` default, `127.0.0.1:8787` for loopback, `0` for stdio) with zero cloud accounts; in `hermes.rs`, `validate_local_loopback_mcp_url` rejects non-loopback HTTP (`0.0.0.0`, `localhost`, LAN IPs, IPv6, credentials) and `upsert_hermes_yaml` omits `auth: oauth` only on Tier 0 loopback (`PR #70`; `colympus-connect --local-stdio` also omits `auth: oauth` via `writeLocalClientConfig`) | `runtime/local-mcp.ts`, `cli/colympus-connect.ts`, `desktop-linux/src-tauri/src/hermes.rs`, `test/tier0-local-mcp.test.ts` |
| State Persistence Boundary | `ui/src-ts/state.ts` persists only validated HTTPS URLs (`validatePersistedMcpUrl` rejects control/whitespace/quote/shell characters, normalizes trailing hostname dots before placeholder checks, and rejects blocked PRC hosts via `isBlockedPrcHost`, `PR #48`, Issue `#40`), explicit consent flags, models, drafts, and durable `questProgress` via a strict 10-field allowlist under `120,000` UTF-8 bytes; quest completions validate strict `live-desk:` / `live-handoff:` evidence regexes (rejecting `sample:` and prototype keys) with zero prompt/reply text, API keys, or secrets | `ui/src-ts/state.ts`, `ui/src-ts/quests.ts`, `test/colympus.test.ts` |
| Speech Input Gating | `ui/src-ts/desk.ts` feature-detects `SpeechRecognition` / `webkitSpeechRecognition`, hides and disables `#micBtn` when absent, and surfaces `rec.onerror` / `start()` errors | `ui/src-ts/desk.ts`, `test/colympus.test.ts` |
| Non-PRC Host Registry | `AI_CLIENTS` ships `23` dated non-PRC connectors led by Hermes Desktop (`MIT`), excluding OpenBot and Cherry Studio (`@colorado-startups/character-kit@^1.8.1`, `PR #72`, `test/colympus.test.ts`) | `@colorado-startups/character-kit/registry`, `ui/src-ts/wizard.ts` |
| Safe Local Config Writes | `colympus-connect` delegates atomic mode `0600` config updates and symlink checks to `@colorado-startups/character-kit/connect`; in-app Linux OSS `wire_hermes_config` is gated by explicit `AppManifest` ACL (`build.rs`) to `main` (`PR #47`, Issue `#39`), validates both Tier 0 strict `127.0.0.1` loopback URLs (no `auth: oauth`) and Tier 1 public HTTPS URLs (`auth: oauth`) via `validate_hermes_mcp_url`, refuses symlinks, requires Wax Seal approval, and writes mode `0600` with timestamped `.bak` backups | `cli/colympus-connect.ts`, `desktop-linux/src-tauri/build.rs`, `desktop-linux/src-tauri/src/hermes.rs` |
| Portable Pack Export | `ui/src-ts/teammate-pack.ts` validates HTTPS endpoints without credentials, placeholder domains (trailing-dot normalized), or PRC domains, and exports deterministic ZIPs exclusively through `save_download` (user-selected save dialog) | `ui/src-ts/teammate-pack.ts`, `ui/src-ts/wizard.ts` |
| Repository Protections | DCO sign-off (`git commit -s`), secret scanning, push protection, CodeQL default scanning, immutable releases, and protected `v*` release tags | Repository settings & `.github/` |

## Vulnerability Reporting

Report vulnerabilities privately using [GitHub Private Vulnerability Reporting](https://github.com/Colorado-Startups/colympus/security/advisories/new) (see `SECURITY.md`). Never post keys, tokens, or personal credentials in public issues, discussions, or pull requests.
