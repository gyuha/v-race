import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  Object3D,
  SRGBColorSpace,
  Vector2,
  type IUniform,
  type Texture,
} from 'three';
import type { Track } from '../track';
import { SAND_FLOW_GLSL } from './dust';
import type { Surfaces } from './terrain';
import { asphaltNormal, grimeColor, roadColor } from './textures';

export interface ProfilePoint {
  /** 중심선에서 오른쪽으로 떨어진 거리 */
  d: number;
  /** 노면 기준 높이 */
  y: number;
}

/** 단면을 중심선을 따라 밀어 띠 모양 메시를 만든다. uv = (단면 거리 m, 진행 거리 m). 단면을 왼쪽으로 그리면 flip */
export function sweep(track: Track, profile: ProfilePoint[], from = 0, to = track.samples.length, flip = false) {
  const n = track.samples.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const w = profile.length;
  const across = [0];
  for (let j = 1; j < w; j++) across.push(across[j - 1] + Math.hypot(profile[j].d - profile[j - 1].d, profile[j].y - profile[j - 1].y));
  for (let i = from; i <= to; i++) {
    const p = track.samples[((i % n) + n) % n];
    profile.forEach((q, j) => {
      pos.push(p.x - p.tz * q.d, p.y + q.y, p.z + p.tx * q.d);
      uv.push(across[j], (i - from) * track.step);
    });
    if (i === to) break;
    const a = (i - from) * w;
    for (let j = 0; j < w - 1; j++) {
      if (flip) index.push(a + j, a + j + w, a + j + 1, a + j + 1, a + j + w, a + j + w + 1);
      else index.push(a + j, a + j + 1, a + j + w, a + j + 1, a + j + w + 1, a + j + w);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 조건을 만족하는 연속 구간 */
function ranges(track: Track, ok: (i: number) => boolean, minLength: number) {
  const n = track.samples.length;
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && ok(i);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      if (i - start >= minLength) out.push([start, i]);
      start = -1;
    }
  }
  return out;
}

/** 코스마다 다른 도로의 모습 */
export interface RoadLook {
  /** 중앙선 색 */
  center: string;
  /** 갓길 안쪽을 덮은 흙먼지 색 (선형) */
  dirt: [number, number, number];
  rail: { color: [number, number, number]; metalness: number; roughness: number };
  /** 노면 재질에 더하는 처리 */
  dress?(asphalt: MeshStandardMaterial): void;
}

/** 노면에 모래나 눈을 덮는다. surface는 diffuseColor와 gRough를 정하는 GLSL이고 powder, lay, side, swept를 쓸 수 있다. */
export const coverAsphalt = (name: string, powder: Texture, flow: Record<string, IUniform>, surface: string) => (m: MeshStandardMaterial) => {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, flow, { powderC: { value: powder } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D powderC; varying vec3 vWp; float gRough;\n${SAND_FLOW_GLSL}`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float side = abs(vMapUv.x - 0.5) * 2.0;
        vec4 powder = texture2D(powderC, vWp.xz * 0.2);
        powder.rgb *= powder.rgb;
        float lay = texture2D(tWisp, vWp.xz * 0.012).r * 0.6 + texture2D(tWisp, vWp.xz * 0.061).g * 0.4;
        // 바퀴가 지나는 자리
        float swept = exp(-pow((abs(side * 6.0 - 2.6) - 0.85) / 0.55, 2.0));
        ${surface}`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;');
  };
  m.customProgramCacheKey = () => `asphalt ${name}`;
};

/** 갓길: 자갈에서 바깥으로 갈수록 풀이 파고들고, 아스팔트 쪽 끝은 자갈이 불규칙하게 흘러 있다 */
function shoulderMaterial(surfaces: Surfaces, spill: boolean, dirt: RoadLook['dirt']) {
  const m = new MeshStandardMaterial({ roughness: 0.95, transparent: spill, depthWrite: !spill, polygonOffset: spill, polygonOffsetFactor: -1 });
  m.onBeforeCompile = (s) => {
    for (const k of ['gravel', 'grass', 'litter'] as const) {
      s.uniforms[`${k}C`] = { value: surfaces[k].color };
      s.uniforms[`${k}N`] = { value: surfaces[k].normal };
    }
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp; varying vec2 vSide;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position; vSide = uv;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D gravelC, gravelN, grassC, grassN, litterC, litterN; varying vec3 vWp; varying vec2 vSide; vec2 gBump;')
      .replace(
        '#include <map_fragment>',
        `vec2 p = vWp.xz;
        vec4 a = texture2D(gravelC, p * 0.42), b = texture2D(gravelC, mat2(0.6, 0.8, -0.8, 0.6) * p * 0.11);
        vec4 g = texture2D(grassC, p * 0.36), l = texture2D(litterC, p * 0.045);
        vec3 col = mix(a.rgb * a.rgb, b.rgb * b.rgb, 0.35);
        float patchy = l.a + b.a * 0.5;
        ${
          spill
            ? 'diffuseColor.a = smoothstep(0.0, 0.16, a.a * 0.9 + patchy * 0.25 - vSide.x * 1.55);'
            : `float green = smoothstep(0.5, 0.95, vSide.x * 0.2 + patchy * 0.75 + (g.a - a.a) * 0.5 - 0.25);
        col = mix(col, g.rgb * g.rgb * 1.1, green);
        gBump = mix(texture2D(gravelN, p * 0.42).xy, texture2D(grassN, p * 0.36).xy, green) * 2.0 - 1.0;
        // 바퀴가 다져 놓은 안쪽은 흙먼지가 덮여 있다
        col = mix(col, vec3(${dirt.map((v) => v.toFixed(3))}), smoothstep(1.6, 0.3, vSide.x) * 0.35);`
        }
        diffuseColor.rgb = col;`,
      )
      .replace('#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4(gBump.x, 0.0, gBump.y, 0.0)).xyz * 0.9);');
  };
  m.customProgramCacheKey = () => `shoulder ${spill} ${dirt}`;
  return m;
}

export function buildRoad(track: Track, surfaces: Surfaces, look: RoadLook) {
  const group = new Group();
  const H = track.halfWidth;
  const W = track.wallOffset;
  const add = (geo: BufferGeometry, mat: MeshStandardMaterial, cast = false) => {
    const m = new Mesh(geo, mat);
    m.receiveShadow = true;
    m.castShadow = cast;
    group.add(m);
  };

  // 노면
  const tile = track.length / Math.round(track.length / 48);
  const map = roadColor(H * 2, tile, look.center);
  map.repeat.set(1 / (H * 2), 1 / tile);
  const normalMap = asphaltNormal();
  normalMap.repeat.set(1 / 1.5, 1 / 1.5);
  const asphalt = new MeshStandardMaterial({ map, normalMap, normalScale: new Vector2(0.55, 0.55), roughness: 0.82 });
  look.dress?.(asphalt);
  add(sweep(track, [{ d: -H, y: 0 }, { d: 0, y: 0 }, { d: H, y: 0 }]), asphalt);

  // 갓길과 그 바깥 경사면
  const gravel = shoulderMaterial(surfaces, false, look.dirt);
  const bank = [
    { d: H - 0.02, y: -0.012 },
    { d: W, y: -0.03 },
    { d: W + 1, y: -0.12 },
    { d: W + 3.8, y: -1.35 },
  ];
  add(sweep(track, bank), gravel);
  add(sweep(track, bank.map((p) => ({ d: -p.d, y: p.y })), 0, undefined, true), gravel);
  // 아스팔트 위로 흘러든 자갈 (uv.x = 도로 끝에서 안쪽으로 들어온 거리)
  const spill = shoulderMaterial(surfaces, true, look.dirt);
  add(sweep(track, [{ d: H, y: 0.004 }, { d: H - 0.4, y: 0.004 }], 0, undefined, true), spill);
  add(sweep(track, [{ d: -H, y: 0.004 }, { d: -H + 0.4, y: 0.004 }]), spill);

  // 연석
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 2;
  const g2 = c.getContext('2d')!;
  g2.fillStyle = '#c9c5bb';
  g2.fillRect(0, 0, 2, 2);
  g2.fillStyle = '#a3221d';
  g2.fillRect(0, 0, 2, 1);
  const stripes = new CanvasTexture(c);
  stripes.colorSpace = SRGBColorSpace;
  stripes.magFilter = NearestFilter;
  stripes.wrapS = stripes.wrapT = 1000;
  stripes.repeat.set(1, 1 / 2.4);
  stripes.anisotropy = 16;
  const kerbMat = new MeshStandardMaterial({ map: stripes, normalMap, normalScale: new Vector2(0.3, 0.3), roughness: 0.7 });
  const kerb = [{ d: H - 0.1, y: 0.004 }, { d: H + 0.05, y: 0.035 }, { d: H + 0.55, y: 0.06 }, { d: H + 0.75, y: -0.03 }];
  const kerbL = kerb.map((p) => ({ d: -p.d, y: p.y })).reverse();
  for (const [a, b] of ranges(track, (i) => Math.abs(track.samples[i].curvature) > 1 / 130, 10)) {
    add(sweep(track, kerb, a, b), kerbMat);
    add(sweep(track, kerbL, a, b), kerbMat);
  }

  // 가드레일
  const steel = new MeshStandardMaterial({ map: grimeColor(look.rail.color, 0.5), metalness: look.rail.metalness, roughness: look.rail.roughness, side: DoubleSide });
  const beam = [
    [0.05, 0.42], [0.0, 0.45], [-0.05, 0.49], [-0.05, 0.54], [0.03, 0.59], [0.03, 0.62], [-0.05, 0.67], [-0.05, 0.72], [0.0, 0.76], [0.05, 0.79],
  ].map(([d, y]) => ({ d: W + 0.06 + d, y }));
  add(sweep(track, beam), steel, true);
  add(sweep(track, beam.map((p) => ({ d: -p.d, y: p.y }))), steel, true);
  const perSide = Math.floor(track.length / 4);
  const posts = new InstancedMesh(new BoxGeometry(0.1, 1.1, 0.14), new MeshStandardMaterial({ color: 0x7f8486, metalness: 0.7, roughness: 0.5 }), perSide * 2);
  const o = new Object3D();
  for (let i = 0; i < perSide * 2; i++) {
    const p = track.at(Math.floor(i / 2) * (track.length / perSide));
    const d = (i % 2 ? 1 : -1) * (W + 0.2);
    o.position.set(p.x - p.tz * d, p.y + 0.22, p.z + p.tx * d);
    o.rotation.y = Math.atan2(p.tx, p.tz);
    o.updateMatrix();
    posts.setMatrixAt(i, o.matrix);
  }
  posts.castShadow = posts.receiveShadow = true;
  group.add(posts);

  // 출발선 체크무늬
  const cc = document.createElement('canvas');
  cc.width = 24;
  cc.height = 4;
  const g3 = cc.getContext('2d')!;
  for (let x = 0; x < 24; x++)
    for (let y = 0; y < 4; y++) {
      g3.fillStyle = (x + y) % 2 ? '#dcdad2' : '#1b1b1d';
      g3.fillRect(x, y, 1, 1);
    }
  const check = new CanvasTexture(cc);
  check.colorSpace = SRGBColorSpace;
  check.magFilter = NearestFilter;
  check.anisotropy = 16;
  check.repeat.set(1 / (H * 2 - 1.2), 1 / (2 * track.step));
  add(
    sweep(track, [{ d: -H + 0.6, y: 0.012 }, { d: H - 0.6, y: 0.012 }], -1, 1),
    new MeshStandardMaterial({ map: check, normalMap, normalScale: new Vector2(0.4, 0.4), roughness: 0.75 }),
  );
  return group;
}
