# Waitforit Companion

- Verify plugin: `npm run lint && npm run lint:self-test && npm run build && npm run lint:css && npm run test:unit && npm run test:webgl`
- Build & sync to `../obsidian-waitforit-theme/test-vault`: `npm run build`
- Source: `src/` (`reader/`, `editor/`, `meadow/`, `export/`, `styles/`)
- Automated gates: `scripts/lint.mjs`, `test/*.test.mjs`, `scripts/test-e2e.mjs`
- Roadmap (Theme + Companion): `../obsidian-waitforit-theme/ROADMAP.md`

## Community review lessons (0.6.1 scan failure)

Each item is enforced by `scripts/lint.mjs` and covered by `npm run lint:self-test`. Add a rule + self-test case for every new scan finding.

- No dynamic `<style>`/`<link>` elements → ship CSS in `styles.css`; use classes or `setCssProps` for runtime values.
- No `globalThis` → use `window`/`activeWindow` (guard `typeof window` for Node unit tests).
- Release asset dir holds only `manifest.json`, `main.js`, `styles.css`; checksums go to `dist/release/<tag>.SHA256SUMS.txt`.
- Before publishing: use "Review branch" on community.obsidian.md/account/plugins/waitforit-companion.
