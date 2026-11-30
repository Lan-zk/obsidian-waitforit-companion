import {
  buildMeadowGeometry,
  type MeadowGeometry,
  type MeadowPalette,
} from "./math";
import {
  BLADE_SEGMENTS,
  BLADE_VERTS,
  FS_GRASS,
  FS_QUAD,
  FS_STAR,
  FS_TERRAIN,
  FS_WATER,
  UNIFORM_NAMES,
  VS_FULL,
  VS_GRASS,
  VS_QUAD,
  VS_STAR,
  VS_TERRAIN,
  VS_WATERQUAD,
} from "./shaders";

type ModeKind = "day" | "night";
type ProgramName = "terrain" | "star" | "grass" | "water" | "waterQuad" | "quad";
type UniformMap = Record<(typeof UNIFORM_NAMES)[number], WebGLUniformLocation | null>;

interface RenderTarget {
  kind: ModeKind;
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  palette: MeadowPalette;
  ready: boolean;
  sizeDirty: boolean;
  dirtyStatic: boolean;
  samples: number;
  programs: Record<ProgramName, WebGLProgram>;
  uniforms: Record<ProgramName, UniformMap>;
  emptyVao: WebGLVertexArrayObject | null;
  quadBuffer: WebGLBuffer | null;
  quadVao: WebGLVertexArrayObject | null;
  starQuadBuffer: WebGLBuffer | null;
  bladeGeomBuffer: WebGLBuffer | null;
  staticMsFbo: WebGLFramebuffer | null;
  staticMsRb: WebGLRenderbuffer | null;
  staticResolveFbo: WebGLFramebuffer | null;
  staticTexture: WebGLTexture | null;
  waterFbo: WebGLFramebuffer | null;
  waterTexture: WebGLTexture | null;
  starBuffer: WebGLBuffer | null;
  starVao: WebGLVertexArrayObject | null;
  staticBuffer: WebGLBuffer | null;
  staticVao: WebGLVertexArrayObject | null;
  dynamicBuffer: WebGLBuffer | null;
  dynamicVao: WebGLVertexArrayObject | null;
}

export interface MeadowOptions {
  fpsCap: 24 | 12;
  grassDensity: number;
  windStrength: number;
}

export class MeadowEngine {
  private host: HTMLElement;
  private sceneEl: HTMLDivElement | null = null;
  private targets: RenderTarget[] = [];
  private palettes: Record<ModeKind, MeadowPalette>;
  private geom: MeadowGeometry | null = null;
  private cssWidth = 0;
  private cssHeight = 0;
  private phase = 0;
  private frameId: number | null = null;
  private timerId: number | null = null;
  private lastTime: number | null = null;
  private cycleMs = 12000;
  private failed = false;
  private lost = false;
  private destroyed = false;
  private frameCount = 0;
  private staticBuilds = 0;
  private options: MeadowOptions;
  private reduceMotion: MediaQueryList;
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: number | null = null;

  private readonly onVisibilityChange = () => this.sync();
  private readonly onMotionChange = () => this.sync();
  private readonly onWindowResize = () => {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.paint(true);
      this.sync();
    }, 150);
  };

  constructor(host: HTMLElement, options: MeadowOptions) {
    this.host = host;
    this.options = { ...options };
    this.reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.palettes = {
      day: this.readPalette("day"),
      night: this.readPalette("night"),
    };
  }

  mount(): boolean {
    if (this.destroyed || this.sceneEl) return !this.failed;

    const scene = document.createElement("div");
    scene.className = "wf-companion-scene";
    scene.setAttribute("aria-hidden", "true");

    const dayCanvas = document.createElement("canvas");
    dayCanvas.className = "wf-companion-canvas wf-companion-canvas--day";
    dayCanvas.setAttribute("data-wf-canvas", "day");

    const nightCanvas = document.createElement("canvas");
    nightCanvas.className = "wf-companion-canvas wf-companion-canvas--night";
    nightCanvas.setAttribute("data-wf-canvas", "night");

    scene.appendChild(dayCanvas);
    scene.appendChild(nightCanvas);
    this.host.prepend(scene);
    this.sceneEl = scene;
    document.body.classList.add("wf-companion-meadow");

    try {
      for (const [kind, canvas] of [
        ["day", dayCanvas],
        ["night", nightCanvas],
      ] as const) {
        const gl = canvas.getContext("webgl2", {
          alpha: true,
          antialias: true,
          depth: false,
          stencil: false,
          premultipliedAlpha: true,
          preserveDrawingBuffer: false,
          powerPreference: "low-power",
        });
        if (!gl) {
          this.failed = true;
          this.destroy();
          return false;
        }
        const target = this.createTarget(kind, canvas, gl);
        this.targets.push(target);
      }
    } catch {
      this.failed = true;
      this.destroy();
      return false;
    }

    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("resize", this.onWindowResize);
    this.reduceMotion.addEventListener("change", this.onMotionChange);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.sceneEl) return;
        if (this.sceneEl.clientWidth !== this.cssWidth || this.sceneEl.clientHeight !== this.cssHeight) {
          this.paint(true);
          this.sync();
        }
      });
      this.resizeObserver.observe(scene);
    }

    this.paint(true);
    this.sync();
    return true;
  }

  updateOptions(next: MeadowOptions, rebuildGeometry = false): void {
    this.options = { ...next };
    this.refreshTheme(rebuildGeometry);
  }

  refreshTheme(rebuildGeometry = false): void {
    if (this.destroyed || this.failed) return;
    this.palettes = {
      day: this.readPalette("day"),
      night: this.readPalette("night"),
    };
    for (const target of this.targets) {
      target.palette = this.palettes[target.kind];
      target.dirtyStatic = true;
    }
    if (rebuildGeometry) {
      this.cssWidth = 0;
    }
    // Render both canvases once so 900ms light/dark CSS crossfade has fresh pixels on both sides
    this.paint(true);
    this.sync();
  }

  getDiagnostics(): {
    ready: boolean;
    phase: number;
    frames: number;
    staticBuilds: number;
    width: number;
    height: number;
    paused: boolean;
    glErrors: number[];
  } {
    return {
      ready: !this.failed && !this.destroyed && this.targets.length === 2 && this.targets.every((t) => t.ready),
      phase: this.phase,
      frames: this.frameCount,
      staticBuilds: this.staticBuilds,
      width: this.geom?.width ?? 0,
      height: this.geom?.height ?? 0,
      paused: this.isPaused(),
      glErrors: this.targets.map((t) => t.gl.getError()),
    };
  }

  readStaticPixels(kind: ModeKind): Uint8Array | null {
    const target = this.targets.find((t) => t.kind === kind);
    if (!target || !target.staticResolveFbo || !this.geom) return null;
    const { gl } = target;
    const pixels = new Uint8Array(this.geom.width * this.geom.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.staticResolveFbo);
    gl.readPixels(0, 0, this.geom.width, this.geom.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return pixels;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.frameId !== null) {
      window.cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.resizeTimer !== null) {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("resize", this.onWindowResize);
    this.reduceMotion.removeEventListener("change", this.onMotionChange);

    for (const target of this.targets) {
      this.deleteSizeResources(target);
      const { gl } = target;
      if (target.emptyVao) gl.deleteVertexArray(target.emptyVao);
      if (target.quadVao) gl.deleteVertexArray(target.quadVao);
      if (target.quadBuffer) gl.deleteBuffer(target.quadBuffer);
      if (target.starQuadBuffer) gl.deleteBuffer(target.starQuadBuffer);
      if (target.bladeGeomBuffer) gl.deleteBuffer(target.bladeGeomBuffer);
      for (const prog of Object.values(target.programs)) {
        gl.deleteProgram(prog);
      }
    }
    this.targets = [];

    this.sceneEl?.remove();
    this.sceneEl = null;
    document.body.classList.remove("wf-companion-meadow");
  }

  private activeKind(): ModeKind {
    return document.body.classList.contains("theme-dark") ? "night" : "day";
  }

  private readColor(el: HTMLElement, token: string, fallback: [number, number, number, number]): [number, number, number, number] {
    const probe = document.createElement("span");
    probe.style.position = "absolute";
    probe.style.left = "-9999px";
    probe.style.top = "-9999px";
    probe.style.color = `var(${token})`;
    el.appendChild(probe);
    const raw = window.getComputedStyle(probe).color;
    probe.remove();

    const srgb = /color\(srgb\s+([^)]+)\)/.exec(raw);
    if (srgb) {
      const parts = srgb[1]
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [
        Math.round((parts[0] ?? 0) * 255),
        Math.round((parts[1] ?? 0) * 255),
        Math.round((parts[2] ?? 0) * 255),
        parts.length > 3 ? parts[3] : 1,
      ];
    }

    const m = /rgba?\(([^)]+)\)/.exec(raw);
    if (!m) return fallback;
    const parts = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts.length > 3 ? parts[3] : 1];
  }

  private readPalette(kind: ModeKind): MeadowPalette {
    const scope = document.createElement("div");
    scope.className = kind === "night" ? "theme-dark" : "theme-light";
    scope.style.position = "fixed";
    scope.style.left = "-9999px";
    scope.style.top = "-9999px";
    scope.style.visibility = "hidden";
    scope.style.pointerEvents = "none";
    document.body.appendChild(scope);

    const styles = window.getComputedStyle(scope);
    const bodyStyles = window.getComputedStyle(document.body);
    const num = (prop: string, fallback: number) => {
      const raw = styles.getPropertyValue(prop) || bodyStyles.getPropertyValue(prop);
      const v = parseFloat(raw);
      return Number.isFinite(v) ? v : fallback;
    };

    const paper = this.readColor(
      scope,
      "--wf-paper",
      kind === "night" ? [38, 37, 35, 1] : [250, 249, 246, 1]
    );
    const ink = this.readColor(
      scope,
      "--wf-ink",
      kind === "night" ? [238, 236, 231, 0.86] : [53, 52, 49, 1]
    );

    const palette: MeadowPalette = {
      ink,
      paper,
      night: kind === "night",
      sway: num("--wf-grass-sway", 12),
      shore: num("--wf-shore-softness", 25),
      origin: num("--wf-stream-origin", 66.5) / 100,
      drift: num("--wf-stream-drift", 13.5) / 100,
      bend: num("--wf-stream-bend", 9.5) / 100,
      curve: num("--wf-stream-curve", 5.3),
      density: this.options.grassDensity || num("--wf-grass-density", 1.35),
      grassHeight: num("--wf-grass-height", 1.25),
      windStrength: this.options.windStrength || num("--wf-wind-strength", 1.0),
      windDirection: num("--wf-wind-direction", 1),
      streamWidth: num("--wf-stream-width", 26.5) / 100,
      waterAmplitude: num("--wf-stream-amplitude", 0.4) / 100,
      alphaFar: num("--wf-scene-opacity-far", 0.14),
      alphaNear: num("--wf-scene-opacity-near", 0.32),
      horizon: num("--wf-horizon", 55) / 100,
    };

    scope.remove();
    return palette;
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to allocate WebGL2 shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader) ?? "unknown shader error";
      gl.deleteShader(shader);
      throw new Error(info);
    }
    return shader;
  }

  private createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error("Failed to allocate WebGL2 program");
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog) ?? "unknown link error";
      gl.deleteProgram(prog);
      throw new Error(info);
    }
    return prog;
  }

  private initStaticGpu(gl: WebGL2RenderingContext): Pick<
    RenderTarget,
    "programs" | "uniforms" | "emptyVao" | "quadBuffer" | "quadVao" | "starQuadBuffer" | "bladeGeomBuffer"
  > {
    const programs: Record<ProgramName, WebGLProgram> = {
      terrain: this.createProgram(gl, VS_TERRAIN, FS_TERRAIN),
      star: this.createProgram(gl, VS_STAR, FS_STAR),
      grass: this.createProgram(gl, VS_GRASS, FS_GRASS),
      water: this.createProgram(gl, VS_FULL, FS_WATER),
      waterQuad: this.createProgram(gl, VS_WATERQUAD, FS_QUAD),
      quad: this.createProgram(gl, VS_QUAD, FS_QUAD),
    };

    const uniforms = {} as Record<ProgramName, UniformMap>;
    for (const [name, program] of Object.entries(programs) as [ProgramName, WebGLProgram][]) {
      const map = {} as UniformMap;
      for (const uName of UNIFORM_NAMES) {
        map[uName] = gl.getUniformLocation(program, uName);
      }
      uniforms[name] = map;
      if (name === "quad" || name === "waterQuad") {
        gl.useProgram(program);
        gl.uniform1i(map.uTex, name === "quad" ? 0 : 1);
      }
    }

    const emptyVao = gl.createVertexArray();
    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1]), gl.STATIC_DRAW);

    const quadVao = gl.createVertexArray();
    gl.bindVertexArray(quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);

    const starQuadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, starQuadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const bladeGeomBuffer = gl.createBuffer();
    const geom = new Float32Array(BLADE_VERTS * 2);
    for (let seg = 0; seg <= BLADE_SEGMENTS; seg += 1) {
      const t = seg / BLADE_SEGMENTS;
      geom[seg * 2 * 2] = t;
      geom[seg * 2 * 2 + 1] = 0;
      geom[(seg * 2 + 1) * 2] = t;
      geom[(seg * 2 + 1) * 2 + 1] = 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, bladeGeomBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geom, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return { programs, uniforms, emptyVao, quadBuffer, quadVao, starQuadBuffer, bladeGeomBuffer };
  }

  private createTarget(kind: ModeKind, canvas: HTMLCanvasElement, gl: WebGL2RenderingContext): RenderTarget {
    const gpu = this.initStaticGpu(gl);

    const target: RenderTarget = {
      kind,
      canvas,
      gl,
      palette: this.palettes[kind],
      ready: true,
      sizeDirty: true,
      dirtyStatic: true,
      samples: 0,
      ...gpu,
      staticMsFbo: null,
      staticMsRb: null,
      staticResolveFbo: null,
      staticTexture: null,
      waterFbo: null,
      waterTexture: null,
      starBuffer: null,
      starVao: null,
      staticBuffer: null,
      staticVao: null,
      dynamicBuffer: null,
      dynamicVao: null,
    };

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      target.ready = false;
      this.lost = true;
      if (this.frameId !== null) {
        window.cancelAnimationFrame(this.frameId);
        this.frameId = null;
      }
    });

    canvas.addEventListener("webglcontextrestored", () => {
      try {
        Object.assign(target, this.initStaticGpu(target.gl));
        this.lost = false;
        target.ready = true;
        target.sizeDirty = true;
        target.dirtyStatic = true;
        this.paint(true);
        this.sync();
      } catch {
        this.failed = true;
      }
    });

    return target;
  }

  private createTexture(gl: WebGL2RenderingContext, w: number, h: number, filter: number): WebGLTexture | null {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private createBladeVao(
    gl: WebGL2RenderingContext,
    target: RenderTarget,
    instanceBuffer: WebGLBuffer | null
  ): WebGLVertexArrayObject | null {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, target.bladeGeomBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 28, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    return vao;
  }

  private deleteSizeResources(target: RenderTarget): void {
    const { gl } = target;
    if (target.staticMsFbo) { gl.deleteFramebuffer(target.staticMsFbo); target.staticMsFbo = null; }
    if (target.staticMsRb) { gl.deleteRenderbuffer(target.staticMsRb); target.staticMsRb = null; }
    if (target.staticResolveFbo) { gl.deleteFramebuffer(target.staticResolveFbo); target.staticResolveFbo = null; }
    if (target.staticTexture) { gl.deleteTexture(target.staticTexture); target.staticTexture = null; }
    if (target.waterFbo) { gl.deleteFramebuffer(target.waterFbo); target.waterFbo = null; }
    if (target.waterTexture) { gl.deleteTexture(target.waterTexture); target.waterTexture = null; }
    if (target.starBuffer) { gl.deleteBuffer(target.starBuffer); target.starBuffer = null; }
    if (target.starVao) { gl.deleteVertexArray(target.starVao); target.starVao = null; }
    if (target.staticBuffer) { gl.deleteBuffer(target.staticBuffer); target.staticBuffer = null; }
    if (target.staticVao) { gl.deleteVertexArray(target.staticVao); target.staticVao = null; }
    if (target.dynamicBuffer) { gl.deleteBuffer(target.dynamicBuffer); target.dynamicBuffer = null; }
    if (target.dynamicVao) { gl.deleteVertexArray(target.dynamicVao); target.dynamicVao = null; }
  }

  private sizeResources(target: RenderTarget, geom: MeadowGeometry): void {
    const { gl } = target;
    const maxSamples = (gl.getParameter(gl.MAX_SAMPLES) as number) || 0;
    const samples = Math.min(4, maxSamples);
    target.samples = samples >= 2 ? samples : 0;

    target.staticTexture = this.createTexture(gl, geom.width, geom.height, gl.NEAREST);
    target.staticResolveFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.staticResolveFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.staticTexture, 0);

    target.waterTexture = this.createTexture(gl, geom.rippleWidth, geom.rippleHeight, gl.LINEAR);
    target.waterFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.waterFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.waterTexture, 0);

    target.starBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, target.starBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geom.staticStars, gl.STATIC_DRAW);
    target.starVao = gl.createVertexArray();
    gl.bindVertexArray(target.starVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, target.starQuadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, target.starBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    target.staticBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, target.staticBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geom.staticData, gl.STATIC_DRAW);
    target.staticVao = this.createBladeVao(gl, target, target.staticBuffer);

    target.dynamicBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, target.dynamicBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geom.dynamicData, gl.STATIC_DRAW);
    target.dynamicVao = this.createBladeVao(gl, target, target.dynamicBuffer);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    target.sizeDirty = false;
    target.dirtyStatic = true;
  }

  private uniformBase(target: RenderTarget, name: ProgramName, geom: MeadowGeometry): UniformMap {
    const { gl, palette } = target;
    const u = target.uniforms[name];
    gl.useProgram(target.programs[name]);
    gl.uniform2f(u.uSize, geom.width, geom.height);
    gl.uniform1f(u.uHorizon, geom.horizonY);
    gl.uniform1f(u.uOriginEff, palette.origin - (geom.small ? 0.1 : 0));
    gl.uniform1f(u.uDrift, palette.drift);
    gl.uniform1f(u.uBendEff, palette.bend * (geom.small ? 4 / 3 : 1));
    gl.uniform1f(u.uCurve, palette.curve);
    gl.uniform1f(u.uStreamWidth, palette.streamWidth);
    gl.uniform1f(u.uShoreScaled, palette.shore * geom.scale);
    return u;
  }

  private uniformPalette(target: RenderTarget, name: ProgramName, geom: MeadowGeometry): UniformMap {
    const { gl, palette } = target;
    const u = this.uniformBase(target, name, geom);
    gl.uniform3f(u.uPaper, palette.paper[0] / 255, palette.paper[1] / 255, palette.paper[2] / 255);
    gl.uniform3f(u.uInk, palette.ink[0] / 255, palette.ink[1] / 255, palette.ink[2] / 255);
    gl.uniform1f(u.uInkAlpha, palette.ink[3]);
    gl.uniform1f(u.uAlphaFar, palette.alphaFar);
    gl.uniform1f(u.uAlphaNear, palette.alphaNear);
    gl.uniform1f(u.uNight, palette.night ? 1 : 0);
    gl.uniform1f(u.uNightFactor, palette.night ? 0.8 : 0.22);
    return u;
  }

  private bakeStatic(target: RenderTarget, geom: MeadowGeometry): void {
    const { gl, palette } = target;
    if (!target.staticMsFbo) {
      target.staticMsFbo = gl.createFramebuffer();
      target.staticMsRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, target.staticMsRb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, target.samples, gl.RGBA8, geom.width, geom.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.staticMsFbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, target.staticMsRb);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.staticMsFbo);
    gl.viewport(0, 0, geom.width, geom.height);
    gl.disable(gl.BLEND);
    gl.clearColor(palette.paper[0] / 255, palette.paper[1] / 255, palette.paper[2] / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.uniformPalette(target, "terrain", geom);
    gl.bindVertexArray(target.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (palette.night) {
      const starU = this.uniformPalette(target, "star", geom);
      gl.uniform1f(starU.uNightFactor, 0.8);
      gl.bindVertexArray(target.starVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, geom.stars.length);
    }

    const grassU = this.uniformBase(target, "grass", geom);
    gl.uniform1f(grassU.uPhase, 0);
    gl.uniform1f(grassU.uWindStrength, this.palettes.day.windStrength);
    gl.uniform1f(grassU.uWindDirection, this.palettes.day.windDirection);
    gl.uniform1f(grassU.uSway, this.palettes.day.sway);
    gl.uniform1f(grassU.uScale, geom.scale);
    gl.uniform1f(grassU.uAlphaFar, palette.alphaFar);
    gl.uniform1f(grassU.uAlphaNear, palette.alphaNear);
    gl.uniform1f(grassU.uMoving, 0);
    gl.uniform3f(grassU.uInk, palette.ink[0] / 255, palette.ink[1] / 255, palette.ink[2] / 255);
    gl.uniform1f(grassU.uInkAlpha, palette.ink[3]);
    gl.bindVertexArray(target.staticVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, BLADE_VERTS, geom.staticBlades.length);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.staticMsFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.staticResolveFbo);
    gl.blitFramebuffer(0, 0, geom.width, geom.height, 0, 0, geom.width, geom.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);

    gl.deleteFramebuffer(target.staticMsFbo);
    target.staticMsFbo = null;
    gl.deleteRenderbuffer(target.staticMsRb);
    target.staticMsRb = null;
    gl.disable(gl.BLEND);

    // Pre-configure dynamic pass uniforms once per static bake so per-frame ticks only update uPhase
    const uWater = this.uniformPalette(target, "water", geom);
    gl.uniform1f(uWater.uWindStrength, this.palettes.day.windStrength);
    gl.uniform1f(uWater.uWindDirection, this.palettes.day.windDirection);
    gl.uniform1f(uWater.uAmplitude, this.palettes.day.waterAmplitude / 0.004);
    gl.uniform1f(uWater.uAspect, Math.max(1, geom.width / geom.height));
    gl.uniform4f(uWater.uBounds, geom.streamBounds.x, geom.streamBounds.y, geom.streamBounds.width, geom.streamBounds.height);
    gl.uniform1f(uWater.uStep, geom.rippleStep);
    gl.uniform2f(uWater.uRippleSize, geom.rippleWidth, geom.rippleHeight);

    const waterQuadU = this.uniformBase(target, "waterQuad", geom);
    gl.uniform4f(
      waterQuadU.uRect,
      geom.streamBounds.x,
      geom.streamBounds.y,
      geom.streamBounds.x + geom.rippleWidth * geom.rippleStep,
      geom.streamBounds.y + geom.rippleHeight * geom.rippleStep
    );

    const dynGrassU = this.uniformBase(target, "grass", geom);
    gl.uniform1f(dynGrassU.uWindStrength, this.palettes.day.windStrength);
    gl.uniform1f(dynGrassU.uWindDirection, this.palettes.day.windDirection);
    gl.uniform1f(dynGrassU.uSway, this.palettes.day.sway);
    gl.uniform1f(dynGrassU.uScale, geom.scale);
    gl.uniform1f(dynGrassU.uAlphaFar, palette.alphaFar);
    gl.uniform1f(dynGrassU.uAlphaNear, palette.alphaNear);
    gl.uniform1f(dynGrassU.uMoving, 1);
    gl.uniform3f(dynGrassU.uInk, palette.ink[0] / 255, palette.ink[1] / 255, palette.ink[2] / 255);
    gl.uniform1f(dynGrassU.uInkAlpha, palette.ink[3]);

    target.dirtyStatic = false;
    this.staticBuilds += 1;
  }

  private renderTarget(target: RenderTarget, geom: MeadowGeometry): void {
    const { gl } = target;

    // 1. Offscreen creek ripple pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.waterFbo);
    gl.viewport(0, 0, geom.rippleWidth, geom.rippleHeight);
    gl.disable(gl.BLEND);
    gl.useProgram(target.programs.water);
    gl.uniform1f(target.uniforms.water.uPhase, this.phase);
    gl.bindVertexArray(target.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Main framebuffer: static terrain + water quad
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, geom.width, geom.height);
    gl.useProgram(target.programs.quad);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.staticTexture);
    gl.bindVertexArray(target.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(target.programs.waterQuad);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, target.waterTexture);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 3. Direct hardware-MSAA foreground grass pass onto main canvas
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(target.programs.grass);
    gl.uniform1f(target.uniforms.grass.uPhase, this.phase);
    gl.bindVertexArray(target.dynamicVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, BLADE_VERTS, geom.dynamicBlades.length);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  private prepare(): boolean {
    if (this.failed || this.lost || this.destroyed || !this.sceneEl) return false;
    const nextW = this.sceneEl.clientWidth;
    const nextH = this.sceneEl.clientHeight;
    if (!nextW || !nextH) return false;

    if (nextW !== this.cssWidth || nextH !== this.cssHeight || !this.geom) {
      this.cssWidth = nextW;
      this.cssHeight = nextH;
      this.geom = buildMeadowGeometry(nextW, nextH, this.palettes.day);
      for (const target of this.targets) {
        target.sizeDirty = true;
        target.dirtyStatic = true;
      }
    }

    for (const target of this.targets) {
      if (!target.ready) return false;
      target.palette = this.palettes[target.kind];
      if (target.sizeDirty) {
        target.canvas.width = this.geom.width;
        target.canvas.height = this.geom.height;
        this.deleteSizeResources(target);
        this.sizeResources(target, this.geom);
      }
    }
    return this.targets.length > 0;
  }

  private paint(bothModes = false): void {
    if (!this.prepare() || !this.geom) return;
    const current = this.activeKind();
    for (const target of this.targets) {
      if (!bothModes && target.kind !== current && !target.dirtyStatic) {
        continue;
      }
      if (target.dirtyStatic) {
        this.bakeStatic(target, this.geom);
      }
      this.renderTarget(target, this.geom);
    }
    this.frameCount += 1;
  }

  private isPaused(): boolean {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    return (
      this.failed ||
      this.lost ||
      this.destroyed ||
      !this.targets.length ||
      document.hidden ||
      document.body.classList.contains("e-ink") ||
      this.reduceMotion.matches ||
      Boolean(conn?.saveData) ||
      !Number.isFinite(this.cycleMs) ||
      this.cycleMs <= 0
    );
  }

  private freezeMotion(): void {
    if (this.reduceMotion.matches && this.phase !== 0) {
      this.phase = 0;
      this.paint(true);
    }
  }

  private scheduleNextFrame(): void {
    if (this.timerId !== null || this.frameId !== null || this.isPaused()) return;
    const interval = Math.round(1000 / this.options.fpsCap);
    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      if (!this.isPaused()) {
        this.frameId = window.requestAnimationFrame(this.tick);
      }
    }, interval);
  }

  private tick = (now: number): void => {
    this.frameId = null;
    if (this.isPaused()) {
      this.freezeMotion();
      return;
    }
    const elapsed = this.lastTime === null ? 1000 / this.options.fpsCap : now - this.lastTime;
    const step = Math.min(Math.max(elapsed, 0), 100);
    if (this.cycleMs > 0) {
      this.phase += (step * Math.PI * 2) / this.cycleMs;
    }
    this.lastTime = now;
    this.paint(false);
    this.scheduleNextFrame();
  };

  private sync(): void {
    if (this.destroyed) return;
    const rawCycle = window.getComputedStyle(document.body).getPropertyValue("--wf-motion-wind-cycle").trim();
    const parsed = parseFloat(rawCycle);
    this.cycleMs = Number.isFinite(parsed)
      ? parsed * (rawCycle.endsWith("ms") ? 1 : 1000)
      : this.reduceMotion.matches
        ? 0
        : 12000;

    if (this.frameId !== null) {
      window.cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.lastTime = null;
    this.freezeMotion();
    if (!this.isPaused()) {
      this.scheduleNextFrame();
    }
  }
}
