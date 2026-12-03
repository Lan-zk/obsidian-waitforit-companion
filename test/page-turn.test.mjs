import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadPageTurn() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "page-turn.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

function polyArea(poly) {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

test("clampFoldTip keeps corner inextensible around both spine pins", async () => {
  const { clampFoldTip } = await loadPageTurn();
  const W = 400;
  const H = 600;
  const clamped = clampFoldTip({ x: 900, y: 900 }, W, H, 0, H);
  assert.ok(Math.hypot(clamped.x - 0, clamped.y - H) <= W + 0.05);
  assert.ok(Math.hypot(clamped.x - 0, clamped.y - 0) <= Math.hypot(W, H) + 0.05);
});

test("clipPolygonByHalfPlane partitions rectangle area cleanly", async () => {
  const { clipPolygonByHalfPlane } = await loadPageTurn();
  const W = 400;
  const H = 600;
  const rect = [
    { x: 0, y: 0 },
    { x: W, y: 0 },
    { x: W, y: H },
    { x: 0, y: H },
  ];
  const origin = { x: 250, y: 450 };
  const inv = 1 / Math.hypot(1, 0.4);
  const normal = { x: inv, y: 0.4 * inv };

  const kept = clipPolygonByHalfPlane(rect, origin, normal, true);
  const flipped = clipPolygonByHalfPlane(rect, origin, normal, false);
  assert.ok(kept.length >= 3 && flipped.length >= 3);
  const total = polyArea(kept) + polyArea(flipped);
  assert.ok(Math.abs(total - W * H) < 0.05, `Expected partitioned area ${W * H}, got ${total}`);
});

test("computeCurlGeometry maintains exact seam and rest alignment in both directions", async () => {
  const { computeCurlGeometry, easePageCurl } = await loadPageTurn();
  const W = 420;
  const H = 560;

  // 1. At rest (progress = 0)
  const rest = computeCurlGeometry({
    sheetWidth: W,
    sheetHeight: H,
    direction: 1,
    tip: { x: W, y: H },
    anchorY: H,
  });
  assert.equal(rest.backVisible, false);
  assert.equal(rest.shadowIntensity, 0);
  assert.equal(rest.polyKept.length, 4);

  // 2. Mid-curl forward: seam midpoint invariant & non-empty kept/back polygons
  const mid = computeCurlGeometry({
    sheetWidth: W,
    sheetHeight: H,
    direction: 1,
    tip: { x: 80, y: H - 70 },
    anchorY: H,
  });
  assert.equal(mid.backVisible, true);
  assert.ok(mid.shadowIntensity > 0.4);
  assert.ok(mid.polyKept.length >= 3 && mid.polyBackUv.length >= 3);

  // Verify backCreaseMidUv maps right back onto midpoint under rigid transform!
  const cosT = Math.cos(mid.backAngleRad);
  const sinT = Math.sin(mid.backAngleRad);
  const mappedMidX = mid.backOrigin.x + mid.backCreaseMidUv.x * cosT - mid.backCreaseMidUv.y * sinT;
  const mappedMidY = mid.backOrigin.y + mid.backCreaseMidUv.x * sinT + mid.backCreaseMidUv.y * cosT;
  assert.ok(Math.abs(mappedMidX - mid.midpoint.x) < 0.05);
  assert.ok(Math.abs(mappedMidY - mid.midpoint.y) < 0.05);

  // 3. End state forward -> aligned at (-W, 0), rotation ~0 rad
  const endNext = computeCurlGeometry({
    sheetWidth: W,
    sheetHeight: H,
    direction: 1,
    tip: { x: -W, y: H },
    anchorY: H,
  });
  assert.equal(endNext.polyKept.length, 0);
  assert.equal(endNext.backVisible, true);
  assert.ok(Math.abs(endNext.backOrigin.x - -W) < 0.05);
  assert.ok(Math.abs(endNext.backOrigin.y) < 0.05);
  assert.ok(Math.abs(endNext.backAngleRad) < 1e-4);

  // 4. End state backward -> aligned at (+W, 0), rotation ~0 rad
  const endPrev = computeCurlGeometry({
    sheetWidth: W,
    sheetHeight: H,
    direction: -1,
    tip: { x: 2 * W, y: H },
    anchorY: H,
  });
  assert.equal(endPrev.polyKept.length, 0);
  assert.equal(endPrev.backVisible, true);
  assert.ok(Math.abs(endPrev.backOrigin.x - W) < 0.05);
  assert.ok(Math.abs(endPrev.backOrigin.y) < 0.05);
  assert.ok(Math.abs(endPrev.backAngleRad) < 1e-4);

  assert.equal(easePageCurl(0), 0);
  assert.equal(easePageCurl(1), 1);
  assert.ok(easePageCurl(0.1) < 0.08, `Expected gentle start, got ${easePageCurl(0.1)}`);
  assert.ok(easePageCurl(0.5) > 0.45 && easePageCurl(0.5) < 0.65);
  let prev = -1;
  for (let i = 0; i <= 20; i += 1) {
    const v = easePageCurl(i / 20);
    assert.ok(v >= prev, "easePageCurl must be monotonically non-decreasing");
    prev = v;
  }
});

test("WheelTurnDetector turns once per macOS trackpad inertia swipe", async () => {
  const { WheelTurnDetector } = await loadPageTurn();
  const det = new WheelTurnDetector();

  let turns = 0;
  let now = 1000;
  // Active flick + 900ms inertia tail with jitter and a 140ms tail gap
  const deltas = [18, 32, 40, 26, 16, 9, 4, 9, 3, 2, 1, 5, 2, 1];
  for (let i = 0; i < deltas.length; i += 1) {
    now += i === deltas.length - 3 ? 140 : 16;
    const dir = det.feed({ deltaX: deltas[i], deltaY: 0, deltaMode: 0, now });
    if (dir !== 0) {
      assert.equal(dir, 1);
      turns += 1;
    }
  }
  assert.equal(turns, 1, "Single macOS inertia swipe must produce exactly 1 turn");

  // Second distinct swipe after 300ms silence
  now += 300;
  const second = det.feed({ deltaX: 35, deltaY: 0, deltaMode: 0, now });
  assert.equal(second, 1);

  // Opposite-direction reversal after 220ms
  now += 220;
  const rev = det.feed({ deltaX: -32, deltaY: 0, deltaMode: 0, now });
  assert.equal(rev, -1);
});

test("WheelTurnDetector ignores micro-brushes and handles discrete mouse wheel notches", async () => {
  const { WheelTurnDetector } = await loadPageTurn();
  const det = new WheelTurnDetector();

  let now = 5000;
  for (const d of [2, 3, 2]) {
    now += 16;
    assert.equal(det.feed({ deltaX: d, deltaY: 0, deltaMode: 0, now }), 0);
  }

  det.reset();
  now = 10000;
  assert.equal(det.feed({ deltaX: 0, deltaY: 100, deltaMode: 0, now }), 1);
  now += 320;
  assert.equal(det.feed({ deltaX: 0, deltaY: 100, deltaMode: 0, now }), 1);
});
