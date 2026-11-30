export interface MeadowPalette {
  ink: [number, number, number, number];
  paper: [number, number, number, number];
  night: boolean;
  sway: number;
  shore: number;
  origin: number;
  drift: number;
  bend: number;
  curve: number;
  density: number;
  grassHeight: number;
  windStrength: number;
  windDirection: number;
  streamWidth: number;
  waterAmplitude: number;
  alphaFar: number;
  alphaNear: number;
  horizon: number;
}

export interface StarInstance {
  x: number;
  y: number;
  radius: number;
  opacity: number;
}

export interface BladeInstance {
  x: number;
  y: number;
  depth: number;
  length: number;
  lean: number;
  breadth: number;
  opacity: number;
  active: boolean;
}

export interface StreamBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MeadowGeometry {
  width: number;
  height: number;
  scale: number;
  horizonY: number;
  small: boolean;
  stars: StarInstance[];
  staticBlades: BladeInstance[];
  dynamicBlades: BladeInstance[];
  streamBounds: StreamBounds;
  rippleStep: number;
  rippleWidth: number;
  rippleHeight: number;
  staticStars: Float32Array;
  staticData: Float32Array;
  dynamicData: Float32Array;
}

export function createSeededRandom(initialSeed = 271021): () => number {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function horizonEdge(x: number, width: number, height: number, horizonY: number): number {
  return (
    horizonY +
    height * (Math.sin((x / width) * 4.8 + 0.6) * 0.018 + Math.cos((x / width) * 8.2) * 0.007)
  );
}

export function streamCreek(
  depth: number,
  width: number,
  height: number,
  horizonY: number,
  small: boolean,
  palette: Pick<MeadowPalette, "origin" | "drift" | "curve" | "bend" | "streamWidth">
): { x: number; y: number; half: number } {
  return {
    x:
      width *
      (palette.origin -
        (small ? 0.1 : 0) +
        depth * palette.drift +
        Math.sin(depth * palette.curve) * palette.bend * (small ? 4 / 3 : 1)),
    y: horizonY + (height - horizonY) * depth,
    half:
      width *
      (0.0025 + palette.streamWidth * 0.5 * Math.pow(Math.max(0, depth), 1.4)) *
      (1 + Math.sin(depth * 27) * 0.07 + Math.sin(depth * 61) * 0.035),
  };
}

export function shoreWidth(depth: number, shore: number, scale: number): number {
  return shore * scale * (0.3 + Math.max(0, depth) * 0.7);
}

export function waterCoverage(
  x: number,
  depth: number,
  width: number,
  creek: { x: number; half: number },
  shorePx: number
): number {
  const irregularity = Math.sin(depth * 47 + (x / width) * 13) * 0.16 + Math.sin(depth * 119) * 0.08;
  const mix = Math.max(0, Math.min(1, (creek.half - Math.abs(x - creek.x)) / shorePx + 0.45 + irregularity));
  return mix * mix * (3 - 2 * mix);
}

export function windAt(
  xNorm: number,
  depth: number,
  phase: number,
  windStrength: number,
  windDirection: number
): number {
  const travel = phase * windDirection - xNorm * 2.6 + depth * 1.4;
  return (
    windStrength *
    (0.18 +
      (0.5 + 0.5 * Math.sin(travel)) * (0.62 + 0.2 * Math.sin(travel * 0.47 + 0.8)) +
      0.06 * Math.sin(travel * 1.8 + depth))
  );
}

export function packBlades(blades: BladeInstance[]): Float32Array {
  const data = new Float32Array(blades.length * 7);
  for (let i = 0; i < blades.length; i += 1) {
    const b = blades[i];
    data[i * 7] = b.x;
    data[i * 7 + 1] = b.y;
    data[i * 7 + 2] = b.depth;
    data[i * 7 + 3] = b.length;
    data[i * 7 + 4] = b.lean;
    data[i * 7 + 5] = b.breadth;
    data[i * 7 + 6] = b.opacity;
  }
  return data;
}

export function buildMeadowGeometry(
  cssWidth: number,
  cssHeight: number,
  palette: MeadowPalette
): MeadowGeometry {
  const width = Math.min(1080, Math.max(1, Math.round(cssWidth)));
  const height = Math.max(1, Math.round((width * cssHeight) / Math.max(1, cssWidth)));
  const scale = width / Math.max(1, cssWidth);
  const horizonY = height * palette.horizon;
  const small = cssWidth <= 520;
  const random = createSeededRandom(271021);

  const stars: StarInstance[] = [];
  const starTotal = Math.round((cssWidth * cssHeight) / 4200);
  for (let s = 0; s < starTotal; s += 1) {
    stars.push({
      x: random() * width,
      y: random() * horizonY * 0.9,
      radius: (0.45 + Math.pow(random(), 3) * 1.05) * scale,
      opacity: 0.25 + random() * 0.65,
    });
  }

  const grass: BladeInstance[] = [];
  const count = Math.round((small ? 2100 : 6500) * palette.density);
  for (let i = 0; i < count; i += 1) {
    const x = random() * width;
    const depth = Math.pow(random(), 0.8);
    const eY = horizonEdge(x, width, height, horizonY);
    const y = eY + (height - eY) * depth;
    const normY = (y - horizonY) / Math.max(1, height - horizonY);
    const creek = streamCreek(normY, width, height, horizonY, small, palette);
    const cov = waterCoverage(x, normY, width, creek, shoreWidth(normY, palette.shore, scale));
    if (cov > 0.92 || random() < cov * 0.78) continue;

    const patch =
      0.5 +
      0.25 * Math.sin((x / width) * 23 + depth * 13) +
      0.25 * Math.cos((x / width) * 39 - depth * 17);
    if (random() > 0.35 + patch * 0.65) continue;

    grass.push({
      x,
      y,
      depth,
      length: palette.grassHeight * (2 + Math.pow(depth, 1.35) * 29) * scale * (0.4 + random() * 1.15),
      lean: (random() - 0.5) * 17 * scale * depth,
      breadth: (0.3 + random() * 0.65) * scale * (0.25 + depth),
      opacity: 0.28 + random() * 0.72,
      active: depth > 0.16,
    });
  }

  const banks = Math.round((small ? 120 : 240) * palette.density);
  for (let j = 0; j < banks; j += 1) {
    const d = 0.12 + random() * 0.88;
    const bank = streamCreek(d, width, height, horizonY, small, palette);
    const side = j % 2 === 0 ? -1 : 1;
    if (random() > 0.45 + 0.4 * Math.sin(d * 18 + side * 0.7)) continue;
    const rootX = bank.x + side * (bank.half + (0.1 + random() * 0.9) * shoreWidth(d, palette.shore, scale));
    grass.push({
      x: rootX,
      y: bank.y,
      depth: d,
      length: palette.grassHeight * (3 + d * 22) * scale * (0.6 + random() * 0.65),
      lean: -side * (4 + d * 9) * scale,
      breadth: (0.4 + random() * 0.7) * scale * (0.3 + d),
      opacity: 0.25 + random() * 0.35,
      active: true,
    });
  }

  grass.sort((a, b) => a.y - b.y);

  let left = width;
  let right = 0;
  for (let step = 0; step <= 100; step += 1) {
    const dd = step / 100;
    const p = streamCreek(dd, width, height, horizonY, small, palette);
    const sh = shoreWidth(dd, palette.shore, scale) * 0.8;
    left = Math.min(left, p.x - (p.half + sh));
    right = Math.max(right, p.x + (p.half + sh));
  }
  left = Math.max(0, Math.min(width - 1, left));
  right = Math.max(left + 1, Math.min(width, right));

  const streamBounds: StreamBounds = {
    x: Math.floor(left),
    y: Math.floor(horizonY),
    width: Math.max(1, Math.ceil(right) - Math.floor(left)),
    height: Math.max(1, height - Math.floor(horizonY)),
  };
  const rippleStep = Math.max(2, width / 540);
  const rippleWidth = Math.max(1, Math.ceil(streamBounds.width / rippleStep));
  const rippleHeight = Math.max(1, Math.ceil(streamBounds.height / rippleStep));

  const staticBlades: BladeInstance[] = [];
  const dynamicBlades: BladeInstance[] = [];
  for (const blade of grass) {
    if (blade.active) dynamicBlades.push(blade);
    else staticBlades.push(blade);
  }

  const staticStars = new Float32Array(stars.length * 4);
  for (let i = 0; i < stars.length; i += 1) {
    staticStars[i * 4] = stars[i].x;
    staticStars[i * 4 + 1] = stars[i].y;
    staticStars[i * 4 + 2] = stars[i].radius;
    staticStars[i * 4 + 3] = stars[i].opacity;
  }

  return {
    width,
    height,
    scale,
    horizonY,
    small,
    stars,
    staticBlades,
    dynamicBlades,
    streamBounds,
    rippleStep,
    rippleWidth,
    rippleHeight,
    staticStars,
    staticData: packBlades(staticBlades),
    dynamicData: packBlades(dynamicBlades),
  };
}
