# Colympus

Instructions for every coding agent in this repository. Claude Code reads this file through `CLAUDE.md`.

```mermaid
flowchart LR
  I[Issue or Card] --> B[Branch] --> P[PR with DCO -s] --> C[CI green] --> R[Review at head SHA] --> M[Squash merge]
```

| Topic | Rule |
| --- | --- |
| What this repo is | Open-source (`Apache-2.0`) coworking desktop space uniting all 15 Colorado Startups Hero Agents (10 Hall + 5 Creative Studio Terrace, powered by AI), Hermes-first host setup, `colympus-connect` CLI auto-wirer, and `$0` Free Linux desktop builds |
| Tracking | Features and improvements live as session mini-plan draft cards on [Board #48](https://github.com/orgs/Colorado-Startups/projects/48) (`Card: PVTI_id`). Bugs, errors, and quick fixes live in [Issues](https://github.com/Colorado-Startups/colympus/issues) off the board (`Closes #n`) |
| Build and test | Locally run `npm install --ignore-scripts && npm test` (builds `ui/dist` and `dist-pkg`, runs `tsc --noEmit`, `node tools/check-dashes.ts`, and `node --test test/*.test.ts`). Full Linux Rust checks (`cargo test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml`) run in `.github/workflows/ci.yml` (`standard`) |
| Shipping | Open a branch (`feat/*`, `fix/*`, `docs/*`, `ci/*`), commit with `git commit -s` (DCO), push the branch, and open a PR with `Closes #n` or `Card: PVTI_id`. Never push directly to `main` |
| Public OSS purity | Keep commercial pricing strings, store entitlement implementations, and private companion package artifacts out of this repository (`test/colympus.test.ts` enforces this boundary) |
| Key custody & consent | Keep BYOK keys write-only in OS Keychain (`writable_secrets`, empty `readable_secrets`), require explicit per-provider consent for cloud BYOK, restrict Ollama to loopback (`127.0.0.1`), and preserve isolated `approve-*` capability boundaries |
| Wiki & docs | Edit `docs/wiki/*.md` (root Markdown files only, no symlinks) via PR; `.github/workflows/wiki.yml` publishes to the live [Colympus Wiki](https://github.com/Colorado-Startups/colympus/wiki) on push to `main`. Start with [docs/wiki/Autonomous-Developer-Runbook.md](docs/wiki/Autonomous-Developer-Runbook.md) |
| Writing & dashes | Tables and diagrams first. One idea per sentence. Never use Unicode em dashes or spaced en dashes (`node tools/check-dashes.ts` enforces zero findings) |
| Secrets | Never print, copy, or commit any key value or private token. Commands name environment variables, never values |
