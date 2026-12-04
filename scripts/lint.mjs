import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

function isUiLabelKey(key) {
  return (
    key.startsWith("cmd.") ||
    key.startsWith("action.") ||
    key.startsWith("settings.group") ||
    (key.startsWith("settings.") && key.endsWith(".name")) ||
    key.startsWith("anno.") ||
    key.startsWith("reader.")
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

const REQUIRED_COMPANION_CSS_CONTRACT = [
  "--wf-paper",
  "--wf-ink",
  "--wf-veil-rgb",
  ".wf-companion-scene",
  ".wf-reader-viewport",
  ".wf-reader-stage",
  ".wf-reader-content",
  ".wf-reader-toc",
  ".wf-reader-fn-pop",
  ".wf-margin-check",
  ".sidenote",
  "wf-sidenotes-active",
  "wf-sidenotes-hide-floated",
  ".wf-scroll-fade",
  ".wf-reader-search",
  ".wf-lp-fn-aside",
];

export function lintRepo(root = ROOT) {
  const errors = [];
  const warnings = [];
  const srcDir = path.join(root, "src");
  const tsFiles = walkTsFiles(srcDir);
  for (const file of tsFiles) {
    const rel = path.relative(root, file);
    const raw = fs.readFileSync(file, "utf8");
    errors.push(...lintSourceText(rel, raw));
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

  const stylesCss = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  for (const token of REQUIRED_COMPANION_CSS_CONTRACT) {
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
  ];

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
  ];

  for (const tc of i18nBadCases) {
    const res = lintI18nSource(tc.code);
    if (res.errors.length === 0) {
      throw new Error(`[lint:self-test] failed to catch: ${tc.name}`);
    }
  }
  console.log(`[lint:self-test] all ${badCases.length + i18nBadCases.length} review violation cases were blocked`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
    process.exit(0);
  }

  const errors = lintRepo(ROOT);
  if (errors.length > 0) {
    for (const err of errors) console.error(`[lint] ${err}`);
    process.exit(1);
  }
  console.log("[lint] OK — community plugin review & metadata checks passed");
}
