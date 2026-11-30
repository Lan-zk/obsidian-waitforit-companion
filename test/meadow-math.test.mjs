import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadMathModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "meadow", "math.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const SAMPLE_PALETTE = {
  ink: [53, 52, 49, 1],
  paper: [250, 249, 246, 1],
  night: false,
  sway: 12,
  shore: 25,
  origin: 0.665,
  drift: 0.135,
  bend: 0.095,
  curve: 5.3,
  density: 1.35,
  grassHeight: 1.25,
  windStrength: 1.0,
  windDirection: 1,
  streamWidth: 0.265,
  waterAmplitude: 0.004,
  alphaFar: 0.14,
  alphaNear: 0.32,
  horizon: 0.55,
};

test("createSeededRandom produces deterministic unit-interval values", async () => {
  const { createSeededRandom } = await loadMathModule();
  const r1 = createSeededRandom(271021);
  const r2 = createSeededRandom(271021);
  const seq1 = Array.from({ length: 16 }, () => r1());
  const seq2 = Array.from({ length: 16 }, () => r2());
  assert.deepEqual(seq1, seq2);
  for (const v of seq1) {
    assert.ok(v >= 0 && v < 1, `Expected [0,1), got ${v}`);
  }
});

test("buildMeadowGeometry builds deterministic stars, grass blades, and valid stream bounds", async () => {
  const { buildMeadowGeometry } = await loadMathModule();
  const g1 = buildMeadowGeometry(1440, 900, SAMPLE_PALETTE);
  const g2 = buildMeadowGeometry(1440, 900, SAMPLE_PALETTE);

  assert.equal(g1.width, 1080);
  assert.equal(g1.height, 675);
  assert.equal(g1.small, false);
  assert.ok(g1.stars.length > 200, "Expected populated star field");
  assert.ok(g1.staticBlades.length > 400, "Expected populated static distant grass");
  assert.ok(g1.dynamicBlades.length > 3000, "Expected populated foreground swaying grass");
  assert.equal(g1.staticData.length, g1.staticBlades.length * 7);
  assert.equal(g1.dynamicData.length, g1.dynamicBlades.length * 7);
  assert.deepEqual(Array.from(g1.dynamicData.slice(0, 28)), Array.from(g2.dynamicData.slice(0, 28)));

  assert.ok(g1.streamBounds.x >= 0 && g1.streamBounds.x < g1.width);
  assert.ok(g1.streamBounds.y >= Math.floor(g1.horizonY));
  assert.ok(g1.streamBounds.width > 100 && g1.streamBounds.x + g1.streamBounds.width <= g1.width);
  assert.ok(g1.streamBounds.height > 100);
});

test("windAt varies smoothly with phase and respects windStrength", async () => {
  const { windAt } = await loadMathModule();
  const w0 = windAt(0.5, 0.7, 0, 1.0, 1);
  const w1 = windAt(0.5, 0.7, 0.05, 1.0, 1);
  const wHalf = windAt(0.5, 0.7, 0, 0.5, 1);

  assert.ok(w0 > 0);
  assert.ok(Math.abs(w1 - w0) < 0.05, "Adjacent phase steps should be continuous");
  assert.ok(Math.abs(wHalf - w0 * 0.5) < 1e-9, "Wind scales linearly with windStrength");
});
