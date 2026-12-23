import {
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  LinearFilter,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RedFormat,
  type IUniform,
} from 'three';
import type { Track } from '../track';
import type { Surface } from './bake';
import { fbm, lerp, smoothstep } from './noise';
import { waterNormal } from './textures';

/** 코스마다 다른 텍스처를 같은 역할에 끼워 쓴다. 사막에서는 grass 자리에 모래, litter 자리에 굳은 땅이 온다. */
export type Surfaces = Record<'rock' | 'grass' | 'litter' | 'gravel', Surface>;

/** 가운데는 촘촘하고 바깥으로 갈수록 성긴 격자 좌표 */
export function axis(from: number, to: number, cell: number, outer: number, growth: number) {
  const mid: number[] = [];
  for (let v = from; v <= to; v += cell) mid.push(v);
  const lo: number[] = [];
  const hi: number[] = [];
  let step = cell;
  let a = from;
  let b = mid.at(-1)!;
  for (let k = 0; k < outer; k++) {
    step *= growth;
    lo.unshift((a -= step));
    hi.push((b += step));
  }
  return [...lo, ...mid, ...hi];
}

/** 정렬된 좌표에서 v가 속한 칸 */
function cellOf(xs: number[], v: number) {
  let lo = 0;
  let hi = xs.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (xs[m] <= v) lo = m;
    else hi = m - 1;
  }
  return lo;
}

export interface LandPoint {
  y: number;
  /** 기울기 (0 = 평지, 1 = 45도) */
  slope: number;
  /** 도로 중심선까지의 거리 */
  road: number;
}

/** 0 = 풀밭, 1 = 숲. 숲은 덩어리로 모이고 경계가 뚜렷하다. */
export function forest(x: number, z: number) {
  const patch = fbm(x / 150 + 3, z / 150 + 8, 3, 21) + (fbm(x / 26, z / 26, 2, 22) - 0.5) * 0.22;
  return smoothstep(0.5, 0.6, patch);
}

/** 지면을 덮은 것: 바위, 풀 대신 드러난 흙, 색조, 마른 정도 */
export interface Cover {
  rock: number;
  litter: number;
  tint: readonly [number, number, number];
  dry: number;
}

export interface RoadNear {
  /** 중심선까지의 거리 */
  dist: number;
  /** 가까운 도로의 높이 */
  y: number;
  /** 넓은 범위에서 평균 낸 도로 높이 */
  wide: number;
}

/** 코스의 지형. 격자를 한 번 만들어 두고 메시, 식생, 바다가 함께 쓴다. */
export abstract class Land {
  readonly heights: Float32Array;
  readonly roads: Float32Array;
  private readonly slopes: Float32Array;
  private readonly center;

  constructor(track: Track, readonly xs: number[], readonly zs: number[]) {
    this.center = track.samples.filter((_, i) => i % 3 === 0);
    const n = xs.length * zs.length;
    this.heights = new Float32Array(n);
    this.roads = new Float32Array(n);
    this.slopes = new Float32Array(n);
    let k = 0;
    for (const z of zs)
      for (const x of xs) {
        const road = this.nearRoad(x, z);
        this.roads[k] = road.dist;
        this.heights[k++] = this.shape(x, z, road);
      }
    const w = xs.length;
    for (let j = 0; j < zs.length; j++)
      for (let i = 0; i < w; i++) {
        const [i0, i1, j0, j1] = [Math.max(0, i - 1), Math.min(w - 1, i + 1), Math.max(0, j - 1), Math.min(zs.length - 1, j + 1)];
        const dx = (this.heights[j * w + i1] - this.heights[j * w + i0]) / (xs[i1] - xs[i0]);
        const dz = (this.heights[j1 * w + i] - this.heights[j0 * w + i]) / (zs[j1] - zs[j0]);
        this.slopes[j * w + i] = Math.hypot(dx, dz);
      }
  }

  protected abstract shape(x: number, z: number, road: RoadNear): number;
  /** 풀·낙엽·마른 정도와 색조. 지형 메시와 그 위의 풀이 같은 값을 써서 색이 이어진다. */
  abstract cover(x: number, z: number, p: LandPoint): Cover;

  at(x: number, z: number): LandPoint {
    const { xs, zs } = this;
    const i = cellOf(xs, x);
    const j = cellOf(zs, z);
    const u = Math.min(1, Math.max(0, (x - xs[i]) / (xs[i + 1] - xs[i])));
    const v = Math.min(1, Math.max(0, (z - zs[j]) / (zs[j + 1] - zs[j])));
    const k = j * xs.length + i;
    const mix = (f: Float32Array) => lerp(lerp(f[k], f[k + 1], u), lerp(f[k + xs.length], f[k + xs.length + 1], u), v);
    return { y: mix(this.heights), slope: mix(this.slopes), road: mix(this.roads) };
  }

  /** 가장 가까운 중심선까지의 거리와, 거리로 가중한 도로 높이 */
  private nearRoad(x: number, z: number): RoadNear {
    let best = Infinity;
    let ys = 0;
    let ws = 0;
    let wide = 0;
    let wideW = 0;
    for (const p of this.center) {
      const sq = (p.x - x) ** 2 + (p.z - z) ** 2 + 0.01;
      const w = 1 / (sq * sq * sq);
      ys += p.y * w;
      ws += w;
      const ww = 1 / (sq + 2500) ** 2;
      wide += p.y * ww;
      wideW += ww;
      if (sq < best) best = sq;
    }
    return { dist: Math.sqrt(best), y: ys / ws, wide: wide / wideW };
  }
}

export class CoastLand extends Land {
  constructor(track: Track) {
    super(track, axis(-330, 390, 3, 66, 1.062), axis(-330, 90, 3, 66, 1.062));
  }

  private natural(x: number, z: number) {
    const cape = 420 * smoothstep(430, 1100, x) + 260 * smoothstep(420, 1000, -x);
    // 해안선에서 육지 쪽으로 들어온 거리. 음수 = 바다
    const c = 31 + cape - z + (fbm(x / 60, z / 60, 4, 5) - 0.5) * 34;
    const rough = (fbm(x / 22, z / 22, 4, 9) - 0.5) * 2;
    if (c < 0) return Math.max(-16, c * 0.32 + rough * 2.2 * smoothstep(-40, 0, c));

    // 좌표를 비틀어 능선과 골짜기가 물길처럼 휘게 한다
    const wx = x + (fbm(x / 190, z / 190, 3, 31) - 0.5) * 150;
    const wz = z + (fbm(x / 190, z / 190, 3, 32) - 0.5) * 150;
    // 능선 끝을 둥글려 봉우리가 톱니처럼 서지 않게 한다
    const crest = (n: number) => 1 - Math.hypot(n * 2 - 1, 0.16) + 0.08;
    const ridge = crest(fbm(wx / 430, wz / 430, 3, 7));
    const spur = crest(fbm(wx / 150, wz / 150, 4, 8));
    const mountain = smoothstep(260, 800, c);
    const hill = 0.1 * Math.min(c, 1400) + (ridge * ridge * 0.21 + spur * spur * ridge * 0.05) * Math.min(c, 1500) * lerp(0.22, 1, mountain);
    const knoll = (fbm(x / 75, z / 75, 3, 33) - 0.45) * 16 * smoothstep(20, 120, c);
    let y = 5 * (1 - Math.exp(-c / 9)) + hill + knoll + rough * Math.min(6, 1.4 + c * 0.02);
    // 산의 바위 지대는 층층이 턱이 진다
    const step = y / 17 + fbm(x / 60, z / 60, 3, 34) * 1.6;
    const f = step - Math.floor(step);
    y += (smoothstep(0.25, 0.75, f) - f) * 9 * mountain * smoothstep(0.5, 0.85, ridge);
    return y;
  }

  protected shape(x: number, z: number, road: RoadNear) {
    if (road.dist < 13) return road.y - 0.75;
    const n = this.natural(x, z);
    // 도로보다 낮은 쪽(바다)은 가파르게, 높은 쪽(산)은 완만하게 잇는다
    return lerp(road.y - 0.75, n, smoothstep(13, n < road.y ? 38 : 58, road.dist));
  }

  cover(x: number, z: number, p: LandPoint): Cover {
    const rough = fbm(x / 9, z / 9, 3, 41);
    const f = forest(x, z) * smoothstep(5, 9, p.y);
    const rock = smoothstep(0.78, 1.2, p.slope + (rough - 0.5) * 0.9 + (fbm(x / 55, z / 55, 3, 45) - 0.5) * 0.5);
    const verge = smoothstep(17, 12.5, p.road) * 0.4;
    const worn = smoothstep(0.66, 0.78, fbm(x / 17, z / 17, 4, 42));
    const litter = Math.min(1, f * 0.95 + verge + worn * 0.85);
    const dry = smoothstep(0.42, 0.74, fbm(x / 85, z / 85, 4, 43) + p.slope * 0.08);
    const v = 0.82 + 0.36 * fbm(x / 38, z / 38, 3, 44);
    const tint = [lerp(0.66, 1.2, dry) * v, lerp(0.92, 1.06, dry) * v, lerp(0.66, 0.95, dry) * v] as const;
    return { rock, litter, tint, dry };
  }
}

export function buildTerrain(land: Land, material: MeshStandardMaterial) {
  const { xs, zs, heights } = land;
  const pos: number[] = [];
  const cover: number[] = [];
  const tint: number[] = [];
  let k = 0;
  for (const z of zs)
    for (const x of xs) {
      pos.push(x, heights[k++], z);
      const c = land.cover(x, z, land.at(x, z));
      cover.push(c.rock, c.litter);
      tint.push(...c.tint);
    }
  const index: number[] = [];
  const w = xs.length;
  for (let j = 0; j < zs.length - 1; j++)
    for (let i = 0; i < w - 1; i++) {
      const a = j * w + i;
      if ((i + j) % 2) index.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      else index.push(a, a + w, a + w + 1, a, a + w + 1, a + 1);
    }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('cover', new Float32BufferAttribute(cover, 2));
  geo.setAttribute('tint', new Float32BufferAttribute(tint, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const mesh = new Mesh(geo, material);
  mesh.receiveShadow = mesh.castShadow = true;
  return mesh;
}

/**
 * 지형과 바위가 함께 쓰는 재질의 뼈대. surface는 col, gBump, gRough를 정하는 GLSL이다.
 * ground = false면 암석만 쓴다(흩어진 바위).
 */
export function earthMaterial(name: string, surfaces: Surfaces, ground: boolean, surface: string, header = '', extra: Record<string, IUniform> = {}) {
  const mat = new MeshStandardMaterial({ roughness: 0.95 });
  const uniforms = { ...extra };
  for (const [name, s] of Object.entries(surfaces)) {
    uniforms[`${name}C`] = { value: s.color };
    uniforms[`${name}N`] = { value: s.normal };
  }
  mat.defines = { ...mat.defines, ...(ground ? { GROUND: 1 } : {}) };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWp; varying vec3 vWn;
        #ifdef GROUND
          attribute vec2 cover; attribute vec3 tint; varying vec2 vCover; varying vec3 vTint;
        #endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 wp = vec4(position, 1.0); vec3 wn = normal;
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp; wn = mat3(instanceMatrix) * wn;
        #endif
        vWp = wp.xyz; vWn = wn;
        #ifdef GROUND
          vCover = cover; vTint = tint;
        #endif`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D rockC, rockN, grassC, grassN, litterC, litterN, gravelC, gravelN;
        varying vec3 vWp; varying vec3 vWn;
        #ifdef GROUND
          varying vec2 vCover; varying vec3 vTint;
        #endif
        vec3 gBump; float gRough;
        const mat2 TURN = mat2(0.788, 0.616, -0.616, 0.788);
        vec4 tri(sampler2D t, vec3 p, vec3 w) { return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z; }
        vec3 triN(vec3 p, vec3 w) {
          vec2 a = texture2D(rockN, p.zy).xy * 2.0 - 1.0, b = texture2D(rockN, p.xz).xy * 2.0 - 1.0, c = texture2D(rockN, p.xy).xy * 2.0 - 1.0;
          return vec3(0.0, a.y, a.x) * w.x + vec3(b.x, 0.0, b.y) * w.y + vec3(c.xy, 0.0) * w.z;
        }
        vec3 flatN(sampler2D t, vec2 uv) { vec2 n = texture2D(t, uv).xy * 2.0 - 1.0; return vec3(n.x, 0.0, n.y); }
        ${header}`,
      )
      .replace(
        '#include <map_fragment>',
        `${surface}
        diffuseColor.rgb = col;`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(normalize(gn + gBump * 0.9), 0.0)).xyz);');
  };
  mat.customProgramCacheKey = () => `earth ${name}`;
  return mat;
}

/** 해안: 암석에 풀, 낙엽, 자갈 해변을 높이 기준으로 섞는다 */
const COAST = /* glsl */ `
  vec3 gn = normalize(vWn);
  vec3 bw = pow(abs(gn), vec3(6.0)); bw /= bw.x + bw.y + bw.z;
  float dist = distance(vWp, cameraPosition);
  float far = smoothstep(40.0, 260.0, dist);
  // 가까이는 잔무늬, 멀리는 큰 무늬가 보이게 두 배율을 섞는다
  vec4 r1 = tri(rockC, vWp * 0.17, bw), r2 = tri(rockC, vWp * 0.031 + 0.37, bw), r3 = tri(rockC, vWp * 0.0061 + 0.71, bw);
  vec3 rock = mix(r1.rgb * r1.rgb, r2.rgb * r2.rgb, 0.35 + 0.45 * far) * (0.4 + 0.85 * r3.a);
  float rockH = mix(r1.a, r2.a, 0.5);
  gBump = triN(vWp * 0.17, bw) * (1.0 - 0.6 * far) + triN(vWp * 0.031 + 0.37, bw) * 1.3 + triN(vWp * 0.0061 + 0.71, bw) * far;
  vec3 col = rock;
  gRough = 0.88;
  #ifdef GROUND
    vec2 uv = vWp.xz;
    vec4 g1 = texture2D(grassC, uv * 0.36), g2 = texture2D(grassC, TURN * uv * 0.083);
    vec3 grass = mix(g1.rgb * g1.rgb, g2.rgb * g2.rgb, 0.3 + 0.5 * far) * vTint * 1.12;
    vec4 l1 = texture2D(litterC, TURN * uv * 0.31), l2 = texture2D(litterC, uv * 0.071);
    vec3 litter = mix(l1.rgb * l1.rgb, l2.rgb * l2.rgb, 0.4);
    vec4 s1 = texture2D(gravelC, uv * 0.19), s2 = texture2D(gravelC, TURN * uv * 0.047);
    vec3 shingle = mix(s1.rgb * s1.rgb, s2.rgb * s2.rgb, 0.4) * 1.05;

    // 먼 산비탈의 덤불: 실제 식생을 심지 않는 거리에서 점점이 어둡게
    float scrub = smoothstep(0.42, 0.6, texture2D(litterC, uv * 0.0115).a + texture2D(rockC, TURN * uv * 0.0043).a * 0.9 - 0.32);
    grass = mix(grass, vec3(0.035, 0.05, 0.018) * (0.7 + g2.a), scrub * smoothstep(130.0, 420.0, dist) * 0.8);

    // 높이가 높은 재질이 위로 드러나게 섞어 경계를 거칠게 한다
    float wl = smoothstep(0.25, 0.6, vCover.y + (l2.a - g2.a) * 0.5 + (g1.a - 0.35) * -0.45);
    float wr = smoothstep(0.35, 0.6, vCover.x + (r2.a - 0.5) * 0.8 + (rockH - g1.a) * 0.3);
    float shore = smoothstep(4.4, 2.2, vWp.y + (r2.a - 0.5) * 3.0) * (1.0 - wr * 0.7);
    col = mix(grass, litter, wl);
    gBump = mix(mix(flatN(grassN, uv * 0.36) * 0.8, flatN(litterN, TURN * uv * 0.31) * 0.8, wl), gBump, wr);
    gBump = mix(gBump, flatN(gravelN, uv * 0.19) * 0.9, shore);
    col = mix(col, rock, wr);
    col = mix(col, shingle, shore);
    float wet = smoothstep(1.3, 0.2, vWp.y);
    col *= 1.0 - 0.55 * wet;
    gRough = mix(0.95, 0.35, wet * shore);
  #endif`;

export const landMaterial = (surfaces: Surfaces, ground: boolean) => earthMaterial('coast', surfaces, ground, COAST);

/** 수심에 따라 색이 바뀌고 해안에 거품이 이는 바다 */
export function buildSea(land: Land, time: { value: number }) {
  const n = 512;
  const half = 760;
  const depth = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) depth[j * n + i] = land.at(((i + 0.5) / n - 0.5) * 2 * half, ((j + 0.5) / n - 0.5) * 2 * half).y;
  const tDepth = new DataTexture(depth, n, n, RedFormat, FloatType);
  tDepth.minFilter = tDepth.magFilter = LinearFilter;
  tDepth.needsUpdate = true;

  const geo = new PlaneGeometry(16000, 16000).rotateX(-Math.PI / 2);
  const mat = new MeshStandardMaterial({ color: 0x04202c, roughness: 0.12 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tDepth: { value: tDepth }, tWave: { value: waterNormal() }, uTime: time });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position;');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D tDepth, tWave; uniform float uTime; varying vec3 vWp; float gFoam; float gFar;
        vec2 wave(vec2 p) {
          return (texture2D(tWave, p * 0.011 + uTime * vec2(0.006, 0.004)).xy
            + texture2D(tWave, p.yx * 0.037 - uTime * vec2(0.011, 0.007)).xy
            + texture2D(tWave, p * 0.13 + uTime * vec2(-0.02, 0.031)).xy * 0.7) - 1.355;
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `gFar = smoothstep(60.0, 1400.0, distance(vWp, cameraPosition));
        vec2 duv = vWp.xz / ${(half * 2).toFixed(1)} + 0.5;
        vec2 edge = smoothstep(vec2(0.5), vec2(0.42), abs(duv - 0.5));
        float d = mix(14.0, -texture2D(tDepth, duv).r, edge.x * edge.y);
        vec2 w0 = wave(vWp.xz);
        float shallow = exp(-max(d, 0.0) * 0.32);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.2, 0.2), shallow * 0.8);
        float swash = sin(d * 2.6 + uTime * 0.9 + w0.x * 9.0) * 0.5 + 0.5;
        float lace = texture2D(tWave, vWp.xz * 0.09 + w0 * 0.12).r;
        gFoam = smoothstep(1.9, 0.0, d + w0.y * 2.0) * smoothstep(0.38, 0.62, lace + swash * 0.22);
        gFoam = max(gFoam, smoothstep(0.62, 0.8, w0.x + w0.y) * 0.35 * (1.0 - gFar));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.86, 0.86), gFoam);`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(mix(roughness, 0.34, gFar), 0.9, gFoam);')
      .replace(
        '#include <normal_fragment_maps>',
        `vec2 wn = w0 * mix(0.42, 0.1, gFar);
        normal = normalize((viewMatrix * vec4(normalize(vec3(-wn.x, 1.0, -wn.y)), 0.0)).xyz);`,
      );
  };
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}
