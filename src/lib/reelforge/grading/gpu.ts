// GPU colour grading for the Shorts compositor — primaries (wheels, contrast, saturation),
// curves and an imported look (3D/1D LUT or CDL) in one pass, the same for preview and export. Uses WebGL2 (3D textures, half-float LUT storage with hardware trilinear
// filtering). The CPU reference in looks.ts is what the shader is tested against.
import type { Look, LookTransform } from "./looks";
import type { GradeMask } from "./mask";
import {
  CURVE_ROWS,
  CURVE_SIZE,
  TONE_SIZE,
  type PrimaryParams,
  type SecondaryParams,
} from "./primaries";

/** Everything one grading pass applies; any part may be absent. */
export interface GradeJob {
  primary?: PrimaryParams | null;
  /** Baked curve table (bakeCurves) and a key identifying its contents. */
  curves?: { table: Float32Array; key: string } | null;
  look?: Look | null;
  intensity?: number;
  /** Limits the primaries and curves (not the look) to part of the picture. */
  mask?: GradeMask | null;
  /** HSL secondary: qualified on the clip's own colours, applied after the curves. */
  secondary?: SecondaryParams | null;
  /** Preview only: show the secondary's matte (white = selected) instead of the picture. */
  matte?: boolean;
}

/** The clip's whole picture on the canvas, in canvas pixels (masks are placed relative to it). */
export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const VERTEX = `#version 300 es
in vec2 position; out vec2 uv;
void main() { uv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv; out vec4 color;
uniform sampler2D image;
uniform sampler3D lut3;
uniform sampler2D lut1;
uniform sampler2D curves;  // 7 rows × 256: Y, R, G, B, hue-vs-hue, hue-vs-sat, luma-vs-sat
uniform int mode;          // 0 = no look, 1 = 3D LUT, 2 = 1D LUT, 3 = CDL
uniform vec3 dmin; uniform vec3 dmax; uniform float size; uniform float intensity;
uniform vec3 slope; uniform vec3 offs; uniform vec3 power; uniform float sat;
uniform int hasPrimary; uniform vec3 wb; uniform vec3 pofs; uniform vec3 plift; uniform vec3 pgamma;
uniform vec3 pgain; uniform float pcon; uniform float ppiv; uniform float psat;
uniform int hasCurves;
uniform int hasMask; uniform vec2 vsize; uniform vec4 mrect; uniform vec4 mbox; uniform vec2 mrot;
uniform float mfeather; uniform int mshape; uniform int minvert;
uniform int hasTone; uniform float tone[${TONE_SIZE}]; uniform float pvib;
uniform int hasSec; uniform vec3 qhue; uniform vec2 qsat; uniform vec2 qlum; uniform float qsoft;
uniform int qinv; uniform vec3 sadj; uniform int matte;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float tap(float u) { return (u * (size - 1.0) + 0.5) / size; }
float crv(int row, float x) { return texture(curves, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, (float(row) + 0.5) / 7.0)).r; }
vec3 rgb2hsv(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)); float mn = min(c.r, min(c.g, c.b)); float d = mx - mn; float h = 0.0;
  if (d > 1e-6) {
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0; if (h < 0.0) h += 1.0;
  }
  return vec3(h, mx > 1e-6 ? d / mx : 0.0, mx);
}
float toneAt(float x) {
  float q = clamp(x, 0.0, 1.0) * ${TONE_SIZE - 1}.0;
  int i = min(${TONE_SIZE - 2}, int(floor(q)));
  return mix(tone[i], tone[i + 1], q - float(i));
}
float band(float x, float lo, float hi, float soft) {
  return smoothstep(lo - soft, lo, x) * (1.0 - smoothstep(hi, hi + soft, x));
}
float hk(float n, vec3 hsv) { float k = mod(n + hsv.x * 6.0, 6.0); return hsv.z - hsv.z * hsv.y * max(0.0, min(min(k, 4.0 - k), 1.0)); }
vec3 hsv2rgb(vec3 hsv) { return vec3(hk(5.0, hsv), hk(3.0, hsv), hk(1.0, hsv)); }
// Same math as maskWeight() in mask.ts. mrect: the picture on the canvas (px); mbox: the
// mask's centre and size in picture fractions; mrot: (cos, sin) of its rotation.
float maskWeight() {
  vec2 p = vec2(uv.x * vsize.x, (1.0 - uv.y) * vsize.y);
  vec2 pic = (p - mrect.xy) / mrect.zw;
  float aspect = mrect.z / mrect.w;
  vec2 d = vec2((pic.x - mbox.x) * aspect, pic.y - mbox.y);
  vec2 r = vec2(d.x * mrot.x + d.y * mrot.y, -d.x * mrot.y + d.y * mrot.x);
  vec2 q = abs(r) / max(vec2(mbox.z * aspect, mbox.w) * 0.5, vec2(1e-6));
  float dist = mshape == 0 ? length(q) : max(q.x, q.y);
  float w = mfeather <= 1e-4 ? step(dist, 1.0)
    : 1.0 - smoothstep(max(0.0, 1.0 - mfeather), 1.0 + mfeather, dist);
  return minvert == 1 ? 1.0 - w : w;
}
// Same math as qualifierWeight() in primaries.ts. qhue: centre, half-width, softness (turns).
float qualify(vec3 src) {
  vec3 c = clamp(src, 0.0, 1.0);
  vec3 hsv = rgb2hsv(c);
  float d = abs(fract(hsv.x - qhue.x + 0.5) - 0.5);
  float wh = qhue.y >= 0.5 ? 1.0 : 1.0 - smoothstep(qhue.y, qhue.y + qhue.z, d);
  float w = wh * band(hsv.y, qsat.x, qsat.y, qsoft) * band(dot(c, LUMA), qlum.x, qlum.y, qsoft);
  return qinv == 1 ? 1.0 - w : w;
}
void main() {
  vec4 s = texture(image, uv);
  vec3 c = s.rgb;
  vec3 ungraded = c;
  if (hasPrimary == 1) {
    c = c * wb + pofs;
    if (hasTone == 1) {
      float tl = clamp(dot(c, LUMA), 0.0, 1.0);
      c += toneAt(tl) - tl;
    }
    c = c + plift * (1.0 - c);
    c = pow(max(c * pgain, 0.0), 1.0 / pgamma);
    c = (c - ppiv) * pcon + ppiv;
    float l = dot(c, LUMA);
    float chroma = clamp(max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), 0.0, 1.0);
    float k = psat * max(0.0, 1.0 + pvib * (1.0 - chroma));
    c = clamp(l + k * (c - l), 0.0, 1.0);
  }
  if (hasCurves == 1) {
    c = vec3(crv(1, crv(0, c.r)), crv(2, crv(0, c.g)), crv(3, crv(0, c.b)));
    vec3 hsv = rgb2hsv(c);
    float shift = crv(4, hsv.x) - 0.5;
    float satHue = crv(5, hsv.x) * 2.0;
    float satLum = crv(6, dot(c, LUMA)) * 2.0;
    hsv.x = fract(hsv.x + shift + 1.0);
    hsv.y = clamp(hsv.y * satHue * satLum, 0.0, 1.0);
    c = hsv2rgb(hsv);
  }
  if (hasSec == 1) {
    float w = qualify(ungraded);
    if (matte == 1) {
      color = vec4(vec3(hasMask == 1 ? w * maskWeight() : w), s.a);
      return;
    }
    vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
    hsv.x = fract(hsv.x + sadj.x + 1.0);
    hsv.y = clamp(hsv.y * sadj.y, 0.0, 1.0);
    c = mix(c, clamp(hsv2rgb(hsv) + sadj.z, 0.0, 1.0), w);
  }
  c = clamp(c, 0.0, 1.0);
  if (hasMask == 1) c = mix(ungraded, c, maskWeight());
  if (mode > 0) {
    vec3 u = clamp((c - dmin) / (dmax - dmin), 0.0, 1.0);
    vec3 g;
    if (mode == 1) {
      g = texture(lut3, vec3(tap(u.r), tap(u.g), tap(u.b))).rgb;
    } else if (mode == 2) {
      g = vec3(texture(lut1, vec2(tap(u.r), 0.5)).r, texture(lut1, vec2(tap(u.g), 0.5)).g, texture(lut1, vec2(tap(u.b), 0.5)).b);
    } else {
      vec3 sop = pow(clamp(c * slope + offs, 0.0, 1.0), power);
      float l = dot(sop, LUMA);
      g = l + sat * (sop - l);
    }
    c = clamp(mix(c, g, intensity), 0.0, 1.0);
  }
  color = vec4(c, s.a);
}`;

/** A 1D LUT longer than this is resampled before upload (texture width limits). */
const MAX_1D_TEXELS = 4096;

function rgbaFrom(data: Float32Array, entries: number) {
  const out = new Float32Array(entries * 4);
  for (let i = 0; i < entries; i++) {
    out[i * 4] = data[i * 3]!;
    out[i * 4 + 1] = data[i * 3 + 1]!;
    out[i * 4 + 2] = data[i * 3 + 2]!;
    out[i * 4 + 3] = 1;
  }
  return out;
}

function resample1D(data: Float32Array, size: number, target: number) {
  const out = new Float32Array(target * 3);
  for (let i = 0; i < target; i++) {
    const p = (i / (target - 1)) * (size - 1);
    const a = Math.min(size - 2, Math.floor(p));
    const f = p - a;
    for (let c = 0; c < 3; c++)
      out[i * 3 + c] = data[a * 3 + c]! * (1 - f) + data[(a + 1) * 3 + c]! * f;
  }
  return out;
}

export class LookRenderer {
  readonly canvas = document.createElement("canvas");
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private image: WebGLTexture;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private textures = new Map<string, { tex: WebGLTexture; target: number; size: number }>();
  private curvesTex!: WebGLTexture;
  private curvesKey = "";

  constructor() {
    const gl = this.canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
    });
    if (!gl) throw new Error("Looks need WebGL2, which isn't available in this browser.");
    this.gl = gl;
    const compile = (type: number, code: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, code);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
        throw new Error(`Look shader failed: ${gl.getShaderInfoLog(sh)}`);
      return sh;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error("Look shader failed to link.");
    gl.useProgram(program);
    this.program = program;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    for (const n of [
      "image",
      "lut3",
      "lut1",
      "curves",
      "mode",
      "dmin",
      "dmax",
      "size",
      "intensity",
      "slope",
      "offs",
      "power",
      "sat",
      "hasPrimary",
      "wb",
      "pofs",
      "plift",
      "pgamma",
      "pgain",
      "pcon",
      "ppiv",
      "psat",
      "hasCurves",
      "hasMask",
      "vsize",
      "mrect",
      "mbox",
      "mrot",
      "mfeather",
      "mshape",
      "minvert",
      "hasTone",
      "tone",
      "pvib",
      "hasSec",
      "qhue",
      "qsat",
      "qlum",
      "qsoft",
      "qinv",
      "sadj",
      "matte",
    ])
      this.u[n] = gl.getUniformLocation(program, n);
    gl.uniform1i(this.u["image"]!, 0);
    gl.uniform1i(this.u["lut3"]!, 1);
    gl.uniform1i(this.u["lut1"]!, 2);
    gl.uniform1i(this.u["curves"]!, 3);
    this.curvesTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.curvesTex);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R16F,
      CURVE_SIZE,
      CURVE_ROWS.length,
      0,
      gl.RED,
      gl.FLOAT,
      new Float32Array(CURVE_SIZE * CURVE_ROWS.length),
    );
    this.image = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.image);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
      [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    // Placeholder textures so every sampler is always complete.
    this.upload("__empty3d", {
      kind: "lut3d",
      size: 2,
      data: new Float32Array(24),
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
    });
    this.upload("__empty1d", {
      kind: "lut1d",
      size: 2,
      data: new Float32Array(6),
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
    });
  }

  private upload(key: string, t: LookTransform) {
    const gl = this.gl;
    const existing = this.textures.get(key);
    if (existing) return existing;
    if (t.kind === "cdl") return null;
    const tex = gl.createTexture()!;
    let entry;
    if (t.kind === "lut3d") {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.texImage3D(
        gl.TEXTURE_3D,
        0,
        gl.RGBA16F,
        t.size,
        t.size,
        t.size,
        0,
        gl.RGBA,
        gl.FLOAT,
        rgbaFrom(t.data, t.size ** 3),
      );
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
        gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      entry = { tex, target: gl.TEXTURE_3D, size: t.size };
    } else {
      const size = Math.min(t.size, MAX_1D_TEXELS);
      const data = size === t.size ? t.data : resample1D(t.data, t.size, size);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA16F,
        size,
        1,
        0,
        gl.RGBA,
        gl.FLOAT,
        rgbaFrom(data, size),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      entry = { tex, target: gl.TEXTURE_2D, size };
    }
    this.textures.set(key, entry);
    return entry;
  }

  /** Forget a look's GPU texture (after it's deleted from the library). */
  release(id: string) {
    const e = this.textures.get(id);
    if (e) this.gl.deleteTexture(e.tex);
    this.textures.delete(id);
  }

  /**
   * Grade the rectangle (x, y, w, h) of `ctx`'s canvas in place: primaries, then curves, then the
   * look at its intensity. Pixels outside the rectangle (letterbox bars, later text layers) are
   * untouched. Does nothing when the job has nothing to apply. `picture` is where the clip's
   * whole (uncropped) picture lies, for placing the job's mask; it defaults to the rectangle.
   */
  apply(
    ctx: CanvasRenderingContext2D,
    job: GradeJob,
    x: number,
    y: number,
    w: number,
    h: number,
    picture: PictureRect = { x, y, w, h },
  ) {
    const look = job.look && (job.intensity ?? 1) > 0 ? job.look : null;
    if (!job.primary && !job.curves && !look) return;
    const gl = this.gl;
    const src = ctx.canvas;
    const W = src.width;
    const H = src.height;
    // Clip the rectangle to the canvas, in whole pixels.
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y1 = Math.min(H, Math.ceil(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    if (gl.isContextLost())
      throw new Error(
        "The GPU context for colour grading was lost. Reload the page and try again.",
      );
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.image);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    // Primaries
    const p = job.primary;
    gl.uniform1i(this.u["hasPrimary"]!, p ? 1 : 0);
    if (p) {
      gl.uniform3fv(this.u["wb"]!, p.wb);
      gl.uniform3fv(this.u["pofs"]!, p.offset);
      gl.uniform3fv(this.u["plift"]!, p.lift);
      gl.uniform3fv(this.u["pgamma"]!, p.gamma);
      gl.uniform3fv(this.u["pgain"]!, p.gain);
      gl.uniform1f(this.u["pcon"]!, p.contrast);
      gl.uniform1f(this.u["ppiv"]!, p.pivot);
      gl.uniform1f(this.u["psat"]!, p.saturation);
      gl.uniform1f(this.u["pvib"]!, p.vibrance);
    }
    gl.uniform1i(this.u["hasTone"]!, p?.tone ? 1 : 0);
    if (p?.tone) gl.uniform1fv(this.u["tone"]!, p.tone);
    const q = job.secondary;
    gl.uniform1i(this.u["hasSec"]!, q ? 1 : 0);
    gl.uniform1i(this.u["matte"]!, q && job.matte ? 1 : 0);
    if (q) {
      gl.uniform3f(this.u["qhue"]!, q.hue, q.hueWidth, q.hueSoft);
      gl.uniform2f(this.u["qsat"]!, q.sat[0], q.sat[1]);
      gl.uniform2f(this.u["qlum"]!, q.lum[0], q.lum[1]);
      gl.uniform1f(this.u["qsoft"]!, q.soft);
      gl.uniform1i(this.u["qinv"]!, q.invert ? 1 : 0);
      gl.uniform3f(this.u["sadj"]!, q.hueShift, q.saturation, q.lightness);
    }
    // Mask (only with something for it to limit)
    const m = job.mask && (p || job.curves) ? job.mask : null;
    gl.uniform1i(this.u["hasMask"]!, m ? 1 : 0);
    if (m) {
      const a = (m.rotation * Math.PI) / 180;
      gl.uniform2f(this.u["vsize"]!, W, H);
      gl.uniform4f(
        this.u["mrect"]!,
        picture.x,
        picture.y,
        Math.max(1e-3, picture.w),
        Math.max(1e-3, picture.h),
      );
      gl.uniform4f(this.u["mbox"]!, m.x, m.y, m.w, m.h);
      gl.uniform2f(this.u["mrot"]!, Math.cos(a), Math.sin(a));
      gl.uniform1f(this.u["mfeather"]!, m.feather);
      gl.uniform1i(this.u["mshape"]!, m.shape === "ellipse" ? 0 : 1);
      gl.uniform1i(this.u["minvert"]!, m.invert ? 1 : 0);
    }
    // Curves (re-uploaded only when they change)
    gl.uniform1i(this.u["hasCurves"]!, job.curves ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.curvesTex);
    if (job.curves && job.curves.key !== this.curvesKey) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R16F,
        CURVE_SIZE,
        CURVE_ROWS.length,
        0,
        gl.RED,
        gl.FLOAT,
        job.curves.table,
      );
      this.curvesKey = job.curves.key;
    }
    // Look
    const e3 = this.textures.get("__empty3d")!;
    const e1 = this.textures.get("__empty1d")!;
    const t = look?.transform;
    const lut = look && t ? this.upload(look.id, t) : null;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, t?.kind === "lut3d" ? lut!.tex : e3.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, t?.kind === "lut1d" ? lut!.tex : e1.tex);
    gl.uniform1i(this.u["mode"]!, !t ? 0 : t.kind === "lut3d" ? 1 : t.kind === "lut1d" ? 2 : 3);
    gl.uniform1f(this.u["intensity"]!, Math.min(1, job.intensity ?? 1));
    gl.uniform3fv(this.u["dmin"]!, t && t.kind !== "cdl" ? t.domainMin : [0, 0, 0]);
    gl.uniform3fv(this.u["dmax"]!, t && t.kind !== "cdl" ? t.domainMax : [1, 1, 1]);
    gl.uniform1f(this.u["size"]!, lut ? lut.size : 2);
    if (t?.kind === "cdl") {
      gl.uniform3fv(this.u["slope"]!, t.slope);
      gl.uniform3fv(this.u["offs"]!, t.offset);
      gl.uniform3fv(this.u["power"]!, t.power);
      gl.uniform1f(this.u["sat"]!, t.saturation);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Colour grading failed on the GPU.");
    // Copy back just the graded rectangle, 1:1 (a clip path + "copy" compositing corrupted
    // edge pixels in Chrome; a same-size source→destination draw is exact).
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.filter = "none";
    ctx.imageSmoothingEnabled = false;
    const rw = x1 - x0;
    const rh = y1 - y0;
    ctx.clearRect(x0, y0, rw, rh);
    ctx.drawImage(this.canvas, x0, y0, rw, rh, x0, y0, rw, rh);
    ctx.restore();
  }
}

let renderer: LookRenderer | null = null;
let unavailable: string | null = null;

/** Shared renderer, created on first use. Returns null (with a reason) if WebGL2 is missing. */
export function lookRenderer(): LookRenderer | null {
  if (renderer || unavailable) return renderer;
  if (typeof WebGL2RenderingContext === "undefined") {
    unavailable = "Looks need WebGL2, which isn't available in this browser.";
    return null;
  }
  try {
    renderer = new LookRenderer();
  } catch (e) {
    unavailable = e instanceof Error ? e.message : String(e);
  }
  return renderer;
}
export const lookGpuError = () => (lookRenderer() ? null : unavailable);
