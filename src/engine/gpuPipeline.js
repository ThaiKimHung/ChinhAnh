// WebGL2 implementation of `processImagePipeline` (imagePipeline.js).
//
// Every step mirrors the CPU code so both paths produce the same pixels (within
// float rounding). Passes, all rendered into RGBA8 textures:
//   1-2. separable box blur of the source for skin smoothing   (if skinSmooth > 0)
//   3-4. separable box blur of the source for clarity          (if clarity != 0)
//   5.   per-pixel beauty + color pipeline
//   6.   unsharp mask                                           (if sharpen > 0)
// The result is either drawn straight onto a 2D canvas (processToCanvas: nothing
// leaves the GPU, which is what keeps editing smooth) or read back into an
// ImageData (processImage) where CPU code such as cutout matting needs pixels.
//
// Falls back to the CPU pipeline when WebGL2 is unavailable, the image exceeds
// the GPU's texture limits, or anything fails (the GPU path is then disabled
// for the session).

import { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, HIGHLIGHT_KNEE, HIGHLIGHT_SOFTNESS, SKIN_TEXTURE_KEEP, processImagePipeline, sharpenPass } from './imagePipeline.js';
import { SKIN_MASK_SCALE, getChangedRect, getEffectiveSkinMask, getImageRevision, unionRect } from './skinMask.js';
import { effectiveBeauty, getBeautyWeights } from './beautyWeights.js';

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const BLUR = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform ivec2 u_size;
uniform ivec2 u_dir;
uniform int u_radius;
uniform bool u_alphaWeighted;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = vec4(0.0);
  for (int k = -u_radius; k <= u_radius; k++) {
    vec4 px = texelFetch(u_src, clamp(p + u_dir * k, ivec2(0), u_size - 1), 0);
    sum += u_alphaWeighted ? vec4(px.rgb * px.a, px.a) : px;
  }
  float count = float(2 * u_radius + 1);
  if (u_alphaWeighted) {
    o = vec4(sum.a > 0.0 ? sum.rgb / sum.a : vec3(0.0), sum.a / count);
  } else {
    o = sum / count;
  }
}`;

const MAIN = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform sampler2D u_skinBlur;
uniform sampler2D u_clarityBlur;
uniform sampler2D u_fineBlur;
uniform sampler2D u_skinMask;
uniform vec2 u_skinMaskSize;
uniform float u_textureKeep;
uniform ivec2 u_size;
uniform bool u_hasBeauty;
uniform bool u_hasSkinBlur;
uniform bool u_hasClarity;
uniform bool u_hasHsl;
uniform float u_smoothStrength;
uniform float u_brightenAmount;
uniform float u_rosyAmount;
uniform float u_clarityAmount;
uniform float u_expFactor;
uniform float u_tempShift;
uniform float u_tintShift;
uniform float u_hlAmount;
uniform float u_shAmount;
uniform float u_contrastFactor;
uniform float u_satFactor;
uniform float u_vibAmount;
uniform float u_fadeAmount;
uniform float u_vigStrength;
uniform float u_grainAmount;
uniform float u_scale;
uniform vec3 u_hsl[6];
out vec4 o;

const float BAND_CENTER[6] = float[6](0.0, 30.0, 60.0, 125.0, 215.0, 290.0);
const float BAND_SPAN[6] = float[6](35.0, 30.0, 35.0, 55.0, 55.0, 50.0);

vec3 shoulder(vec3 v) {
  vec3 soft = ${HIGHLIGHT_KNEE.toFixed(1)} + ${HIGHLIGHT_SOFTNESS.toFixed(1)} * (1.0 - exp(-(v - ${HIGHLIGHT_KNEE.toFixed(1)}) / ${HIGHLIGHT_SOFTNESS.toFixed(1)}));
  return mix(v, soft, step(${HIGHLIGHT_KNEE.toFixed(1)}, v));
}

vec3 rgbToHsl(vec3 c) {
  vec3 n = c / 255.0;
  float mx = max(n.r, max(n.g, n.b));
  float mn = min(n.r, min(n.g, n.b));
  float l = (mx + mn) * 0.5;
  if (mx == mn) return vec3(0.0, 0.0, l);
  float d = mx - mn;
  float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
  float h;
  if (mx == n.r) h = (n.g - n.b) / d + (n.g < n.b ? 6.0 : 0.0);
  else if (mx == n.g) h = (n.b - n.r) / d + 2.0;
  else h = (n.r - n.g) / d + 4.0;
  return vec3(h * 60.0, s, l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hslToRgb(float hDeg, float s, float l) {
  float h = mod(hDeg, 360.0) / 360.0;
  if (s <= 0.0) return vec3(l * 255.0);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(hue2rgb(p, q, h + 1.0 / 3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0 / 3.0)) * 255.0;
}

float grainHash(ivec2 p) {
  uint h = (uint(p.x) * 0x27d4eb2du) ^ (uint(p.y) * 0x165667b1u);
  h ^= h >> 15u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return float(h & 255u);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 srcPx = texelFetch(u_src, p, 0);
  if (srcPx.a == 0.0) {
    o = srcPx;
    return;
  }
  vec3 c = srcPx.rgb * 255.0;

  // 1. Portrait beauty (skin-masked, edge-preserving)
  if (u_hasBeauty) {
    // Weights per effect (smooth, brighten, rosy): skin × the person's own level.
    vec3 sw = texture(u_skinMask, ((vec2(p) + 0.5) / ${SKIN_MASK_SCALE.toFixed(1)}) / u_skinMaskSize).rgb;
    if (sw.r > 0.02 || sw.g > 0.02 || sw.b > 0.02) {
      if (u_hasSkinBlur) {
        vec3 bl = texelFetch(u_skinBlur, p, 0).rgb * 255.0;
        vec3 dv = abs(c - bl);
        float diff = (dv.r + dv.g + dv.b) / 3.0;
        float edgeKeep = exp(-(diff * diff) / 380.0);
        float blend = u_smoothStrength * sw.r * edgeKeep * 0.85;
        vec3 fine = srcPx.rgb * 255.0 - texelFetch(u_fineBlur, p, 0).rgb * 255.0;
        c = c + (bl - c) * blend + fine * (blend * u_textureKeep);
      }
      if (u_brightenAmount > 0.0) {
        float add = u_brightenAmount * sw.g;
        c += vec3(add, add * 0.96, add * 0.92);
      }
      if (u_rosyAmount > 0.0) {
        c += vec3(u_rosyAmount * sw.b, -u_rosyAmount * 0.15 * sw.b, u_rosyAmount * 0.12 * sw.b);
      }
    }
  }

  // 2. Clarity
  if (u_hasClarity) {
    vec4 blurred = texelFetch(u_clarityBlur, p, 0);
    if (blurred.a > 0.0) {
      vec3 d = c - blurred.rgb * 255.0;
      float lum = dot(c, vec3(0.299, 0.587, 0.114)) / 255.0;
      float midMask = 1.0 - abs(lum - 0.5) * 1.4;
      c += d * (u_clarityAmount * max(0.2, midMask) * 0.85);
    }
  }

  // 3. Exposure
  c *= u_expFactor;

  // 4. Temperature & tint
  c += vec3(u_tempShift + u_tintShift * 0.35, -u_tintShift, -(u_tempShift - u_tintShift * 0.35));

  // 5. Highlights & shadows
  if (u_hlAmount != 0.0 || u_shAmount != 0.0) {
    float lum = clamp(dot(c, vec3(0.299, 0.587, 0.114)) / 255.0, 0.0, 1.0);
    if (u_shAmount != 0.0) c += u_shAmount * pow(1.0 - lum, 1.6) * 75.0;
    if (u_hlAmount != 0.0) c += u_hlAmount * pow(lum, 1.6) * 75.0;
  }

  // 6. Contrast
  c = (c - 128.0) * u_contrastFactor + 128.0;

  // 7. Saturation & vibrance
  if (u_satFactor != 1.0 || u_vibAmount != 0.0) {
    float lum = dot(c, vec3(0.299, 0.587, 0.114));
    float effSat = u_satFactor;
    if (u_vibAmount != 0.0) {
      float maxC = clamp(max(c.r, max(c.g, c.b)), 0.0, 255.0);
      float minC = clamp(min(c.r, min(c.g, c.b)), 0.0, 255.0);
      float curSat = maxC > 0.0 ? (maxC - minC) / maxC : 0.0;
      effSat += u_vibAmount * (1.0 - curSat);
    }
    c = lum + (c - lum) * effSat;
  }

  // 8. HSL mixer
  if (u_hasHsl) {
    vec3 hsl = rgbToHsl(clamp(c, 0.0, 255.0));
    if (hsl.y > 0.02) {
      vec3 delta = vec3(0.0);
      for (int k = 0; k < 6; k++) {
        vec3 v = u_hsl[k];
        if (v == vec3(0.0)) continue;
        float rawDist = abs(hsl.x - BAND_CENTER[k]);
        float dist = min(rawDist, 360.0 - rawDist);
        if (dist < BAND_SPAN[k]) delta += v * (1.0 - dist / BAND_SPAN[k]);
      }
      if (delta != vec3(0.0)) {
        float nh = hsl.x + delta.x * 0.45;
        float ns = clamp(hsl.y * (1.0 + delta.y / 100.0), 0.0, 1.0);
        float nl = clamp(hsl.z + (delta.z / 100.0) * 0.35 * (1.0 - abs(hsl.z - 0.5) * 1.2), 0.0, 1.0);
        c = hslToRgb(nh, ns, nl);
      }
    }
  }

  // 9. Film fade
  if (u_fadeAmount > 0.0) c += u_fadeAmount * (1.0 - clamp(c, 0.0, 255.0) / 255.0);

  // 10. Vignette
  if (u_vigStrength > 0.0) {
    vec2 half_ = vec2(u_size) * 0.5;
    vec2 nrm = (vec2(p) - half_) / half_;
    float dist2 = dot(nrm, nrm);
    c *= 1.0 - min(0.85, max(0.0, (dist2 - 0.35) * 0.55 * u_vigStrength));
  }

  // 11. Film grain (as grainAt in imagePipeline.js)
  if (u_grainAmount > 0.0) {
    float grain;
    if (u_scale == 1.0) {
      grain = grainHash(p) / 255.0 - 0.5;
    } else {
      vec2 at = (vec2(p) + 0.5) / u_scale - 0.5;
      ivec2 i = ivec2(floor(at));
      vec2 f = at - vec2(i);
      vec2 spread = f * f + (1.0 - f) * (1.0 - f);
      grain = (mix(mix(grainHash(i), grainHash(i + ivec2(1, 0)), f.x),
        mix(grainHash(i + ivec2(0, 1)), grainHash(i + ivec2(1, 1)), f.x), f.y) / 255.0 - 0.5) / sqrt(spread.x * spread.y);
    }
    c += grain * u_grainAmount;
  }

  // Highlight shoulder (same as rollOff in imagePipeline.js).
  vec3 base = srcPx.rgb * 255.0;
  if (u_satFactor == 0.0 && u_vibAmount == 0.0) {
    base = vec3(dot(base, vec3(0.299, 0.587, 0.114)));
  }
  vec3 rolled = base + shoulder(c) - shoulder(base);
  c = mix(c, rolled, step(base, c));
  o = vec4(clamp(c, 0.0, 255.0) / 255.0, srcPx.a);
}`;

const SHARPEN = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform ivec2 u_size;
uniform float u_gain;
uniform int u_reach;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 c = texelFetch(u_src, p, 0);
  if (p.x < u_reach || p.y < u_reach || p.x >= u_size.x - u_reach || p.y >= u_size.y - u_reach || c.a == 0.0) {
    o = c;
    return;
  }
  vec3 C = c.rgb * 255.0;
  vec3 contrast = vec3(0.0);
  for (int i = 1; i <= u_reach; i++) {
    vec4 t = texelFetch(u_src, p + ivec2(0, -i), 0);
    vec4 b = texelFetch(u_src, p + ivec2(0, i), 0);
    vec4 l = texelFetch(u_src, p + ivec2(-i, 0), 0);
    vec4 r = texelFetch(u_src, p + ivec2(i, 0), 0);
    // Transparent neighbours have no visible contrast to sharpen.
    contrast += (C - t.rgb * 255.0) * (t.a * 255.0)
      + (C - b.rgb * 255.0) * (b.a * 255.0)
      + (C - l.rgb * 255.0) * (l.a * 255.0)
      + (C - r.rgb * 255.0) * (r.a * 255.0);
  }
  o = vec4(clamp(C + contrast * u_gain, 0.0, 255.0) / 255.0, c.a);
}`;

// Copies the result to the canvas, whose first row is at the bottom in WebGL.
const BLIT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform ivec2 u_size;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = texelFetch(u_src, ivec2(p.x, u_size.y - 1 - p.y), 0);
}`;

let engine; // undefined: not tried yet, null: unavailable, object: ready
let starting; // an engine whose shaders are still compiling (see warmUpGpu)

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

/** Starts building a program. Nothing is checked here: asking would wait for the compiler. */
function startProgram(gl, vertex, fragmentSource) {
  const program = gl.createProgram();
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  return { program, shaders: [vertex, fragment] };
}

function finishProgram(gl, { program, shaders }) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = [gl.getProgramInfoLog(program), ...shaders.map((shader) => gl.getShaderInfoLog(shader))];
    throw new Error(logs.filter(Boolean).join('\n') || 'program link failed');
  }
  const uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(program, i).name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

/** Opens WebGL and starts compiling the shaders; null without WebGL2. */
function startEngine() {
  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(1, 1)
    : globalThis.document?.createElement('canvas');
  const gl = canvas?.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;

  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const programs = Object.entries({ blur: BLUR, main: MAIN, sharpen: SHARPEN, blit: BLIT })
    .map(([name, source]) => [name, startProgram(gl, vertex, source)]);
  return { canvas, gl, programs };
}

function finishEngine(started) {
  if (!started) return null;
  const { canvas, gl, programs } = started;
  const e = {
    gl,
    canvas,
    ...Object.fromEntries(programs.map(([name, program]) => [name, finishProgram(gl, program)])),
    vao: gl.createVertexArray(),
    skinTex: (() => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      return t;
    })(),
    fbo: gl.createFramebuffer(),
    textures: {},
    size: null,
    maxSize: Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS)),
  };
  canvas.addEventListener?.('webglcontextlost', () => {
    if (engine === e) engine = undefined;
  });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  return e;
}

function getEngine() {
  if (engine === undefined) {
    try {
      engine = finishEngine(starting ?? startEngine());
      starting = undefined;
    } catch (error) {
      console.warn('WebGL pipeline unavailable, using CPU:', error);
      engine = null;
    }
  }
  if (engine?.gl.isContextLost()) engine = undefined;
  return engine ?? null;
}

/** Drops the textures of a photo of another size. */
function setSize(e, width, height) {
  if (e.size && e.size.width === width && e.size.height === height) return;
  Object.values(e.textures).forEach((t) => e.gl.deleteTexture(t));
  e.textures = {};
  e.size = { width, height };
  e.reuse = null;
}

/** The photo-sized RGBA8 texture called `name`, created on first use: each takes 48 MB on a 12 MP photo. */
function photoTexture(e, name) {
  const { gl, size } = e;
  if (e.textures[name]) return e.textures[name];
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size.width, size.height);
  e.textures[name] = t;
  // Checked once per texture: both calls stall until the GPU catches up.
  gl.bindFramebuffer(gl.FRAMEBUFFER, e.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  checkError(gl);
  return t;
}

function checkError(gl) {
  const error = gl.getError();
  if (error !== gl.NO_ERROR) throw new Error(`WebGL error ${error}`);
}

/** Runs one full-screen pass into `target` (a texture, or null for the canvas), limited to `rect` if given. */
function runPass(e, pass, target, inputs, setUniforms, rect = null) {
  const { gl } = e;
  gl.useProgram(pass.program);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? e.fbo : null);
  if (target) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  inputs.forEach(([name, texture], unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(pass.uniforms[name], unit);
  });
  gl.uniform2i(pass.uniforms.u_size, e.size.width, e.size.height);
  setUniforms?.(gl, pass.uniforms);
  if (rect) {
    const { x, y, w, h } = rect;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, w, h);
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (rect) gl.disable(gl.SCISSOR_TEST);
}

/** `rect` (inclusive corners) grown by dx/dy pixels and clamped to the image, as { x, y, w, h }. */
function grownRect({ width, height }, rect, dx, dy) {
  const x = Math.max(0, rect.x0 - dx), y = Math.max(0, rect.y0 - dy);
  return { x, y, w: Math.min(width, rect.x1 + dx + 1) - x, h: Math.min(height, rect.y1 + dy + 1) - y };
}

/** Blurs `source` into `target`; with `changed`, only where those source pixels can be felt. */
function boxBlur(e, source, scratch, target, radius, alphaWeighted = false, changed = null) {
  const r = Math.max(1, Math.round(radius));
  const set = (dx, dy) => (gl, u) => {
    gl.uniform2i(u.u_dir, dx, dy);
    gl.uniform1i(u.u_radius, r);
    gl.uniform1i(u.u_alphaWeighted, alphaWeighted ? 1 : 0);
  };
  // The second pass reads r rows beyond what it writes, so the first must cover them.
  runPass(e, e.blur, scratch, [['u_src', source]], set(1, 0), changed && grownRect(e.size, changed, r, 2 * r));
  runPass(e, e.blur, target, [['u_src', scratch]], set(0, 1), changed && grownRect(e.size, changed, r, r));
}

/** Brings a cached blur up to date. `state` is { radius, changed }: what it was made with, and what changed since. */
function refreshBlur(e, state, source, scratch, target, radius) {
  if (state.radius !== radius) boxBlur(e, source, scratch, target, radius, true);
  else if (state.changed) boxBlur(e, source, scratch, target, radius, true, state.changed);
  state.radius = radius;
  state.changed = null;
}

/** Uploads the source pixels that are not on the GPU yet; returns the reusable state for this image. */
function uploadSource(e, srcTex, image) {
  const { gl } = e;
  const { width, height, data } = image;
  const revision = getImageRevision(image);
  let { reuse } = e;
  const same = reuse && reuse.image === image && reuse.data === data && reuse.buffer === data.buffer &&
    reuse.offset === data.byteOffset && reuse.length === data.byteLength;
  if (same && reuse.revision === revision) return reuse;

  const changed = same ? getChangedRect(image, reuse.revision) : null;
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  if (changed) {
    // A brush dab: send only the pixels it touched.
    const { x, y, w, h } = grownRect(e.size, changed, 0, 0);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes, (y * width + x) * 4);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    for (const blur of Object.values(reuse.blurs)) blur.changed = unionRect(blur.changed, changed);
    reuse.revision = revision;
    return reuse;
  }
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  const blank = () => ({ radius: null, changed: null });
  reuse = e.reuse = {
    image, data, buffer: data.buffer, offset: data.byteOffset, length: data.byteLength, revision,
    blurs: { coarse: blank(), fine: blank(), clarity: blank() },
  };
  return reuse;
}

function hasHslChanges(hsl) {
  return !!hsl && Object.values(hsl).some((v) => v && (v[0] !== 0 || v[1] !== 0 || v[2] !== 0));
}

const HSL_KEYS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];

/** Runs the pipeline on the GPU, leaving the result in `resultTexture`. Null when the GPU cannot be used. */
function renderOnGpu(srcImageData, adjustments, beauty, skinOverride, faces, scale) {
  const e = getEngine();
  if (!e) return null;
  const { width, height } = srcImageData;
  if (width > e.maxSize || height > e.maxSize) return null;
  const { gl } = e;

  setSize(e, width, height);
  const srcTex = photoTexture(e, 'source');
  const outTex = photoTexture(e, 'output');
  gl.bindVertexArray(e.vao);
  gl.viewport(0, 0, width, height);
  gl.activeTexture(gl.TEXTURE0);
  const { blurs } = uploadSource(e, srcTex, srcImageData);

  const minSide = Math.min(width, height);
  const levels = effectiveBeauty(beauty, faces);
  const hasSkinBlur = levels.skinSmooth > 0;
  if (hasSkinBlur) {
    const radius = Math.max(2, Math.round((minSide / 360) * (2 + levels.skinSmooth * 0.06)));
    refreshBlur(e, blurs.coarse, srcTex, photoTexture(e, 'scratch'), photoTexture(e, 'coarse'), radius);
    refreshBlur(e, blurs.fine, srcTex, photoTexture(e, 'scratch'), photoTexture(e, 'fine'), 1);
  }
  const clarity = adjustments.clarity || 0;
  if (clarity !== 0) {
    refreshBlur(e, blurs.clarity, srcTex, photoTexture(e, 'scratch'), photoTexture(e, 'clarity'), Math.max(3, Math.round(minSide / 140)));
  }

  const hasBeauty = levels.skinSmooth > 0 || levels.skinBrighten > 0 || levels.skinRosy > 0;
  let skinSize = [1, 1];
  if (hasBeauty) {
    const skin = getEffectiveSkinMask(srcImageData, skinOverride, faces);
    const weights = getBeautyWeights(skin, faces, beauty, width, height);
    if (e.weights !== weights) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, e.skinTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, weights.width, weights.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, weights.data);
      e.weights = weights;
    }
    skinSize = [weights.width, weights.height];
  }

  const sharpen = adjustments.sharpen > 0;
  const mainTarget = sharpen ? photoTexture(e, 'scratch') : outTex;
  runPass(
    e,
    e.main,
    mainTarget,
    [
      ['u_src', srcTex],
      // Every sampler needs some texture; those of effects that are off are not read.
      ['u_skinBlur', e.textures.coarse ?? srcTex],
      ['u_clarityBlur', e.textures.clarity ?? srcTex],
      ['u_fineBlur', e.textures.fine ?? srcTex],
      ['u_skinMask', e.skinTex],
    ],
    (g, u) => {
      g.uniform1i(u.u_hasBeauty, hasBeauty ? 1 : 0);
      g.uniform2f(u.u_skinMaskSize, skinSize[0], skinSize[1]);
      g.uniform1i(u.u_hasSkinBlur, hasSkinBlur ? 1 : 0);
      g.uniform1i(u.u_hasClarity, clarity !== 0 ? 1 : 0);
      g.uniform1i(u.u_hasHsl, hasHslChanges(adjustments.hsl) ? 1 : 0);
      g.uniform1f(u.u_smoothStrength, levels.skinSmooth / 100);
      g.uniform1f(u.u_textureKeep, SKIN_TEXTURE_KEEP);
      g.uniform1f(u.u_brightenAmount, levels.skinBrighten * 0.35);
      g.uniform1f(u.u_rosyAmount, levels.skinRosy * 0.22);
      g.uniform1f(u.u_clarityAmount, clarity / 100);
      g.uniform1f(u.u_expFactor, adjustments.exposure !== 0 ? Math.pow(2, adjustments.exposure / 55) : 1);
      const tempOn = adjustments.temperature !== 0 || adjustments.tint !== 0;
      g.uniform1f(u.u_tempShift, tempOn ? adjustments.temperature * 0.65 : 0);
      g.uniform1f(u.u_tintShift, tempOn ? adjustments.tint * 0.5 : 0);
      g.uniform1f(u.u_hlAmount, adjustments.highlights / 100);
      g.uniform1f(u.u_shAmount, adjustments.shadows / 100);
      g.uniform1f(u.u_contrastFactor, adjustments.contrast !== 0 ? Math.pow((100 + adjustments.contrast) / 100, 2) : 1);
      g.uniform1f(u.u_satFactor, 1 + adjustments.saturation / 100);
      g.uniform1f(u.u_vibAmount, adjustments.vibrance / 100);
      g.uniform1f(u.u_fadeAmount, (adjustments.fade || 0) * 0.42);
      g.uniform1f(u.u_vigStrength, adjustments.vignette / 100);
      g.uniform1f(u.u_grainAmount, (adjustments.grain || 0) * 0.45);
      g.uniform1f(u.u_scale, scale);
      const hsl = new Float32Array(18);
      HSL_KEYS.forEach((key, k) => {
        const v = adjustments.hsl?.[key];
        if (v) hsl.set([v[0], v[1], v[2]], k * 3);
      });
      g.uniform3fv(u.u_hsl, hsl);
    }
  );

  if (sharpen) {
    runPass(e, e.sharpen, outTex, [['u_src', mainTarget]], (g, u) => {
      const { reach, gain } = sharpenPass(adjustments.sharpen, scale);
      g.uniform1f(u.u_gain, gain);
      g.uniform1i(u.u_reach, reach);
    });
  }

  return e;
}

const resultTexture = (e) => e.textures.output;
let gpuDisabled = false;

/** GPU version of `processImagePipeline`; returns null when the GPU path cannot be used. */
export function processImageGpu(srcImageData, adjustments, beauty, skinOverride = null, faces = null, scale = 1) {
  const e = renderOnGpu(srcImageData, adjustments, beauty, skinOverride, faces, scale);
  if (!e) return null;
  const { gl } = e;
  const { width, height } = srcImageData;
  gl.bindFramebuffer(gl.FRAMEBUFFER, e.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resultTexture(e), 0);
  const out = new Uint8ClampedArray(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(out.buffer));
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  checkError(gl);
  return new ImageData(out, width, height);
}

/** Shows `texture` on the engine's own canvas, upright. */
function blitToCanvas(e, texture, width, height) {
  if (e.canvas.width !== width) e.canvas.width = width;
  if (e.canvas.height !== height) e.canvas.height = height;
  e.gl.viewport(0, 0, width, height);
  runPass(e, e.blit, null, [['u_src', texture]]);
}

/**
 * Whether the browser copies a WebGL canvas onto a 2D canvas faithfully and
 * the right way up. Tried once with a 1×2 image: opaque red above blue.
 */
function canDrawEngineCanvas(e) {
  if (e.drawable !== undefined) return e.drawable;
  e.drawable = false;
  const { gl } = e;
  const { size } = e;
  const texture = gl.createTexture();
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([200, 40, 10, 255, 10, 40, 200, 255]));
    e.size = { width: 1, height: 2 };
    gl.bindVertexArray(e.vao);
    blitToCanvas(e, texture, 1, 2);
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 2;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(e.canvas, 0, 0);
    e.drawable = [...ctx.getImageData(0, 0, 1, 2).data].join() === '200,40,10,255,10,40,200,255';
  } catch {
    // Stays false: results are read back instead.
  }
  e.size = size;
  gl.deleteTexture(texture);
  return e.drawable;
}

/** Poll without blocking input. Never wait indefinitely for a stalled driver. */
export function isPreviewGpuBusy() {
  if (gpuDisabled || !engine?.previewFence) return false;
  const { gl, previewFence, fenceTime } = engine;
  if (performance.now() - fenceTime < 160 &&
      gl.clientWaitSync(previewFence, 0, 0) === gl.TIMEOUT_EXPIRED) return true;
  gl.deleteSync(previewFence);
  engine.previewFence = null;
  return false;
}

/**
 * Runs the pipeline and calls `draw(canvas)` with the GPU's canvas holding the
 * result, valid only during the call. Returns false, without drawing, when
 * that is impossible; use `processImage` then.
 */
export function processToCanvas(imageData, adjustments, beauty, skinOverride, faces, draw, scale = 1) {
  if (gpuDisabled) return false;
  try {
    const ready = getEngine();
    if (!ready || !canDrawEngineCanvas(ready)) return false;
    const e = renderOnGpu(imageData, adjustments, beauty, skinOverride, faces, scale);
    if (!e) return false;
    const { width, height } = imageData;
    blitToCanvas(e, resultTexture(e), width, height);
    // Browsers may quietly give a huge canvas a smaller buffer.
    if (e.gl.isContextLost() || e.gl.drawingBufferWidth !== width || e.gl.drawingBufferHeight !== height) return false;
    draw(e.canvas);
    if (e.previewFence) e.gl.deleteSync(e.previewFence);
    e.previewFence = e.gl.fenceSync(e.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    e.gl.flush(); // This canvas may be offscreen with no automatic submission.
    e.fenceTime = performance.now();
    return true;
  } catch (error) {
    console.warn('WebGL pipeline failed, switching to CPU:', error);
    gpuDisabled = true;
    return false;
  }
}

/** Beauty + color pipeline: GPU when available, CPU otherwise. Same output either way. */
export function processImage(imageData, adjustments, beauty, skinOverride = null, faces = null, scale = 1) {
  if (!gpuDisabled) {
    try {
      const result = processImageGpu(imageData, adjustments, beauty, skinOverride, faces, scale);
      if (result) return result;
    } catch (error) {
      console.warn('WebGL pipeline failed, switching to CPU:', error);
      gpuDisabled = true;
    }
  }
  return processImagePipeline(imageData, adjustments, beauty, skinOverride, faces, scale);
}

const READBACK_TIMEOUT_MS = 4000;

/** Copies the result out of the GPU without making the page wait for it. */
async function readResult(e, width, height) {
  const { gl } = e;
  const buffer = gl.createBuffer();
  let sync = null;
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, e.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resultTexture(e), 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const deadline = performance.now() + READBACK_TIMEOUT_MS;
    let status;
    do {
      await new Promise((resolve) => setTimeout(resolve, 4));
      status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.WAIT_FAILED || gl.isContextLost() || performance.now() > deadline) throw new Error('GPU readback failed');
    } while (status === gl.TIMEOUT_EXPIRED);
    const out = new Uint8ClampedArray(width * height * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return new ImageData(out, width, height);
  } finally {
    gl.deleteSync(sync);
    gl.deleteBuffer(buffer);
  }
}

/** `processImage` without blocking on the GPU. The image must not be edited until it resolves. */
export async function processImageAsync(imageData, adjustments, beauty, skinOverride = null, faces = null, scale = 1) {
  if (!gpuDisabled) {
    try {
      const e = renderOnGpu(imageData, adjustments, beauty, skinOverride, faces, scale);
      if (e) return await readResult(e, imageData.width, imageData.height);
    } catch {
      // processImage decides whether the GPU is still usable.
    }
  }
  return processImage(imageData, adjustments, beauty, skinOverride, faces, scale);
}

/** For diagnostics: whether the GPU path is currently in use. */
export function isGpuPipelineActive() {
  return !gpuDisabled && !!getEngine();
}

const COMPLETION_STATUS_KHR = 0x91b1;

/** Gets the GPU ready while the page is idle, so that opening the first photo does not wait for it. */
export function warmUpGpu() {
  if (engine !== undefined || starting || gpuDisabled) return;
  try {
    starting = startEngine();
  } catch {
    return; // reported when a photo is opened
  }
  if (!starting) return;
  const { gl, programs } = starting;
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const check = () => {
    if (engine !== undefined) return; // a photo was opened meanwhile
    if (parallel && !programs.every(([, { program }]) => gl.getProgramParameter(program, COMPLETION_STATUS_KHR))) {
      setTimeout(check, 50);
      return;
    }
    // A tiny render makes the driver build the rest of what it needs.
    processToCanvas(new ImageData(8, 8), DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, null, null, () => {});
  };
  setTimeout(check, 200);
}
