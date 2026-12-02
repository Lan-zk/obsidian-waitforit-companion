# Waitforit Companion

Companion plugin for the [Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) Obsidian theme.

- **Living meadow** — a 24 fps WebGL2 grass-and-creek landscape drawn beneath the centered paper veil. Only the active light or dark canvas is animated. It pauses when the window is hidden, under `prefers-reduced-motion`, or in e-ink mode.
- **Scroll edge fade** — toggleable top and bottom veil fades on scrollable Markdown panes (`Toggle scroll edge fade`), reusing `--wf-veil-rgb` and disabling automatically in e-ink, no-veil, or print mode.
- **Book reader** — command `Toggle book reader for current note`, file menu, or header button (`Read as a book`) lays out notes as column-paginated single-page or two-page spreads (`1P` / `2P` toggle), with selectable physical page-turn animations (`Realistic page curl` with corner drag or `Paper cover slide`), left-edge ink-rail TOC synced with reading progress, top-right cross-chapter search (`Mod+F`), inline footnote popovers, text-anchor position restore, per-file reading progress persistence, continuous internal-link history, background chapter prefetch, and touch pinch-zoom + swipe gestures.
- **Markdown outline rail** — quiet left-edge heading tick rail (`Toggle Markdown table of contents`) matching Book Reader navigation with hover preview, pin mode, and centered modal fallback on narrow panes.
- **Bilingual typography & i18n** — automatic English / Simplified Chinese interface matching Obsidian's language setting, plus independent English/Latin, Chinese prose, and marginalia/italic font presets and custom local font detection.
- **Tufte sidenotes** — automatically converts standard Markdown `[^1]` footnotes in reading view into numbered Tufte sidenotes (floating in the outer right margin on wide panes, inline click toggles elsewhere) with command `Toggle automatic sidenotes`, plus non-intrusive Live Preview margin footnote previews (`wf-lp-fn-aside`) on inactive editor lines.
- **Focus mode** — command `Toggle focus mode` hides ribbon, sidebars, status bar and view header.

Works best with the Waitforit theme, and degrades gracefully with any other theme (it ships fallback `--wf-*` variables).

## Install

Copy `main.js`, `manifest.json` and `styles.css` from a release into `<vault>/.obsidian/plugins/waitforit-companion/`, then enable the plugin.

## Development

```bash
npm install
npm test        # type-check, build, unit tests, headless WebGL2 tests
```

`npm run build` also syncs the build into the sibling `obsidian-waitforit-theme/test-vault`.

## Credits & License

Pagination and relayout strategy in `src/reader/` draws architectural inspiration from `obsidian-md-reader` and `obsidian-pagewise` (both MIT).

MIT
