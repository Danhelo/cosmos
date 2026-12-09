/*
 * A full-screen fragment shader on one canvas: compile, link, one triangle, uniform lookup,
 * device-pixel cap, resize to the parent, and recovery from a lost context. Returns null when
 * WebGL or the program is not available, so the caller keeps its fallback.
 */

export const MAX_DPR = 1.5;

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;

/** Uniform locations by name. A location may be null where the compiler removed an unused uniform; WebGL accepts null. */
export type Uniforms<U extends string> = Record<U, WebGLUniformLocation | null>;
export type UniformSetter<U extends string> = (gl: WebGLRenderingContext, u: Uniforms<U>) => void;

export type FullscreenGl<U extends string> = {
  canvas: HTMLCanvasElement;
  /** Device pixels per CSS pixel actually used (DPR capped, times the quality scale). */
  readonly pixelScale: number;
  /** True while the context is lost (between webglcontextlost and a successful restore). */
  readonly lost: boolean;
  /**
   * True when a frame can be drawn: the context is live and its program linked. False while lost, and
   * for good once a restore failed to rebuild the program (the caller keeps its fallback).
   */
  readonly usable: boolean;
  /**
   * Draws one frame. Does nothing unless usable. `scissor` (device px, x and y from the bottom-left)
   * limits the pixels shaded to that box; the rest of the canvas keeps what it had.
   */
  draw: (set: UniformSetter<U>, scissor?: readonly [number, number, number, number] | null) => void;
  /** Alpha canvases: clears the whole canvas to transparent (a frame with nothing to shade). */
  clear: () => void;
  /** Re-measures the parent; true when the backing store changed (and was cleared). */
  resize: () => boolean;
  /** 1 full resolution; lower to render fewer pixels on slow machines (the canvas is stretched). */
  setQuality: (q: number) => void;
  destroy: () => void;
};

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    if (import.meta.env.DEV) console.warn("scene/gl: compile failed\n", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export function createFullscreenGl<U extends string>(
  canvas: HTMLCanvasElement,
  frag: string,
  uniforms: readonly U[],
  opts: {
    onLost?: () => void;
    onRestored?: () => void;
    extensions?: readonly string[];
    /**
     * A canvas with an alpha channel, to blend over what lies under it. Premultiplied: the shader must
     * write vec4(col * a, a). Every draw first clears the whole canvas to transparent, so rows outside the
     * scissor never show a stale frame or undefined data.
     */
    alpha?: boolean;
  } = {},
): FullscreenGl<U> | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: opts.alpha ?? false,
      antialias: false,
      depth: false,
      stencil: false,
      // Premultiplied (the compositor's own format): a straight-alpha canvas is converted on the way to
      // the screen, and on some GPUs at 8 bits, so translucent rows came out lighter than the same colour
      // drawn opaque (the hero/stage seam). Opaque canvases are unaffected.
      premultipliedAlpha: true,
      powerPreference: "default",
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const g = gl;
  const alpha = opts.alpha ?? false;

  let lost = false;
  let broken = false;
  let destroyed = false;
  let quality = 1;
  let prog: WebGLProgram | null = null;
  let buf: WebGLBuffer | null = null;
  let pixelScale = 1;
  const loc = {} as Uniforms<U>;

  const init = () => {
    for (const ext of opts.extensions ?? []) g.getExtension(ext);
    const vs = compile(g, g.VERTEX_SHADER, VERT);
    const fs = compile(g, g.FRAGMENT_SHADER, frag);
    prog = vs && fs ? g.createProgram() : null;
    if (!vs || !fs || !prog) return false;
    g.attachShader(prog, vs);
    g.attachShader(prog, fs);
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) {
      if (import.meta.env.DEV) console.warn("scene/gl: link failed\n", g.getProgramInfoLog(prog));
      return false;
    }
    g.useProgram(prog);
    // The shaders are linked into the program and no longer needed on their own.
    g.deleteShader(vs);
    g.deleteShader(fs);
    buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    const a = g.getAttribLocation(prog, "a");
    g.enableVertexAttribArray(a);
    g.vertexAttribPointer(a, 2, g.FLOAT, false, 0, 0);
    for (const name of uniforms) loc[name] = g.getUniformLocation(prog, name);
    g.viewport(0, 0, canvas.width, canvas.height);
    return true;
  };
  if (!init()) return null;

  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
    opts.onLost?.();
  };
  const onRestored = () => {
    if (destroyed) return;
    // A restore that cannot rebuild the program (a GPU reset that left it unable to link) stays lost
    // for good: the caller is told again, so it keeps its fallback instead of drawing with no program.
    if (!init()) {
      broken = true;
      opts.onLost?.();
      return;
    }
    lost = false;
    resize();
    g.viewport(0, 0, canvas.width, canvas.height);
    opts.onRestored?.();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  const resize = () => {
    const parent = canvas.parentElement;
    if (!parent) return false;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w <= 0 || h <= 0) return false;
    pixelScale = Math.min(window.devicePixelRatio || 1, MAX_DPR) * quality;
    const width = Math.max(1, Math.floor(w * pixelScale));
    const height = Math.max(1, Math.floor(h * pixelScale));
    if (width === canvas.width && height === canvas.height) return false;
    canvas.width = width;
    canvas.height = height;
    if (!lost) g.viewport(0, 0, width, height);
    return true;
  };
  resize();

  return {
    canvas,
    get pixelScale() {
      return pixelScale;
    },
    get lost() {
      return lost || broken;
    },
    get usable() {
      return !lost && !broken && !destroyed;
    },
    draw(set, scissor) {
      // A destroyed engine never draws: under StrictMode a second engine owns the same context, and a
      // late callback from the first (a font load, a resize) would set uniforms on the wrong program.
      if (lost || broken || destroyed) return;
      set(g, loc);
      if (alpha) {
        g.disable(g.SCISSOR_TEST);
        g.clearColor(0, 0, 0, 0);
        g.clear(g.COLOR_BUFFER_BIT);
      }
      if (scissor) {
        const [x, y, w, h] = scissor;
        if (w <= 0 || h <= 0) return;
        g.enable(g.SCISSOR_TEST);
        g.scissor(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
      } else g.disable(g.SCISSOR_TEST);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
    clear() {
      if (lost || broken || destroyed) return;
      g.disable(g.SCISSOR_TEST);
      g.clearColor(0, 0, 0, alpha ? 0 : 1);
      g.clear(g.COLOR_BUFFER_BIT);
    },
    resize,
    setQuality(q) {
      quality = Math.max(0.5, Math.min(1, q));
      resize();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (!lost && !g.isContextLost()) {
        g.deleteBuffer(buf);
        g.deleteProgram(prog);
      }
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      // No loseContext() here: React's StrictMode remounts on the same canvas, which would then be dead.
      // The context goes with the canvas element when it leaves the DOM.
    },
  };
}
