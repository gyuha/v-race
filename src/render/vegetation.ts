import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  ShaderChunk,
  Vector3,
  type Material,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Track } from '../track';
import { LandShadow } from './landShadow';
import { fbm, rng, smoothstep } from './noise';
import { bakeImpostor, cypress, holmOak, leafTexture, shrub, umbrellaPine, type LeafKind, type PlantShape } from './plants';
import { forest, type Land, type LandPoint, type Surfaces } from './terrain';

/** 도로에서 이 거리 안의 식물만 실제 잎과 가지를 갖는다. 나머지는 항상 이미지로 그린다. */
const NEAR_TREE = 55;
const NEAR_SHRUB = 36;
/** 공간을 나누는 칸 크기. 화면 밖의 칸은 통째로 건너뛴다. */
const CHUNK = 64;
/** 칸이 카메라에서 이보다 멀어지면 이미지로 바꾼다. SWAP_MARGIN = 경계에서 깜빡이지 않게 하는 여유 */
const TREE_RANGE = 125;
const SHRUB_RANGE = 85;
const SWAP_MARGIN = 10;
const GRASS_CHUNK = 45;
const GRASS_RANGE = 140;

type Species = 'pine' | 'oak' | 'cypress' | 'maquis' | 'olive' | 'broom';

export interface Plant {
  species: string;
  x: number;
  y: number;
  z: number;
  road: number;
  scale: number;
  spin: number;
  seed: number;
}

/** 최소 간격을 지키며 심기 위한 격자 */
export class Spacing {
  private readonly cells = new Map<string, { x: number; z: number; r: number }[]>();

  free(x: number, z: number, r: number) {
    const i = Math.floor(x / 8);
    const j = Math.floor(z / 8);
    for (let a = i - 1; a <= i + 1; a++)
      for (let b = j - 1; b <= j + 1; b++)
        for (const p of this.cells.get(`${a},${b}`) ?? []) if ((p.x - x) ** 2 + (p.z - z) ** 2 < ((p.r + r) / 2) ** 2) return false;
    return true;
  }

  add(x: number, z: number, r: number) {
    const key = `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
    this.cells.set(key, [...(this.cells.get(key) ?? []), { x, z, r }]);
  }
}

/**
 * 식재 계획. 나무는 숲 덩어리에 빽빽하게 모이고, 수종은 숲마다 다르며, 숲 가장자리에 관목이 몰린다.
 * 숲 밖에는 홀로 선 나무가 드물게 있다.
 */
function plan(land: Land): Plant[] {
  const rand = rng(1201);
  const out: Plant[] = [];
  const trees = new Spacing();
  const low = new Spacing();
  const put = (species: Species, x: number, z: number, y: number, road: number, scale: number) =>
    out.push({ species, x, y, z, road, scale, spin: rand() * 6.283, seed: rand() });

  for (let k = 0; k < 52000; k++) {
    // 절반은 트랙 주변, 절반은 먼 산까지
    const wide = k % 2 === 0;
    const x = wide ? -950 + rand() * 2000 : -400 + rand() * 860;
    const z = wide ? -1000 + rand() * 1120 : -400 + rand() * 480;
    const f = forest(x, z);
    const lone = rand() < 0.012;
    if (rand() > f * f && !lone) continue;
    const p = land.at(x, z);
    if (p.road < 18.5 || p.y < 6 || p.slope > 0.72) continue;
    const grove = fbm(x / 130 + 40, z / 130, 2, 61);
    const species: Species = grove > 0.53 ? (rand() < 0.86 ? 'pine' : 'oak') : grove < 0.4 && rand() < 0.4 ? 'cypress' : rand() < 0.8 ? 'oak' : 'pine';
    const space = (species === 'pine' ? 5.6 : species === 'oak' ? 4.9 : 2.6) * (lone ? 2 : 1);
    if (!trees.free(x, z, space)) continue;
    trees.add(x, z, space);
    // 숲 가장자리와 가파른 곳의 나무는 작다
    const grown = 0.62 + 0.4 * f + (rand() + rand() - 1) * 0.3;
    put(species, x, z, p.y - 0.1 - p.slope * 0.3, p.road, Math.max(0.5, grown * (1 - p.slope * 0.25)));
  }
  for (let k = 0; k < 60000; k++) {
    const x = -420 + rand() * 900;
    const z = -430 + rand() * 520;
    const f = forest(x, z);
    const edge = 4 * f * (1 - f);
    const scrub = smoothstep(0.5, 0.66, fbm(x / 24, z / 24, 3, 62));
    if (rand() > 0.05 + edge * 0.55 + scrub * 0.6 + f * 0.12) continue;
    const p = land.at(x, z);
    if (p.road < 13.6 || p.y < 3 || p.slope > 1.05) continue;
    const kind = fbm(x / 34, z / 34, 2, 63) + (rand() - 0.5) * 0.25;
    const species: Species = kind > 0.6 ? 'broom' : kind < 0.42 ? 'olive' : 'maquis';
    const scale = 0.55 + rand() ** 2 * 1.25;
    if (!low.free(x, z, scale * 1.5)) continue;
    low.add(x, z, scale * 1.5);
    put(species, x, z, p.y - 0.12, p.road, scale * (p.road < 18 ? 0.7 : 1));
  }
  return out;
}

export interface Wind {
  value: number;
}

/** 잎·풀 재질: 뒷면 법선을 뒤집지 않고, 바람에 흔들리고, 역광이 비쳐 보인다 */
function leafMaterial(map: Texture, wind: Wind, sway: number, glow: number) {
  const m = new MeshStandardMaterial({ map, alphaTest: 0.5, side: DoubleSide, roughness: 0.78, vertexColors: true });
  m.alphaToCoverage = true;
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = wind;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.23;
        float gust = 0.6 + 0.4 * sin(uTime * 0.7 + ph * 0.3);
        float reach = ${sway.toFixed(3)} * position.y * gust;
        transformed.x += sin(uTime * 2.1 + ph + position.x * 1.7) * reach;
        transformed.z += cos(uTime * 1.7 + ph + position.z * 1.9) * reach * 0.7;
      #endif`,
    );
    s.fragmentShader = s.fragmentShader
      .replace('#include <normal_fragment_begin>', ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'))
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // 해를 마주 볼 때 잎을 통과한 빛
        float through = pow(saturate(dot(-geometryViewDir, directionalLights[0].direction)), 3.0) * 0.75 + 0.12;
        reflectedLight.directDiffuse += ${LandShadow.sunVariable} * through * ${glow.toFixed(2)} * diffuseColor.rgb * vec3(1.05, 1.1, 0.55) * RECIPROCAL_PI;`,
      );
  };
  m.customProgramCacheKey = () => `leaf ${sway} ${glow}`;
  return m;
}

function barkMaterial(surfaces: Surfaces) {
  const m = new MeshStandardMaterial({ roughness: 0.95 });
  m.onBeforeCompile = (s) => {
    s.uniforms.tBark = { value: surfaces.rock.color };
    s.uniforms.tBarkN = { value: surfaces.rock.normal };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vBark;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvBark = uv;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tBark, tBarkN; varying vec2 vBark;')
      .replace(
        '#include <map_fragment>',
        `vec4 bk = texture2D(tBark, vec2(vBark.x * 0.5, vBark.y * 0.16)); // 세로로 길게 늘여 껍질의 골을 만든다
        diffuseColor.rgb = mix(vec3(0.055, 0.04, 0.03), vec3(0.26, 0.185, 0.13), smoothstep(0.2, 0.75, bk.a));`,
      )
      .replace('#include <normal_fragment_maps>', 'vec3 bn = texture2D(tBarkN, vec2(vBark.x * 0.5, vBark.y * 0.16)).xyz * 2.0 - 1.0;\nnormal = normalize(normal + vec3(bn.xy * 0.9, 0.0));');
  };
  m.customProgramCacheKey = () => 'bark';
  return m;
}

const matrix = new Matrix4();
const quat = new Quaternion();
const UP = new Vector3(0, 1, 0);

function fill(group: Group, geo: BufferGeometry, mat: Material, list: Plant[], tint: ((p: Plant) => Color) | null) {
  const mesh = new InstancedMesh(geo, mat, list.length);
  list.forEach((p, i) => {
    const wide = p.scale * (0.92 + p.seed * 0.2);
    mesh.setMatrixAt(i, matrix.compose(new Vector3(p.x, p.y, p.z), quat.setFromAxisAngle(UP, p.spin), new Vector3(wide, p.scale, wide)));
    if (tint) mesh.setColorAt(i, tint(p));
  });
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
  return mesh;
}

/** 코스의 식생: 종별 모양, 심을 자리, 도로 옆 풀 */
export interface Flora {
  shapes: Record<string, PlantShape[]>;
  plants: Plant[];
  /** 역광이 잎을 통과해 비치는 정도 */
  glow: number;
  grass: {
    count: number;
    /** 그 자리에 풀이 자랄 확률(0..1)과 마른 풀의 비율. null이면 자라지 않는다 */
    grow(x: number, z: number, at: LandPoint, thick: number): { keep: number; dry: number; tint: readonly [number, number, number] } | null;
  };
}

export function coastFlora(land: Land): Flora {
  return {
    shapes: {
      pine: [umbrellaPine(11), umbrellaPine(23), umbrellaPine(37)],
      oak: [holmOak(5), holmOak(17), holmOak(29)],
      cypress: [cypress(3), cypress(8)],
      maquis: [shrub(41, 'oak'), shrub(42, 'oak')],
      olive: [shrub(43, 'olive'), shrub(44, 'olive')],
      broom: [shrub(45, 'broom')],
    },
    plants: plan(land),
    glow: 0.9,
    grass: {
      count: 190000,
      grow(x, z, at, thick) {
        if (at.y < 3.4) return null;
        const cover = land.cover(x, z, at);
        // 자갈길 가까이, 숲 바닥, 바위에는 드문드문
        const keep = smoothstep(0.3, 0.55, thick) * (1 - cover.rock) * (1 - cover.litter * 0.72) * smoothstep(10.2, 11.4, at.road);
        return { keep: 0.06 + keep, dry: 0.08 + cover.dry * 0.5, tint: cover.tint };
      },
    },
  };
}

export interface Vegetation {
  group: Group;
  /** 카메라에서 먼 식물을 이미지로 바꾸고 먼 풀을 끈다 */
  update(x: number, z: number): void;
}

export function buildVegetation(renderer: WebGLRenderer, track: Track, land: Land, surfaces: Surfaces, wind: Wind, { shapes, plants, glow, grass: turf }: Flora): Vegetation {
  const group = new Group();
  const kinds = new Set(Object.values(shapes).flat().map((s) => s.leaf));
  const maps = {} as Record<LeafKind, Texture>;
  for (const k of [...kinds, 'grass', 'dryGrass'] as const) maps[k] = leafTexture(k);
  const bark = barkMaterial(surfaces);
  const leafMats = {} as Record<LeafKind, Material>;
  for (const k of kinds) leafMats[k] = leafMaterial(maps[k], wind, 0.006, glow);

  const patches: { x: number; z: number; range: number; full: InstancedMesh[]; image: InstancedMesh; near: boolean }[] = [];
  const color = new Color();
  const tint = (p: Plant) => {
    const v = 0.78 + ((p.seed * 7.13) % 1) * 0.42;
    const warm = ((p.seed * 3.71) % 1) * 0.22;
    return color.setRGB(v * (0.92 + warm), v, v * (0.95 - warm * 0.5));
  };
  for (const species of Object.keys(shapes)) {
    const variants = shapes[species];
    const isTree = variants[0].wood !== null;
    const limit = isTree ? NEAR_TREE : NEAR_SHRUB;
    variants.forEach((shape, v) => {
      const imp = bakeImpostor(renderer, shape, maps[shape.leaf], isTree ? 3 : 2);
      const imageMat = leafMaterial(imp.map, wind, 0, (glow * 2) / 3);
      const mine = plants.filter((p) => p.species === species && Math.floor(p.seed * variants.length) === v);
      const chunks = new Map<string, Plant[]>();
      for (const p of mine.filter((p) => p.road < limit)) {
        const key = `${Math.floor(p.x / CHUNK)},${Math.floor(p.z / CHUNK)}`;
        chunks.set(key, [...(chunks.get(key) ?? []), p]);
      }
      for (const [key, list] of chunks) {
        const [i, j] = key.split(',').map(Number);
        const full = [fill(group, shape.leaves, leafMats[shape.leaf], list, tint)];
        if (shape.wood) full.push(fill(group, shape.wood, bark, list, null));
        const image = fill(group, imp.geometry, imageMat, list, tint);
        image.visible = false;
        image.castShadow = false;
        patches.push({ x: (i + 0.5) * CHUNK, z: (j + 0.5) * CHUNK, range: isTree ? TREE_RANGE : SHRUB_RANGE, full, image, near: true });
      }
      const far = mine.filter((p) => p.road >= limit);
      if (far.length) fill(group, imp.geometry, imageMat, far, tint);
    });
  }
  const grass = plantGrass(track, land, maps, wind, turf);
  group.add(...grass.map((g) => g.mesh));
  return {
    group,
    update(x, z) {
      for (const p of patches) {
        const near = Math.hypot(p.x - x, p.z - z) < p.range + (p.near ? SWAP_MARGIN : 0);
        if (near === p.near) continue;
        p.near = near;
        p.image.visible = !near;
        for (const m of p.full) m.visible = near;
      }
      for (const g of grass) g.mesh.visible = Math.hypot(g.x - x, g.z - z) < GRASS_RANGE;
    },
  };
}

/** 도로 양옆의 풀. 색은 그 자리 지형의 색조를 따른다. */
function plantGrass(track: Track, land: Land, maps: Record<LeafKind, Texture>, wind: Wind, turf: Flora['grass']) {
  const rand = rng(2201);
  const tuft = mergeGeometries(
    [0.3, 1.9].map((a) => {
      const g = new PlaneGeometry(1.15, 0.62).translate(0, 0.27, 0);
      g.setAttribute('normal', new Float32BufferAttribute(new Array(4).fill([0, 1, 0]).flat(), 3));
      g.setAttribute('color', new Float32BufferAttribute([1, 1, 1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], 3));
      return g.rotateY(a);
    }),
  );
  const mats = [leafMaterial(maps.grass, wind, 0.1, 0.7), leafMaterial(maps.dryGrass, wind, 0.12, 0.7)];
  const chunks = new Map<string, { m: Matrix4; c: Color }[]>();
  const color = new Color();
  const n = track.samples.length;
  for (let k = 0; k < turf.count; k++) {
    const p = track.samples[Math.floor(rand() * n)];
    const off = 10.5 + rand() ** 1.5 * 27;
    const d = rand() < 0.5 ? -off : off;
    const x = p.x - p.tz * d + (rand() - 0.5);
    const z = p.z + p.tx * d + (rand() - 0.5);
    const at = land.at(x, z);
    if (at.road < 10.6) continue;
    const thick = fbm(x / 7, z / 7, 2, 71);
    const soil = turf.grow(x, z, at, thick);
    if (!soil || rand() > soil.keep) continue;
    // 길어깨 바깥 경사면(트랙 메시)과 지형 중 높은 쪽 위에 심는다
    const bank = at.road < 13.8 ? p.y - 0.1 - ((at.road - 10) / 3.8) * 1.15 : -Infinity;
    const dry = rand() < soil.dry ? 1 : 0;
    const s = (0.5 + rand() * 0.75) * (0.6 + thick * 0.8) * smoothstep(8.5, 13, at.road);
    const h = s * (0.75 + rand() * 0.6);
    const key = `${dry},${Math.floor(x / GRASS_CHUNK)},${Math.floor(z / GRASS_CHUNK)}`;
    if (!chunks.has(key)) chunks.set(key, []);
    color.setRGB(...soil.tint).multiplyScalar(0.72 + rand() * 0.4);
    chunks.get(key)!.push({
      m: new Matrix4().compose(new Vector3(x, Math.max(at.y, bank) - 0.06, z), quat.setFromAxisAngle(UP, rand() * 6.28), new Vector3(s * 1.15, h, s * 1.15)),
      c: color.clone(),
    });
  }
  return [...chunks].map(([key, list]) => {
    const [dry, i, j] = key.split(',').map(Number);
    const mesh = new InstancedMesh(tuft, mats[dry], list.length);
    list.forEach((t, k) => {
      mesh.setMatrixAt(k, t.m);
      mesh.setColorAt(k, t.c);
    });
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return { mesh, x: (i + 0.5) * GRASS_CHUNK, z: (j + 0.5) * GRASS_CHUNK };
  });
}
