<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/logo-light.svg">
  <img alt="Waitforit Companion 徽章" src="./assets/logo-light.svg" width="96">
</picture>

# Waitforit Companion

**[Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) 主题官方伴侣插件 —— 提供分栏翻书阅读器、波浪刻度目录、PDF 级划词批注、自动 Tufte 边注、双语字体预设与 24 fps WebGL2 昼夜草地底景。**

[English](./README.md) | 简体中文

[![Release](https://img.shields.io/github/v/release/Lan-zk/obsidian-waitforit-companion?style=flat-square&color=191816)](https://github.com/Lan-zk/obsidian-waitforit-companion/releases)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.14%2B-191816?style=flat-square)](https://obsidian.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-191816?style=flat-square)](./LICENSE)

</div>

---

## 简介

**Waitforit Companion** 为 Obsidian（`1.14+`）提供与 Waitforit 纸墨美学一脉相承的交互式阅读、目录导航、划词标注与环境动效能力。配合 [Waitforit](https://github.com/Lan-zk/obsidian-waitforit-theme) 主题可获得最佳一体体验，同时内置 `--wf-*` 兜底设计令牌，在任意其他主题下也能优雅降级运行。

## 核心功能

- **虚拟合编书籍（Virtual Book）**
  - 可将文件夹或 MOC 索引笔记作为一本连续书籍打开（`将文件夹合编为书籍阅读` / `将双链笔记合编为虚拟书籍阅读`），自动复用跨文件目录、全局进度、搜索、批注总览与整册书摘导出；阅读进度以 `moc:` / `folder:` 标识持久化。
- **分栏翻书阅读器（Book Reader）**
  - 通过命令面板（`切换当前笔记的翻书阅读视图`）、文件右键菜单或笔记顶栏按钮（`以书籍方式阅读`），将任意 Markdown 笔记切换为 CSS 多栏分页的单页（`1P`）或双页对开（`2P`）阅读视图。
  - 支持可选物理翻页动效（支持边角拖拽的**仿真卷页**或**封面平推**）、后台章节预渲染、文本锚点精确复原、按文件持久化续读进度、跨章检索（`Mod+F`）、页内脚注浮层、双链内跳历史栈，以及触屏双指缩放与滑动翻页。
  - 内置 `Aa` 外观面板（字号倍率、`自动 / 单页 / 双页`版式、翻页质感、动画开关）、底栏进度拖拽条、显式书签、剩余阅读时间估算、**PaperLightbox** 图文/Mermaid 查看器，以及书末**版记（Colophon）**与**关联提及**。
- **独立多格式书架与续读**
  - 在独立书架页面中管理与浏览 Markdown 笔记、文件夹、MOC 合编书籍以及 PDF、EPUB、TXT 文件（`打开书架`），支持自定义主题分类、切换「默认 / 封面 / 书脊」视图与「浅木 / 深木 / 极简」搁板样式、右侧书籍详情（简介 / 目录 / 编辑）以及桌面端 / iPad / 手机端自适应布局，也可一键回到上次阅读（`继续上次阅读`）。
- **边缘波浪刻度目录（Markdown 与翻书阅读器同步）**
  - 在普通 Markdown 笔记与翻书阅读器边缘显示不抢占正文的层级刻度尺（保留 `H1`–`H3+` 与章节长度差异，并区分已读/当前/未读明暗进度），支持统一配置放置在**左侧**（默认）、**右侧**或**隐藏**（完全关闭）。
  - 鼠标滑过刻度尺时触发合成层近邻波浪缩放，并在刻度右侧贴合弹出**跟手章节正文预览卡**（展示标题、节下 2–3 行摘录与「展开完整目录」入口）；点击刻度或预览卡即可平滑跳转，也可展开完整层级目录并固定。
  - 针对超长文档内置边界防护：超过 64 个标题时自动分桶降采样并优先保留浅层主标题、悬停时仅按需扫描目标标题后 18 行提取摘录、完整列表启用 `content-visibility: auto`，并在 `E-Ink` 或系统减弱动效下自动收束动画。
- **阅读与翻书标注系统**
  - 在阅读视图与翻书视图中支持划词工具栏、顶部可折叠画笔工具栏（`浏览 / 荧光笔 / 下划线 / 批注`，含素墨淡晕与六色矿物墨）以及右键菜单。
  - 所有高亮、下划线（`<u>`）与批注直接回写标准 Markdown 文本与脚注（`[^r-N]`），提供**批注总览抽屉**（支持虚拟合编按文件分组）及**书摘 / 摘录导出**。
- **自动 Tufte 编号边注与实时预览执笔**
  - 自动将阅读视图中的标准 Markdown `[^1]` 脚注转为带编号的 Tufte 边注（宽屏浮于右侧边栏，窄屏收束为点击开关），并在 Live Preview 非激活行提供轻量旁注提示（`.wf-lp-fn-aside`）。
  - 支持在实时预览中快捷插入编号边注与 `[!margin]` 边注块、**右侧双链对照参考卡片**（`将双链笔记摘录固定到右侧边注道`），以及可选的**打字机居中滚动**与**段落柔光聚焦**。
- **精排 HTML 书页导出**
  - 将单篇笔记或整本虚拟书籍导出为可离线阅读、打印友好的单文件 HTML5（`导出精排 HTML 书页`），内嵌纸墨 CSS、Tufte 边注、深色模式、目录导航、内联本地图片与文末批注附录。
- **24 fps WebGL2 草地底景与滚动边缘渐隐**
  - 在正文背景中呈现随昼夜变化的草地与溪流。WebGL2 动画默认以 24 fps 运行，也可设为 12 fps。窗口隐藏、系统开启减弱动态效果或进入 E-Ink 模式时，动画会自动暂停。
  - 支持为可滚动 Markdown 视图开启复用 `--wf-veil-rgb` 的顶底柔和渐隐。
- **中英文字体与界面语言**
  - 界面随 Obsidian 在英语与简体中文之间切换。可分别设置西文正文、中文正文和边注字体，并检查本地字体是否可用。
- **专注模式**
  - 一键隐藏功能带、侧栏、状态栏与视图标题栏，打造无干扰阅读写作空间。

## 命令与快捷键

### 命令面板

| 命令名称（中文 / English） | 说明 |
| :--- | :--- |
| `切换当前笔记的翻书阅读视图` / `Toggle book reader for current note` | 在普通笔记与翻书阅读器之间切换 |
| `切换翻书阅读器目录` / `Toggle book reader table of contents` | 打开或关闭翻书视图的居中完整目录 |
| `在翻书阅读器内搜索` / `Search inside book reader` | 呼出翻书跨章检索栏（`Mod+F`） |
| `切换翻书单页 / 双页版式` / `Toggle book reader single or two-page layout` | 切换 `1P` 单页与 `2P` 双页对开 |
| `切换 Markdown 笔记目录` / `Toggle Markdown table of contents` | 打开或关闭普通笔记的完整目录弹窗 |
| `展开 / 收起阅读标注工具栏` / `Toggle reading annotation toolbar` | 切换阅读视图 / 翻书视图顶部画笔栏 |
| `打开 / 关闭批注总览抽屉` / `Toggle annotations index drawer` | 打开或关闭批注总览抽屉 |
| `导出当前文档的批注书摘笔记` / `Export annotations digest note` | 导出当前笔记或虚拟书籍的 Markdown 书摘 |
| `将当前选中文本保存为书摘` / `Save selection as excerpt` | 将选中段落追加保存为摘录 |
| `打开书架` / `Open bookshelf` | 打开独立多格式书架页面 |
| `继续上次阅读` / `Continue last reading` | 直接打开最近一次阅读的书籍 |
| `在当前页添加 / 移除书签` / `Toggle bookmark on current page` | 在当前翻书页添加或移除书签 |
| `将当前笔记作为虚拟合编书籍打开（MOC）` / `Open current note as a virtual book (MOC)` | 将双链索引笔记合编为虚拟书籍打开 |
| `导出精排 HTML 书页` / `Export editorial HTML book` | 导出当前笔记或虚拟书籍为独立 HTML5 页面 |
| `在光标处插入编号边注（脚注）` / `Insert sidenote footnote at cursor` | 在实时预览中插入不冲突的 `[^r-N]` 边注 |
| `在光标处插入边注块 [!margin]` / `Insert margin callout` | 插入无边框 `[!margin]` 边注块 |
| `将双链笔记摘录固定到右侧边注道` / `Pin linked note excerpt in margin` | 在右侧边注道固定双链笔记摘要卡片 |
| `切换打字机居中滚动` / `Toggle typewriter scrolling` | 开关编辑器打字机居中滚动 |
| `切换段落柔光聚焦` / `Toggle paragraph focus` | 柔和淡化当前段落以外的编辑区内容 |
| `切换自动编号边注` / `Toggle automatic sidenotes` | 开关阅读视图 `[^1]` 自动转 Tufte 边注 |
| `切换滚动边缘渐隐` / `Toggle scroll edge fade` | 开关 Markdown 视口顶底柔和渐隐 |
| `切换专注模式` / `Toggle focus mode` | 隐藏工作区边缘组件进入纯阅读写作态 |
| `切换草地风景画布` / `Toggle meadow landscape` | 开关 WebGL2 昼夜草地背景 |

### 翻书阅读器快捷键

| 按键 | 功能 |
| :--- | :--- |
| `ArrowRight` / `PageDown` / `Space` / `d` | 下一页 |
| `ArrowLeft` / `PageUp` / `Shift+Space` / `a` | 上一页 |
| `t` | 切换居中完整目录 |
| `Mod+F` | 跨章搜索 |
| `Backspace` / `Alt+ArrowLeft` | 回到上一个阅读位置 |
| `Alt+ArrowRight` | 前往下一个阅读位置 |
| `Mod+=` / `Mod+-` | 放大 / 缩小字号 |
| `Mod+B` | 添加或移除当前页的书签 |
| `Home` / `End` | 跳到整本书的首页 / 末页 |
| `Escape` | 关闭当前浮层或退出翻书视图返回笔记 |

## 设置项一览

在 **设置 → Waitforit Companion** 中可以按名称搜索这些选项。

- **草地背景** — 开关背景、帧率上限（24 或 12 fps）、草叶密度、风力强度和滚动边缘渐隐。
- **字体** — 分别选择西文正文、中文正文和边注的字体，支持自定义字体并检查本地是否可用。
- **阅读与边注** — 自动将脚注放到页边，并可隐藏文末对应的原脚注。
- **翻书阅读** — 自动、单页或双页版式，字号、翻页动画与样式，以及状态栏中的剩余阅读时间。
- **书架** — 选择默认、封面或书脊视图，以及浅木、深木或极简风格。可指定阅读文件夹，将其中的笔记显示在书架上。
- **目录与标注** — 侧边目录可放在左侧、右侧或隐藏。可开关阅读标注，并指定书摘和摘录的保存文件夹。
- **写作** — 在编辑器中启用打字机滚动或段落聚焦。

## 安装方式

### 方式一：社区插件 / BRAT 安装
1. 在 Obsidian 中打开 **设置 → 第三方插件 → 浏览**，搜索 **Waitforit Companion** 安装（或通过 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 添加 `Lan-zk/obsidian-waitforit-companion`）。
2. 启用 **Waitforit Companion**。

### 方式二：手动安装
1. 从最新 [GitHub Release](https://github.com/Lan-zk/obsidian-waitforit-companion/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 将上述三个文件放入 `<你的库目录>/.obsidian/plugins/waitforit-companion/`。
3. 刷新第三方插件列表并启用 **Waitforit Companion**。

> **环境要求**：Obsidian `1.14.0` 及以上版本（桌面端与移动端均兼容）。

## 本地开发与测试

```bash
npm install
npm test               # 代码审查 lint + self-test + tsc + 构建 + 单元测试 + 无头浏览器 WebGL2 测试
npm run build          # 类型检查、构建 main.js 并自动同步到 ../obsidian-waitforit-theme/test-vault
npm run release 0.5.0  # 在 dist/release/ 暂存 main.js、manifest.json、styles.css 与 SHA256SUMS.txt
```

## 致谢与开源协议

- `src/reader/` 中的多栏分页、按标题分块及防抖重排策略借鉴自 [obsidian-md-reader](https://github.com/mrrepac/obsidian-md-reader) 与 [obsidian-pagewise](https://github.com/ttangents/obsidian-pagewise)（均为 MIT 协议）。
- 基于 [MIT License](./LICENSE) 开源。
