# Roadmap

Live roadmap mirror for [Project Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (feature/improvement mini-plans) and [Issues](https://github.com/Colorado-Startups/colympus/issues) (bugs, test gaps, and quick fixes).

## Board #48: Feature & Improvement Mini-Plans

| Priority | Status | Card ID | Mini-Plan |
| --- | --- | --- | --- |
| `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku0I` | `[Done · 1/1]` Unified 10-Teammate Coworking UI, Hermes #1 Setup & Free Linux Shell (`PR #1`) |
| `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhS1rRw` | Standardize Colympus Governance, Board `#48`, Issues & Autonomous Developer Wiki |
| `P1` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku1U` | Cut `v1.0.0` Free Linux Release (`.AppImage` + `.deb` via `linux-build.yml`) |
| `P1` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku24` | Persist Configured MCP URLs, Provider Consent & Desk Drafts via `state_load`/`state_save` |
| `P2` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku4o` | In-App Hermes Auto-Wire & Teammate Pack ZIP Export Controls |
| `P2` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhS1rSM` | Light/Dark Theme Toggle & Responsive Accessibility Pass for 10-Teammate Desk |
| `P3` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku7Q` | Live Quest & XP Progression Driven by Real Desk and Handoff Completions |

## Issues: Bounded Bugs, Test Gaps & Quick Fixes (Off Board)

| Issue | State | Labels | Summary |
| --- | --- | --- | --- |
| [`#2`](https://github.com/Colorado-Startups/colympus/issues/2) | Closed | `bug`, `cli`, `ui` | Fix CLI symlink double-run, UTF-8 multibyte desk cap, wizard validation, and handoff draft isolation |
| [`#3`](https://github.com/Colorado-Startups/colympus/issues/3) | Open (`P1`) | `ui` | Add one-click copy buttons and clear validation feedback in Hermes-first setup wizard |
| [`#6`](https://github.com/Colorado-Startups/colympus/issues/6) | Open (`P1`) | `bug`, `ui` | Fix `modelInput` default reset when switching to Ollama or OpenRouter in Direct Desk |
| [`#4`](https://github.com/Colorado-Startups/colympus/issues/4) | Open (`P2`) | `bug`, `ui` | Add automated DOM unit tests for per-provider consent isolation and recalled handoff swaps |
| [`#7`](https://github.com/Colorado-Startups/colympus/issues/7) | Open (`P2`) | `bug`, `ui` | Hide or disable Voice Input button when Web Speech API is absent and add `rec.onerror` handling |
| [`#5`](https://github.com/Colorado-Startups/colympus/issues/5) | Open (`P3`) | `bug`, `linux`, `security` | Refresh `Cargo.lock` once upstream Tauri resolves transitive `zbus`/`zvariant` unmaintained notices |

## Recommended Autonomous Execution Order

1. Knock off [`#3`](https://github.com/Colorado-Startups/colympus/issues/3) (Hermes wizard copy buttons) and [`#6`](https://github.com/Colorado-Startups/colympus/issues/6) (`syncProviderUi` model defaults), plus [`#4`](https://github.com/Colorado-Startups/colympus/issues/4) & [`#7`](https://github.com/Colorado-Startups/colympus/issues/7) (DOM tests & speech capability gate).
2. Execute `PVTI_lADOE8y6T84BwP-RzhSku24` (state persistence via `state_load`/`state_save`).
3. Cut `v1.0.0` Linux release (`PVTI_lADOE8y6T84BwP-RzhSku1U`) once `P1` UI items land cleanly on `main`.
