<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/logo-light.svg">
  <img alt="Waitforit Companion Emblem" src="./assets/logo-light.svg" width="96">
</picture>

# Waitforit Companion

**Companion Obsidian plugin for the [Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) theme — bringing a paginated Book Reader, wave ink-rail outline, PDF-style reading annotations, automatic Tufte sidenotes, bilingual typography presets, and a 24 fps WebGL2 Meadow.**

English | [简体中文](./README-zh.md)

[![Release](https://img.shields.io/github/v/release/Lan-zk/obsidian-waitforit-companion?style=flat-square&color=191816)](https://github.com/Lan-zk/obsidian-waitforit-companion/releases)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.14%2B-191816?style=flat-square)](https://obsidian.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-191816?style=flat-square)](./LICENSE)

</div>

---

## Font, Focus & E-Ink Priority

Companion never overrides Waitforit's own voice unless you explicitly pick a non-`default` preset in its settings: `default` keeps the theme's ET Book + Songti/Kaiti stack, while any custom Latin/CJK/marginalia preset overrides only that voice. Focus mode, typewriter scrolling, and paragraph focus are opt-in commands, and all shader/motion effects step back under `body.e-ink` or `prefers-reduced-motion: reduce`.

## Overview

**Waitforit Companion** extends Obsidian (`1.14+`) with interactive reading, annotation, navigation, and atmospheric features crafted to match Waitforit's paper-and-ink design language. While designed alongside the [Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) theme, it ships built-in `--wf-*` fallback variables and degrades gracefully on any other Obsidian theme.

## Features

- **Virtual Multi-Note Books**
  - Open a folder or a MOC index note as one continuous book (`Read folder as a book` / `Read linked notes as a virtual book`), with cross-file TOC, global progress, search, annotations, and one combined digest note; reading positions persist under `moc:` / `folder:` ids.
- **Paginated Book Reader**
  - Lays out Markdown notes into CSS column-paginated single-page (`1P`) or two-page (`2P`) spreads via command (`Toggle book reader for current note`), file context menu, or the note header button (`Read as a book`).
  - Supports selectable physical page-turn animations (**Realistic page curl** with corner drag or **Paper cover slide**), background chapter prefetching, text-anchor position restoration, per-file reading progress persistence, cross-chapter search (`Mod+F`), inline footnote popovers, continuous internal-link history, and touch pinch-zoom / swipe gestures.
- **Left-Edge Wave Ink-Rail Outline (Markdown & Book Reader)**
  - Displays a quiet left-edge hierarchical heading rail (`H1`–`H3+` tick lengths) with past/current/upcoming progress contrast in both Markdown notes and Book Reader View.
  - Hovering triggers a compositor-only Dock-style proximity wave and a clamped floating section preview card showing the heading + 2–3 line excerpt; click any tick/preview to jump, or switch to the full editorial directory card (pinned or modal).
  - Safeguarded for ultra-long notes via 64-bucket hierarchical tick downsampling, bounded 18-line lazy excerpt extraction, `content-visibility: auto` list rows, and automatic motion collapse under E-Ink / `prefers-reduced-motion`.
- **PDF-Style Reading & Book Annotations**
  - Select text in Reading View or Book Reader to highlight (plain pencil wash or 6 mineral colors), underline (`<u>`), or attach inline notes synced directly to standard Markdown footnotes (`[^r-N]`).
  - Includes a collapsible top brush toolbar (`Browse / Highlight / Underline / Note`), floating selection toolbar, right-click context menu, and inline note popover.
- **Automatic Tufte Sidenotes**
  - Converts standard Markdown `[^1]` footnotes in Reading View into numbered Tufte sidenotes (floating into the outer right margin on wide panes, interactive inline toggles elsewhere), plus lightweight Live Preview margin previews (`wf-lp-fn-aside`) on inactive editor lines.
- **Living WebGL2 Meadow & Scroll Edge Fade**
  - Renders a 24 fps (or 12 fps) procedural WebGL2 grass-and-creek landscape beneath the centered paper veil, automatically pausing when hidden, under `prefers-reduced-motion`, or in E-Ink mode.
  - Optional top and bottom scroll edge fades on Markdown panes reusing `--wf-veil-rgb`.
- **Bilingual Typography & Interface (`EN / 中文`)**
  - Automatically follows Obsidian's UI language in English and Simplified Chinese, with independent Latin prose, CJK prose, and marginalia/italic font presets plus local font availability detection.
- **Focus Mode**
  - Hides ribbon, sidebars, status bar, and view header for distraction-free reading and writing.

## Commands & Shortcuts

### Obsidian Command Palette

| Command | Description |
| :--- | :--- |
| `Toggle book reader for current note` | Switch the active Markdown note into or out of Book Reader View |
| `Toggle book reader table of contents` | Open or close the full modal directory inside Book Reader |
| `Search inside book reader` | Open cross-chapter search in Book Reader (`Mod+F`) |
| `Toggle book reader single or two-page layout` | Toggle between `1P` and `2P` spread layout |
| `Toggle Markdown table of contents` | Open or close the full directory modal in Markdown views |
| `Toggle reading annotation toolbar` | Expand or collapse the top brush bar in Reading View / Book Reader |
| `Toggle automatic sidenotes` | Enable or disable automatic `[^1]` → Tufte sidenote conversion |
| `Toggle scroll edge fade` | Enable or disable top/bottom scroll veil fades |
| `Toggle focus mode` | Hide workspace chrome (ribbon, sidebars, status bar, header) |
| `Toggle meadow landscape` | Enable or disable the 24 fps WebGL2 Meadow backdrop |

### Book Reader Shortcuts

| Key | Action |
| :--- | :--- |
| `ArrowRight` / `PageDown` / `Space` / `d` | Next page |
| `ArrowLeft` / `PageUp` / `Shift+Space` / `a` | Previous page |
| `t` | Toggle full Table of Contents modal |
| `Mod+F` | Search across chapters |
| `Alt+ArrowLeft` / `Alt+ArrowRight` | Navigate internal-link reading history |
| `Home` / `End` | Jump to first / last page |
| `Escape` | Close active overlay or return to note |

## Settings Overview

All options are grouped in **Settings → Waitforit Companion** with full Obsidian settings-search support:
- **Meadow Landscape**: Enable backdrop, frame-rate cap (`24 fps` / `12 fps`), grass density, wind strength.
- **Reading & Sidenotes**: Scroll edge fade, automatic `[^1]` Tufte sidenotes, hide floated bottom footnotes.
- **Typography**: Independent Latin, CJK prose, and marginalia/italic font presets with custom local stack detection.
- **Book Reading**: Page mode (`Auto` / `Always one page` / `Always two pages`), font scale, page-turn animation toggle, page-turn style (`Realistic page curl` / `Paper cover slide`).
- **Markdown Outline & Annotations**: Left-edge heading rail toggle, reading & book annotations toggle.

## Installation

### Option 1: Obsidian Community Plugins / BRAT
1. Open **Settings → Community plugins → Browse** and search for **Waitforit Companion** (or install via [BRAT](https://github.com/TfTHacker/obsidian42-brat) using `Lan-zk/obsidian-waitforit-companion`).
2. Enable **Waitforit Companion**.

### Option 2: Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/Lan-zk/obsidian-waitforit-companion/releases).
2. Place all three files into `<YourVault>/.obsidian/plugins/waitforit-companion/`.
3. Reload community plugins and enable **Waitforit Companion**.

> **Requirement**: Obsidian `1.14.0` or newer (desktop and mobile supported).

## Development

```bash
npm install
npm test           # lint + lint:self-test + tsc + esbuild + unit tests + headless WebGL2 tests
npm run build      # Type-check, build main.js, and sync artifacts to ../obsidian-waitforit-theme/test-vault
npm run release 0.3.1  # Stage main.js, manifest.json, styles.css, and SHA256SUMS.txt in dist/release/
```

## Credits & License

- Column pagination, heading-packed render blocks, and debounced relayout strategy in `src/reader/` draw architectural inspiration from [obsidian-md-reader](https://github.com/mrrepac/obsidian-md-reader) and [obsidian-pagewise](https://github.com/ttangents/obsidian-pagewise) (both MIT).
- Released under the [MIT License](./LICENSE).
