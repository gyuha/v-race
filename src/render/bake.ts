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
export const NOISE = /* glsl */ `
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

const GRAVEL = /* glsl */ `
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
    col = mix(col, vec3(0.25, 0.21, 0.155), smoothstep(0.4, 0.75, dust) * 0.45);`;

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
  gravel: GRAVEL,
  // 사암: 얇은 층이 비스듬히 겹치고 바람에 팬 구멍이 있다. 색은 지층 색을 곱할 수 있게 무채색으로 둔다.
  sandstone: /* glsl */ `
    float bend = fbm(uv, 3.0, 1.0);
    float bed = fbm(vec2(uv.x * 0.25, uv.y + 0.07 * bend), 12.0, 2.0);
    float fine = fbm(vec2(uv.x * 0.125, uv.y + 0.03 * bend), 40.0, 3.0);
    vec3 pit = cells(uv * vec2(1.0, 1.0), 22.0, 4.0);
    float hole = smoothstep(0.3, 0.12, pit.x) * step(0.84, pit.z);
    vec3 joint = cells(uv + 0.03 * vec2(bend, fbm(uv, 6.0, 9.0)), 4.0, 5.0);
    float crack = 1.0 - smoothstep(0.0, 0.035, joint.y);
    float grain = fbm(uv, 64.0, 6.0);
    h = 0.12 + bed * 0.5 + fine * 0.22 + grain * 0.14 - hole * 0.25 - crack * 0.24;
    col = vec3(0.4 + 0.5 * (bed - 0.5) + 0.4 * (fine - 0.5) + 0.22 * (grain - 0.5));
    col *= (1.0 - 0.55 * hole) * (1.0 - 0.5 * crack);`,
  // 모래: 바람이 만든 잔물결. 물결은 v 방향으로 나아가고 앞면이 더 가파르다.
  sand: /* glsl */ `
    float a = fbm(uv, 4.0, 1.0), b = fbm(uv, 9.0, 2.0);
    float ph = uv.y * 22.0 + (a - 0.5) * 3.4 + (b - 0.5) * 1.5;
    float f = fract(ph);
    float ripple = f < 0.68 ? smoothstep(0.0, 0.68, f) : 1.0 - smoothstep(0.68, 1.0, f);
    float strength = smoothstep(0.25, 0.6, fbm(uv, 5.0, 3.0));
    float grain = fbm(uv, 90.0, 4.0);
    h = 0.3 + ripple * 0.42 * strength + grain * 0.16 + (a - 0.5) * 0.2;
    col = mix(vec3(0.42, 0.245, 0.125), vec3(0.56, 0.35, 0.195), 0.3 + ripple * 0.45 * strength + (grain - 0.5) * 0.9);
    col *= 0.9 + 0.2 * a;`,
  // 굳은 땅: 말라 갈라진 진흙 위에 잔돌이 박혀 있다
  hardpan: /* glsl */ `
    vec2 q = uv + 0.012 * vec2(fbm(uv, 12.0, 1.0) - 0.5, fbm(uv, 12.0, 2.0) - 0.5);
    float where = smoothstep(0.42, 0.6, fbm(uv, 4.0, 3.0));
    vec3 c = cells(q, 17.0, 4.0);
    float crack = (1.0 - smoothstep(0.0, 0.06, c.y)) * where;
    float grain = fbm(uv, 70.0, 5.0);
    h = 0.36 + 0.12 * c.x * where + grain * 0.14 - crack * 0.3;
    col = mix(vec3(0.3, 0.165, 0.09), vec3(0.44, 0.27, 0.16), fbm(uv, 7.0, 6.0)) * (0.8 + 0.4 * grain) * (0.92 + 0.16 * c.z);
    col *= 1.0 - 0.6 * crack;
    for (int k = 0; k < 3; k++) {
      vec3 s = cells(q, 70.0 - float(k) * 21.0, 20.0 + float(k) * 5.0);
      float keep = step(0.66 + 0.1 * float(k), s.z + (0.5 - where) * 0.22);
      float dome = sqrt(max(0.0, 1.0 - pow(s.x / 0.36, 2.0))) * keep;
      if (dome > 0.05) {
        h = max(h, 0.42 + dome * (0.2 + 0.13 * float(k)));
        col = mix(vec3(0.2, 0.105, 0.065), vec3(0.5, 0.34, 0.23), fract(s.z * 17.3)) * (0.6 + 0.5 * dome);
      }
    }`,
  // 눈: 바람이 깎은 얕은 결과 부슬부슬한 알갱이
  snow: /* glsl */ `
    float a = fbm(uv, 4.0, 1.0);
    float carve = fbm(vec2(uv.x * 2.0 + 0.1 * a, uv.y), 7.0, 2.0);
    float crust = smoothstep(0.46, 0.56, carve + (fbm(uv, 18.0, 3.0) - 0.5) * 0.3);
    float grain = fbm(uv, 80.0, 4.0);
    h = 0.25 + a * 0.3 + crust * 0.2 + grain * 0.16;
    col = vec3(0.76, 0.785, 0.82) + 0.05 * (crust - 0.5) + 0.09 * (grain - 0.5) + 0.05 * (a - 0.5);`,
  // 호수 얼음: 어두운 얼음 속으로 하얀 금이 겹겹이 뻗는다
  ice: /* glsl */ `
    vec2 w = uv + 0.05 * vec2(fbm(uv, 5.0, 1.0) - 0.5, fbm(uv, 5.0, 2.0) - 0.5);
    float c1 = 1.0 - smoothstep(0.0, 0.022, cells(w, 3.0, 3.0).y);
    float c2 = 1.0 - smoothstep(0.0, 0.03, cells(w + 0.3, 8.0, 4.0).y);
    float c3 = 1.0 - smoothstep(0.0, 0.05, cells(w, 21.0, 5.0).y);
    float milk = smoothstep(0.45, 0.75, fbm(uv, 6.0, 6.0));
    vec3 b = cells(uv, 40.0, 7.0);
    float bubble = smoothstep(0.22, 0.1, b.x) * step(0.86, b.z) * milk;
    float white = max(max(c1 * 0.95, c2 * 0.55), max(c3 * 0.2, bubble * 0.6));
    h = white;
    col = mix(vec3(0.018, 0.07, 0.095), vec3(0.09, 0.2, 0.24), milk);
    col = mix(col, vec3(0.62, 0.74, 0.8), white);`,
  // 다져진 눈: 흙과 모래가 섞여 군데군데 때가 탔다
  packedSnow: `${GRAVEL}
    float cover = smoothstep(0.2, 0.62, fbm(uv, 9.0, 70.0) + 0.42 - h * 0.4);
    float dirt = fbm(uv, 13.0, 71.0);
    float lump = fbm(uv, 30.0, 72.0);
    col = mix(col * 0.8, mix(vec3(0.52, 0.52, 0.53), vec3(0.75, 0.775, 0.81), smoothstep(0.3, 0.6, dirt)) * (0.86 + 0.28 * lump), cover);
    h = mix(h, 0.45 + lump * 0.4, cover);`,
  redGravel: `${GRAVEL}
    col *= vec3(1.32, 0.92, 0.66);`,
};

export type SurfaceName = keyof typeof SURFACES;
export interface Surface {
  /** rgb = 제곱근으로 저장한 선형 색, a = 높이 */
  color: Texture;
  normal: Texture;
}

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export function renderOnce(renderer: WebGLRenderer, size: number, fragmentShader: string, uniforms = {}) {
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
