# Changelog

## 0.3.0

- Enable text selection & copying in Book Reader View (single-page and double-page).
- Add PDF-style quick annotations across **both Book Reader View and Obsidian Reading View**:
  - Collapsible top brush toolbar (`Browse / Highlight / Underline / Note` + plain pencil wash and 6 mineral colors)
  - Selection floating toolbar (`Copy / Highlight / Underline / Note / Remove`)
  - Selection & existing-mark right-click context menu (`Copy / Highlights / Underline / Add Note / Edit Note / Delete Note`)
  - Inline note popover syncing standard Markdown footnotes (`[^r-N]`) for Tufte sidenotes and Book Reader footnote popovers
- Single-page Book Reader background: remove opaque white frame/border/shadow in favor of continuous paper veil blending.
- Fix Windows TOC card & left-edge rail styling: raise button specificity above Obsidian's `button:not(.clickable-icon)` / `button:hover` so ticks and TOC items stay crisp and borderless, wrap long heading labels cleanly without horizontal scrollbars, and replace `scrollbar-width: thin` with subtle hairline WebKit scrollbars.
- Fix Reading View footnote `data-footref` resolution and DOM cache invalidation so newly inserted annotations (`[^r-N]`) never collide with existing numeric footnotes (`[^1]`).

## 0.1.1

- Adopt the declarative settings API so settings appear in Obsidian's settings search; drop deprecated `setDynamicTooltip`.
- Use Obsidian's `createEl`/`setCssProps` DOM helpers instead of direct element and style assignment.
- Attest release assets from GitHub Actions.

## 0.1.0

- Living 24 fps WebGL2 meadow (grass, creek, night stars) beneath the Waitforit veil; pauses when hidden or under reduced motion.
- `Toggle focus mode` and `Toggle meadow landscape` commands.
- Settings: enable meadow, frame-rate cap, grass density, wind strength.
- Offline unit tests and headless Chrome WebGL2 tests; verified in Obsidian 1.15.
