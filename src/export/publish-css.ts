import type { Vault } from "obsidian";

export const PUBLISH_CSS_PATH = "publish.css";

export const STANDALONE_PUBLISH_CSS = `/* Waitforit standalone paper */
:where(.published-container) {
  --background-primary: #faf7ef;
  --background-secondary: #f0ece2;
  --text-normal: #302b25;
  --text-muted: #61564a;
  --text-accent: #744624;
  --background-modifier-border: #c6b9aa;
}
:where(.theme-dark .published-container, .theme-dark.published-container) {
  --background-primary: #282522;
  --background-secondary: #302c28;
  --text-normal: #eee8dc;
  --text-muted: #c7bbad;
  --text-accent: #edbd8e;
  --background-modifier-border: #776c60;
}
:where(.published-container) .markdown-preview-sizer {
  max-width: 41rem;
  margin-inline: auto;
  font-family: Georgia, "Songti SC", "Noto Serif CJK SC", serif;
  line-height: 1.72;
}
:where(.published-container) .markdown-preview-sizer a {
  color: var(--text-accent);
  text-decoration: underline;
  text-underline-offset: 0.15em;
}
`;

export function mergePublishCss(base?: string, enhancement?: string): string {
  return [base?.trim() || STANDALONE_PUBLISH_CSS.trim(), enhancement?.trim()]
    .filter(Boolean).join("\n\n") + "\n";
}

export async function readCombinedPublishCss(vault: Vault, activeTheme: string): Promise<string> {
  const { adapter, configDir } = vault;
  const readOptional = async (path: string) => await adapter.exists(path) ? adapter.read(path) : undefined;
  const [base, enhancement] = await Promise.all([
    activeTheme.toLowerCase() === "waitforit"
      ? readOptional(`${configDir}/themes/${activeTheme}/publish.css`)
      : undefined,
    readOptional(`${configDir}/snippets/wf-publish-enhance.css`),
  ]);
  return mergePublishCss(base, enhancement);
}

export async function writeCombinedPublishCss(vault: Vault, css: string): Promise<void> {
  await vault.adapter.write(PUBLISH_CSS_PATH, css);
}
