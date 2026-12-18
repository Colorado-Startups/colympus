# Governance

The maintainer listed in [`MAINTAINERS.md`](MAINTAINERS.md) owns the project.

```mermaid
flowchart LR
  D[Discussion idea] -->|maintainer| I[Issue or Board Card] --> P[Pull request] -->|CI + DCO green| M[Maintainer merges]
```

| Decision | Who decides |
| --- | --- |
| An idea becomes an accepted issue or Board `#48` card | A maintainer |
| A PR merges | A maintainer, after CI and DCO pass |
| Product vision, license, and governance rules | The maintainer, by pull request |

## The maintainer seat

| Question | Rule |
| --- | --- |
| Who may ask | A contributor with five merged pull requests over three months who follows the code of conduct |
| Who decides | The maintainer |
| What the seat can do | Review and merge PRs, accept ideas, and welcome new contributors |
| How it ends | Stepping down at any time, six months with no review, or maintainer decision |

Every seat is held by a person.
