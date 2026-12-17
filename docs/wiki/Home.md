# Colympus Wiki

> Open-source (`Apache-2.0`) desktop coworking space uniting all 10 Colorado Startups mythical AI teammates ([Board #48](https://github.com/orgs/Colorado-Startups/projects/48)).

```mermaid
flowchart TB
  K["character-kit v1.5.0 (Apache-2.0)<br/>Core UI + Rust Shell + Direct Desk IPC"] --> OSS["Colorado-Startups/colympus (Public · Apache-2.0)<br/>UI + Roster + Hermes #1 Setup + Free Linux Shell"]
  OSS --> LIN["Free Linux Desktop (.AppImage + .deb)<br/>AlwaysUnlocked ($0)"]
  OSS -. "product.lock (commit pin)" .-> DIST["Downstream Commercial Distribution<br/>macOS & Windows Packaging"]
```

## Public Open-Source Scope

| Layer | Repository | Visibility | Scope |
|---|---|---|---|
| Coworking UI, Roster, CLI & Linux Shell | `Colorado-Startups/colympus` | Public (`Apache-2.0`) | Gives back shared UI, Hermes-first setup wizard, CLI auto-wirer, and `$0` Linux builds |
| Shared Platform Base | `Colorado-Startups/character-kit` | Public (`Apache-2.0`) | Core native plugin, Worker MCP base, A2A v1.0, and host registry |

## 10 Mythical Teammates

| Slug | Name | Domain | Default Handoffs |
|---|---|---|---|
| `assistwen` | Assistwen | Executive inbox, triage, calendar | `legallas`, `calendriel`, `linken` |
| `calendriel` | Calendriel | Startup events and schedules | `assistwen`, `linken`, `perkules` |
| `gameia` | Gameia | Character generation and 3D assets | `webseidon`, `leaderbeard`, `resourzeus` |
| `guildalf` | Guildalf | Community and peer mentoring | `calendriel`, `linken`, `perkules` |
| `leaderbeard` | Leaderbeard | Benchmarks and leaderboards | `resourzeus`, `perkules`, `gameia` |
| `legallas` | Legallas | Legal compliance and contracts | `assistwen`, `guildalf`, `webseidon` |
| `linken` | Linken | Relationship and outreach ally | `assistwen`, `guildalf`, `calendriel` |
| `perkules` | Perkules | Startup perks and cloud credits | `resourzeus`, `leaderbeard`, `calendriel` |
| `resourzeus` | Resourzeus | Infrastructure, tools, catalogs | `webseidon`, `perkules`, `gameia` |
| `webseidon` | Webseidon | Sites, edge workers, and MCP | `resourzeus`, `gameia`, `legallas` |

## Tracking & Documentation

- **Project Board**: [Colympus Board #48](https://github.com/orgs/Colorado-Startups/projects/48)
- **Featured AI Host**: **Hermes Desktop (MIT)** first, with `18` additional non-PRC hosts under the expandable drawer
