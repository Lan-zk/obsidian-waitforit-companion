import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

function findChromeBinary() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Could not find Google Chrome binary. Set CHROME_PATH env variable.");
}

export async function withChrome(fn, { webgl = true } = {}) {
  const chromeBin = findChromeBinary();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-companion-chrome-"));

  const args = [
    "--headless=new",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--allow-file-access-from-files",
    "--hide-scrollbars",
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-pipe",
  ];

  if (webgl) {
    args.push(
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--enable-unsafe-swiftshader"
    );
  } else {
    args.push("--disable-gpu");
  }

  const proc = spawn(chromeBin, args, {
    stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  const pending = new Map();
  let rxBuffer = "";

  proc.stdio[4].on("data", (chunk) => {
    rxBuffer += chunk.toString("utf8");
    let nulIndex;
    while ((nulIndex = rxBuffer.indexOf("\0")) !== -1) {
      const raw = rxBuffer.slice(0, nulIndex);
      rxBuffer = rxBuffer.slice(nulIndex + 1);
      if (!raw) continue;
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      }
    }
  });

  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    const payload = sessionId ? { id, sessionId, method, params } : { id, method, params };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      proc.stdio[3].write(JSON.stringify(payload) + "\0");
    });
  }

  async function openPage(url, { width = 1440, height = 900, deviceScaleFactor = 2 } = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Page.enable", {}, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor, mobile: false },
      sessionId
    );
    await send("Page.navigate", { url }, sessionId);
    await send(
      "Runtime.evaluate",
      {
        expression: `new Promise((resolve) => {
          const settle = () => document.fonts.ready.then(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
          );
          if (document.readyState === "complete") settle();
          else window.addEventListener("load", settle, { once: true });
        })`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId
    );

    return {
      async evaluate(fnOrExpr, arg) {
        const expression =
          typeof fnOrExpr === "function"
            ? `(${fnOrExpr.toString()})(${JSON.stringify(arg)})`
            : fnOrExpr;
        const res = await send(
          "Runtime.evaluate",
          { expression, awaitPromise: true, returnByValue: true },
          sessionId
        );
        if (res.exceptionDetails) {
          throw new Error(
            `Page evaluate error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`
          );
        }
        return res.result.value;
      },
      async setEmulatedMedia({ media = "", features = [] } = {}) {
        await send("Emulation.setEmulatedMedia", { media, features }, sessionId);
      },
      async screenshot(outPath) {
        const { data } = await send(
          "Page.captureScreenshot",
          { format: "png", captureBeyondViewport: false },
          sessionId
        );
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from(data, "base64"));
      },
      async close() {
        await send("Target.closeTarget", { targetId });
      },
    };
  }

  try {
    return await fn({ openPage, send });
  } finally {
    try {
      await Promise.race([
        send("Browser.close"),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
    } catch {
      // Ignore if pipe already closed
    }
    proc.kill();
    if (proc.exitCode === null) {
      await new Promise((resolve) => proc.once("exit", resolve));
    }
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
    } catch {
      // Ignore transient cleanup failure
    }
  }
}
