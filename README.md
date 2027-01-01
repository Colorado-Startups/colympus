# Colympus

Open-source coworking space uniting all 15 Colorado Startups Hero Agents (10 Hall + 5 Creative Studio Terrace powered by AI) in one Linux desktop app (`Apache-2.0`). Tracked on [Board #48](https://github.com/orgs/Colorado-Startups/projects/48) and documented on the [GitHub Wiki](https://github.com/Colorado-Startups/colympus/wiki).

```mermaid
flowchart LR
  UI["Colympus Coworking UI<br/>15 Hero Agents + Direct Desk<br/>850 XP + Boss Shields"] -->|"Local or BYOK Keychain"| DESK["Ollama 127.0.0.1<br/>or Claude/OpenAI/Gemini/OpenRouter"]
  UI -->|"Hermes-First Setup"| HOSTS["Hermes Desktop MIT (#1)<br/>+ 22 Supported Hosts Drawer"]
  CLI["colympus-connect CLI"] -->|"0600 YAML/JSON/TOML"| HOSTS
```

## Highlights

| Capability | Included in Colympus OSS |
|---|---|
| Teammate Roster | 10 Hall Hero Agents (`Assistwen`, `Calendriel`, `Gameia`, `Guildalf`, `Leaderbeard`, `Legallas`, `Linken`, `Perkules`, `Knowstor`, `Webseidon`) + 5 Creative Studio Terrace Hero Agents (`Magelin`, `Vidionys`, `Foloki`, `Songstrider`, `Vocalrie` with 2-step Cloudflare + unified Hugging Face ZeroGPU Space onboarding at `$0/mo` idle and Crusoe `l40s-48gb.1x` inside an expandable `Advanced: Dedicated VM` drawer); all `15/15` Hero Agents ship Mixamo-rigged 3-movement 3D GLBs (`Greet`, `Dance`, `Battle`) and `512x512` octagonal portraits |
| Direct Character Desk | Instant Sample Mode, local Ollama (`127.0.0.1:11434`, any open-weight model), write-only OS Keychain BYOK status/save/remove/clear-all controls (`secret_has`, `secret_set`, `secret_delete`, `secret_clear_all`; folder sync tokens unchanged) with explicit consent, per-character `Reset Chat` with inline confirmation, and safe Markdown transcript export (`save_download` with `.md` allowlist, linear secret/token/JSON redaction, and Blob fallback) |
| Featured AI Host | **Hermes Desktop (MIT)** first, with 22 additional non-PRC hosts inside a clean expandable drawer (`23` total via `@colorado-startups/ai-application-connectors@^0.3.0`), in-app native auto-wire (Linux OSS only, Wax Seal approval, fresh confirmation on endpoint changes), manual handoffs for `boodlebox`, `m365-copilot`, and `github-copilot`, and portable A2A Teammate Pack ZIP export (`save_download`) |
| Tier 0 Local-First Live Mode | Zero-cloud-account local MCP bridge (`colympus-connect --character legallas --serve-local`, loopback `127.0.0.1:8787` or stdio) backed by persistent SQLite (`~/.local/share/colympus/tier0/<slug>.sqlite`) |
| Optional Hub Dispatcher Worker | Single Cloudflare Free Worker (`worker/`, `@colorado-startups/colympus/hub-dispatcher`) routing `/<slug>/mcp`, `/<slug>/.well-known/agent-card.json`, and `/health` strictly for enabled slugs with shared SQLite DO alarm scheduling at `0` Cron Triggers; every Hero Agent remains deployable standalone |
| Legallas Data Room Setup Wizard | 7-step zero-terminal LG-3 wizard on the Legallas desk (`character-kit` `v1.9.0`, `pq-auth-native`/`pq-auth-tauri` `v0.2.0`, `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, `@colorado-startups/startup-legal-templates@^0.2.2`): 1-login Cloudflare PKCE OAuth with auto-revocation, write-only Keychain secrets, Wax Seal multi-worker `cf_deploy_room` + `/health`, Step 4 buyer room PQ Auth + Passkey step-up, role-scoped `/api/invites`, Legal-Hold-safe teardown, and Step 7 non-destructive cloud folder sync (iCloud Drive, OneDrive, Google Drive, Local) with origin-bound write-only Keychain sync tokens and SHA-256-chained daily preservation logs |
| Legallas 4-Act Character Game | Interactive 4-Act quest loop on the Legallas desk synced with Chambers Atelier (`/adventure/` 6-wing arc: Vault Setup, Incorporation & 30-day IRC 83(b) Calculator, Fundraising & `SLT-13` Venture Debt Diligence, and Litigation War Room on the fictional Doe v. Harbor Labs fixture), preserving Sample Mode (`0 XP`) and verbatim non-lawyer disclosures |
| Cross-Character Handoffs | Pass work between teammates (`Open in Desk`), isolated SHA-256 Wax Seal approvals, and 10-second Recall |
| CO-1 Composition Linker | Link a deployed Webseidon site to `Knowstor`, `Leaderbeard`, `Perkules`, `Calendriel`, and `Guildalf` Workers with CK-3 `federation`/`embed`/`questHooks` validation, non-PRC/SSRF checks, partial-failure reporting, deterministic `composition.json` export (`save_download` + Blob fallback), and in-memory cross-Hero handoff suggestions |
| Live Quests & XP | `createQuestEngine` progression and `#xpBadge` driven strictly by verified live desk turns, completed live handoffs, and live room-backed Legallas 4-Act milestones (`live-room:`, never Sample Mode), persisted via `state_save` |
| Tier 5 CLI Auto-Wirer | `colympus-connect --character legallas --mcp-url https://... --client hermes` (or `--manifest <urls.json\|composition.json>`, `--all --remove`, `--export-pack <dir>` emitting deterministic `colympus-team-pack.zip`, `--client auto`, `--list-clients`, `--confirm-endpoint-change`, powered by `@colorado-startups/ai-application-connectors@^0.3.0`; `--serve-local` for Tier 0) |
| Linux Distribution | `$0` free open-source [v1.3.0 release](https://github.com/Colorado-Startups/colympus/releases/tag/v1.3.0) (`x64` and `arm64` `.AppImage`, `.deb`, and `SHA256SUMS-*.txt`, `AlwaysUnlocked`) |

## Install on Linux ($0 Free)

One-command user-local install (auto-detects `x64`/`arm64`, verifies `SHA256SUMS-<arch>.txt` over HTTPS, installs `~/.local/bin/colympus` plus a desktop launcher):

```bash
curl -fsSL https://raw.githubusercontent.com/Colorado-Startups/colympus/v1.3.0/scripts/install-linux.sh | bash
```

Options: pass flags via `bash -s --`, for example `curl -fsSL https://raw.githubusercontent.com/Colorado-Startups/colympus/v1.3.0/scripts/install-linux.sh | bash -s -- --dry-run` (or `--uninstall`). For `--method deb` (interactive `sudo apt-get install` to resolve system dependencies such as WebKitGTK), download `scripts/install-linux.sh` first and run `bash install-linux.sh --method deb`.

To verify manually, download the `.AppImage` or `.deb` and matching `SHA256SUMS-x64.txt` (or `SHA256SUMS-arm64.txt`) from the [v1.3.0 release](https://github.com/Colorado-Startups/colympus/releases/tag/v1.3.0), then run `sha256sum -c --ignore-missing SHA256SUMS-x64.txt`.

## Quick Commands

```bash
npm install --ignore-scripts
npm test
cargo test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml
```

## Governance & Documentation

- **Agent Instructions**: [`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md)
- **Contributing & Community**: [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), [`GOVERNANCE.md`](GOVERNANCE.md), [`MAINTAINERS.md`](MAINTAINERS.md), [`SUPPORT.md`](SUPPORT.md), [`SECURITY.md`](SECURITY.md)
- **Project Board**: [Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (feature mini-plans only) and [Issues](https://github.com/Colorado-Startups/colympus/issues) (bugs, test gaps, and quick fixes)
- **Wiki**: [Colympus Wiki](https://github.com/Colorado-Startups/colympus/wiki) ([`Home`](docs/wiki/Home.md), [`Brand & Mount Olympus`](docs/wiki/Brand-and-Mount-Olympus.md), [`Architecture`](docs/wiki/Architecture.md), [`Autonomous Developer Runbook`](docs/wiki/Autonomous-Developer-Runbook.md), [`Security & Privacy`](docs/wiki/Security-and-Privacy.md), [`Roadmap`](docs/wiki/Roadmap.md))
