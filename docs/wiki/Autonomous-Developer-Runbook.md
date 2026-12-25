# Autonomous Developer Runbook

This page is the operational guide for autonomous coding agents executing tasks in `Colorado-Startups/colympus`.

## 1. Local & Cloud Compute Commands

| Task | Command | Where |
| --- | --- | --- |
| Install JS dependencies cleanly | `npm install --ignore-scripts` | Local / CI |
| Build UI & CLI + typecheck + dash lint + Node tests | `npm test` | Local & `ci / short` |
| Typecheck TypeScript only | `npm run typecheck` | Local |
| Dash check only | `node tools/check-dashes.ts` | Local |
| Rust desktop shell unit tests | `cargo test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml` | `ci / standard` (Linux runner) |
| Check PR checks in cloud | `gh pr checks <PR> --watch --interval 60` | Cloud CI |

Always prefer cloud CI (`.github/workflows/ci.yml` via `SoulCraft-Org/bastion` `ci-standard.yml`) for full Rust builds and Linux system library suites (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `libgtk-3-dev`).

## 2. Tracking Rules (Board #48 vs Issues)

| Work Kind | Where to File | PR Footer Line |
| --- | --- | --- |
| Feature or improvement mini-plan | Draft Card on [Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (`Priority` `P0..P3`) | `Card: PVTI_...` |
| Bug, error, test gap, or quick fix | [Issues](https://github.com/Colorado-Startups/colympus/issues) (off Board `#48`, labeled `bug` + area label) | `Closes #n` |

Never place repository Issues on Board `#48` as cards unless explicitly converted into feature work; keep bugs off the roadmap board.

## 3. Code & Boundary Invariants (Must Not Break)

| Invariant | Location | Rule |
| --- | --- | --- |
| Public OSS purity | `test/colympus.test.ts` | Zero commercial pricing strings, proprietary store entitlement backends, downstream private repository names, and zero `icon.icns`, `icon.ico`, `Entitlements.plist`, or `windows/` under `desktop-linux/` |
| Hermetic CLI symlink binary | `cli/bin.ts`, `cli/colympus-connect.ts`, `scripts/build-ui.ts` | Keep `runCli()` invoked solely from `cli/bin.ts` (`dist-pkg/colympus-connect.mjs`) and rebuild `dist-pkg/` via `npm run build:ui` |
| UTF-8 byte caps on Desk | `ui/src-ts/desk.ts` | Use `utf8ByteLength()` and `clipHistoryContent()` (`<= 16000` bytes history item, `<= 32768` bytes prompt checked before clearing `#deskPromptInput`) |
| Per-provider consent isolation | `ui/src-ts/desk.ts` | Track consented cloud providers per `DeskProvider` in `consentedProviders` (`Set<DeskProvider>`); switching providers must never leak consent across providers |
| Per-character handoff draft isolation | `ui/src-ts/main.ts`, `ui/src-ts/handoff-state.ts`, `ui/src-ts/handoffs.ts` | Preserve unsent drafts in `handoffDraftsBySlug` (`bindHandoffDraftInputs` persists recipient-only `handoffSelect` changes immediately); move superseded drafts into `recalledDrafts` without clobbering active edits |
| Strict Wizard HTTPS validation | `ui/src-ts/wizard.ts`, `ui/src-ts/teammate-pack.ts`, `desktop-linux/src-tauri/src/hermes.rs` | Validate `https://` URL (no embedded credentials, no control/unsafe chars, trailing-dot normalized placeholder check; PRC host blocking in `wizard.ts`/`teammate-pack.ts`, private/loopback blocking in `hermes.rs`) before enabling copy, pack export, or Hermes auto-wire |
| No em dashes or spaced en dashes | `tools/check-dashes.ts` | Zero `\u2014` or ` \u2013 ` in `.md`, `.ts`, `.js`, `.yml`, `.json`, `.html`, `.css`, `.rs`, `.toml` |

## 4. Branch, PR, Review & Wiki Workflow

1. Branch from `main` (`feat/*`, `fix/*`, `docs/*`, `ci/*`). Never push directly to `main`.
2. Commit every change with DCO sign-off: `git commit -s -m "..."`.
3. Open a PR referencing `Card: PVTI_...` or `Closes #n` on its own line.
4. Wait for `ci / ci-ok` and `DCO` checks to pass.
5. Run an independent PR review at the exact head SHA (`Review: MERGE at <40-hex-sha>` comment + `review` commit status), then squash-merge (`gh pr merge <N> --squash --match-head-commit <sha>`). Never use `--admin`.

## 5. Wiki Sync & Free Linux Release Protocol

- **Wiki updates**: Edit root `*.md` files under `docs/wiki/` via PR. No subdirectories and no symlinks. Do not delete live wiki pages outside `docs/wiki/` without reviewing `unmatched` in `.github/workflows/wiki.yml`.
- **Linux releases**: On merged `main` with all `P1` Linux blockers clear, create and push a signed annotated tag `vX.Y.Z`. `.github/workflows/linux-build.yml` (`character-kit` `v1.7.0`) builds `.AppImage` + `.deb` and attaches assets (`attach-release: true`).
- **Tag protection**: Ruleset `release tags: no move, no delete` prevents modifying or deleting `refs/tags/v*`.
