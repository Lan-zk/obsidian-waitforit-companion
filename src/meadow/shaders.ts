export const BLADE_SEGMENTS = 12;
export const BLADE_VERTS = (BLADE_SEGMENTS + 1) * 2;

export const UNIFORM_NAMES = [
  "uSize",
  "uHorizon",
  "uOriginEff",
  "uDrift",
  "uBendEff",
  "uCurve",
  "uStreamWidth",
  "uShoreScaled",
  "uPaper",
  "uInk",
  "uInkAlpha",
  "uAlphaFar",
  "uAlphaNear",
  "uNight",
  "uNightFactor",
  "uPhase",
  "uWindStrength",
  "uWindDirection",
  "uSway",
  "uScale",
  "uMoving",
  "uBounds",
  "uStep",
  "uRippleSize",
  "uAmplitude",
  "uAspect",
  "uRect",
  "uTex",
] as const;

const COMMON = `precision highp float;
uniform vec2 uSize;
uniform float uHorizon;
uniform float uOriginEff;
uniform float uDrift;
uniform float uBendEff;
uniform float uCurve;
uniform float uStreamWidth;
uniform float uShoreScaled;
vec3 creekAt(float d){
  float halfW = uSize.x * (0.0025 + uStreamWidth * 0.5 * pow(max(0.0, d), 1.4)) * (1.0 + sin(d * 27.0) * 0.07 + sin(d * 61.0) * 0.035);
  return vec3(uSize.x * (uOriginEff + d * uDrift + sin(d * uCurve) * uBendEff), uHorizon + (uSize.y - uHorizon) * d, halfW);
}
`;

export const VS_TERRAIN = `#version 300 es
void main(){
  vec2 p[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(p[gl_VertexID], 0.0, 1.0);
}`;

export const FS_TERRAIN = `#version 300 es
${COMMON}
uniform vec3 uPaper;
uniform vec3 uInk;
uniform float uInkAlpha;
uniform float uAlphaFar;
uniform float uAlphaNear;
uniform float uNight;
out vec4 fragColor;
void main(){
  float px = floor(gl_FragCoord.x);
  float iy = uSize.y - 1.0 - floor(gl_FragCoord.y);
  float edgeY = uHorizon + uSize.y * (sin(px / uSize.x * 4.8 + 0.6) * 0.018 + cos(px / uSize.x * 8.2) * 0.007);
  float depth = max(0.0, (iy - edgeY) / (uSize.y - edgeY));
  float dd = max(0.0, (iy - uHorizon) / (uSize.y - uHorizon));
  vec3 creek = creekAt(dd);
  float fog = 1.0 - exp(-depth * 9.0);
  float strength = uAlphaFar + (uAlphaNear - uAlphaFar) * depth;
  float fold = 0.34 + 0.12 * sin(px / uSize.x * 7.0 + depth * 4.0) + 0.07 * cos(px / uSize.x * 13.0 - depth * 6.0);
  float shore = uShoreScaled * (0.3 + max(0.0, dd) * 0.7);
  float irr = sin(dd * 47.0 + px / uSize.x * 13.0) * 0.16 + sin(dd * 119.0) * 0.08;
  float mixv = clamp((creek.z - abs(px - creek.x)) / shore + 0.45 + irr, 0.0, 1.0);
  float coverage = mixv * mixv * (3.0 - 2.0 * mixv);
  float waterShade = 1.0 + mix(-0.10, 0.28, uNight) * coverage;
  float bankDistance = (abs(px - creek.x) - creek.z) / max(shore, 1.0);
  float wetMargin = exp(-bankDistance * bankDistance * 3.0);
  float shade = strength * fog * (fold * waterShade + wetMargin * mix(0.045, -0.025, uNight)) * uInkAlpha;
  fragColor = vec4(mix(uPaper, uInk, shade), 1.0);
}`;

export const VS_STAR = `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aStar;
uniform vec2 uSize;
out vec2 vCenter;
out float vRadius;
out float vOpacity;
void main(){
  float reach = aStar.z + 1.0;
  vec2 pos = aStar.xy + aCorner * reach;
  gl_Position = vec4(pos.x / uSize.x * 2.0 - 1.0, 1.0 - pos.y / uSize.y * 2.0, 0.0, 1.0);
  vCenter = aStar.xy;
  vRadius = aStar.z;
  vOpacity = aStar.w;
}`;

export const FS_STAR = `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec3 uInk;
uniform float uInkAlpha;
uniform float uNightFactor;
in vec2 vCenter;
in float vRadius;
in float vOpacity;
out vec4 fragColor;
void main(){
  vec2 pix = vec2(floor(gl_FragCoord.x) + 0.5, uSize.y - 0.5 - floor(gl_FragCoord.y));
  float covered = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec2 samplePos = pix - 0.5 + vec2((float(i) + 0.5) / 4.0, (float(j) + 0.5) / 4.0);
      covered += step(distance(samplePos, vCenter), vRadius);
    }
  }
  float alpha = vOpacity * uNightFactor * uInkAlpha * (covered / 16.0);
  if (alpha <= 0.0) { discard; }
  fragColor = vec4(uInk, alpha);
}`;

export const VS_GRASS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aGeom;
layout(location = 1) in vec4 aBlade;
layout(location = 2) in vec3 aShape;
uniform vec2 uSize;
uniform float uPhase;
uniform float uWindStrength;
uniform float uWindDirection;
uniform float uSway;
uniform float uScale;
uniform float uAlphaFar;
uniform float uAlphaNear;
uniform float uMoving;
out float vAlpha;
vec2 bezier2(vec2 p0, vec2 p1, vec2 p2, float t){ float u = 1.0 - t; return u * u * p0 + 2.0 * u * t * p1 + t * t * p2; }
void main(){
  float depth = aBlade.z;
  float wind = 0.0;
  if (uMoving > 0.5) {
    float travel = uPhase * uWindDirection - (aBlade.x / uSize.x) * 2.6 + depth * 1.4;
    wind = uWindStrength * (0.18 + (0.5 + 0.5 * sin(travel)) * (0.62 + 0.2 * sin(travel * 0.47 + 0.8)) + 0.06 * sin(travel * 1.8 + depth));
  }
  float sway = wind * uWindDirection * uSway * uScale * (0.35 + depth * 0.65);
  float tip = aBlade.x + aShape.x + sway;
  float top = aBlade.y - aBlade.w * (1.0 - wind * 0.1);
  float bend = aBlade.x + aShape.x * 0.18 + sway * 0.3;
  vec2 p0 = vec2(aBlade.x, aBlade.y);
  vec2 c1 = vec2(bend, top + aBlade.w * 0.3);
  vec2 p2 = vec2(tip, top);
  vec2 c2 = vec2(bend + aShape.y, top + aBlade.w * 0.48);
  vec2 p3 = vec2(aBlade.x + aShape.y, aBlade.y);
  float t = aGeom.x;
  vec2 left = bezier2(p0, c1, p2, t);
  vec2 right = bezier2(p2, c2, p3, 1.0 - t);
  vec2 pos = aGeom.y < 0.5 ? left : right;
  float strength = uAlphaFar + (uAlphaNear - uAlphaFar) * depth;
  float footer = 1.0 - 0.65 * exp(-pow((aBlade.y / uSize.y - 0.90) / 0.07, 2.0));
  float gain = min(1.0, depth * 8.0);
  vAlpha = strength * aShape.z * footer * gain * (uMoving > 0.5 ? 0.95 : 1.0);
  gl_Position = vec4(pos.x / uSize.x * 2.0 - 1.0, 1.0 - pos.y / uSize.y * 2.0, 0.0, 1.0);
}`;

export const FS_GRASS = `#version 300 es
precision highp float;
uniform vec3 uInk;
uniform float uInkAlpha;
in float vAlpha;
out vec4 fragColor;
void main(){ fragColor = vec4(uInk, vAlpha * uInkAlpha); }`;

export const VS_FULL = `#version 300 es
void main(){
  vec2 p[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(p[gl_VertexID], 0.0, 1.0);
}`;

export const FS_WATER = `#version 300 es
${COMMON}
uniform vec4 uBounds;
uniform float uStep;
uniform vec2 uRippleSize;
uniform float uPhase;
uniform float uWindStrength;
uniform float uWindDirection;
uniform float uAmplitude;
uniform float uAspect;
uniform float uAlphaFar;
uniform float uAlphaNear;
uniform float uNight;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform float uInkAlpha;
out vec4 fragColor;
float windAt(float xn, float d) {
  float travel = uPhase * uWindDirection - xn * 2.6 + d * 1.4;
  return uWindStrength * (0.18 + (0.5 + 0.5 * sin(travel)) * (0.62 + 0.2 * sin(travel * 0.47 + 0.8)) + 0.06 * sin(travel * 1.8 + d));
}
void main() {
  float px = floor(gl_FragCoord.x);
  float rowY = uRippleSize.y - 1.0 - floor(gl_FragCoord.y);
  float depth = max(0.0, (rowY * uStep + uBounds.y - uHorizon) / (uSize.y - uHorizon));
  vec3 creek = creekAt(depth);
  float lateral = px * uStep + uBounds.x - creek.x;
  float shore = uShoreScaled * (0.3 + depth * 0.7);
  float mixv = clamp((creek.z - abs(lateral)) / shore + 0.45 + (sin(depth * 47.0 + (px * uStep + uBounds.x) / uSize.x * 13.0) * 0.16 + sin(depth * 119.0) * 0.08), 0.0, 1.0);
  float bankFade = mixv * mixv * (3.0 - 2.0 * mixv);
  float distanceToCreek = 1.6 / (depth + 0.12);
  float worldX = lateral / uSize.x * uAspect * distanceToCreek;
  float footprint = max(fwidth(worldX), fwidth(distanceToCreek));
  if (bankFade < 0.001) { fragColor = vec4(0.0); return; }
  float shallow = smoothstep(0.0, max(shore * 1.5, 1.0), creek.z - abs(lateral));
  float wind = windAt(creek.x / uSize.x, depth);
  float force = uAmplitude * (0.65 + wind * 0.35) * mix(0.42, 1.0, shallow);
  float time = uPhase * uWindStrength;
  float travel = time * mix(0.10, 0.25, shallow);
  float z = distanceToCreek + travel;
  float lift = force * (sin(worldX * 7.4 + z * 10.8) * 0.035 + sin(worldX * -10.6 + z * 17.2 + 1.7) * 0.018);
  float hit = 1.0 - lift * 0.80;
  worldX *= hit;
  z = distanceToCreek * hit + travel;
  float warp = sin(worldX * 5.2 + z * 3.7) * 0.25 + sin(z * 8.1 - worldX * 3.2) * 0.12;
  float a = worldX * 7.4 + z * 10.8 + warp;
  float b = worldX * -10.6 + z * 17.2 + 1.7 + warp * 0.7;
  float c = worldX * 18.2 + z * 26.6 + 2.8 + warp * 1.3;
  float d = worldX * -31.0 + z * 49.0 + warp * 1.7;
  float e = worldX * 57.0 + z * 83.0 + warp * 2.1;
  float detail = min(1.0, depth * 7.0) * (1.0 - smoothstep(0.015, 0.07, footprint));
  vec2 slope = cos(a) * vec2(7.4, 10.8) * 0.025 + cos(b) * vec2(-10.6, 17.2) * 0.014 + cos(c) * vec2(18.2, 26.6) * 0.006;
  slope += detail * (cos(d) * vec2(-31.0, 49.0) * 0.0018 + cos(e) * vec2(57.0, 83.0) * 0.00055);
  slope *= force;
  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 view = normalize(vec3(0.04, 0.30 + depth * 0.48, 1.0));
  vec3 light = normalize(vec3(-0.26, 0.90, -0.34));
  vec3 halfLight = normalize(view + light);
  float fresnel = 0.02 + 0.78 * pow(1.0 - max(0.0, dot(normal, view)), 5.0);
  float skyReflection = pow(max(0.0, dot(normal, halfLight)), 12.0);
  float glint = pow(max(0.0, dot(normal, halfLight)), mix(45.0, 95.0, depth));
  float facing = dot(normal, normalize(vec3(-0.40, 0.35, 0.70)));
  float swell = (sin(a) * 0.55 + sin(b) * 0.28 + sin(c) * 0.14) * force;
  float fieldValue = clamp(0.36 + facing * 0.52 + swell * 0.09 - skyReflection * 0.28 - glint * 0.24 - fresnel * 0.08, 0.015, 0.95);
  float strength = uAlphaFar + (uAlphaNear - uAlphaFar) * sqrt(depth);
  float themed = uNight > 0.5 ? strength * (0.02 + (1.0 - fieldValue) * 0.22 + skyReflection * 0.32 + glint * 0.90 + fresnel * 0.08) : strength * fieldValue * 1.10;
  float alpha = bankFade * (1.0 - exp(-depth * 10.0));
  vec3 color = mix(uPaper, uInk, themed * uInkAlpha);
  fragColor = vec4(color * alpha, alpha);
}`;

export const VS_QUAD = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
void main(){ vUv = aUv; gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const FS_QUAD = `#version 300 es
precision highp float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 fragColor;
void main(){ fragColor = texture(uTex, vUv); }`;

export const VS_WATERQUAD = `#version 300 es
layout(location = 0) in vec2 aCorner;
uniform vec2 uSize;
uniform vec4 uRect;
uniform vec2 uRippleSize;
out vec2 vUv;
void main(){
  vec2 pos = vec2(mix(uRect.x, uRect.z, aCorner.x), mix(uRect.w, uRect.y, aCorner.y));
  vUv = aCorner;
  gl_Position = vec4(pos.x / uSize.x * 2.0 - 1.0, 1.0 - pos.y / uSize.y * 2.0, 0.0, 1.0);
}`;
