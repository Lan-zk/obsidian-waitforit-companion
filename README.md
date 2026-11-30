# Waitforit Companion

Companion plugin for the [Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) Obsidian theme.

- **Living meadow** — a 24 fps WebGL2 grass-and-creek landscape drawn beneath the centered paper veil. Only the active light or dark canvas is animated. It pauses when the window is hidden, under `prefers-reduced-motion`, or in e-ink mode.
- **Focus mode** — command `Toggle focus mode` hides ribbon, sidebars, status bar and view header.
- **Footnote sidenotes** (planned for 0.2.0) — standard `[^1]` footnotes aligned as numbered Tufte sidenotes.

Works best with the Waitforit theme, and degrades gracefully with any other theme (it ships fallback `--wf-*` variables).

## Install

Copy `main.js`, `manifest.json` and `styles.css` from a release into `<vault>/.obsidian/plugins/waitforit-companion/`, then enable the plugin.

## Development

```bash
npm install
npm test        # type-check, build, unit tests, headless WebGL2 tests
```

`npm run build` also syncs the build into the sibling `obsidian-waitforit-theme/test-vault`.

## License

MIT
