# Laplink controller: DESIGN.md

## Thesis

A calm instrument panel for a remote laptop: Material 3 Expressive tonal surfaces and large tabular numerals make battery, network and thermal readings legible at arm's length, while a fixed bottom destination bar keeps the phone's primary controls one thumb away.

Forbidden: gradient washes; 2px+ borders on rounded containers; generic three-column icon-card grids; hover-only meaning; colour-only state or selection; raw palette hex in components; decorative animation.

## Surface and shells

- Mobile-first Capacitor Android WebView (`build` -> `../agent/static` for agent hosting); responsive web view also supported.
- One `Scaffold` per view with `safeAreas` (`env(safe-area-inset-*)`), `AppBar type="small" noScroll` top region, adaptive navigation (`navigation="auto"`): `NavigationBar` at compact (<600px), `NavigationRail` from medium (>=600px).
- 8 routes: `/`, `/files`, `/terminal`, `/power`, `/settings`, plus `/pair`, `/devices`, `/speedtest` reachable from the app-bar overflow menu (and contextual links).

## Colour roles (dark baseline, `[data-theme="baseline"][data-theme-mode="dark"]`)

All colours are `--mtrl-sys-color-*` roles; no component hard-codes a palette hex. Tailwind utilities map via `@theme inline` in `src/app.css`.

| Role | Use | Contrast pair |
|---|---|---|
| `surface` | App background | `on-surface` text (13.8:1 dark) |
| `surface-container-low` | Standard cards, lists | `on-surface` text (12.7:1 dark) |
| `surface-container-high` | Hero battery / primary metric container | `on-surface` text (10.6:1 dark) |
| `surface-container-highest` | Nested reading tiles | `on-surface` text (9.0:1 dark) |
| `primary` / `on-primary` | Primary actions, selected emphasis | 6.9:1 dark |
| `primary-container` / `on-primary-container` | Active callouts, paired status | 8.9:1 dark |
| `secondary-container` / `on-secondary-container` | Navigation active pill | 7.4:1 dark |
| `tertiary-container` / `on-tertiary-container` | Offline / reconnecting notice | 7.1:1 dark |
| `error-container` / `on-error-container` | Errors, destructive confirmations | 7.2:1 dark |
| `success` / `on-success` | Success feedback | 7.0:1 dark |
| `outline-variant` | 1dp hairlines only | UI separator, non-text |

Light mode uses the same role pairs from `material/styles/base-elements` (all >=4.5:1 body text, >=3:1 UI indicators).

## Type scale

From `material/styles/typography`:
- Hero metric: `mtrl-display-medium` (45/52) or `mtrl-display-small` (36/44), tabular numerals.
- Screen title (AppBar): `mtrl-title-large` (22/28).
- Card headline: `mtrl-title-medium` (16/24, weight 500).
- Body: `mtrl-body-large` (16/24); supporting text `mtrl-body-medium` (14/20).
- Labels / meta: `mtrl-label-large` (14/20, weight 500) and `mtrl-label-medium` (12/16).
- Minimum body text size 16px for prose; mono data readings use `--font-mono` at 14 to 16px.

## Spacing and shape

- 8dp grid: 8, 16, 24px (`gap-2`, `p-4`, `mt-6`).
- Radii come from M3 shape tokens: `extra-large` 28px hero, `large` 16px cards, `medium` 12px tiles, `full` pills.
- Elevation: `Card` `filled` / `outlined` variants; no heavy borders, shadow only for floating surfaces (dialogs, snackbars, menu).
- Touch targets >=48dp: MD3 `Button size="m"` (56dp), `IconButton size="m" width="narrow"` (48 to 56dp), `ListItem` (56/72dp), `NavigationBarItem` (80dp).
- Safe areas: `viewport-fit=cover` in `app.html`, `Scaffold safeAreas`, plus `env(safe-area-inset-bottom)` on fixed overlays.

## Motion

- MD3 component motion only (ripple, dialog/sheet/nav transitions). Svelte `transition:fade` for transient banners, <=200ms.
- `prefers-reduced-motion` honoured by `material/styles/base-elements`.

## Components (all verified on md3.io `.md` pages)

`Scaffold`, `AppBar`, `NavigationBar`, `NavigationBarItem`, `NavigationRail`, `NavigationRailItem`, `IconButton`, `Menu`, `MenuItem`, `Button`, `Card`, `List`, `ListItem`, `TextField`, `Select`, `SelectOption`, `Checkbox`, `Dialog`, `Progress`, `LoadingIndicator`, `Snackbar`, `Chips`, `Chip`, `Divider`, `Badge`.

`Sparkline.svelte` is a small bespoke SVG chart (no MD3 chart primitive exists); it uses M3 colour roles.

## State commitments

Every route renders explicit loading, empty, error (with retry text), disabled, success and offline states:
- Dashboard: connecting / live / reconnecting / offline cached snapshot, empty before first sample, pairing prompt before token.
- Files: loading via `LoadingIndicator`, empty folder, root errors, read-only disabled upload/trash, success snackbar, transfer journal.
- Terminal: idle / connecting / live / disconnected / ended / error (`control_required` guidance), key bar disabled when not live.
- Power: no-control-scope disabled banner, typed-confirm dialog validation, busy progress, success/error result.
- Speed test: running progress with elapsed time, unavailable, no-result empty, error, result display.
- Pair: stage badge, field validation text linked to supporting text, pending poll, enabled, dead.
- Devices: loading, empty, error, revoke dialog confirmation, success notice.
- Settings: agent probe loading, validation error, SFTP drift warning, local-save success.

Current destination: MD3 filled pill active indicator (shape + fill) plus `aria-current="page"` set by `material`'s `updateSelection`, and bold active label weight.
