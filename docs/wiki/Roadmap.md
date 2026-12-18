# Roadmap

Live roadmap mirror matching exact priority and card order on [Project Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (feature/improvement mini-plans) and [Issues](https://github.com/Colorado-Startups/colympus/issues) (bugs, test gaps, and quick fixes off the board).

## Board #48: Feature & Improvement Mini-Plans (Ordered Top to Bottom)

| Order | Priority | Status | Card ID | Mini-Plan |
| ---: | --- | --- | --- | --- |
| `1` | `P1` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhS1rSM` | `[P1 · Next]` Pin Colorado Startups Brand Kit `v5.5.0` (Prism Light-Only) & Sunlit Mount Olympus UI Theme |
| `2` | `P1` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku24` | Persist Configured MCP URLs, Provider Consent & Desk Drafts via `state_load`/`state_save` |
| `3` | `P1` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku1U` | Cut `v1.0.0` Free Linux Release (`.AppImage` + `.deb` via `linux-build.yml`) |
| `4` | `P2` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku4o` | In-App Hermes Auto-Wire & Teammate Pack ZIP Export Controls |
| `5` | `P3` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhSku7Q` | Live Quest & XP Progression Driven by Real Desk and Handoff Completions |
| `6` | `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhS1rRw` | Standardize Colympus Governance, Board `#48`, Issues & Autonomous Developer Wiki |
| `7` | `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku0I` | `[Done · 1/1]` Unified 10-Teammate Coworking UI, Hermes #1 Setup & Free Linux Shell (`PR #1`) |

## Issues: Bounded Bugs, Test Gaps & Quick Fixes (Ordered P1 to P3, Off Board)

| Priority | Issue | State | Labels | Summary |
| --- | --- | --- | --- | --- |
| `P1` | [`#9`](https://github.com/Colorado-Startups/colympus/issues/9) | Open | `bug`, `ui` | Remove dark mode toggle and non-brand dark/slate colors in `ui/styles.css` (Brand Decisions 68 & 69) |
| `P1` | [`#3`](https://github.com/Colorado-Startups/colympus/issues/3) | Open | `ui` | Add one-click copy buttons and clear validation feedback in Hermes-first setup wizard |
| `P1` | [`#6`](https://github.com/Colorado-Startups/colympus/issues/6) | Open | `bug`, `ui` | Fix `modelInput` default reset when switching to Ollama or OpenRouter in Direct Desk |
| `P2` | [`#4`](https://github.com/Colorado-Startups/colympus/issues/4) | Open | `bug`, `ui` | Add automated DOM unit tests for per-provider consent isolation and recalled handoff swaps |
| `P2` | [`#7`](https://github.com/Colorado-Startups/colympus/issues/7) | Open | `bug`, `ui` | Hide or disable Voice Input button when Web Speech API is absent and add `rec.onerror` handling |
| `P3` | [`#5`](https://github.com/Colorado-Startups/colympus/issues/5) | Open | `bug`, `linux`, `security` | Refresh `Cargo.lock` once upstream Tauri resolves transitive `zbus`/`zvariant` unmaintained notices |
| `P1` | [`#2`](https://github.com/Colorado-Startups/colympus/issues/2) | Closed | `bug`, `cli`, `ui` | Fix CLI symlink double-run, UTF-8 multibyte desk cap, wizard validation, and handoff draft isolation |

## Recommended Autonomous Execution Order

1. Knock off `P1` Brand + UI issues ([`#9`](https://github.com/Colorado-Startups/colympus/issues/9), [`#3`](https://github.com/Colorado-Startups/colympus/issues/3), [`#6`](https://github.com/Colorado-Startups/colympus/issues/6)) and Board `#48` card `PVTI_lADOE8y6T84BwP-RzhS1rSM` (Brand `v5.5.0` Prism Light-Only + sunlit Mount Olympus UI).
2. Execute `PVTI_lADOE8y6T84BwP-RzhSku24` (state persistence via `state_load`/`state_save`), plus `P2` UI tests/speech gating ([`#4`](https://github.com/Colorado-Startups/colympus/issues/4), [`#7`](https://github.com/Colorado-Startups/colympus/issues/7)).
3. Cut `v1.0.0` `$0` Free Linux release (`PVTI_lADOE8y6T84BwP-RzhSku1U`) cleanly on merged `main`.
