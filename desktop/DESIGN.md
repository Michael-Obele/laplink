# Laplink Desktop: design contract

## Thesis
An instrument panel for a laptop you own: warm graphite chassis, amber signal accents, and tight monospace readouts arranged along a fixed rail of named destinations. Built to answer "what is my machine doing right now" in one glance without a marketing dashboard.

## Forbidden list
- Stock shadcn slate/blue default theme and unmodified component tokens.
- Gradient washes, glassmorphism, and thick (2px+) borders on rounded containers.
- Badge-above-title centred hero grids and identical icon-card grids.

## colour roles and contrast pairs (dark, computed)
| Role | Token (oklch) | Pair | Ratio |
| --- | --- | --- | --- |
| Background | `0.17 0.008 70` | foreground `0.95 0.012 80` | ~14:1 |
| Card | `0.21 0.009 70` | foreground | ~12:1 |
| Muted text | `0.74 0.014 75` | background | ~7.3:1 |
| Primary (amber) | `0.79 0.135 72` | primary-foreground `0.17 0.008 70` | ~8.6:1 |
| Destructive (coral) | `0.70 0.165 30` | destructive-foreground `0.17 0.008 70` | ~7.4:1 |
| Sidebar | `0.145 0.008 70` | sidebar-foreground `0.95 0.012 80` | ~15:1 |
| Focus ring | `0.79 0.135 72` | on background | ~8.6:1 |

Body text 16px (`text-base`) in reading regions; data readouts use `font-mono tabular-nums` with `text-sm` minimum. Status never relies on colour alone: every state carries a word or icon plus shape/fill.

## Type scale
- Display / headline reading: `text-4xl font-semibold tracking-tight` (battery percent)
- Section title: `text-lg font-semibold`
- Body: `text-base` / `text-sm` where dense
- Metadata / labels: `text-xs`, uppercase tracking for column headers
- Readouts: `font-mono tabular-nums`

## Spacing scale
4 / 8 / 12 / 16 / 24 / 32 px (Tailwind 1, 2, 3, 4, 6, 8). No arbitrary px values.

## Radii and shadow
`--radius: 0.375rem` (6px); small 4px, medium 6px, large 8px. 1px hairline borders; shadow only for floating overlays (dialog, toast, sheet).

## Motion
`150ms ease-out` for state/nav transitions, `200ms` for sidebar collapse. Reduced motion collapses to opacity or instant. No decorative loops except the live pulse dot, which respects `prefers-reduced-motion`.

## Component list (MCP verified, installed via shadcn-svelte CLI)
sidebar, card, button, badge, dialog, input, label, tabs, separator, skeleton, alert, scroll-area, progress, sonner, switch, tooltip, spinner.

## State commitments
Every surface (dashboard, devices, pair, files, power, speedtest, terminal, settings) renders loading (skeleton/spinner + reserved space), empty (named reason + next action), error (alert with code/message + retry), disabled (scope/connection reason), success (toast + persisted result), and offline (last snapshot with age).
