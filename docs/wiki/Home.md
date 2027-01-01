# Colympus Wiki

> Open-source (`Apache-2.0`) desktop coworking space uniting all 15 Colorado Startups Hero Agents powered by AI (`10` Hall + `5` Creative Studio Terrace with 2-step Cloudflare + unified Hugging Face ZeroGPU Space onboarding at `$0/mo` idle and Crusoe `l40s-48gb.1x` fallback, [Board #48](https://github.com/orgs/Colorado-Startups/projects/48)).

```mermaid
flowchart TB
  K["@colorado-startups/character-kit v1.9.0 (JS/CLI/UI + Linux Rust)<br/>Core UI + Rust Shell + Direct Desk IPC + Connect + Pack"] --> OSS["Colorado-Startups/colympus (Public · Apache-2.0)<br/>UI + Roster + Legallas Data Room Wizard + Hermes #1 Setup + Free Linux Shell"]
  OSS --> LIN["Free Linux Desktop (.AppImage + .deb)<br/>AlwaysUnlocked ($0)"]
  OSS -. "product.lock (commit pin)" .-> DIST["Downstream Commercial Distribution<br/>Optional Store Adapter Hook"]
```

## Public Open-Source Scope

| Layer | Repository | Visibility | Scope |
| --- | --- | --- | --- |
| Coworking UI, Roster, CLI & Linux Shell | [`Colorado-Startups/colympus`](https://github.com/Colorado-Startups/colympus) | Public (`Apache-2.0`) | Shared coworking UI, 2-step Creative Terrace onboarding (Cloudflare Worker proxy + unified Hugging Face ZeroGPU Space at `$0/mo` idle, Crusoe `l40s-48gb.1x` in Advanced drawer), 7-step Legallas Data Room Setup Wizard (`LG-3`, buyer room PQ native auth via `pq-auth-native`/`pq-auth-tauri` `v0.2.0`, non-destructive cloud folder sync, `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, `@colorado-startups/startup-legal-templates@^0.2.2`), Legallas 4-Act Character Game (Chambers Atelier `/adventure/`), CO-1 Cross-Character Composition Linker (Webseidon site to multi-Hero Workers with CK-3 federation/embed validation and deterministic `composition.json` export), optional 1-Worker Hub Dispatcher (`worker/`), Hermes-first setup wizard, 23-app AI client auto-wiring (`@colorado-startups/ai-application-connectors@^0.3.0`), `colympus-connect` CLI auto-wirer, and `$0` Free Linux `x64`/`arm64` desktop bundles ([`v1.3.0`](https://github.com/Colorado-Startups/colympus/releases/tag/v1.3.0)) |
| Shared Platform Base | [`Colorado-Startups/character-kit`](https://github.com/Colorado-Startups/character-kit) | Public (`Apache-2.0`) | Core Tauri plugin (`tauri-plugin-character-kit`), Worker MCP & Tier 0 local SQLite/MCP base (`v1.9.0`), `23` non-PRC AI connectors, and Linux build workflows |

## 15 Hero Agents (10 Hall + 5 Creative Studio Terrace)

All `15/15` Hero Agents ship Mixamo-rigged 3-movement GLBs (`Greeting` default, `Dance`, and `Battle`, `<= 1.5 MB` single-buffer WebP) and `512x512` octagonal portraits (`PR #115`, `PR #116`, `PR #117`). Gameia ships upgraded `Battle_Mage_Spell_Cast_1` with lazy procedural Mother Earth Battle VFX (`PR #120`, `PR #121`).

| Slug | Name | Title | Domain | Default Handoffs |
| --- | --- | --- | --- | --- |
| `magelin` | Magelin | Image Weaver | Open-weight image generation (`FLUX 3 Image Klein`, `flux-kommunity-1.0` `<$5M`) | `vidionys`, `gameia`, `linken` |
| `vidionys` | Vidionys | Motion Reveler | Open-weight launch video (`LTX-2.5 Fast`, `ltx-2-community` `<$10M` + Clause 5) | `foloki`, `linken`, `legallas` |
| `foloki` | Foloki | Sound Trickster | Open-weight foley & SFX (`Stable Audio 3 Medium`, `stability-community` `<$1M`) | `gameia`, `vidionys`, `songstrider` |
| `songstrider` | Songstrider | Trailhead Composer | Open-weight music (`ACE-Step 1.5 XL`, `MIT`, zero cap) | `vidionys`, `vocalrie`, `gameia` |
| `vocalrie` | Vocalrie | Voice Herald | Open-weight narration (`Zyphra ZONOS3-Mini`, `Apache-2.0`, opt-in cloning gated) | `vidionys`, `legallas`, `linken` |
| `assistwen` | Assistwen | Chief of Staff | Email triage, calendar defense, travel & follow-up queues | `calendriel`, `linken`, `legallas` |
| `calendriel` | Calendriel | Keeper of Time | Community events, RSVPs, ICS feeds, and time-zone sync | `assistwen`, `perkules`, `guildalf` |
| `gameia` | Gameia | World Builder | WebGL stages, playtest loops, SFX, and interactive launches | `webseidon`, `perkules`, `linken` |
| `guildalf` | Guildalf | Community Wizard | Peer circles, mentor matching, and community health | `calendriel`, `leaderbeard`, `perkules` |
| `leaderbeard` | Leaderbeard | Chronicler of Reach | Ecosystem directories, milestone rankings, and transparent KPIs | `linken`, `knowstor`, `guildalf` |
| `legallas` | Legallas | Shield of Counsel | Legallas Data Room Setup Wizard, 4-Act Character Game (Chambers Atelier `/adventure/`), NDA triage, privacy disclosures, and OSS license audits | `assistwen`, `webseidon`, `knowstor` |
| `linken` | Linken | Herald of Signal | Release notes, founder stories, and human-clicked publishing | `webseidon`, `calendriel`, `leaderbeard` |
| `perkules` | Perkules | Champion of Runway | Cloud credits, free tiers, and zero-overage tooling | `knowstor`, `calendriel`, `gameia` |
| `knowstor` | Knowstor | Keeper of Guides & Resources | AI-searchable guides, verified resource hubs, and canonical startup playbooks | `perkules`, `legallas`, `leaderbeard` |
| `webseidon` | Webseidon | Sovereign of Edge | Cloudflare Workers, CSP hardening, Boss Audits, and live checks | `gameia`, `legallas`, `linken` |

## Documentation Map

| Page | Purpose |
| --- | --- |
| [[Brand-and-Mount-Olympus]] | `Colorado-Startups/brand` `v6.1.0` Prism Light-Only tokens, Hero Agents terminology (Decision 147), Knowstor (Decision 154), Portrait B/A (Decisions 151 & 155), typography, `#001970` ink floor, and sunlit Mount Olympus sanctuary direction |
| [[Architecture]] | Module layout, `@colorado-startups/character-kit` IPC seams, strict CSP, and adapter contract |
| [[Autonomous-Developer-Runbook]] | Agent execution playbook: test commands, code invariants, Board `#48` vs Issues, DCO, and wiki mirror rules |
| [[Security-and-Privacy]] | Write-only BYOK Keychain, per-provider cloud consent, Ollama loopback guard, Wax Seal approval window, and OSS purity checks |
| [[Roadmap]] | Live mirror of ordered Board `#48` feature mini-plans (`PVTI_...`) and open Issues (`#110`, `#5`, `#118`) |
