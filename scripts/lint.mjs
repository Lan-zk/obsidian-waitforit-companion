import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as sass from "sass";
import stylelint from "stylelint";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED_CAPITALIZED_WORDS = new Set([
  "Waitforit",
  "Meadow",
  "WebGL2",
  "Tufte",
  "TOC",
  "Obsidian",
  "Markdown",
  "E-Ink",
  "CSS",
  "HTML",
  "CJK",
  "Latin",
  "Chinese",
  "English",
  "ET",
  "Book",
  "Commit",
  "Mono",
  "LXGW",
  "WenKai",
  "Songti",
  "PDF",
  "EPUB",
  "TXT",
  "MOC",
  "YAML",
  "UI",
  "ID",
]);

function walkTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (match) => " ".repeat(match.length));
}

function checkSentenceCase(label) {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return null;
  for (let i = 1; i < words.length; i++) {
    const clean = words[i].replace(/^[^A-Za-z0-9-]+|[^A-Za-z0-9-]+$/g, "");
    if (!clean) continue;
    if (ALLOWED_CAPITALIZED_WORDS.has(clean)) continue;
    if (/^[A-Z][a-z]/.test(clean)) {
      return `Unexpected capitalized word "${clean}" in UI string "${label}" (use sentence case)`;
    }
  }
  return null;
}

const BANNED_ZH_TERMS = ["翻书器", "正摆", "案头", "藏书笺", "纸纱", "声部", "字体令牌"];

function checkZhCopy(label) {
  for (const term of BANNED_ZH_TERMS) {
    if (label.includes(term)) {
      return `Awkward/jargon Chinese term "${term}" in "${label}"`;
    }
  }
  return null;
}

function isUiLabelKey(key) {
  return (
    key.startsWith("cmd.") ||
    key.startsWith("action.") ||
    key.startsWith("settings.group") ||
    (key.startsWith("settings.") && key.endsWith(".name")) ||
    key.startsWith("anno.") ||
    key.startsWith("reader.") ||
    key.startsWith("shelf.") ||
    key.startsWith("lightbox.") ||
    key.startsWith("margRef.") ||
    key.startsWith("editor.") ||
    key.startsWith("export.")
  );
}

function unwrapObjectLiteral(expr) {
  if (!expr) return null;
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) {
    return unwrapObjectLiteral(expr.expression);
  }
  return ts.isObjectLiteralExpression(expr) ? expr : null;
}

function extractMessageMap(sourceFile, varName, errors) {
  const entries = new Map();
  let found = false;

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === varName) {
      found = true;
      const obj = unwrapObjectLiteral(node.initializer);
      if (!obj) {
        errors.push(`src/i18n.ts: ${varName} must be an object literal`);
        return;
      }
      for (const prop of obj.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        let key = null;
        if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
          key = prop.name.text;
        } else if (ts.isIdentifier(prop.name)) {
          key = prop.name.text;
        }
        if (key === null) continue;
        const line = sourceFile.getLineAndCharacterOfPosition(prop.getStart(sourceFile)).line + 1;
        if (entries.has(key)) {
          errors.push(`src/i18n.ts:${line}: Duplicate key "${key}" in ${varName}`);
          continue;
        }
        const val =
          ts.isStringLiteral(prop.initializer) || ts.isNoSubstitutionTemplateLiteral(prop.initializer)
            ? prop.initializer.text
            : "";
        entries.set(key, { value: val, line });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  if (!found) {
    errors.push(`src/i18n.ts: missing ${varName} declaration`);
  }
  return entries;
}

function collectReferencedStringLiterals(root, srcFiles) {
  const literals = new Set();
  const dynamicPrefixes = [];
  for (const file of srcFiles) {
    if (path.basename(file) === "i18n.ts") continue;
    const raw = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        literals.add(node.text);
      } else if (ts.isTemplateExpression(node) && node.head.text.length > 0) {
        dynamicPrefixes.push(node.head.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { literals, dynamicPrefixes };
}

export function lintI18nSource(rawSource, referenceInfo = null) {
  const errors = [];
  const warnings = [];
  const sourceFile = ts.createSourceFile("src/i18n.ts", rawSource, ts.ScriptTarget.Latest, true);

  const enMap = extractMessageMap(sourceFile, "EN_MESSAGES", errors);
  const zhMap = extractMessageMap(sourceFile, "ZH_MESSAGES", errors);

  for (const [key, entry] of enMap.entries()) {
    if (!zhMap.has(key)) {
      errors.push(`src/i18n.ts:${entry.line}: Key "${key}" exists in EN_MESSAGES but is missing from ZH_MESSAGES`);
    }
    if (isUiLabelKey(key)) {
      const issue = checkSentenceCase(entry.value);
      if (issue) {
        errors.push(`src/i18n.ts:${entry.line}: [${key}] ${issue}`);
      }
    }
    if (referenceInfo) {
      const usedDirectly = referenceInfo.literals.has(key);
      const usedDynamically = referenceInfo.dynamicPrefixes.some((p) => key.startsWith(p));
      if (!usedDirectly && !usedDynamically) {
        warnings.push(`src/i18n.ts:${entry.line}: Unused i18n key "${key}"`);
      }
    }
  }

  for (const [key, entry] of zhMap.entries()) {
    if (!enMap.has(key)) {
      errors.push(`src/i18n.ts:${entry.line}: Key "${key}" exists in ZH_MESSAGES but is missing from EN_MESSAGES`);
    }
    const zhIssue = checkZhCopy(entry.value);
    if (zhIssue) {
      errors.push(`src/i18n.ts:${entry.line}: [${key}] ${zhIssue}`);
    }
  }

  return { errors, warnings };
}

export function lintSourceText(filePath, rawSource) {
  const errors = [];
  const code = stripComments(rawSource);

  const lineOf = (index) => code.slice(0, index).split("\n").length;

  const forbiddenPatterns = [
    { re: /\.\s*style\s*[.=]/g, message: "Direct .style assignment/access is disallowed; use CSS classes or setCssProps" },
    { re: /\bdocument\s*\.\s*createElement\s*\(|\.\s*createElement\s*\(/g, message: "createElement() is disallowed; use Obsidian createEl/createDiv/createSpan" },
    { re: /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/g, message: "Unsafe HTML string injection is disallowed; use createEl/createDiv/setText" },
    { re: /\bsetDynamicTooltip\b/g, message: "Deprecated setDynamicTooltip is disallowed; use declarative settings or standard tooltips" },
    { re: /\bfetch\s*\(|\bXMLHttpRequest\b|\brequestUrl\b|\bWebSocket\b/g, message: "Network calls are disallowed in Waitforit Companion (offline-only plugin)" },
    { re: /\bcreateEl\s*\(\s*["'`]style["'`]|\bcreateElement\s*\(\s*["'`](?:style|link)["'`]/g, message: "Creating <style>/<link> elements is rejected by the Obsidian community scan; ship CSS in styles.css and drive it with classes or setCssProps" },
    { re: /\bglobalThis\b/g, message: "globalThis is rejected by the Obsidian community scan; use window or activeWindow (popout-window compatible)" },
    { re: /\bconsole\.log\s*\(/g, message: "Stray console.log() is disallowed in src/" },
  ];

  for (const { re, message } of forbiddenPatterns) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(code)) !== null) {
      errors.push(`${filePath}:${lineOf(match.index)}: ${message}`);
    }
  }

  // Ensure setCssProps only carries CSS custom properties or dynamic var()/interpolated values.
  const setCssPropsRe = /\.setCssProps\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
  let cssMatch;
  while ((cssMatch = setCssPropsRe.exec(code)) !== null) {
    const body = cssMatch[1];
    const baseLine = lineOf(cssMatch.index);
    const propRe = /(["']?[\w-]+["']?)\s*:\s*([^,\n}]+)/g;
    let prop;
    while ((prop = propRe.exec(body)) !== null) {
      const key = prop[1].replace(/^["']|["']$/g, "");
      const val = prop[2].trim();
      const isCustomProp = key.startsWith("--");
      const isDynamicVar = /^`var\([^`]+\)`$/.test(val) || !/^["']/.test(val);
      if (!isCustomProp && !isDynamicVar) {
        errors.push(
          `${filePath}:${baseLine}: Static setCssProps property "${key}: ${val}" should live in a CSS class`
        );
      }
    }
  }

  // Sentence case checks for commands, actions, menu titles, and declarative settings.
  const uiChecks = [
    /\.addCommand\s*\(\s*\{[\s\S]*?\bname\s*:\s*"([^"]+)"/g,
    /\.addAction\s*\(\s*"[^"]+"\s*,\s*"([^"]+)"/g,
    /\.setTitle\s*\(\s*"([^"]+)"/g,
  ];
  for (const re of uiChecks) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(code)) !== null) {
      const issue = checkSentenceCase(match[1]);
      if (issue) errors.push(`${filePath}:${lineOf(match.index)}: ${issue}`);
    }
  }

  if (filePath.endsWith("settings.ts")) {
    const settingUiRe = /\b(?:name|heading)\s*:\s*"([^"]+)"/g;
    let match;
    while ((match = settingUiRe.exec(code)) !== null) {
      const issue = checkSentenceCase(match[1]);
      if (issue) errors.push(`${filePath}:${lineOf(match.index)}: ${issue}`);
    }
  }

  return errors;
}

function splitTopLevelSelectors(selectorList) {
  const out = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let inQuote = null;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i];
    if (inQuote) {
      current += ch;
      if (ch === inQuote && selectorList[i - 1] !== "\\") inQuote = null;
      continue;
    }
    if (ch === "\"" || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")" && parenDepth > 0) parenDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) out.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }
  const trimmed = current.trim();
  if (trimmed) out.push(trimmed);
  return out;
}

export function lintCssText(rawCss, fileLabel = "styles.css") {
  const errors = [];
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
  const lineOf = (idx) => css.slice(0, idx).split("\n").length;

  const impRe = /!\s*important\b/gi;
  let impMatch;
  while ((impMatch = impRe.exec(css)) !== null) {
    errors.push(`${fileLabel}:${lineOf(impMatch.index)}: !important is disallowed`);
  }

  const extUrlRe = /url\s*\(\s*["']?\s*(?:https?:|file:|\/\/)/gi;
  let urlMatch;
  while ((urlMatch = extUrlRe.exec(css)) !== null) {
    errors.push(`${fileLabel}:${lineOf(urlMatch.index)}: external url() is disallowed`);
  }

  if (/@layer\b/i.test(css)) {
    errors.push(`${fileLabel}: @layer is disallowed (loses cascade against unlayered Obsidian app.css)`);
  }
  if (/\b100vh\b/i.test(css)) {
    errors.push(`${fileLabel}: 100vh is disallowed (use 100dvh or 100% for mobile toolbar safety)`);
  }
  if (/scrollbar-width\s*:\s*thin\b/i.test(css)) {
    errors.push(`${fileLabel}: scrollbar-width: thin is disallowed (forces Win32 arrowed scrollbars on Windows)`);
  }

  // Verify every rule selector is scoped via .wf-*, [data-type="waitforit-book-reader"], or :where(...)
  const stack = [];
  let tokenStart = 0;
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "{") {
      const header = css.slice(tokenStart, i).trim();
      const headerLine = lineOf(tokenStart);
      if (header.startsWith("@")) {
        const isWrapper = /^@(?:media|container|supports|starting-style|layer)\b/i.test(header);
        stack.push({ kind: isWrapper ? "wrapper" : "block", header, line: headerLine, bodyStart: i + 1 });
      } else {
        const inRuleBlock = stack.some((item) => item.kind === "block");
        if (!inRuleBlock && header) {
          for (const sel of splitTopLevelSelectors(header)) {
            if (!sel.includes(".wf-") && !sel.includes("waitforit-book-reader") && !sel.startsWith(":where(")) {
              errors.push(
                `${fileLabel}:${headerLine}: global selector "${sel.replace(/\s+/g, " ")}" must be scoped to .wf-* or :where(...)`
              );
            }
          }
        }
        stack.push({ kind: "block", header, line: headerLine, bodyStart: i + 1 });
      }
      tokenStart = i + 1;
    } else if (ch === "}") {
      const closed = stack.pop();
      if (closed && closed.kind === "block" && closed.header) {
        const body = css.slice(closed.bodyStart, i);
        const normSel = closed.header.replace(/\s+/g, " ");
        if (normSel.includes(".workspace >") && /position\s*:\s*relative\b/i.test(body)) {
          for (const req of [".workspace-ribbon", ".workspace-drawer", ".workspace-drawer-backdrop", ".mobile-navbar"]) {
            if (!normSel.includes(req)) {
              errors.push(
                `${fileLabel}:${closed.line}: .workspace > position: relative rule must exclude ${req}`
              );
            }
          }
        }
        if (/>\s*\.view-header\b/.test(normSel) && /position\s*:\s*relative\b/i.test(body)) {
          if (!/\.is-mobile\b/.test(normSel)) {
            errors.push(
              `${fileLabel}:${closed.line}: > .view-header { position: relative } must exclude .is-mobile`
            );
          }
        }
      }
      tokenStart = i + 1;
    } else if (ch === ";") {
      if (stack.length === 0 || stack[stack.length - 1].kind === "wrapper") {
        tokenStart = i + 1;
      }
    }
    i++;
  }

  return errors;
}

const REQUIRED_COMPANION_CSS_CONTRACT = [
  "--wf-paper",
  "--wf-ink",
  "--wf-veil-rgb",
  "--wf-font-prose",
  "--wf-font-marginalia",
  "--wf-font-latin-prose",
  "--wf-font-cjk-prose",
  "--wf-font-latin-marginalia",
  "--wf-font-cjk-marginalia",
  "--wf-kb-offset",
  "--wf-hl-red",
  "--wf-hl-yellow",
  ".wf-companion-scene",
  ".wf-reader-viewport",
  ".wf-reader-stage",
  ".wf-reader-content",
  ".wf-turn-clone",
  ".wf-curl-layer",
  ".wf-cover-layer",
  ".wf-reader-toc",
  ".wf-reader-fn-pop",
  ".wf-margin-check",
  ".sidenote",
  "wf-sidenotes-active",
  "wf-sidenotes-hide-floated",
  ".wf-scroll-fade",
  ".wf-reader-search",
  "mark.wf-reader-hit",
  ".wf-md-toc-host",
  ".wf-md-toc-rail",
  ".wf-md-toc-tick",
  ".wf-md-toc-preview",
  ".wf-md-toc-card",
  ".wf-anno-topbar",
  ".wf-anno-float",
  ".wf-anno-note-pop",
  ".wf-lp-fn-aside",
  "waitforit-book-reader",
  ".wf-bookshelf-view",
  ".wf-book-section",
  "body.e-ink",
];

// Obsidian only downloads manifest.json, main.js, styles.css; extra files in the release dir get flagged.
export function lintReleaseScript(rawSource) {
  const errors = [];
  if (/path\.join\(\s*outDir\s*,\s*["'`][^"'`]*(?:SHA256|sums?|checksum)[^"'`]*["'`]/i.test(rawSource)) {
    errors.push("scripts/release.mjs: checksum files must not be written into the per-tag release asset directory (extra unsupported release files)");
  }
  return errors;
}

const MAX_MAIN_JS_BYTES = 550 * 1024;
const MAX_STYLES_CSS_BYTES = 128 * 1024;

export function lintBundleBudgets(root) {
  const errors = [];
  for (const [name, limit] of [["main.js", MAX_MAIN_JS_BYTES], ["styles.css", MAX_STYLES_CSS_BYTES]]) {
    const size = fs.statSync(path.join(root, name), { throwIfNoEntry: false })?.size;
    if (size > limit) {
      errors.push(`${name}: ${size} bytes exceeds budget of ${limit} bytes`);
    }
  }
  return errors;
}

export async function lintRepo(root = ROOT) {
  const errors = lintBundleBudgets(root);
  const warnings = [];
  const srcDir = path.join(root, "src");
  const tsFiles = walkTsFiles(srcDir);
  for (const file of tsFiles) {
    const rel = path.relative(root, file);
    const raw = fs.readFileSync(file, "utf8");
    errors.push(...lintSourceText(rel, raw));
  }

  const releaseScript = path.join(root, "scripts", "release.mjs");
  if (fs.existsSync(releaseScript)) {
    errors.push(...lintReleaseScript(fs.readFileSync(releaseScript, "utf8")));
  }

  const i18nPath = path.join(srcDir, "i18n.ts");
  if (fs.existsSync(i18nPath)) {
    const refInfo = collectReferencedStringLiterals(root, tsFiles);
    const i18nRes = lintI18nSource(fs.readFileSync(i18nPath, "utf8"), refInfo);
    errors.push(...i18nRes.errors);
    warnings.push(...i18nRes.warnings);
  }
  for (const warn of warnings) {
    console.warn(`[lint:warn] ${warn}`);
  }

  const scssEntry = path.join(srcDir, "styles", "main.scss");
  const stylesPath = path.join(root, "styles.css");
  const stylesCss = fs.readFileSync(stylesPath, "utf8");
  let compiledCss = stylesCss;
  if (fs.existsSync(scssEntry)) {
    try {
      const res = sass.compile(scssEntry, { style: "expanded" });
      compiledCss = res.css.endsWith("\n") ? res.css : `${res.css}\n`;
    } catch (err) {
      errors.push(`src/styles/main.scss: Sass compile failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const stylelintConfig = path.join(root, "stylelint.config.mjs");
  if (fs.existsSync(stylelintConfig)) {
    const slOut = await stylelint.lint({
      code: compiledCss,
      codeFilename: stylesPath,
      configFile: stylelintConfig,
    });
    for (const res of slOut.results) {
      for (const w of res.warnings) {
        errors.push(`styles.css:${w.line}:${w.column}: [${w.severity}] ${w.text} (${w.rule})`);
      }
    }
  }

  errors.push(...lintCssText(compiledCss, "src/styles/main.scss"));
  for (const token of REQUIRED_COMPANION_CSS_CONTRACT) {
    if (!compiledCss.includes(token)) {
      errors.push(`src/styles/main.scss: missing shared contract token/selector "${token}"`);
    }
    if (!stylesCss.includes(token)) {
      errors.push(`styles.css: missing shared contract token/selector "${token}"`);
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const versions = JSON.parse(fs.readFileSync(path.join(root, "versions.json"), "utf8"));

  if (/\bobsidian\b/i.test(manifest.name || "")) {
    errors.push(`manifest.json: plugin name "${manifest.name}" must not contain "Obsidian"`);
  }
  if (manifest.version !== pkg.version) {
    errors.push(`manifest.json version (${manifest.version}) !== package.json version (${pkg.version})`);
  }
  if (versions[manifest.version] !== manifest.minAppVersion) {
    errors.push(
      `versions.json[${manifest.version}] (${versions[manifest.version]}) !== manifest.minAppVersion (${manifest.minAppVersion})`
    );
  }

  return errors;
}

function runSelfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "companion-budgets-"));
  try {
    assert.deepEqual(lintBundleBudgets(root), []);
    for (const [name, limit] of [["main.js", MAX_MAIN_JS_BYTES], ["styles.css", MAX_STYLES_CSS_BYTES]]) {
      const file = path.join(root, name);
      fs.writeFileSync(file, Buffer.alloc(limit));
      assert.deepEqual(lintBundleBudgets(root), []);
      fs.appendFileSync(file, "x");
      assert.deepEqual(lintBundleBudgets(root), [`${name}: ${limit + 1} bytes exceeds budget of ${limit} bytes`]);
      fs.unlinkSync(file);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  const badCases = [
    {
      name: "direct style assignment",
      file: "src/test.ts",
      code: 'el.style.transform = "translateX(0)";',
    },
    {
      name: "document.createElement",
      file: "src/test.ts",
      code: 'const d = document.createElement("div");',
    },
    {
      name: "innerHTML usage",
      file: "src/test.ts",
      code: 'el.innerHTML = "<span>x</span>";',
    },
    {
      name: "setDynamicTooltip usage",
      file: "src/test.ts",
      code: 'slider.setDynamicTooltip();',
    },
    {
      name: "static layout in setCssProps",
      file: "src/test.ts",
      code: 'el.setCssProps({ position: "fixed", left: "-9999px" });',
    },
    {
      name: "Title Case command name",
      file: "src/main.ts",
      code: 'this.addCommand({ id: "x", name: "Open Book Reader", callback: () => {} });',
    },
    {
      name: "network fetch() call",
      file: "src/test.ts",
      code: 'void fetch("https://example.com");',
    },
    {
      name: "dynamic <style> element",
      file: "src/test.ts",
      code: 'const s = head.createEl("style");',
    },
    {
      name: "globalThis usage",
      file: "src/test.ts",
      code: 'const g = globalThis as { moment?: unknown };',
    },
    {
      name: "stray console.log()",
      file: "src/test.ts",
      code: 'console.log("debug");',
    },
  ];

  if (lintReleaseScript('fs.writeFileSync(path.join(outDir, "SHA256SUMS.txt"), x);').length === 0) {
    throw new Error("[lint:self-test] failed to catch: checksum file in release asset dir");
  }

  for (const tc of badCases) {
    const errs = lintSourceText(tc.file, tc.code);
    if (errs.length === 0) {
      throw new Error(`[lint:self-test] failed to catch: ${tc.name}`);
    }
  }

  const i18nBadCases = [
    {
      name: "i18n Title Case violation",
      code: `
        const EN_MESSAGES = { "cmd.open": "Open Book Reader" } as const;
        const ZH_MESSAGES = { "cmd.open": "打开翻书阅读器" };
      `,
    },
    {
      name: "i18n en/zh missing key violation",
      code: `
        const EN_MESSAGES = { "cmd.open": "Open book", "cmd.extra": "Extra action" } as const;
        const ZH_MESSAGES = { "cmd.open": "打开书" };
      `,
    },
    {
      name: "i18n banned Chinese jargon violation",
      code: `
        const EN_MESSAGES = { "cmd.open": "Open book" } as const;
        const ZH_MESSAGES = { "cmd.open": "打开翻书器" };
      `,
    },
  ];

  for (const tc of i18nBadCases) {
    const res = lintI18nSource(tc.code);
    if (res.errors.length === 0) {
      throw new Error(`[lint:self-test] failed to catch: ${tc.name}`);
    }
  }

  const cssBadCases = [
    {
      name: "CSS !important rule",
      code: `.wf-reader-stage { color: var(--wf-ink) !important; }`,
    },
    {
      name: "CSS external url()",
      code: `.wf-reader-stage { background-image: url("https://example.com/bg.png"); }`,
    },
    {
      name: "CSS unscoped global selector",
      code: `.markdown-preview-view p { color: var(--wf-ink); }`,
    },
    {
      name: "CSS @layer cascade trap",
      code: `@layer companion { .wf-reader-stage { color: var(--wf-ink); } }`,
    },
    {
      name: "CSS 100vh mobile trap",
      code: `.wf-reader-stage { height: 100vh; }`,
    },
    {
      name: "CSS scrollbar-width: thin Win32 trap",
      code: `.wf-reader-toc { scrollbar-width: thin; }`,
    },
    {
      name: "CSS unguarded .workspace > position: relative",
      code: `body.wf-companion-meadow .workspace > * { position: relative; }`,
    },
    {
      name: "CSS unguarded > .view-header position: relative",
      code: `.wf-book-reader-pane > .view-header { position: relative; }`,
    },
  ];

  for (const tc of cssBadCases) {
    const errs = lintCssText(tc.code, "styles.css");
    if (errs.length === 0) {
      throw new Error(`[lint:self-test] failed to catch: ${tc.name}`);
    }
  }
  console.log(
    `[lint:self-test] all ${badCases.length + i18nBadCases.length + cssBadCases.length} review violation cases were blocked`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
    process.exit(0);
  }

  const errors = await lintRepo(ROOT);
  if (errors.length > 0) {
    for (const err of errors) console.error(`[lint] ${err}`);
    process.exit(1);
  }
  console.log("[lint] OK — community plugin review & metadata checks passed");
}
