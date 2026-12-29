# Brand and Mount Olympus

`Colympus` follows [`Colorado-Startups/brand`](https://github.com/Colorado-Startups/brand) (`v6.1.0`, Prism Light-Only with Decisions 147, 151, 154, and 155 portrait/name updates) paired with a sunlit Mount Olympus coworking hall theme uniting all 15 Hero Agents (10 Hall + 5 Creative Studio Terrace, powered by AI).

```mermaid
flowchart TB
  BRAND["Colorado-Startups/brand v6.1.0<br/>Prism Light-Only (Decisions 68, 69, 147, 151, 154 & 155)"] -->|"brand.lock.json (pin)"| THEME["Colympus Coworking Theme (ui/styles.css)<br/>White Light + #001970 State Blue Floor + Zero Black"]
  OLY["Sunlit Mount Olympus Sanctuary<br/>Carved Stone · Gilded Aspen Gold · Monumental Hall"] --> THEME
  THEME --> DESK["15 Hero Agents + Direct Desk<br/>Hermes #1 Wizard + Cross-Character Handoffs"]
```

## 1. Non-Negotiable Brand Rules (`brand v6.1.0`)

| Rule | Standard | Implementation Status |
| --- | --- | --- |
| **Light only, zero dark mode** | `color-scheme: only light`; white `#FFFFFF` is the ground and light is the source (Decision 69) | Done (`PR #13`): `#themeToggle` and `html[data-theme="dark"]` removed; Issue [`#9`](https://github.com/Colorado-Startups/colympus/issues/9) closed |
| **Navy `#001970` ink floor** | State Blue `#001970` is the darkest pixel anywhere in designed text, shadows, borders, and art (`<= 0.1%` raster tolerance, no 8-connected patch `> 16 px`; real-person photos & partner logos exempt); zero `#000000` or `#0f172a` slate (Decisions 68, 79, 82, 98) | Done (`PR #13`): verified by `Brand/tools/check_ink.py --block --dir ui` (`0` findings); Card `PVTI_lADOE8y6T84BwP-RzhS1rSM` Done |
| **Colorado Prism hues** | Seven Colorado hues (`red-rocks`, `alpenglow`, `aspen-gold`, `meadow`, `hanging-lake`, `bluebird`, `columbine`), each in `mist`, `glow`, `mark`, and `ink` steps | Done (`PR #13`): pinned in `brand.lock.json` (`v6.1.0`) |
| **Typography stack** | Display: `Aileron` (`CC0 1.0`); Web body: `Atkinson Hyperlegible` (`OFL 1.1`, fallback `Trebuchet MS`); Code/tables: `Atkinson Hyperlegible Mono` (`OFL 1.1`) | Done (`PR #13`): applied in `ui/styles.css` from `brand/tokens/type.yaml` |
| **Avoid clichés** | Never use generic triangle mountain logos, pine trees beside mountains, forest green/brown, or the Colorado flag's "C" / State's own "C" logo (`world.yaml` `colorado_cues.overused`) | Done (`PR #13`): Card `PVTI_lADOE8y6T84BwP-RzhS1rSM` Done |
| **Hero Agents terminology** | Call the 15 characters **Hero Agents** (singular **Hero Agent**), never "AI agents" or "AI teammates", while preserving explicit AI-powered and human-review disclosures (Decision 147); `Resourzeus` display copy is now **Knowstor** (Decision 154 & Decision 156, slug migrated to `knowstor`) | Done: pinned in `brand.lock.json` (`v6.1.0`, Assistwen Portrait B Decision 151, Calendriel Portrait A `771eb5f` Decision 155) |

## 2. Official Colorado Prism & Mount Olympus Palette

| Role / Material | Token | Exact Hex / Value | Mount Olympus Coworking Use |
| --- | --- | --- | --- |
| Page ground | `--c-ground` (`light`) | `#FFFFFF` | Open daylight canvas behind the coworking sanctuary |
| Panels & cards | `--c-surface` | `#F2F4F8` | Primary Desk, Wizard, and Handoff panel surfaces (`13.89:1` navy contrast) |
| Raised surface / hover | `--c-surface-2` | `#E6E8F1` | Roster card hover, transcript container, and code wells (`12.51:1` navy contrast) |
| Carved stone lintels | `--c-stone` | `#E3E9ED` | Sunlit Olympus sanctuary headers, teammate plaques, and pill foundations (`12.49:1` navy contrast) |
| Carved stone ledge | `--c-stone-edge` | `#AEC1CB` | Solid `4px` bottom bevel (`--size-ledge`) under raised stone panels |
| UI boundaries | `--c-border` | `#6675A9` | Form inputs, card borders, and active divider lines |
| Body text & focus | `--c-text` (`navy`) | `#001970` | All headings, body copy, and `3px` keyboard focus rings (`15.29:1` on white) |
| Secondary text | `--c-text-dim` | `#384C8F` | Teammate titles, timestamps, and hints (`8.08:1` on white) |
| Gilded Forge accent | `--c-accent` (`aspen-gold.glow`) | `#FFD100` | Primary forged CTAs (`--c-on-accent: #001970`, `10.47:1` contrast) and XP honors |
| Gilded ledge & brass | `--c-accent-ledge` (`aspen-gold.mark`) | `#9E8107` | Solid bottom ledge under gold buttons and XP medallions |
| Molten gold highlight | `--c-molten` (`aspen-gold.mist`) | `#FAF3DD` | Top highlight tint for sunlit Olympus achievement cards and Recall alerts |
| Bronze secondary | `--c-bronze` (`columbine.ink`) | `#6D47B8` | Secondary plaques & buttons (`--c-on-bronze: #FFFFFF`, `6.47:1` contrast), `--c-bronze-deep: #001970` |
| Links | `--c-link` (`bluebird.ink`) | `#0568A4` | Underlined links (`#EBF5FE` wash for badges; visited `#6D47B8`) |
| Community / active status | `--c-community` (`hanging-lake.ink`) | `#067272` | Community links and active host indicators (`#DDFAFA` mist wash) |
| Success / Shields | `--c-pine` (`meadow.ink`) | `#03791F` | Verified endpoint, Boss Shields, and active desk chips (`#E8F9E7` mist wash) |
| Danger / Recall warning | `--c-danger` (`red-rocks.ink`) | `#C3002F` | Validation errors and destructive warnings (`#FEEFEF` mist wash, paired with labels) |
| Sanctuary shadow | `--shadow-glow` | `0 10px 30px rgb(0 25 112 / 0.16)` | Soft navy daylight elevation; never black `rgb(0 0 0 / ...)` |

## 3. Sunlit Mount Olympus Aesthetic Direction

Colympus is the **high sunlit forge hall** where all 15 Colorado Hero Agents (10 Hall + 5 Creative Studio Terrace, powered by AI) meet at one round sanctuary:
- **Daylight architecture**: White marble light (`#FFFFFF`), pale carved granite/stone (`#E3E9ED` / `#AEC1CB`), `14px` beveled panel cards (`--radius-bevel`), `4px` chiseled inputs (`--radius-chisel`), and solid `4px` stone/gold/bronze bottom ledges (`--shadow-ledge*`) rather than muddy dark-mode panels.
- **Monumental symmetry & forged warmth**: Crisp `2px` carved borders (`--line-edge`), `3px` navy focus rings (`--line-bold`), gilded Aspen Gold (`#FFD100` / `#9E8107`) highlights for XP and primary actions, and warm Alpenglow (`#FF9B5A`) / Red Rocks (`#C3002F`) accents used purposefully.
- **Colorado landmarks first, Mount Olympus mythos on top**: Grounded in real Front Range stonework, mine-assay brass clockwork, and sunlit Solarpunk campus craft (`brand/data/world.yaml`), with each of the 15 Hero Agents holding a clear role at the hall.
