import { runNoteFeaturesSuite } from "./tests/n-features.mjs";
import { withChrome } from "./lib/chrome-cdp.mjs";
import { buildBundles, HARNESS_URL, injectBundles } from "./tests/shared.mjs";
import { runMeadowSuite } from "./tests/meadow.mjs";
import { runReaderPaginationSuite } from "./tests/reader-pagination.mjs";
import { runAnnotationsFlowSuite } from "./tests/annotations-flow.mjs";
import { runMobileLayoutSuite } from "./tests/mobile-layout.mjs";
import { runBookshelfSuite } from "./tests/bookshelf.mjs";

import { runStandaloneFallbackSuite } from "./tests/standalone-fallback.mjs";

const only = process.argv.find((arg) => arg.startsWith("--suite="))?.slice("--suite=".length) ?? "all";
const runs = (name) => only === "all" || only === name;

await buildBundles();

await withChrome(async ({ openPage }) => {
  const page = await openPage(HARNESS_URL, { width: 1440, height: 900, deviceScaleFactor: 2 });
  if (only === "all" || only === "reader-pagination" || only === "annotations-flow") {
    await injectBundles(page);
  }
  if (runs("meadow")) await runMeadowSuite(page);
  if (runs("reader-pagination")) await runReaderPaginationSuite(page);
  if (runs("annotations-flow")) await runAnnotationsFlowSuite(page);
  await page.close();
  if (runs("n-features")) await runNoteFeaturesSuite(openPage);
  if (runs("mobile-layout")) await runMobileLayoutSuite(openPage);
  if (runs("bookshelf")) await runBookshelfSuite(openPage);
  if (runs("standalone-fallback")) await runStandaloneFallbackSuite(openPage);
});

console.log(`[test:e2e] Chromium suites verified (${only})`);
