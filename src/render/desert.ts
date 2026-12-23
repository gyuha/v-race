import { Color, FogExp2, Vector2, Vector3, Vector4 } from 'three';
import type { Track } from '../track';
import { bakeSurface } from './bake';
import { bakeWisps, Dust, SAND_FLOW_GLSL } from './dust';
import { buildArch, buildMesa, mesaFoot, type Mesa } from './mesa';
import { fbm, lerp, rng, smoothstep } from './noise';
import { joshua, saguaro, shrub } from './plants';
import { buildRoad, coverAsphalt } from './road';
import { buildRocks, buildScenery } from './scenery';
import { axis, buildTerrain, earthMaterial, Land, type Cover, type LandPoint, type RoadNear, type Surfaces } from './terrain';
import { buildVegetation, Spacing, type Flora, type Plant } from './vegetation';
import type { Look } from './world';

/** 트랙 주변의 메사. 직선과 코너에서 정면에 보이도록 놓았다. */
const NEAR_MESAS: Mesa[] = [
  { x: 55, z: 190, r: 46, h: 74, long: 1.25, spin: 0.3, seed: 501 },
  { x: -95, z: 172, r: 15, h: 58, long: 1.05, spin: 0, seed: 502 },
  { x: 560, z: 95, r: 62, h: 118, long: 1.2, spin: 1.2, seed: 503 },
  { x: 640, z: -120, r: 88, h: 132, long: 1.35, spin: 0.4, seed: 504 },
  { x: 455, z: 470, r: 54, h: 96, long: 1.15, spin: 0.7, seed: 505 },
  { x: 20, z: 690, r: 80, h: 92, long: 1.4, spin: 0.1, seed: 506 },
  { x: -260, z: 520, r: 60, h: 104, long: 1.2, spin: 2.2, seed: 507 },
  { x: -620, z: 60, r: 84, h: 124, long: 1.2, spin: 1.5, seed: 508 },
  { x: 170, z: -300, r: 40, h: 88, long: 1.1, spin: 0.5, seed: 509 },
  { x: 300, z: -390, r: 15, h: 76, long: 1.1, spin: 0, seed: 510 },
  { x: -330, z: -330, r: 74, h: 98, long: 1.5, spin: 2.8, seed: 511 },
];

/** 지평선을 채우는 먼 메사들 */
function farMesas(): Mesa[] {
  const rand = rng(520);
  return Array.from({ length: 22 }, (_, i) => {
    const a = (i / 22) * Math.PI * 2 + rand() * 0.22;
    const d = 1150 + rand() * 1500;
    return { x: 10 + Math.cos(a) * d, z: 240 + Math.sin(a) * d, r: 90 + rand() * 230, h: 130 + rand() * 150, long: 1 + rand() * 0.7, spin: rand() * 3.1, seed: 530 + i };
  });
}

/** 모래언덕이 있는 정도 (0..1) */
function dunes(x: number, z: number) {
  const west = smoothstep(260, 120, Math.hypot(x + 330, z - 380));
  const north = smoothstep(290, 130, Math.hypot(x + 60, (z + 250) * 1.35));
  const wild = smoothstep(0.52, 0.66, fbm(x / 420 + 7, z / 420, 3, 101)) * smoothstep(520, 800, Math.hypot(x, z - 240));
  return Math.max(west, north, wild);
}

/** 바람이 쌓은 언덕 하나의 단면: 바람 쪽은 완만하고 반대쪽은 가파르다 */
function crest(u: number) {
  const f = u - Math.floor(u);
  return f < 0.7 ? (f / 0.7) ** 1.7 * (1.35 - 0.35 * (f / 0.7)) : ((1 - f) / 0.3) ** 1.25;
}

class DesertLand extends Land {
  constructor(track: Track) {
    super(track, axis(-470, 500, 3.2, 62, 1.065), axis(-110, 620, 3.2, 62, 1.065));
  }

  protected shape(x: number, z: number, road: RoadNear) {
    if (road.dist < 13) return road.y - 0.75;
    // 땅은 도로를 따라 넓게 오르내리다가 멀어지면 평원이 된다
    let y = lerp(road.wide, 9, smoothstep(90, 520, road.dist)) - 1.2;
    y += (fbm(x / 210 + 5, z / 210, 3, 102) - 0.5) * 26 * smoothstep(40, 300, road.dist);
    y += (fbm(x / 46, z / 46, 4, 103) - 0.5) * 5.5;
    // 물이 흘렀던 마른 골
    const wash = Math.abs(fbm(x / 170 + 11, z / 170, 3, 104) - 0.5) * 2;
    y -= (1 - smoothstep(0, 0.07, wash)) * 2.6;
    const d = dunes(x, z);
    if (d > 0) {
      const bend = (fbm(x / 130, z / 130, 3, 105) - 0.5) * 120;
      const u = (x * -0.376 + z * -0.926 + bend) / 74; // 바람 방향 거리
      const v = (x * 0.926 - z * 0.376) / 120;
      const tall = 6 + 13 * fbm(v + 3, u * 0.4, 2, 106);
      y += d * (crest(u) * tall + crest(u * 3.7 + bend * 0.01) * 1.1);
    }
    return lerp(road.y - 0.75, y, smoothstep(13, y < road.y ? 40 : 52, road.dist));
  }

  cover(x: number, z: number, p: LandPoint): Cover {
    const d = dunes(x, z);
    const rock = smoothstep(0.62, 0.95, p.slope + (fbm(x / 9, z / 9, 3, 41) - 0.5) * 0.7) * (1 - d);
    // 굳은 땅과 모래가 얼룩져 섞인다. 도로 가까이는 모래가 불려와 쌓인다
    const pan = smoothstep(0.36, 0.6, fbm(x / 52, z / 52, 4, 107)) * (1 - d) * smoothstep(12, 24, p.road);
    const v = 0.86 + 0.3 * fbm(x / 60, z / 60, 3, 108);
    const red = fbm(x / 240 + 2, z / 240, 3, 109);
    const tint = [lerp(1.0, 1.16, red) * v, lerp(1.04, 0.86, red) * v, lerp(1.08, 0.74, red) * v] as const;
    return { rock, litter: pan, tint, dry: 1 };
  }
}

/** 지층: 높이마다 다른 사암 색, 빗물이 흘러내린 검은 얼룩, 턱에 쌓인 모래 */
const STRATA = /* glsl */ `
  vec3 strata(vec3 p, vec3 n, float tone, float low) {
    float y = p.y + (low - 0.5) * 9.0;
    float a = texture2D(litterC, vec2(0.21, y * 0.0045)).a, b = texture2D(rockC, vec2(0.63, y * 0.021)).a;
    float band = clamp((a * 0.55 + b * 0.75 - 0.3) * 1.5, 0.0, 1.0);
    vec3 c = mix(vec3(0.25, 0.085, 0.045), vec3(0.47, 0.19, 0.085), smoothstep(0.0, 0.45, band));
    c = mix(c, vec3(0.62, 0.35, 0.19), smoothstep(0.5, 0.95, band));
    float side = 1.0 - abs(n.y);
    float streak = texture2D(rockC, vec2((abs(n.x) > abs(n.z) ? p.z : p.x) * 0.031, p.y * 0.0021)).a;
    c = mix(c, c * vec3(0.34, 0.3, 0.32), smoothstep(0.52, 0.74, streak) * smoothstep(0.5, 0.9, side) * 0.75);
    return c * (0.45 + 1.35 * tone);
  }`;

const GROUND = /* glsl */ `
  vec3 gn = normalize(vWn);
  vec3 bw = pow(abs(gn), vec3(6.0)); bw /= bw.x + bw.y + bw.z;
  float dist = distance(vWp, cameraPosition);
  float far = smoothstep(40.0, 260.0, dist);
  vec4 r1 = tri(rockC, vWp * 0.14, bw), r2 = tri(rockC, vWp * 0.027 + 0.37, bw), r3 = tri(rockC, vWp * 0.0052 + 0.71, bw);
  vec3 rock = strata(vWp, gn, mix(r1.r * r1.r, r2.r * r2.r, 0.45 + 0.3 * far) * (0.7 + 0.6 * r3.a), r3.a);
  gBump = triN(vWp * 0.14, bw) * (1.0 - 0.7 * far) + triN(vWp * 0.027 + 0.37, bw) * 1.4 + triN(vWp * 0.0052 + 0.71, bw) * far * 1.2;
  vec2 uv = vWp.xz;
  vec4 s1 = texture2D(grassC, uv * 0.2), s2 = texture2D(grassC, TURN * uv * 0.031);
  vec3 sand = mix(s1.rgb * s1.rgb, s2.rgb * s2.rgb, 0.35 + 0.4 * far);
  vec3 sandBump = flatN(grassN, uv * 0.2) * (1.0 - 0.75 * far) + flatN(grassN, TURN * uv * 0.031) * 0.5;
  vec3 col; gRough = 0.94;
  #ifdef GROUND
    sand *= vTint;
    vec4 h1 = texture2D(litterC, TURN * uv * 0.21), h2 = texture2D(litterC, uv * 0.043);
    vec3 pan = mix(h1.rgb * h1.rgb, h2.rgb * h2.rgb, 0.35 + 0.3 * far) * mix(vec3(1.0), vTint, 0.7) * 1.1;
    // 멀어서 심지 않은 덤불을 점점이 찍는다
    float scrub = smoothstep(0.6, 0.7, h2.a + s2.a * 0.35) * vCover.y;
    pan = mix(pan, vec3(0.11, 0.1, 0.055), scrub * smoothstep(120.0, 380.0, dist) * 0.75);
    float wl = smoothstep(0.32, 0.6, vCover.y + (h2.a - s2.a) * 0.7 + (h1.a - s1.a) * 0.35);
    float wr = smoothstep(0.35, 0.6, vCover.x + (r2.a - 0.5) * 0.8);
    col = mix(sand, pan, wl);
    vec3 flat_ = mix(sandBump * 0.75, flatN(litterN, TURN * uv * 0.21) * (1.0 - 0.6 * far), wl);
    float flow = sandFlow(uv) * (1.0 - wr) * smoothstep(420.0, 120.0, dist);
    col = mix(col, sand * 1.16, flow * 0.6);
    gBump = mix(flat_ * (1.0 - 0.6 * flow), gBump, wr);
    col = mix(col, rock, wr);
  #else
    // 평평한 턱에는 모래가 쌓인다
    float ledge = smoothstep(0.72, 0.93, gn.y + (r2.a - 0.5) * 0.35);
    col = mix(rock, sand * vec3(1.02, 0.84, 0.72), ledge * 0.8);
    gBump = mix(gBump, sandBump * 0.6, ledge * 0.7);
  #endif`;

function flora(land: Land, mesas: Mesa[]): Flora {
  const rand = rng(1601);
  const plants: Plant[] = [];
  const tall = new Spacing();
  const low = new Spacing();
  const blocked = (x: number, z: number) => mesas.some((m) => Math.hypot(x - m.x, z - m.z) < mesaFoot(m) * 0.92);
  const put = (species: string, x: number, z: number, p: LandPoint, scale: number) =>
    plants.push({ species, x, y: p.y - 0.08, z, road: p.road, scale, spin: rand() * 6.283, seed: rand() });
  for (let k = 0; k < 9000; k++) {
    const x = -620 + rand() * 1260;
    const z = -330 + rand() * 1130;
    const p = land.at(x, z);
    if (p.road < 17 || p.slope > 0.5 || dunes(x, z) > 0.25) continue;
    // 선인장과 조슈아나무는 저마다 모여 자라는 곳이 다르다
    const grove = fbm(x / 160 + 30, z / 160, 3, 111);
    const cactus = smoothstep(0.5, 0.62, grove);
    const yucca = smoothstep(0.47, 0.35, grove);
    if (rand() > Math.max(cactus, yucca) * 0.5 + 0.02 || !tall.free(x, z, 7) || blocked(x, z)) continue;
    tall.add(x, z, 7);
    put(cactus > yucca ? 'saguaro' : 'joshua', x, z, p, 0.62 + rand() * 0.5);
  }
  for (let k = 0; k < 42000; k++) {
    const near = k % 3 > 0;
    const x = near ? -470 + rand() * 980 : -640 + rand() * 1300;
    const z = near ? -100 + rand() * 720 : -340 + rand() * 1150;
    const p = land.at(x, z);
    if (p.road < 13.8 || p.slope > 0.75) continue;
    // 길가에는 노면에서 흘러내린 빗물 덕에 덤불이 더 많다
    const patch = smoothstep(0.4, 0.62, fbm(x / 38, z / 38, 3, 112));
    if (rand() > (0.1 + patch * 0.62 + smoothstep(26, 15, p.road) * 0.22) * (1 - 0.94 * dunes(x, z))) continue;
    const scale = 0.5 + rand() ** 2 * 0.95;
    if (!low.free(x, z, 1.4 + scale * 1.5) || blocked(x, z)) continue;
    low.add(x, z, 1.4 + scale * 1.5);
    const kind = rand();
    put(kind < 0.56 ? 'sage' : kind < 0.86 ? 'creosote' : 'dead', x, z, p, scale * (p.road < 18 ? 0.75 : 1));
  }
  return {
    shapes: {
      saguaro: [saguaro(3, 3), saguaro(9, 2), saguaro(14, 4), saguaro(21, 0)],
      joshua: [joshua(5), joshua(12), joshua(33)],
      sage: [shrub(51, 'sage'), shrub(52, 'sage')],
      creosote: [shrub(53, 'olive'), shrub(54, 'olive')],
      dead: [shrub(55, 'twig'), shrub(56, 'twig')],
    },
    plants,
    glow: 0.9,
    grass: {
      count: 90000,
      grow(x, z, at, thick) {
        const c = land.cover(x, z, at);
        const keep = smoothstep(0.46, 0.68, thick) * (1 - c.rock) * (1 - dunes(x, z)) * smoothstep(10.4, 12.5, at.road);
        return { keep: 0.015 + keep * 0.5, dry: 0.94, tint: [1.28, 1.06, 0.76] };
      },
    },
  };
}

/** 노면에 덮인 모래: 얇게 깔린 먼지, 가장자리에 쌓인 모래, 바람에 흘러가는 모래 줄기 */
const SANDY = /* glsl */ `
  float film = (0.13 + 0.42 * smoothstep(0.42, 0.68, lay)) * (1.0 - 0.6 * swept);
  float pile = smoothstep(0.0, 0.16, lay * 0.95 + pow(side, 5.0) * 0.3 - 0.79 + (powder.a - 0.5) * 0.16);
  float amount = clamp(max(max(film, pile), sandFlow(vWp.xz) * 0.72), 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.16, 1.1, 1.02), powder.rgb * vec3(1.06, 0.95, 0.88), amount);
  gRough = mix(roughness, 0.96, amount);`;

/** 붉은 사암 메사가 솟은 고원 사막, 늦은 오후 */
export const desert: Look = {
  sun: { dir: new Vector3(0.63, 0.43, 0.65).normalize(), color: 0xffd3a0, power: 6.4 },
  sky: { rayleigh: 1.0, mie: 0.006, mieG: 0.8, cloudCoverage: 0.26, cloudDensity: 0.25 },
  ground: new Color(0.3, 0.17, 0.09),
  fog: new FogExp2(new Color(0.6, 0.45, 0.32), 0.0004),
  haze: { density: 0.00075, thickness: 95, base: 10, color: new Color(0.56, 0.42, 0.31), glow: new Color(1.35, 0.92, 0.55) },
  shadow: { center: new Vector3(15, 10, 250), half: 600 },
  *build(renderer, track, time) {
    const surfaces: Surfaces = {
      rock: bakeSurface(renderer, 'sandstone', 8),
      grass: bakeSurface(renderer, 'sand', 4),
      litter: bakeSurface(renderer, 'hardpan', 6),
      gravel: bakeSurface(renderer, 'redGravel', 7),
    };
    yield 0.08;
    const land = new DesertLand(track);
    yield 0.35;
    const flow = { tWisp: { value: bakeWisps(renderer) }, uTime: time };
    const soil = earthMaterial('desert', surfaces, true, GROUND, STRATA + SAND_FLOW_GLSL, flow);
    const stone = earthMaterial('desert stone', surfaces, false, GROUND, STRATA);
    const vegetation = buildVegetation(renderer, track, land, surfaces, time, flora(land, NEAR_MESAS));
    yield 0.6;
    const ground = (x: number, z: number) => land.at(x, z).y;
    const mesas = [...NEAR_MESAS, ...farMesas()].map((m) => buildMesa(m, stone, ground));
    const rocks = buildRocks(land, stone, [-560, 1160, -260, 1000], (x, z, at, rand) => {
      if (at.road < 16.5 || dunes(x, z) > 0.4) return 0;
      // 메사 아래에는 떨어져 나온 바위가 널려 있다
      const fallen = NEAR_MESAS.some((m) => Math.abs(Math.hypot(x - m.x, z - m.z) - mesaFoot(m)) < 22);
      if (!(fallen && rand() < 0.5) && rand() > 0.045) return 0;
      return fallen ? 0.6 + rand() ** 3 * 4.4 : 0.3 + rand() ** 3 * 2.2;
    });
    const dust = new Dust(renderer, land, time, {
      area: new Vector4(-560, -240, 1160, 960),
      plume: new Color(0.7, 0.43, 0.26),
      sheet: { color: new Color(0.68, 0.44, 0.28), alpha: 0.3 },
      sun: new Color(2.0, 1.55, 1.05),
      ambient: new Color(0.5, 0.5, 0.55),
      devils: { color: new Color(0.68, 0.42, 0.26), at: [new Vector2(-215, 105), new Vector2(210, -95), new Vector2(230, 200)] },
      motes: { count: 420, color: new Color(1.0, 0.78, 0.52), size: 1, fall: 0, alpha: 0.22 },
    });
    const road = buildRoad(track, surfaces, {
      center: 'rgba(222,170,58,0.93)',
      dirt: [0.4, 0.25, 0.14],
      rail: { color: [186, 160, 134], metalness: 0.55, roughness: 0.6 },
      dress: coverAsphalt('sand', surfaces.grass.color, flow, SANDY),
    });
    yield 0.8;
    return {
      terrain: buildTerrain(land, soil),
      solid: [
        road,
        ...mesas,
        buildArch(track, track.project(-20, 360).s, stone),
        rocks,
        buildScenery(track),
        vegetation.group,
      ],
      loose: [dust.group],
      vegetation,
      dust,
    };
  },
};
