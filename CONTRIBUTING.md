# Contributing

Thank you for helping improve Colympus. Every contribution follows the same path.

```mermaid
flowchart LR
  I[Idea in Discussions] --> A[Issue or Card] --> F[Fork and branch] --> PR[Pull request] --> C[CI and DCO green] --> M[Maintainer squash merge]
```

## 1. Start

| You have | Do |
| --- | --- |
| An idea | Open a [Discussion in Ideas](https://github.com/Colorado-Startups/colympus/discussions/categories/ideas) |
| A bug | Open an issue with the **Bug** form in [Issues](https://github.com/Colorado-Startups/colympus/issues/new/choose) |
| A security problem | Follow [`SECURITY.md`](SECURITY.md); never open a public issue |
| Time now | Pick a [`good first issue`](https://github.com/Colorado-Startups/colympus/labels/good%20first%20issue) |

## 2. Run it

```bash
git clone https://github.com/<you>/colympus
cd colympus
npm install --ignore-scripts
npm test
```

If you work on the Linux desktop shell under `desktop-linux/src-tauri/`, run `cargo test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml`.

## 3. Change it

| Rule | Why |
| --- | --- |
| One bounded change per pull request, with tests for code | Small PRs review fast |
| Pass `npm test` before pushing | CI enforces the same checks (`build:ui`, `tsc`, `check-dashes`, and `node --test`) |
| Sign off each commit: `git commit -s` | The DCO check requires it |
| Keep commercial store artifacts and secrets out of this repo | Colympus is public `Apache-2.0` |
| State when an AI tool wrote part of the change | Reviewers inspect AI-assisted diffs with that context |

## 4. Review and merge

Maintainers review every PR and squash-merge it once CI and DCO pass. Fork workflow runs wait for maintainer approval and receive no secrets.

Coding agents follow [`AGENTS.md`](AGENTS.md).
