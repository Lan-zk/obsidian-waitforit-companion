# Changelog

## 0.8.1

### Fixes
- **Empty folder books**: Block empty folders from being added to the bookshelf or "Reading now" and surface a clear notice when attempting to open them.
- **Duplicate import prompt**: Detect already-imported EPUB/TXT books across all import folder layouts and prompt to open existing, import a copy anyway, or cancel.
- **TXT encoding validation**: Reject binary files and unreadable/mojibake text during TXT import with an explicit encoding error notice.
- **Aa popover anchoring**: Lock the horizontal anchor of the Aa typography popover so stepping font size up or down does not shift the panel sideways.
- **Unified footer page count**: Keep whole-book page numbering consistent across initial open and restart by aligning adaptive chapter targets and footer calculation.

## 0.8.0

- **Canvas Book Reader (`canvas:`)**: Open any `.canvas` file as a continuous book via `open-current-canvas-as-book`, the file context menu, or the Bookshelf (`Canvas` / `白板` badge & filtering). Nodes (`group`, `text`, `file`, `link`) are ordered topologically along directed edges with deterministic spatial tie-breaking (`y -> x -> id`).
- **AI `[1]` Citation & Link Marginalia**: Reading View automatically converts inline `[1]` / `[1, 2]` references backed by a `References` section into Tufte sidenotes (skipping code blocks, links, checkboxes, and footnotes). Optional quiet `Backlink marginalia` and `Outgoing link previews` (`toggle-link-marginalia`) surface cross-note context in the right margin, paired with `Resume reading notes` scroll restoration for long Markdown notes.
- **3-Tier Note Write Policy (`readonly` / `sidecar` / `inline`)**: New installations default to `Read only` (0 writes to existing Markdown files; annotations stored in plugin data and rendered via relocated text anchors with 100% 20-scenario matrix accuracy), while upgrades from older `data.json` preserve `Write to note`. Also supports `Sidecar file` (`<note>.annotations.md`), `migrate-note-write-policy` with automatic `data.json` backup, and removing the 300-record cap in vault-backed modes.
- **Build Slimming & Modularization**: Enabled esbuild minification and compressed `styles.css` (`main.js` 808 KiB → ~515 KB, `styles.css` ~122 KB) with bundle-size and parse-time (`<= 50 ms`) gates, and split `main.ts`, `navigation.ts`, `bookshelf-view.ts`, and `gestures.ts` into focused `< 900`-line modules.

## 0.7.0

- **Zen Mode (Desktop)**: Added per-window **Zen Mode** (`toggle-zen-mode`, `enter-zen-with-adjacent`, `zen-split-view`) with Waitforit's side Wave Ink-Rail TOC preserved, direct on-page Read/Edit, Typewriter, Paragraph Focus, Split View, Close Pane, and Exit controls, safe frameless macOS & Windows/Linux titlebar insets, ink-underline active toggles, Reading-to-Editing selected-sentence-end cursor anchoring, `Esc` priority unwinding, and clean workspace/sidebar restoration.
- **Typewriter & Paragraph Focus Upgrades**: Typewriter scrolling now centers only on real user text input/deletion and pauses cleanly on manual wheel/pointer scroll, multi-paragraph selection, in-note Find, or IME composition; inside Zen Mode both toggles stay session-scoped without mutating global settings.

## 0.6.2

- **Community scan fixes**: Replaced the runtime-injected `<style>` element in preset fallback with `setCssProps`, replaced `globalThis` with `window`, stopped shipping `SHA256SUMS.txt` as a release asset, and added lint rules plus self-tests for all three.

## 0.6.1

- **Bookshelf Removal & Context Menu**: Added a native right-click context menu on Bookshelf cards, 3D spines, and recent-reading tiles (open, pin/unpin recent, edit details, quick-switch shelf category, and remove/clear record), plus a confirmation modal (`RemoveFromShelfModal`) that prevents accidental deletion and clarifies that vault files are preserved.
- **Auto-Included Folder Awareness**: Detected notes auto-included from the configured bookshelf folder (`fromReadingFolder` / `hasRecord`) and surfaced clear guidance in the context menu, inspector, and confirmation modal; suppressed misleading "removed" notices when no record existed.
- **Scrollbars & Scroll Polish**: Unified companion overlay scrollbars with 0px-radius paper-and-ink hairlines (`overscroll-behavior: contain`), preserved Bookshelf main and inspector scroll positions across selection and async metadata resolution, added dynamic scroll-edge fade masks (`computeScrollEdgeState`), header scroll elevation, scroll-active tooltip suppression, and mobile/tablet horizontal snap ergonomics.

## 0.6.0

- **Offline E-Book Importer**: Added zero-dependency `.epub`, `.txt`, and `.fb2` → Vault Markdown conversion (`DecompressionStream('deflate-raw')`) with Bookshelf `+ Import book` and file context menu entries, configurable import folder (`Books` default) and file organization (`One folder per book` / `Group by author` / `Flat`), clean title normalization, and automatic HTML + chapter-end plain-text footnote promotion into standard `[^N]`.
- **Bookshelf Cover & Blurb Polish**: Added original cover rendering on shelf cards with a bottom paper-and-ink obi band (`title` + `format · progress`), clean prose blurb extraction filtering image links and metadata bullets, and `<dc:description>` / `<annotation>` frontmatter extraction.
- **Deep Reading & Knowledge Connections**: Added cross-book persisted EMA reading speed (`readingCpm`) for page-1 and Bookshelf remaining time, upgraded 2-column Markdown-rendered Linked Mentions with native `hover-link` preview & exact line jump, pop-out synced Focus Mode with persisted `sidebarPrev` and 2-step `Escape`, language-aware justify/hyphenation, and expanded `Aa` popover (`line-height`, `margins`, `justify`, `footnote mode`).
- **Writing, Theme Bridge & Reliability**: Added a Markdown view header quick toggle for typewriter scrolling, 6-preset Waitforit switcher, offline combined `publish.css` export, `WeakSet`-tracked Reading View Properties auto-collapse, WAI-ARIA `RovingTabStop` on annotation toolbar & reader status bar, whole-book `Home`/`End` + `Backspace`/`Mod+=/−`/`Mod+B` shortcuts, `.print` sidenote guard, serialized `vault.process` excerpt saving, strict `normalizeSettings`, and standalone fallback Chromium E2E tests.

## 0.5.0

- Redesigned **Bookshelf view** with a unified single-row header, compact Continue Reading hero strip, Book Details TOC chapter jump, and a 2-column phone cover grid; moved display mode (`Default` / `Cover` / `Spine`) and shelf style (`Light wood` / `Dark wood` / `Minimal`) into plugin Settings.
- Added full shelf category management (`ManageShelvesModal` for create, rename, delete, and reorder) plus quick-create and category management actions directly from the Bookshelf filter bar and Book Details Edit panel.
- Fixed spine color swatches rendering blank under Obsidian's `button:not(.clickable-icon)` specificity (`.wf-bookshelf-view button.wf-bs-swatch`), added live cover/spine color preview while editing, and added regression coverage in `scripts/tests/bookshelf.mjs`.
- Elevated no-cover typographic book covers to three artisanal editorial binding styles (Clothband, Inset Frame, Folio Seal) with warm paper depth, headband accent, spine crease, and dark-mode fidelity.
- Unified Reader overlays, added ink-rail modal backdrop, polished annotations drawer keyboard/accessibility interactions, refined lightbox touch/focus handling, and consolidated Settings hierarchy.

## 0.4.2

- Fixed iOS/iPad WKWebView auto-zoom on Bookshelf search, detail edit fields, and picker inputs by setting `font-size: 16px` under `body.is-mobile` (`src/styles/_bookshelf.scss`).
- Added a standalone + Waitforit Theme Chromium E2E suite for Bookshelf (`scripts/tests/bookshelf.mjs`) with hostile Obsidian `button:not(.clickable-icon)` baselines and mobile `>= 16px` input checks, plus macOS frameless left-ribbon hit-test (`scripts/tests/meadow.mjs`) and packed virtual-book two-page spread probes (`scripts/tests/reader-pagination.mjs`).
- Added historical Obsidian/cross-platform/privacy lints (`scripts/lint.mjs`, verified by 19 self-test cases in `scripts/lint-self-test.mjs`): banning `@layer`, raw `100vh`, `scrollbar-width: thin`, unscoped `.workspace > position: relative`, mobile `> .view-header position: relative`, network calls/`console.log`, and awkward Chinese UI terms.
- Added a minimal root `AGENTS.md` after blinded ablation evaluation.

## 0.4.1

- Fixed the left ribbon's top button ("Open bookshelf") losing hover and click interaction when Meadow is enabled on macOS frameless windows (`src/styles/_meadow.scss`: kept `.workspace-ribbon` at `position: static` with `z-index: 1` so Obsidian's `.workspace-ribbon.mod-left::before` drag strip stays anchored to the 40px titlebar).
- Packed consecutive short Markdown notes in folder/MOC virtual books into continuous multi-section chapters (`ChapterSection` + `.wf-book-section` with `break-before: column`) so two-page spreads populate both left and right columns without blank half-pages, while preserving per-file TOC, footnotes, annotations, internal links, and return-to-note targeting.

## 0.4.0

- Added standalone multi-format **Bookshelf view** (`waitforit-bookshelf`): supports Markdown notes, folders, MOC collections, PDF, EPUB, and TXT files; user-defined thematic shelf categories; switchable Default / Cover / Spine views and Light wood / Dark wood / Minimal shelf styles; slide-over Book Details panel (About / Table of Contents / Edit); and responsive Desktop / iPad / Phone layouts.
- Added **virtual multi-note books** (`VirtualBookSource`): open a MOC index note (`moc:<path>`) or a folder (`folder:<path>`) as one continuous book with ordered wikilink parsing, `order` frontmatter sorting, cross-file TOC/search/annotations, and whole-book digest export; reading positions persist under the same namespaced ids.
- Added book-end **linked mentions** from `metadataCache.resolvedLinks` with hairline comparison cards, and an optional **remaining reading time** estimate in the reader status bar (filters seeks and idle gaps).
- Added Reader **Annotations Index drawer** with per-file grouping for virtual books, inline note edit/delete against standard Markdown, plus explicit bookmarks, progress scrubber, `Aa` appearance popover (font size / page layout / page-turn style / animation), **PaperLightbox** media viewer, colophon, and whole-book digest export.
- Added Live Preview **marginalia authoring** (`insert-sidenote-footnote`, `insert-margin-callout`), opt-in typewriter scrolling, paragraph focus, weighted ink-rail ticks with unified **Left / Right / Hidden** position setting, and **pinned linked-note reference cards** in the outer margin.
- Added **editorial HTML book export** (`Export editorial HTML book`): one standalone print-ready page with inline paper CSS, per-chapter rendering, and an annotations appendix.
- Refined Simplified Chinese UI copy across commands, settings, and views for clearer, more natural phrasing (`src/i18n.ts`).
- Storage schema v2: `schemaVersion: 2` with a 300-entry LRU and debounced writes; legacy `_readingPositions` migrates losslessly into `books` keyed by `file:` / `moc:` / `folder:`.
- Split the Chromium regression into 4 scenario suites (`scripts/test-e2e.mjs` + `scripts/tests/`) and added `scripts/bench.mjs` (100k/500k CJK split & search, 8×60k virtual-book load, 60-page play/cancel leak baselines).

## 0.3.4

- Removed the redundant `"翻书阅读器"` pane header text and `"书籍："` tab prefix from `BookReaderView`, refreshing leaf headers on open/rename and placing bottom status-bar tooltips above the bar (`data-tooltip-position="top"`).
- Removed the duplicate floating `"标注"` button (`.wf-anno-collapse-tab`) in favor of the top pane header `highlighter` action across both Book Reader and Markdown Reading View (with active visual state and deduplicated native `title` tooltips).
- Polished page-turn animations (`curl` and `cover`): aligned turn layer height with `.wf-reader-stage` to eliminate 80px column re-pagination jumps, removed background/spine start-end flashes, switched to a gentler S-curve with calmer pacing, and synced start/end frames.
- Added `WheelTurnDetector` to filter macOS trackpad inertia tails and jitter so each swipe reliably turns a single page.

## 0.3.3

- Excluded `.workspace-drawer`, `.workspace-drawer-backdrop`, and `.mobile-navbar` from `.workspace > :not(...)` `position: relative; z-index: 1` so mobile sidebars stay `position: fixed` overlays without crushing the active note or dimming drawer text.
- Isolated mid-screen touch and pointer gestures inside `BookReaderView` on mobile (`OS_EDGE_GUARD_PX = 28`) so horizontal page-turn swipes do not trigger Obsidian's left/right drawer slide-out, and cached `stageRect` during touch curl dragging.
- Aligned mobile Reading View scroll-edge fades (`right: 0; height: 36px;`) and added standalone mobile `.view-header` `z-index` guard.

## 0.3.2

- Fixed Book Reader mobile layout: added `.mobile-navbar` / `.is-floating-nav` bottom clearance, preserved mobile floating `.view-header` positioning, added a mobile/narrow status-bar TOC button, and hid the non-applicable 1P/2P layout toggle on narrow screens.
- Fixed narrow-screen TOC modal pin button hiding the entire TOC (`setPinned` guard + CSS hide on `< 50rem` / mobile).
- Fixed `.wf-anno-collapse-tab[hidden]` CSS specificity so the "Annotate" tab hides properly when the toolbar or search bar is open, and prevented outside-popover touch taps from accidentally turning Book Reader pages.
- Added live interactive diagonal corner-curl tracking on touch swipes (`curl` mode) and smooth non-replaying swipe completion (`cover` mode), plus mobile debounced Pen Mode selection evaluation.
- Improved iOS WKWebView ergonomics: `16px` mobile input/textarea font size (preventing auto-zoom), `visualViewport` keyboard offset (`--wf-kb-offset`) for bottom note sheets, larger mobile annotation buttons/swatches and footnote hit areas, and widened phone Veil protection.
- Fixed Meadow overriding user CJK/Latin prose font presets (`styles.css`), and added mobile low-power Meadow mode (`12fps` cap, `2x` MSAA, active-mode-only rendering).

## 0.3.1

- Upgrade left-edge ink-rail Table of Contents across **both Markdown views and Book Reader View** with ChatGPT-style Dock proximity waves (compositor-only `scaleX` + `opacity`, disabled in `body.e-ink` and `prefers-reduced-motion`).
- Add clamped section-excerpt hover preview card (`.wf-md-toc-preview`) tracking the hovered tick vertically with a 2–3 line excerpt and quick "Show full table of contents" toggle into the full editorial directory card.
- Add ultra-long Markdown safeguards: 64-bucket hierarchical tick downsampling (`buildRailTicks`), bounded 18-line lazy excerpt extraction (`extractSectionExcerpt`), `content-visibility: auto` on full directory rows, and progress brightness states (`is-past` / `is-active` / `is-hovered`).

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
