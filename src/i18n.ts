/**
 * Lightweight bilingual localization (English & Simplified Chinese) that follows
 * Obsidian's active interface language setting automatically.
 */
export type Locale = "en" | "zh";

type LanguageProvider = () => string | null | undefined;

const EN_MESSAGES = {
  // Commands
  "cmd.toggleFocus": "Toggle focus mode",
  "cmd.toggleMeadow": "Toggle meadow landscape",
  "cmd.toggleScrollFade": "Toggle scroll edge fade",
  "cmd.toggleSidenotes": "Toggle automatic sidenotes",
  "cmd.toggleBookReader": "Toggle book reader for current note",
  "cmd.toggleBookToc": "Toggle book reader table of contents",
  "cmd.searchBookReader": "Search inside book reader",
  "cmd.toggleBookPageMode": "Toggle book reader single or two-page layout",
  "cmd.toggleMarkdownToc": "Toggle Markdown table of contents",
  "cmd.toggleAnnotationToolbar": "Toggle reading annotation toolbar",
  "cmd.toggleAnnotationsDrawer": "Toggle annotations index drawer",
  "cmd.exportDigest": "Export annotations digest note",
  "cmd.saveExcerpt": "Save selection as excerpt",
  "cmd.openReadingShelf": "Open reading shelf",
  "cmd.continueLastReading": "Continue last reading",
  "cmd.toggleBookBookmark": "Toggle bookmark on current page",

  // Actions & menus
  "action.readAsBook": "Read as a book",
  "action.returnToNote": "Return to note",
  "action.searchInBook": "Search in book",
  "action.toc": "Table of contents",
  "action.switchToSingle": "Switch to single-page book",
  "action.switchToDouble": "Switch to two-page spread",
  "action.annotationToolbar": "Reading annotation tools",
  "action.annotationsDrawer": "Annotations index",

  // Annotations
  "anno.toolsToggle": "Annotate",
  "anno.toolsExpand": "Expand annotation toolbar",
  "anno.toolsCollapse": "Collapse annotation toolbar",
  "anno.modeBrowse": "Browse",
  "anno.modeHighlight": "Highlight",
  "anno.modeUnderline": "Underline",
  "anno.modeNote": "Note",
  "anno.copy": "Copy",
  "anno.copied": "Copied to clipboard",
  "anno.highlight": "Highlight",
  "anno.underline": "Underline",
  "anno.annotate": "Add annotation",
  "anno.editNote": "Edit annotation",
  "anno.deleteNote": "Delete annotation",
  "anno.clearFormat": "Remove mark",
  "anno.removeHighlight": "Remove highlight",
  "anno.removeUnderline": "Remove underline",
  "anno.color.plain": "Plain ink wash",
  "anno.color.red": "Cinnabar red",
  "anno.color.orange": "Ochre orange",
  "anno.color.yellow": "Warm yellow",
  "anno.color.green": "Celadon green",
  "anno.color.blue": "Indigo blue",
  "anno.color.purple": "Mineral purple",
  "anno.noteTitleNew": "Add annotation",
  "anno.noteTitleEdit": "Edit annotation",
  "anno.notePlaceholder": "Write margin note (Markdown supported)…",
  "anno.noteAlsoHighlight": "Also highlight selection",
  "anno.noteSave": "Save",
  "anno.noteCancel": "Cancel",
  "anno.noteDelete": "Delete",
  "anno.crossBlockNotice": "Please select text within a single paragraph to mark.",
  "anno.notMatchedNotice": "Could not locate selected text in source Markdown.",
  "anno.readOnlyNotice": "No writable Markdown file for this view.",
  "anno.drawerTitle": "Annotations",
  "anno.drawerClose": "Close annotations index",
  "anno.drawerEmpty": "No highlights, underlines, or margin notes in this document yet.",
  "anno.filterAll": "All",
  "anno.filterNotes": "Notes",
  "anno.filterEmpty": "No annotations match the selected filter.",
  "anno.drawerAddNote": "Add margin note",
  "anno.drawerLine": "Line {n}",
  "anno.exportDigest": "Export digest note",
  "anno.digestTitleSuffix": "Reading digest",
  "anno.digestExcerptsHeading": "Excerpts",
  "anno.digestEmptyNotice": "No annotations found to export yet.",
  "anno.digestSavedNotice": "Saved digest to {path}",
  "anno.excerptSavedNotice": "Saved excerpt to {path}",
  "anno.excerptEmptyNotice": "Select text first to save an excerpt.",
  "anno.digestConflictTitle": "Digest note already exists",
  "anno.digestConflictDesc": "\"{path}\" already exists from a previous Waitforit export; choose how to update it.",
  "anno.digestForeignTitle": "Existing note detected",
  "anno.digestForeignDesc": "\"{path}\" is not a Waitforit digest, so overwriting is disabled; save a copy as \"{copyPath}\" instead?",
  "anno.digestOverwrite": "Overwrite",
  "anno.digestAppend": "Append section",
  "anno.digestSaveCopy": "Save copy",

  // Reader UI
  "reader.titlePrefix": "Book: {name}",
  "reader.titleFallback": "Book reader",
  "reader.historyBack": "Previous note in history",
  "reader.prevPage": "Previous page",
  "reader.nextPage": "Next page",
  "reader.openToc": "Open table of contents",
  "reader.returnShort": "Return",
  "reader.singleShort": "1P",
  "reader.doubleShort": "2P",
  "reader.tocTitle": "Contents",
  "reader.tocClose": "Close table of contents",
  "reader.tocEmpty": "No headings in this note.",
  "reader.tocUntitled": "Untitled section",
  "reader.tocPin": "Pin table of contents",
  "reader.tocUnpin": "Unpin table of contents",
  "reader.tocExpandFull": "Show full table of contents",
  "reader.tocEmptySection": "No preview text in this section.",
  "reader.tocRailLabel": "Heading navigation rail",
  "reader.fnTitle": "Note {n}",
  "reader.fnAria": "Footnote {n}",
  "reader.fnClose": "Close footnote",
  "reader.searchLabel": "Search in book",
  "reader.searchPlaceholder": "Find in note…",
  "reader.searchAria": "Find in note",
  "reader.searchPrev": "Previous match",
  "reader.searchNext": "Next match",
  "reader.searchClose": "Close search",
  "reader.bookmarkAdd": "Add bookmark",
  "reader.bookmarkRemove": "Remove bookmark",
  "reader.bookmarkAddedNotice": "Bookmark added",
  "reader.bookmarkRemovedNotice": "Bookmark removed",
  "reader.bookmarksTab": "Bookmarks",
  "reader.bookmarksEmpty": "No bookmarks saved for this book yet.",
  "reader.bookmarkDelete": "Delete bookmark",
  "reader.scrubberAria": "Reading progress bar",

  // Reading shelf
  "shelf.title": "Reading shelf",
  "shelf.searchPlaceholder": "Filter by title or path…",
  "shelf.empty": "No recent books or reading folder notes yet.",
  "shelf.noMatches": "No books match your filter.",
  "shelf.unread": "Unread",
  "shelf.justNow": "Just now",
  "shelf.minutesAgo": "{n}m ago",
  "shelf.hoursAgo": "{n}h ago",
  "shelf.daysAgo": "{n}d ago",
  "shelf.noRecentNotice": "No recent book reading history yet.",

  // Font presets & diagnostics
  "font.latin.default": "Theme default (ET Book)",
  "font.latin.etBook": "ET Book",
  "font.latin.palatino": "Palatino / Iowan Old Style",
  "font.latin.georgia": "Georgia",
  "font.latin.baskerville": "Baskerville",
  "font.latin.garamond": "Garamond",
  "font.latin.sans": "System sans / Inter",
  "font.cjk.default": "Theme default (Songti book serif)",
  "font.cjk.jinshuSong": "Chill Jinshu Song / Noto Serif SC",
  "font.cjk.notoSerif": "Noto Serif SC / Source Han Serif",
  "font.cjk.songti": "Songti SC / STSong",
  "font.cjk.wenkai": "LXGW WenKai / Kaiti",
  "font.cjk.fangsong": "Fangsong",
  "font.cjk.sans": "PingFang SC / Microsoft YaHei",
  "font.marg.default": "Theme default (Kaiti marginalia)",
  "font.marg.followProse": "Follow Chinese prose font",
  "font.marg.wenkai": "LXGW WenKai / Kaiti",
  "font.marg.fangsong": "Fangsong",
  "font.marg.songti": "Songti SC / Noto Serif SC",
  "font.custom": "Custom local font…",
  "font.status.detected": "Detected on this device: {name}",
  "font.status.notDetected": "Not detected by engine ({name}); system fallback will apply if unavailable.",

  // Settings
  "settings.themeNotice.name": "Waitforit theme recommended",
  "settings.themeNotice.desc": "This plugin is designed as the companion for the Waitforit theme. Core features run with safe fallbacks on other themes, while enabling Waitforit unlocks full paper textures, typography tokens, and Tufte marginalia.",
  "settings.groupMeadow": "Meadow atmosphere",
  "settings.enableMeadow.name": "Enable meadow landscape",
  "settings.enableMeadow.desc": "Render the living WebGL2 grass and stream landscape beneath the paper veil. Automatically pauses under reduced motion or E-Ink mode.",
  "settings.fpsCap.name": "Frame rate cap",
  "settings.fpsCap.desc": "Logical animation frame rate limit. Automatically pauses when hidden or under reduced motion.",
  "settings.fpsCap.24": "24 fps (cinematic default)",
  "settings.fpsCap.12": "12 fps (battery saver)",
  "settings.grassDensity.name": "Grass density",
  "settings.grassDensity.desc": "Relative blade density across the foreground and stream banks.",
  "settings.windStrength.name": "Wind strength",
  "settings.windStrength.desc": "Gentle breeze amplitude shared between grass blades and creek ripples.",
  "settings.enableScrollFade.name": "Scroll edge fade",
  "settings.enableScrollFade.desc": "Add soft paper veil fades at the top and bottom edges of scrollable notes. Automatically disabled under E-Ink mode.",

  "settings.groupSidenotes": "Tufte sidenotes",
  "settings.enableSidenotes.name": "Enable automatic sidenotes",
  "settings.enableSidenotes.desc": "Convert standard Markdown footnotes in reading view into numbered Tufte sidenotes and project compact hints in live preview.",
  "settings.hideBottomFootnotes.name": "Hide bottom footnotes when floated",
  "settings.hideBottomFootnotes.desc": "Suppress duplicated definitions at the bottom of the note when converted into sidenotes.",

  "settings.groupTypography": "Bilingual typography",
  "settings.latinFontPreset.name": "English / Latin font",
  "settings.latinFontPreset.desc": "Typeface for Latin letters and numerals in notes and book reader, independent from Chinese.",
  "settings.latinFontCustom.name": "Custom local Latin font",
  "settings.latinFontCustom.desc": "Comma-separated font family names installed on your computer.",
  "settings.latinFontCustom.placeholder": "e.g. Charter, Hoefler Text",
  "settings.cjkFontPreset.name": "Chinese prose font",
  "settings.cjkFontPreset.desc": "Typeface for Chinese prose in notes and book reader, independent from Latin.",
  "settings.cjkFontCustom.name": "Custom local Chinese font",
  "settings.cjkFontCustom.desc": "Comma-separated Chinese font names installed on your computer.",
  "settings.cjkFontCustom.placeholder": "e.g. FZShuSong-Z01, Noto Serif SC",
  "settings.marginaliaFontPreset.name": "Marginalia & italic font",
  "settings.marginaliaFontPreset.desc": "Typeface for Chinese sidenotes, captions, and H2/H3 italic voices.",
  "settings.marginaliaFontCustom.name": "Custom local marginalia font",
  "settings.marginaliaFontCustom.desc": "Comma-separated local font names for marginalia.",
  "settings.marginaliaFontCustom.placeholder": "e.g. LXGW WenKai, Kaiti SC",

  "settings.groupBook": "Book reading",
  "settings.bookPageMode.name": "Page mode",
  "settings.bookPageMode.desc": "Auto shows a two-page spread on wide desktop panes and a single page elsewhere.",
  "settings.bookPageMode.auto": "Auto",
  "settings.bookPageMode.single": "Always one page",
  "settings.bookPageMode.double": "Always two pages",
  "settings.bookFontScale.name": "Font scale",
  "settings.bookFontScale.desc": "Text size multiplier inside the book reader only.",
  "settings.bookAnimate.name": "Page-turn animation",
  "settings.bookAnimate.desc": "Animate page turns. Automatically disabled under reduced motion and E-Ink mode.",
  "settings.bookPageStyle.name": "Page-turn style",
  "settings.bookPageStyle.desc": "Presentation style when page-turn animation is active.",
  "settings.bookPageStyle.curl": "Realistic page curl",
  "settings.bookPageStyle.cover": "Paper cover slide",
  "settings.readingFolder.name": "Reading shelf folder",
  "settings.readingFolder.desc": "Optional vault folder whose notes also appear on the reading shelf alongside recent reads.",
  "settings.readingFolder.placeholder": "Books",

  "settings.groupToc": "Markdown outline",
  "settings.enableMarkdownToc.name": "Enable left-edge heading rail",
  "settings.enableMarkdownToc.desc": "Show a quiet left-edge heading rail in Markdown notes that expands on hover without crowding prose or right-side marginalia.",
  "settings.enableReadingAnnotations.name": "Enable reading annotations",
  "settings.enableReadingAnnotations.desc": "Enable text selection, floating highlight/underline/footnote toolbar, collapsible brush bar, and right-click menu in book reader and reading view.",
  "settings.digestFolder.name": "Digest notes folder",
  "settings.digestFolder.desc": "Target vault folder for exported annotation digests and saved excerpts.",
  "settings.digestFolder.placeholder": "Reading Notes",
} as const;

export type MessageKey = keyof typeof EN_MESSAGES;

const ZH_MESSAGES: Record<MessageKey, string> = {
  // Commands
  "cmd.toggleFocus": "切换专注模式",
  "cmd.toggleMeadow": "切换草地风景画布",
  "cmd.toggleScrollFade": "切换滚动边缘渐隐",
  "cmd.toggleSidenotes": "切换自动编号边注",
  "cmd.toggleBookReader": "切换当前笔记的翻书阅读视图",
  "cmd.toggleBookToc": "切换翻书阅读器目录",
  "cmd.searchBookReader": "在翻书阅读器内搜索",
  "cmd.toggleBookPageMode": "切换翻书单页 / 双页版式",
  "cmd.toggleMarkdownToc": "切换 Markdown 笔记目录",
  "cmd.toggleAnnotationToolbar": "展开 / 收起阅读标注工具栏",
  "cmd.toggleAnnotationsDrawer": "打开 / 关闭批注总览抽屉",
  "cmd.exportDigest": "导出当前文档的批注书摘笔记",
  "cmd.saveExcerpt": "将当前选中文本保存为书摘",
  "cmd.openReadingShelf": "打开书架面板",
  "cmd.continueLastReading": "继续上次阅读",
  "cmd.toggleBookBookmark": "在当前页添加 / 移除书签",

  // Actions & menus
  "action.readAsBook": "以书籍方式阅读",
  "action.returnToNote": "返回笔记",
  "action.searchInBook": "在书中搜索",
  "action.toc": "目录",
  "action.switchToSingle": "切换为单页书籍",
  "action.switchToDouble": "切换为双页对开",
  "action.annotationToolbar": "阅读标注工具栏",
  "action.annotationsDrawer": "批注总览",

  // Annotations
  "anno.toolsToggle": "标注",
  "anno.toolsExpand": "展开标注工具栏",
  "anno.toolsCollapse": "收起标注工具栏",
  "anno.modeBrowse": "浏览",
  "anno.modeHighlight": "荧光笔",
  "anno.modeUnderline": "下划线",
  "anno.modeNote": "批注",
  "anno.copy": "复制",
  "anno.copied": "已复制到剪贴板",
  "anno.highlight": "高亮",
  "anno.underline": "下划线",
  "anno.annotate": "添加批注",
  "anno.editNote": "编辑批注",
  "anno.deleteNote": "删除批注",
  "anno.clearFormat": "清除标记",
  "anno.removeHighlight": "取消高亮",
  "anno.removeUnderline": "取消下划线",
  "anno.color.plain": "素墨淡晕",
  "anno.color.red": "朱砂红",
  "anno.color.orange": "赭石橙",
  "anno.color.yellow": "缃黄",
  "anno.color.green": "青绿",
  "anno.color.blue": "靛青蓝",
  "anno.color.purple": "紫毫",
  "anno.noteTitleNew": "添加批注",
  "anno.noteTitleEdit": "编辑批注",
  "anno.notePlaceholder": "输入批注内容（支持 Markdown）…",
  "anno.noteAlsoHighlight": "同时高亮选中文字",
  "anno.noteSave": "保存",
  "anno.noteCancel": "取消",
  "anno.noteDelete": "删除",
  "anno.crossBlockNotice": "请在同一段落内选中文字进行标注。",
  "anno.notMatchedNotice": "未能将选中文字精确定位到原文。",
  "anno.readOnlyNotice": "当前视图没有可写入的 Markdown 文件。",
  "anno.drawerTitle": "批注总览",
  "anno.drawerClose": "关闭批注总览",
  "anno.drawerEmpty": "当前文档尚无高亮、下划线或边注。",
  "anno.filterAll": "全部",
  "anno.filterNotes": "笔记",
  "anno.filterEmpty": "当前筛选条件下暂无匹配批注。",
  "anno.drawerAddNote": "补充批注",
  "anno.drawerLine": "第 {n} 行",
  "anno.exportDigest": "导出书摘笔记",
  "anno.digestTitleSuffix": "阅读书摘",
  "anno.digestExcerptsHeading": "摘录片段",
  "anno.digestEmptyNotice": "当前文档尚无可供导出的批注。",
  "anno.digestSavedNotice": "书摘已保存至 {path}",
  "anno.excerptSavedNotice": "摘录已追加至 {path}",
  "anno.excerptEmptyNotice": "请先选中需要保存为摘录的文字。",
  "anno.digestConflictTitle": "书摘笔记已存在",
  "anno.digestConflictDesc": "目标路径“{path}”已有 Waitforit 导出的书摘，请选择处理方式：",
  "anno.digestForeignTitle": "检测到已有笔记",
  "anno.digestForeignDesc": "“{path}”不是由 Waitforit 生成的笔记，已禁止直接覆盖。是否另存为“{copyPath}”？",
  "anno.digestOverwrite": "覆盖更新",
  "anno.digestAppend": "追加至末尾",
  "anno.digestSaveCopy": "另存副本",

  // Reader UI
  "reader.titlePrefix": "书籍：{name}",
  "reader.titleFallback": "翻书阅读器",
  "reader.historyBack": "返回上一篇笔记",
  "reader.prevPage": "上一页",
  "reader.nextPage": "下一页",
  "reader.openToc": "打开目录",
  "reader.returnShort": "返回",
  "reader.singleShort": "单页",
  "reader.doubleShort": "双页",
  "reader.tocTitle": "目录",
  "reader.tocClose": "关闭目录",
  "reader.tocEmpty": "当前笔记暂无标题。",
  "reader.tocUntitled": "无标题章节",
  "reader.tocPin": "固定目录",
  "reader.tocUnpin": "取消固定",
  "reader.tocExpandFull": "展开完整目录",
  "reader.tocEmptySection": "该章节暂无正文预览。",
  "reader.tocRailLabel": "章节刻度导航",
  "reader.fnTitle": "注 {n}",
  "reader.fnAria": "脚注 {n}",
  "reader.fnClose": "关闭脚注",
  "reader.searchLabel": "在书中搜索",
  "reader.searchPlaceholder": "在笔记中查找…",
  "reader.searchAria": "在笔记中查找",
  "reader.searchPrev": "上一个匹配",
  "reader.searchNext": "下一个匹配",
  "reader.searchClose": "关闭搜索",
  "reader.bookmarkAdd": "添加书签",
  "reader.bookmarkRemove": "移除书签",
  "reader.bookmarkAddedNotice": "已添加书签",
  "reader.bookmarkRemovedNotice": "已移除书签",
  "reader.bookmarksTab": "书签",
  "reader.bookmarksEmpty": "这本书尚未添加书签。",
  "reader.bookmarkDelete": "删除书签",
  "reader.scrubberAria": "阅读进度拖拽条",

  // Reading shelf
  "shelf.title": "书架与续读",
  "shelf.searchPlaceholder": "按标题或路径筛选…",
  "shelf.empty": "暂无最近阅读记录或指定书架目录笔记。",
  "shelf.noMatches": "没有符合筛选条件的书籍。",
  "shelf.unread": "未读",
  "shelf.justNow": "刚刚",
  "shelf.minutesAgo": "{n} 分钟前",
  "shelf.hoursAgo": "{n} 小时前",
  "shelf.daysAgo": "{n} 天前",
  "shelf.noRecentNotice": "尚无最近翻书阅读记录。",

  // Font presets & diagnostics
  "font.latin.default": "跟随主题默认（ET Book）",
  "font.latin.etBook": "ET Book（内置经典书刊）",
  "font.latin.palatino": "Palatino / Iowan Old Style",
  "font.latin.georgia": "Georgia",
  "font.latin.baskerville": "Baskerville",
  "font.latin.garamond": "Garamond",
  "font.latin.sans": "系统无衬线 / Inter",
  "font.cjk.default": "跟随主题默认（书宋正文）",
  "font.cjk.jinshuSong": "寒蝉锦书宋 / 思源宋体",
  "font.cjk.notoSerif": "思源宋体（Noto / Source Han Serif）",
  "font.cjk.songti": "华文宋体 / Songti SC",
  "font.cjk.wenkai": "霞鹜文楷 / 楷体",
  "font.cjk.fangsong": "仿宋（STFangsong / FangSong）",
  "font.cjk.sans": "苹方 / 微软雅黑",
  "font.marg.default": "跟随主题默认（文楷眉批）",
  "font.marg.followProse": "跟随中文正文字体",
  "font.marg.wenkai": "霞鹜文楷 / 楷体",
  "font.marg.fangsong": "仿宋眉批",
  "font.marg.songti": "书宋小号边注",
  "font.custom": "自定义本机字体…",
  "font.status.detected": "已在本机检测到字体：{name}",
  "font.status.notDetected": "引擎未检测到「{name}」，若未安装将自动回退默认字体。",

  // Settings
  "settings.themeNotice.name": "建议搭配 Waitforit 主题使用",
  "settings.themeNotice.desc": "本插件为 Waitforit 主题的专属伴生插件。在其他主题下核心功能仍可通过安全兜底值运行；启用 Waitforit 主题后可获得完整纸墨纹理、字体令牌与 Tufte 边注排印。",
  "settings.groupMeadow": "草地与纸纱氛围",
  "settings.enableMeadow.name": "启用草地风景画布",
  "settings.enableMeadow.desc": "在纸纱下方渲染 WebGL2 草地与溪流风景。减弱动态或墨水屏模式下自动暂停。",
  "settings.fpsCap.name": "帧率上限",
  "settings.fpsCap.desc": "逻辑动画帧率限制。窗口隐藏或开启减弱动态时自动暂停。",
  "settings.fpsCap.24": "24 fps（电影质感默认）",
  "settings.fpsCap.12": "12 fps（省电模式）",
  "settings.grassDensity.name": "草叶密度",
  "settings.grassDensity.desc": "前景与溪岸草叶的相对疏密程度。",
  "settings.windStrength.name": "微风强度",
  "settings.windStrength.desc": "草叶摆动与溪面波纹共用的柔和风力。",
  "settings.enableScrollFade.name": "滚动边缘渐隐",
  "settings.enableScrollFade.desc": "为可滚动笔记的顶部与底部添加柔和纸纱渐隐。墨水屏模式下自动禁用。",

  "settings.groupSidenotes": "Tufte 自动边注",
  "settings.enableSidenotes.name": "启用自动编号边注",
  "settings.enableSidenotes.desc": "在阅读视图将标准 Markdown 脚注转为 Tufte 编号边注，并在实时预览投影轻量旁注。",
  "settings.hideBottomFootnotes.name": "边注浮出后隐藏文末脚注",
  "settings.hideBottomFootnotes.desc": "脚注转为边注后，自动隐藏文末重复的脚注定义列表。",

  "settings.groupTypography": "中西文独立字体",
  "settings.latinFontPreset.name": "英文 / 西文字体",
  "settings.latinFontPreset.desc": "独立控制笔记与翻书阅读器中拉丁字母与数字的字体，不影响汉字。",
  "settings.latinFontCustom.name": "自定义本机西文字体",
  "settings.latinFontCustom.desc": "输入电脑已安装的西文字体名称，多个字体可用逗号分隔。",
  "settings.latinFontCustom.placeholder": "例如：Charter, Hoefler Text",
  "settings.cjkFontPreset.name": "中文正文字体",
  "settings.cjkFontPreset.desc": "独立控制笔记与翻书阅读器中中文正文的字体，不影响西文。",
  "settings.cjkFontCustom.name": "自定义本机中文字体",
  "settings.cjkFontCustom.desc": "输入电脑已安装的中文字体名称，多个字体可用逗号分隔。",
  "settings.cjkFontCustom.placeholder": "例如：方正书宋, 思源宋体",
  "settings.marginaliaFontPreset.name": "边注与斜体字体",
  "settings.marginaliaFontPreset.desc": "控制中文边注、图注以及 H2/H3 标题声部的字体。",
  "settings.marginaliaFontCustom.name": "自定义本机边注字体",
  "settings.marginaliaFontCustom.desc": "输入电脑已安装的边注字体名称，多个字体可用逗号分隔。",
  "settings.marginaliaFontCustom.placeholder": "例如：霞鹜文楷, Kaiti SC",

  "settings.groupBook": "翻书阅读视图",
  "settings.bookPageMode.name": "页面版式",
  "settings.bookPageMode.desc": "自动模式下在宽屏桌面端显示双页对开，其余窗口显示单页书籍。",
  "settings.bookPageMode.auto": "自动",
  "settings.bookPageMode.single": "始终单页（单栏书籍）",
  "settings.bookPageMode.double": "始终双页（双栏对开）",
  "settings.bookFontScale.name": "阅读字号倍率",
  "settings.bookFontScale.desc": "仅作用于翻书阅读器的文字大小倍率。",
  "settings.bookAnimate.name": "翻页动画",
  "settings.bookAnimate.desc": "开启翻页过渡动画。系统减弱动态或墨水屏模式下自动关闭。",
  "settings.bookPageStyle.name": "翻页动效风格",
  "settings.bookPageStyle.desc": "开启翻页动画时使用的切页质感。",
  "settings.bookPageStyle.curl": "仿真折角卷页",
  "settings.bookPageStyle.cover": "纸片覆盖抽页",
  "settings.readingFolder.name": "书架来源目录",
  "settings.readingFolder.desc": "可选的仓库文件夹路径；除最近阅读记录外，该目录下的笔记也会收录进书架面板。",
  "settings.readingFolder.placeholder": "Books",

  "settings.groupToc": "Markdown 目录导航",
  "settings.enableMarkdownToc.name": "启用左缘隐墨刻度尺目录",
  "settings.enableMarkdownToc.desc": "在普通笔记左侧边缘显示极轻章节刻度尺，悬停展开目录卡片并支持跳转，不抢占正文与右侧边注。",
  "settings.enableReadingAnnotations.name": "启用阅读视图快捷标注",
  "settings.enableReadingAnnotations.desc": "在翻书阅读视图与 Obsidian 原生阅读视图中支持划词复制、选区浮条、可折叠顶部画笔栏与右键菜单（高亮、下划线、脚注批注）。",
  "settings.digestFolder.name": "书摘导出目录",
  "settings.digestFolder.desc": "导出批注书摘与摘录片段默认保存的仓库目录。",
  "settings.digestFolder.placeholder": "Reading Notes",
};

const DICTS: Record<Locale, Record<MessageKey, string>> = {
  en: EN_MESSAGES,
  zh: ZH_MESSAGES,
};

let languageProvider: LanguageProvider | null = null;
let localeOverride: Locale | null = null;

export function setLanguageProvider(provider: LanguageProvider | null): void {
  languageProvider = provider;
}

export function setLocaleOverride(locale: Locale | null): void {
  localeOverride = locale;
}

export function resolveLocale(candidates: Array<string | null | undefined>): Locale {
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const norm = raw.trim().toLowerCase();
    if (!norm) continue;
    if (norm === "zh" || norm.startsWith("zh-") || norm.startsWith("zh_")) {
      return "zh";
    }
    return "en";
  }
  return "en";
}

export function detectLocale(): Locale {
  if (localeOverride) return localeOverride;
  const g = globalThis as {
    moment?: { locale?: () => string };
    localStorage?: { getItem?: (key: string) => string | null };
    navigator?: { language?: string };
  };
  let stored: string | null = null;
  try {
    stored = g.localStorage?.getItem?.("language") ?? null;
  } catch {
    stored = null;
  }
  const provided = languageProvider ? languageProvider() : null;
  const momentLocale = typeof g.moment?.locale === "function" ? g.moment.locale() : null;
  const navLang = g.navigator?.language ?? null;
  return resolveLocale([provided, stored, momentLocale, navLang]);
}

export function t(
  key: MessageKey,
  params?: Record<string, string | number>,
  locale: Locale = detectLocale()
): string {
  const template = DICTS[locale][key] ?? DICTS.en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    name in params ? String(params[name]) : ""
  );
}
