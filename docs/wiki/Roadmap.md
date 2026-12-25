# Roadmap

Live roadmap mirror matching exact priority and card order on [Project Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (feature/improvement mini-plans) and [Issues](https://github.com/Colorado-Startups/colympus/issues) (bugs, test gaps, and quick fixes off the board).

## Board #48: Feature & Improvement Mini-Plans (Ordered Top to Bottom)

| Order | Priority | Status | Card ID | Mini-Plan |
| ---: | --- | --- | --- | --- |
| `0d` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhUxTSg` | `[Done]` Rename AI Agents to Hero Agents in `colympus` & pin `brand@v5.10.0` (Brand Decision 147, `PR #37`, `1fe7bd1`) |
| `0` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhUdCmY` | `[Done]` Antigravity & Multi-Host `colympus-connect` Parity (Linken + 10 Teammates): temp-dir unit tests (`0600`, non-destructive deep merge, `.bak` backup, `--remove` without `--mcp-url`), wizard `agy mcp add` parity, and `@colorado-startups/character-kit` `v1.7.0` |
| `0b` | `P2` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhUdCpw` | `[P2]` Live MCP Teammate Health Probe in Direct Desk (Linken First) |
| `0e` | `P2` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhU55N4` | `CO-1` \| Cross-Character Composition Linker & Live A2A/PQ Health Probe |
| `0f` | `P3` | `Todo` | `PVTI_lADOE8y6T84BwP-RzhVDOi8` | `[P3]` Add Linux Single-Instance Window-Focus Guard (Post-Tauri `zbus`/`zvariant` Update, migrated from Issue `#18`) |
| `0c` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhUIlKU` | `[Done]` In-App 3D Animated Character Roster & Quest NPC Stage Parity (All 10 Characters): bundled `<= 1.5 MB` GLBs, lazy Three.js stage + 10 IK prop rigs, static poster fallback (`prefers-reduced-motion`/low-GPU), zero CDN (`PR #34`, `27f62ee`) |
| `0a` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhT8GP4` | `[Done]` Sync canonical Linken 512px gold-octagon avatar (Decision 141, `PR #33`, `5660b67`) |
| `1` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhTV7rw` | `[Done]` Linux `v1.1.0` Free Launch: Brand `v5.5.0` Icons, `x64`+`arm64` Builds & SHA-256 Verified Installer (`PR #30`, `website#351`) |
| `2` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhTExDk` | `[Done]` Provider-Specific Explicit AI Data-Sharing Consent UI & Privacy Policy Link in Direct Desk (`PR #26`) |
| `3` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhS1rSM` | `[Done]` Pin Colorado Startups Brand Kit `v5.5.0` (Prism Light-Only) & Sunlit Mount Olympus UI Theme (`PR #13`) |
| `4` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku24` | `[Done]` Persist Configured MCP URLs, Provider Consent & Desk Drafts via `state_load`/`state_save` (`PR #14`) |
| `5` | `P1` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku1U` | `[Done]` Cut [`v1.0.0`](https://github.com/Colorado-Startups/colympus/releases/tag/v1.0.0) Free Linux Release (`.AppImage` + `.deb` via `linux-build.yml`) |
| `6` | `P2` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku4o` | `[Done]` In-App Hermes Auto-Wire & Teammate Pack ZIP Export Controls (`PR #20`) |
| `7` | `P3` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku7Q` | `[Done]` Live Quest & XP Progression Driven by Real Desk and Handoff Completions (`PR #22`) |
| `8` | `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhS1rRw` | Standardize Colympus Governance, Board `#48`, Issues & Autonomous Developer Wiki |
| `9` | `P0` | `Done` | `PVTI_lADOE8y6T84BwP-RzhSku0I` | `[Done · 1/1]` Unified 10-Teammate Coworking UI, Hermes #1 Setup & Free Linux Shell (`PR #1`) |

## Issues: Bounded Bugs, Test Gaps & Quick Fixes (Ordered P1 to P3, Off Board)

| Priority | Issue | State | Labels | Summary |
| --- | --- | --- | --- | --- |
| `P1` | [`#39`](https://github.com/Colorado-Startups/colympus/issues/39) | Open | `bug`, `linux`, `security`, `P1` | Enforce per-command ACL for `wire_hermes_config` in `build.rs` and trim unused `capabilities/default.json` permissions |
| `P1` | [`#40`](https://github.com/Colorado-Startups/colympus/issues/40) | Open | `bug`, `ui`, `security`, `P1` | Align `validatePersistedMcpUrl` in `ui/src-ts/state.ts` with PRC-host, trailing-dot placeholder, and unsafe-character guards |
| `P2` | [`#41`](https://github.com/Colorado-Startups/colympus/issues/41) | Open | `bug`, `ci`, `security`, `P2` | Resolve 2 open CodeQL `js/incomplete-url-substring-sanitization` alerts in `test/colympus.test.ts` |
| `P2` | [`#42`](https://github.com/Colorado-Startups/colympus/issues/42) | Open | `bug`, `linux`, `P2` | Align `character-kit-core` and `tauri-plugin-character-kit` Rust crates from `v1.5.0` to `v1.7.0` in `desktop-linux/src-tauri/Cargo.toml` |
| `P3` | [`#5`](https://github.com/Colorado-Startups/colympus/issues/5) | Open | `bug`, `linux`, `security`, `P3` | Refresh `Cargo.lock` once upstream Tauri resolves transitive `zbus`/`zvariant` unmaintained notices (`RUSTSEC-2026-0370..0372`) |
| `P1` | [`#24`](https://github.com/Colorado-Startups/colympus/issues/24) | Closed | `bug`, `ui`, `security` | Dynamically name selected cloud AI provider and transmitted data in `#byokConsentBox` (`PR #26`) |
| `P1` | [`#9`](https://github.com/Colorado-Startups/colympus/issues/9) | Closed | `bug`, `ui` | Remove dark mode toggle and non-brand dark/slate colors in `ui/styles.css` (Brand Decisions 68 & 69) |
| `P1` | [`#3`](https://github.com/Colorado-Startups/colympus/issues/3) | Closed | `ui` | Add one-click copy buttons and clear validation feedback in Hermes-first setup wizard |
| `P1` | [`#6`](https://github.com/Colorado-Startups/colympus/issues/6) | Closed | `bug`, `ui` | Fix `modelInput` default reset when switching to Ollama or OpenRouter in Direct Desk |
| `P2` | [`#4`](https://github.com/Colorado-Startups/colympus/issues/4) | Closed | `bug`, `ui` | Add automated DOM unit tests for per-provider consent isolation and recalled handoff swaps |
| `P2` | [`#7`](https://github.com/Colorado-Startups/colympus/issues/7) | Closed | `bug`, `ui` | Hide or disable Voice Input button when Web Speech API is absent and add `rec.onerror` handling |
| `P2` | [`#15`](https://github.com/Colorado-Startups/colympus/issues/15) | Closed | `bug`, `ui` | Persist `handoffSelect` recipient changes and refine `trimDraftsToBudget` exact byte ranking |
| `P3` | [`#18`](https://github.com/Colorado-Startups/colympus/issues/18) | Closed | `bug`, `linux` | Moved to Board `#48` card `PVTI_lADOE8y6T84BwP-RzhVDOi8` (single-instance window-focus guard blocked on `#5`) |
| `P1` | [`#2`](https://github.com/Colorado-Startups/colympus/issues/2) | Closed | `bug`, `cli`, `ui` | Fix CLI symlink double-run, UTF-8 multibyte desk cap, wizard validation, and handoff draft isolation |

## Recommended Autonomous Execution Order

1. Completed `P1` Brand + UI issues ([`#9`](https://github.com/Colorado-Startups/colympus/issues/9), [`#3`](https://github.com/Colorado-Startups/colympus/issues/3), [`#6`](https://github.com/Colorado-Startups/colympus/issues/6)), `P2` tests/speech gating ([`#4`](https://github.com/Colorado-Startups/colympus/issues/4), [`#7`](https://github.com/Colorado-Startups/colympus/issues/7)), `handoffSelect` + exact-byte eviction ([`#15`](https://github.com/Colorado-Startups/colympus/issues/15)), Brand `v5.5.0` theme (`PVTI_lADOE8y6T84BwP-RzhS1rSM`), and state persistence (`PVTI_lADOE8y6T84BwP-RzhSku24`).
2. Cut `v1.0.0` `$0` Free Linux release (`PVTI_lADOE8y6T84BwP-RzhSku1U`) on merged `main` (`dd29268`).
3. Shipped `P2` in-app Hermes auto-wire and Teammate Pack ZIP export controls (`PVTI_lADOE8y6T84BwP-RzhSku4o`, `PR #20`) and `P3` live quest/XP progression (`PVTI_lADOE8y6T84BwP-RzhSku7Q`, `PR #22` / `d98a90c`).
4. **Done (`P1`)**: Provider-specific explicit AI data-sharing consent UI, OpenRouter upstream forwarding note, and Privacy Policy link (`PVTI_lADOE8y6T84BwP-RzhTExDk`, Issue [`#24`](https://github.com/Colorado-Startups/colympus/issues/24), `PR #26` / `6e60128`). Issue [`#18`](https://github.com/Colorado-Startups/colympus/issues/18) was later migrated to Board `#48` card `PVTI_lADOE8y6T84BwP-RzhVDOi8` (blocked on `#5`).
5. **Done (`P1`)**: Linux `v1.1.0` Free Launch (`PVTI_lADOE8y6T84BwP-RzhTV7rw`, `PR #30` / `9006fc4`): Brand `v5.5.0` PNG icons, `x64`+`arm64` `.AppImage`/`.deb` builds ([`linux-build.yml` run `50712984746`](https://github.com/Colorado-Startups/colympus/actions/runs/50712984746), 6 assets verified), SHA-256-verified `scripts/install-linux.sh`, and live `https://coloradostartups.org/colympus/` download wiring (`website#351`).
6. **Done (`P1`)**: Canonical Linken avatar sync (`PVTI_lADOE8y6T84BwP-RzhT8GP4`, `PR #33` / `5660b67`) and offline 3D animated character roster & quest NPC stage parity (`PVTI_lADOE8y6T84BwP-RzhUIlKU`, `PR #34` / `27f62ee`).
7. **Done (`P1`)**: Antigravity & Multi-Host `colympus-connect` Parity (`PVTI_lADOE8y6T84BwP-RzhUdCmY`): `@colorado-startups/character-kit` `v1.7.0`, `--remove` without `--mcp-url`, temp-dir tests (`0600`, non-destructive deep merge preserving comments/stdio/legacy `serverUrl`, timestamped `.bak` backups, `--remove`), and `agy mcp add` wizard recipe parity (`35/35` tests).
8. **Done (`P1`)**: Hero Agents rename and `brand@v5.10.0` pin (`PVTI_lADOE8y6T84BwP-RzhUxTSg`, `PR #37` / `1fe7bd1`, Brand Decision 147). `13/16` Board `#48` cards are `Done`; next queued open quick-fix bugs are `P1` [`#39`](https://github.com/Colorado-Startups/colympus/issues/39) and [`#40`](https://github.com/Colorado-Startups/colympus/issues/40) (then `P2` [`#41`](https://github.com/Colorado-Startups/colympus/issues/41), [`#42`](https://github.com/Colorado-Startups/colympus/issues/42); `P3` [`#5`](https://github.com/Colorado-Startups/colympus/issues/5)), and next Board `#48` feature cards are `P2` `PVTI_lADOE8y6T84BwP-RzhUdCpw` and `PVTI_lADOE8y6T84BwP-RzhU55N4` (`CO-1`).
