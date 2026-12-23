import {
  FloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  ShaderMaterial,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/** 이어 붙는(주기 per) 노이즈 모음 */
const NOISE = /* glsl */ `
  varying vec2 vUv;
  vec2 h2(vec2 p, float per, float s) {
    p = mod(p, per) + s * 17.31;
    vec3 a = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
    a += dot(a, a.yzx + 33.33);
    return fract((a.xx + a.yz) * a.zy);
  }
  float vn(vec2 p, float per, float s) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(h2(i, per, s).x, h2(i + vec2(1, 0), per, s).x, f.x), mix(h2(i + vec2(0, 1), per, s).x, h2(i + 1.0, per, s).x, f.x), f.y);
  }
  float fbm(vec2 uv, float per, float s) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 6; i++) { v += a * vn(uv * per, per, s + float(i)); per *= 2.0; a *= 0.5; }
    return v / 0.984;
  }
  // x = 가장 가까운 점까지 거리, y = 경계까지 거리, z = 셀 고유값
  vec3 cells(vec2 uv, float per, float s) {
    vec2 p = uv * per, i = floor(p), f = fract(p);
    float d1 = 9.0, d2 = 9.0, id = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y), o = h2(i + g, per, s);
      float d = length(g + 0.12 + o * 0.76 - f);
      if (d < d1) { d2 = d1; d1 = d; id = h2(i + g, per, s + 7.0).x; } else d2 = min(d2, d);
    }
    return vec3(d1, d2 - d1, id);
  }
  // 흩뿌린 짧은 선(풀잎, 솔잎). x = 높이, y = 고유값
  vec2 strokes(vec2 uv, float per, float s, float len, float width) {
    vec2 p = uv * per, i = floor(p), f = fract(p);
    vec2 best = vec2(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y), o = h2(i + g, per, s), r = h2(i + g, per, s + 3.0);
      float a = r.x * 6.2832;
      vec2 dir = vec2(cos(a), sin(a)), q = f - g - o;
      float t = clamp(dot(q, dir), -len, len);
      float d = length(q - dir * t - vec2(-dir.y, dir.x) * t * t * (r.y - 0.5) * 0.7);
      float h = (1.0 - smoothstep(width * 0.3, width, d)) * (0.45 + 0.55 * r.y);
      if (h > best.x) best = vec2(h, r.y * 0.6 + o.x * 0.4);
    }
    return best;
  }
`;

/** 각 셰이더는 vec4(색, 높이)를 정한다. 색은 선형 값이고 8비트 정밀도를 위해 제곱근으로 저장한다. */
const SURFACES = {
  rock: /* glsl */ `
    vec2 w = uv + 0.06 * vec2(fbm(uv, 4.0, 1.0) - 0.5, fbm(uv, 4.0, 2.0) - 0.5);
    float big = fbm(w, 3.0, 3.0);
    float layer = fbm(vec2(w.x * 0.25, w.y + 0.05 * big), 12.0, 4.0);
    vec3 c1 = cells(w * vec2(1.0, 2.0), 5.0, 5.0), c2 = cells(w * vec2(1.0, 1.0), 13.0, 6.0);
    float crack = 1.0 - smoothstep(0.0, 0.07, c1.y) * 0.75;
    float crack2 = 1.0 - smoothstep(0.0, 0.09, c2.y) * 0.8;
    float grain = fbm(uv, 48.0, 8.0);
    h = big * 0.35 + layer * 0.3 + c1.z * 0.2 + grain * 0.18 - crack * 0.22 - crack2 * 0.07 + 0.12;
    col = mix(vec3(0.20, 0.17, 0.135), vec3(0.47, 0.42, 0.35), smoothstep(0.25, 0.75, layer * 0.6 + big * 0.4));
    col *= 0.82 + 0.3 * c1.z + 0.35 * (grain - 0.5);
    col = mix(col, vec3(0.33, 0.21, 0.12), smoothstep(0.55, 0.78, fbm(uv, 6.0, 11.0)) * 0.5);
    col = mix(col, vec3(0.13, 0.135, 0.11), smoothstep(0.58, 0.72, fbm(uv, 14.0, 12.0)) * 0.55);
    col *= 1.0 - 0.6 * crack * smoothstep(0.3, 0.6, big + 0.1) - 0.25 * crack2;`,
  grass: /* glsl */ `
    float clump = fbm(uv, 7.0, 1.0);
    h = 0.12 * fbm(uv, 40.0, 2.0);
    col = mix(vec3(0.045, 0.036, 0.02), vec3(0.085, 0.07, 0.04), fbm(uv, 32.0, 3.0));
    for (int k = 0; k < 6; k++) {
      vec2 s = strokes(uv, 26.0 + float(k) * 7.0, 20.0 + float(k) * 9.0, 0.62, 0.085);
      float lift = 0.25 + float(k) * 0.13;
      if (s.x > 0.02) {
        vec3 green = mix(vec3(0.062, 0.095, 0.02), vec3(0.17, 0.2, 0.055), s.y);
        vec3 straw = mix(vec3(0.21, 0.17, 0.075), vec3(0.36, 0.3, 0.15), s.y);
        vec3 b = mix(green, straw, step(0.72 - 0.35 * clump, s.y * 0.55 + fbm(uv, 9.0, 60.0 + float(k)) * 0.5));
        col = mix(col, b * (0.55 + 0.6 * lift), smoothstep(0.02, 0.3, s.x));
        h = max(h, s.x * lift);
      }
    }
    col *= 0.75 + 0.5 * clump;`,
  litter: /* glsl */ `
    float damp = fbm(uv, 5.0, 1.0);
    h = 0.3 * fbm(uv, 24.0, 2.0);
    col = mix(vec3(0.062, 0.05, 0.032), vec3(0.15, 0.12, 0.08), fbm(uv, 20.0, 3.0));
    vec3 c = cells(uv, 38.0, 4.0);
    float stone = smoothstep(0.34, 0.2, c.x) * step(0.8, c.z);
    col = mix(col, vec3(0.3, 0.27, 0.22) * (0.7 + 0.5 * c.z), stone);
    h = mix(h, 0.75, stone);
    for (int k = 0; k < 5; k++) {
      vec2 s = strokes(uv, 34.0 + float(k) * 8.0, 40.0 + float(k) * 5.0, 0.66, 0.05);
      col = mix(col, mix(vec3(0.1, 0.07, 0.04), vec3(0.24, 0.175, 0.105), s.y), smoothstep(0.05, 0.4, s.x) * 0.85);
      h = max(h, s.x * (0.3 + float(k) * 0.07));
    }
    col *= 0.7 + 0.6 * damp;`,
  gravel: /* glsl */ `
    float dust = fbm(uv, 6.0, 1.0);
    h = 0.12 * fbm(uv, 60.0, 2.0);
    col = mix(vec3(0.15, 0.125, 0.093), vec3(0.27, 0.235, 0.18), fbm(uv, 40.0, 3.0));
    for (int k = 0; k < 3; k++) {
      float per = 88.0 - float(k) * 27.0;
      vec2 q = uv + 0.004 * vec2(fbm(uv, 50.0, 30.0) - 0.5, fbm(uv, 50.0, 31.0) - 0.5);
      vec3 c = cells(q, per, 10.0 + float(k) * 5.0);
      float keep = step(0.25 + float(k) * 0.24, c.z);
      float dome = sqrt(max(0.0, 1.0 - pow(c.x / 0.44, 2.0))) * smoothstep(0.0, 0.1, c.y) * keep;
      vec3 tone = mix(vec3(0.2, 0.185, 0.165), vec3(0.47, 0.43, 0.37), fract(c.z * 13.7));
      tone = mix(tone, vec3(0.3, 0.22, 0.155), step(0.8, fract(c.z * 5.3)));
      float hh = dome * (0.4 + float(k) * 0.2);
      if (hh > h) { h = hh; col = tone * (0.55 + 0.5 * dome); }
    }
    col = mix(col, vec3(0.25, 0.21, 0.155), smoothstep(0.4, 0.75, dust) * 0.45);`,
};

export type SurfaceName = keyof typeof SURFACES;
export interface Surface {
  /** rgb = 제곱근으로 저장한 선형 색, a = 높이 */
  color: Texture;
  normal: Texture;
}

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

function renderOnce(renderer: WebGLRenderer, size: number, fragmentShader: string, uniforms = {}) {
  const target = new WebGLRenderTarget(size, size, {
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: true,
    anisotropy: 8,
    depthBuffer: false,
  });
  const quad = new FullScreenQuad(new ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms }));
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(null);
  quad.material.dispose();
  quad.dispose();
  return target.texture;
}

/** 표면 하나의 색·높이와 노멀 텍스처를 GPU로 굽는다. bump = 요철 세기 */
export function bakeSurface(renderer: WebGLRenderer, name: SurfaceName, bump: number, size = 1024): Surface {
  const color = renderOnce(
    renderer,
    size,
    `${NOISE} void main() { vec2 uv = vUv; vec3 col = vec3(0.0); float h = 0.0; ${SURFACES[name]} gl_FragColor = vec4(sqrt(max(col, 0.0)), clamp(h, 0.0, 1.0)); }`,
  );
  const normal = renderOnce(
    renderer,
    size,
    `uniform sampler2D t; varying vec2 vUv;
    void main() {
      float e = 1.0 / ${size.toFixed(1)};
      float dx = texture2D(t, vUv - vec2(e, 0.0)).a - texture2D(t, vUv + vec2(e, 0.0)).a;
      float dy = texture2D(t, vUv - vec2(0.0, e)).a - texture2D(t, vUv + vec2(0.0, e)).a;
      gl_FragColor = vec4(normalize(vec3(dx * ${bump.toFixed(1)}, dy * ${bump.toFixed(1)}, 1.0)) * 0.5 + 0.5, 1.0);
    }`,
    { t: { value: color } },
  );
  return { color, normal };
}

/** 렌더 결과를 실수 배열로 읽는다 (원거리 나무 이미지용) */
export function readFloat(renderer: WebGLRenderer, w: number, h: number, draw: () => void) {
  const target = new WebGLRenderTarget(w, h, { type: FloatType });
  renderer.setRenderTarget(target);
  renderer.setClearColor(0, 0);
  renderer.clear();
  draw();
  const out = new Float32Array(w * h * 4);
  renderer.readRenderTargetPixels(target, 0, 0, w, h, out);
  renderer.setRenderTarget(null);
  target.dispose();
  return out;
}
