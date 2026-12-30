# laplink: agent instructions

Detected stack: Svelte, SvelteKit. Package manager: Bun. Linter: `desktop/` uses ESLint + `@shadcn/lint` via `bun run lint`; `controller/` and `agent/` have no linter. Update this header when the stack changes.

<!-- shadcn-lint:start (managed block: keep in sync with AI-Plans/.agents/skills/shadcn-lint/SKILL.md) -->
## Design-system lint (@shadcn/lint)

- Enforced by the `shadcn-lint` skill: load it before setting up or configuring `@shadcn/lint`, and read `docs/agent/shadcn-lint.md` when present.
- `@shadcn/lint` is already installed in `desktop/` with ESLint, `@typescript-eslint/parser` and `svelte-eslint-parser` (`eslint.config.js`, rules: `no-arbitrary-values`, `no-raw-colors`, `no-unknown-classes`). For any other UI directory with no linter, follow that skill to register the plugin without replacing an existing linter. Svelte/Vue projects with no linter get ESLint + `svelte-eslint-parser`, because Oxlint reads only `<script>` blocks and misses markup classes.
- After UI changes, run the project lint command (`bun run lint` in Bun projects) and fix every `@shadcn/lint` error. Follow the suggested alternative (size prop, theme token, spacing on the parent); do not suppress a rule without stating the design reason.
<!-- shadcn-lint:end -->
