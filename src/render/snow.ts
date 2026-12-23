import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  FogExp2,
  Group,
  Mesh,
  MeshStandardMaterial,
  Shape,
  Vector3,
  Vector4,
  type Material,
} from 'three';
import type { Track } from '../track';
import { bakeSurface } from './bake';
import { bakeWisps, Dust, SAND_FLOW_GLSL } from './dust';
import { fbm, lerp, rng, smoothstep, valueNoise } from './noise';
import { fir } from './plants';
import { buildRoad, coverAsphalt, sweep, type ProfilePoint } from './road';
import { buildRocks, buildScenery, instances } from './scenery';
import { axis, buildTerrain, earthMaterial, Land, type Cover, type LandPoint, type RoadNear, type Surfaces } from './terrain';
import { concreteColor } from './textures';
import { buildVegetation, Spacing, type Flora, type Plant } from './vegetation';
import type { Look } from './world';

/** 얼어붙은 호수. 출발 직선의 오른쪽에 있다. */
const LAKE = { x: 70, z: 175, rx: 215, rz: 112, y: 6 };

/** 눈에 띄는 봉우리: 직선과 코너의 정면에 놓았다 */
const PEAKS = [
  { x: 1150, z: -170, r: 760, h: 640, turn: 0.4 },
  { x: 40, z: 1020, r: 560, h: 430, turn: 1.3 }, // 해가 드는 쪽(+x +z)은 비워 둔다
  { x: -480, z: 1050, r: 720, h: 560, turn: 2.2 },
  { x: -1150, z: -260, r: 760, h: 600, turn: 0.9 },
  { x: 130, z: -1250, r: 820, h: 680, turn: 1.8 },
  { x: -620, z: -900, r: 560, h: 420, turn: 0.2 },
  { x: 850, z: -950, r: 620, h: 500, turn: 2.7 },
];

/** 호수 안쪽이면 1보다 작다 */
const lake = (x: number, z: number) => Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz) + (fbm(x / 70, z / 70, 3, 201) - 0.5) * 0.5;

/** 능선이 날카롭게 서는 노이즈. 높은 곳일수록 잔 능선이 많다 */
function ridged(x: number, z: number, octaves: number, seed: number) {
  let sum = 0;
  let amp = 0.5;
  let carry = 1;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(valueNoise(x, z, seed + o) * 2 - 1);
    sum += n * n * amp * carry;
    carry = Math.min(1, n * 1.5);
    amp *= 0.5;
    [x, z] = [x * 1.62 + z * 1.21, z * 1.62 - x * 1.21]; // 격자 방향이 드러나지 않게 돌린다
  }
  return sum;
}

class SnowLand extends Land {
  constructor(track: Track) {
    super(track, axis(-440, 450, 3.4, 112, 1.028), axis(-470, 90, 3.4, 112, 1.028));
  }

  protected shape(x: number, z: number, road: RoadNear) {
    if (road.dist < 13) return road.y - 0.75;
    const d = road.dist;
    let y = lerp(road.wide, 26, smoothstep(120, 600, d)) - 0.6;
    y += (fbm(x / 95, z / 95, 4, 202) - 0.46) * 34 * smoothstep(14, 130, d);
    y += (fbm(x / 21, z / 21, 3, 203) - 0.5) * 3.2;
    const wx = x + (fbm(x / 260, z / 260, 3, 204) - 0.5) * 260;
    const wz = z + (fbm(x / 260, z / 260, 3, 205) - 0.5) * 260;
    // 골짜기를 둘러싼 산줄기
    const rise = smoothstep(150, 1250, d);
    const ridge = ridged(wx / 520, wz / 520, 6, 206);
    y += rise * (70 + 370 * ridge);
    for (const p of PEAKS) {
      const [dx, dz] = [x + (wx - x) * 0.35 - p.x, z + (wz - z) * 0.35 - p.z];
      const far = Math.hypot(dx, dz, 45) / p.r; // 45: 꼭대기가 바늘처럼 서지 않게
      if (far > 1.25) continue;
      const arm = 1 + 0.2 * Math.cos(3 * (Math.atan2(dz, dx) + p.turn));
      const cone = Math.max(0, 1 - far * arm);
      y += p.h * cone ** 1.15 * (0.8 + 0.22 * ridge) * smoothstep(60, 320, d);
    }
    const l = lake(x, z);
    y = lerp(LAKE.y, y, smoothstep(0.98, 1.4, l));
    return lerp(road.y - 0.75, y, smoothstep(13, y < road.y ? 38 : 50, d));
  }

  cover(x: number, z: number, p: LandPoint): Cover {
    const l = lake(x, z);
    const rough = fbm(x / 11, z / 11, 3, 207) - 0.5;
    const rock = smoothstep(0.78, 1.18, p.slope + rough * 0.5 + (fbm(x / 80, z / 80, 3, 208) - 0.5) * 0.5) * smoothstep(1, 1.2, l);
    const ice = smoothstep(1.03, 0.97, l) * smoothstep(LAKE.y + 0.7, LAKE.y + 0.15, p.y);
    const v = 0.95 + 0.1 * fbm(x / 60, z / 60, 3, 209);
    // 길가의 비탈은 눈으로만 덮는다
    return { rock: lerp(-3, rock, smoothstep(14, 24, p.road)), litter: ice, tint: [v, v, v], dry: 1 };
  }
}

const GROUND = /* glsl */ `
  vec3 gn = normalize(vWn);
  vec3 bw = pow(abs(gn), vec3(6.0)); bw /= bw.x + bw.y + bw.z;
  float dist = distance(vWp, cameraPosition);
  float far = smoothstep(40.0, 260.0, dist);
  vec4 r1 = tri(rockC, vWp * 0.15, bw), r2 = tri(rockC, vWp * 0.027 + 0.37, bw), r3 = tri(rockC, vWp * 0.0047 + 0.71, bw);
  vec3 rock = mix(r1.rgb * r1.rgb, r2.rgb * r2.rgb, 0.35 + 0.45 * far) * (0.35 + 0.8 * r3.a);
  rock = mix(vec3(dot(rock, vec3(0.333))), rock, 0.3) * vec3(0.68, 0.71, 0.77);
  gBump = triN(vWp * 0.15, bw) * (1.0 - 0.6 * far) + triN(vWp * 0.027 + 0.37, bw) * 1.3 + triN(vWp * 0.0047 + 0.71, bw) * far * 1.5;
  vec2 uv = vWp.xz;
  vec4 s1 = texture2D(grassC, uv * 0.17), s2 = texture2D(grassC, TURN * uv * 0.023);
  vec3 snow = mix(s1.rgb * s1.rgb, s2.rgb * s2.rgb, 0.5);
  vec3 snowBump = flatN(grassN, uv * 0.17) * 0.55 * (1.0 - 0.7 * far) + flatN(grassN, TURN * uv * 0.023) * 0.6 + flatN(rockN, uv * 0.0061) * 0.3 * far;
  // 햇빛을 되비추는 눈 결정
  vec2 bit = floor(uv * 55.0);
  float twinkle = fract(sin(dot(bit, vec2(12.99, 78.23))) * 43758.5 + dot(normalize(vWp - cameraPosition), vec3(31.0, 17.0, 23.0)));
  snow *= 1.0 + 1.6 * step(0.988, twinkle) * smoothstep(24.0, 5.0, dist);
  vec3 col; gRough = 0.9;
  #ifdef GROUND
    snow *= vTint;
    vec4 i1 = texture2D(litterC, uv * 0.043), i2 = texture2D(litterC, TURN * uv * 0.0117);
    vec3 ice = mix(i1.rgb * i1.rgb, i2.rgb * i2.rgb, 0.45);
    float drift = smoothstep(0.52, 0.72, texture2D(rockC, uv * 0.0075).a * 0.7 + s2.a * 0.4 + (s1.a - 0.5) * 0.15);
    float wi = smoothstep(0.35, 0.65, vCover.y) * (1.0 - drift);
    float flow = sandFlow(uv) * smoothstep(420.0, 120.0, dist);
    wi *= 1.0 - 0.7 * flow;
    // 잔굴곡까지 더한 경사로 바위를 드러낸다. 턱과 골에는 눈이 남는다
    float up = normalize(gn + triN(vWp * 0.0047 + 0.71, bw) * 0.32 + triN(vWp * 0.027 + 0.37, bw) * 0.4).y;
    float streak = texture2D(tWisp, vec2(vWp.x + vWp.z, vWp.y * 0.35) * 0.004).r + texture2D(tWisp, vec2(vWp.x - vWp.z, vWp.y * 0.3) * 0.013).g;
    float wr = smoothstep(-0.06, 0.06, 0.5 + 0.17 * vCover.x - up + (streak - 1.0) * 0.32 + (r2.a - 0.5) * 0.14 + (r1.a - 0.5) * 0.08);
    col = mix(mix(snow, ice, wi), rock, wr);
    gBump = mix(mix(snowBump, snowBump * 0.04, wi), gBump, wr);
    gRough = mix(mix(0.9, 0.13, wi), 0.92, wr);
  #else
    float ledge = smoothstep(0.42, 0.68, gn.y + (r2.a - 0.5) * 0.4);
    col = mix(rock, snow, ledge);
    gBump = mix(gBump, snowBump * 0.6, ledge);
  #endif`;

/** 노면: 바퀴가 지나는 자리는 녹아 젖었고, 나머지는 눈이 얇게 덮여 있다 */
const SNOWY = /* glsl */ `
  float film = smoothstep(0.36, 0.66, lay + (powder.a - 0.5) * 0.25) * 0.78 * (1.0 - 0.88 * swept);
  float pile = smoothstep(0.0, 0.2, lay * 0.8 + pow(side, 6.0) * 0.5 - 0.74 + (powder.a - 0.5) * 0.3);
  float amount = clamp(max(max(film, pile), sandFlow(vWp.xz) * 0.7), 0.0, 1.0);
  float wet = 0.55 + 0.45 * swept;
  diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.95, 0.52, wet), powder.rgb * vec3(0.95, 0.97, 1.0), amount);
  gRough = mix(mix(0.8, 0.34, wet * smoothstep(0.7, 0.35, lay)), 0.92, amount);`;

/** 단면을 따라 울퉁불퉁하게 쌓인 눈 */
function snowDrift(track: Track, mat: Material, profile: ProfilePoint[], from: number, to: number, lumps: number, seed: number, tall: (i: number) => number = () => 1) {
  const pos: number[] = [];
  const index: number[] = [];
  const w = profile.length;
  const n = track.samples.length;
  for (let i = from; i <= to; i++) {
    const p = track.samples[((i % n) + n) % n];
    const height = tall(((i % n) + n) % n);
    profile.forEach((q, j) => {
      const edge = j === 0 || j === w - 1 ? 0 : 1;
      const d = q.d + (fbm(p.x * 0.7 + j * 3, p.z * 0.7, 2, seed + 1) - 0.5) * 0.35 * edge;
      const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
      const lump = (fbm(x * 0.32, z * 0.32, 4, seed) - 0.5) * lumps * edge;
      pos.push(x, p.y + (q.y > 0 ? q.y * height : q.y) + lump, z);
    });
    if (i === to) break;
    const a = (i - from) * w;
    const right = profile[w - 1].d > profile[0].d;
    for (let j = 0; j < w - 1; j++) {
      if (right) index.push(a + j, a + j + 1, a + j + w, a + j + 1, a + j + w + 1, a + j + w);
      else index.push(a + j, a + j + w, a + j + 1, a + j + 1, a + j + w, a + j + w + 1);
    }
  }
  const count = pos.length / 3;
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  // 가팔라도 바위가 드러나지 않는다
  g.setAttribute('cover', new Float32BufferAttribute(new Float32Array(count * 2).map((_, k) => (k % 2 ? 0 : -4)), 2));
  g.setAttribute('tint', new Float32BufferAttribute(new Float32Array(count * 3).fill(0.97), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const m = new Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** 산비탈 쪽은 벽, 골짜기 쪽은 기둥으로 받친 눈사태 방지 터널 */
function buildGallery(track: Track, soil: Material, from: number, to: number) {
  const group = new Group();
  const map = concreteColor();
  map.repeat.set(1 / 6, 1 / 6);
  const concrete = new MeshStandardMaterial({ map, roughness: 0.92, side: DoubleSide, envMapIntensity: 0.55 });
  const add = (g: BufferGeometry) => {
    const m = new Mesh(g, concrete);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  };
  const [L, R] = [-9.9, 9.2];
  const section = [[R, -1.5], [R, 6.7], [L, 5.9], [L, 6.8], [R + 1, 7.7], [R + 1, -1.5]].map(([d, y]) => ({ d, y }));
  for (let k = 0; k < section.length - 1; k++) add(sweep(track, [section[k], section[k + 1]], from, to));
  // 양 끝의 입구 테두리
  for (const i of [from, to]) {
    const p = track.samples[i];
    // 단면의 d(오른쪽 +)를 모양의 -x로 둔다
    const shape = new Shape();
    [[R - 0.4, -1.5], [R - 0.4, 6.3], [L - 0.1, 5.5], [L - 0.1, 7.3], [R + 1.4, 8.3], [R + 1.4, -1.5]].forEach(([d, y], k) => (k ? shape.lineTo(-d, y) : shape.moveTo(-d, y)));
    const g = new ExtrudeGeometry(shape, { depth: 0.9, bevelEnabled: false }).translate(0, 0, -0.45);
    add(g.rotateY(Math.atan2(p.tx, p.tz)).translate(p.x, p.y, p.z));
  }
  const count = Math.floor((to - from) / 6);
  group.add(
    instances(new BoxGeometry(0.75, 7.6, 0.95), concrete, count, (o, k) => {
      const p = track.samples[from + 3 + k * 6];
      const d = L + 0.55;
      o.position.set(p.x - p.tz * d, p.y + 2.3, p.z + p.tx * d);
      o.rotation.y = Math.atan2(p.tx, p.tz);
    }),
  );
  // 지붕에 쌓인 눈. 산비탈에서 이어져 내려온다
  const roof = [[L - 0.5, 6.75], [L - 0.35, 7.35], [L + 1.2, 7.9], [-4, 8.2], [2, 8.5], [7, 8.9], [R + 3, 9.2], [R + 9, 8.5], [R + 17, 5]].map(([d, y]) => ({ d, y }));
  group.add(snowDrift(track, soil, roof, from, to, 0.7, 231));
  return group;
}

/** 눈이 쌓였을 때 길 가장자리를 알려 주는 표시봉 */
function buildPoles(track: Track) {
  const group = new Group();
  const every = track.length / Math.round(track.length / 24);
  const count = Math.round(track.length / every) * 2;
  const at = (k: number) => {
    const p = track.at(Math.floor(k / 2) * every);
    const d = (k % 2 ? 1 : -1) * (track.wallOffset + 0.75);
    return { x: p.x - p.tz * d, y: p.y, z: p.z + p.tx * d };
  };
  const paint = (color: number) => new MeshStandardMaterial({ color, roughness: 0.55 });
  const put = (y: number, length: number, color: number) =>
    group.add(
      instances(new CylinderGeometry(0.045, 0.045, length, 7), paint(color), count, (o, k) => {
        const p = at(k);
        o.position.set(p.x, p.y + y, p.z);
      }),
    );
  put(1.1, 3.0, 0xd8480e);
  put(2.75, 0.32, 0xf2f2ee);
  put(3.07, 0.32, 0xd8480e);
  return group;
}

function flora(land: Land, shed: (x: number, z: number) => boolean): Flora {
  const rand = rng(1901);
  const plants: Plant[] = [];
  const trees = new Spacing();
  for (let k = 0; k < 90000; k++) {
    const wide = k % 2 === 0;
    const x = wide ? -1000 + rand() * 2050 : -440 + rand() * 900;
    const z = wide ? -1050 + rand() * 1750 : -470 + rand() * 640;
    // 숲은 덩어리로 모이고 높이 올라갈수록 성겨지다가 사라진다
    const patch = fbm(x / 140 + 3, z / 140 + 8, 3, 221) + (fbm(x / 24, z / 24, 2, 222) - 0.5) * 0.2;
    const wood = smoothstep(0.42, 0.55, patch);
    if (rand() > wood + 0.02) continue;
    if (z > 0 && z < 80 && Math.abs(x - LAKE.x) < 190 && rand() < 0.93) continue; // 직선에서 호수가 보이게
    const p = land.at(x, z);
    const line = smoothstep(235, 130, p.y + (patch - 0.5) * 120);
    if (p.road < 17 || p.slope > 0.95 || lake(x, z) < 1.08 || rand() > line || shed(x, z)) continue;
    const young = rand() < 0.22;
    const space = young ? 1.8 : 3.7;
    if (!trees.free(x, z, space)) continue;
    trees.add(x, z, space);
    const scale = young ? 0.16 + rand() * 0.24 : (0.62 + rand() * 0.55) * (0.72 + 0.28 * line);
    plants.push({ species: young ? 'sapling' : 'fir', x, y: p.y - 0.15 - p.slope * 0.4, z, road: p.road, scale, spin: rand() * 6.283, seed: rand() });
  }
  return {
    shapes: { fir: [fir(3, 0.2), fir(11, 0.24), fir(27, 0.165)], sapling: [fir(41, 0.3)] },
    plants,
    glow: 0.12,
    grass: {
      count: 26000,
      grow(x, z, at, thick) {
        if (lake(x, z) < 1.05 || shed(x, z)) return null;
        return { keep: smoothstep(0.55, 0.75, thick) * 0.3 * smoothstep(12.4, 14, at.road), dry: 1, tint: [0.95, 0.9, 0.82] };
      },
    },
  };
}

/** 눈 덮인 알프스풍 고개, 맑은 겨울 오전 */
export const snow: Look = {
  sun: { dir: new Vector3(0.55, 0.53, 0.68).normalize(), color: 0xfff0dc, power: 4.3 },
  sky: { rayleigh: 1.15, mie: 0.003, mieG: 0.78, cloudCoverage: 0.34, cloudDensity: 0.35 },
  ground: new Color(0.5, 0.54, 0.6),
  fog: new FogExp2(new Color(0.6, 0.7, 0.84), 0.0003),
  haze: { density: 0.00034, thickness: 190, base: 10, color: new Color(0.56, 0.67, 0.83), glow: new Color(1.15, 1.08, 1.0) },
  shadow: { center: new Vector3(0, 60, -170), half: 1000 },
  *build(renderer, track, time) {
    const surfaces: Surfaces = {
      rock: bakeSurface(renderer, 'rock', 9),
      grass: bakeSurface(renderer, 'snow', 4),
      litter: bakeSurface(renderer, 'ice', 2),
      gravel: bakeSurface(renderer, 'packedSnow', 6),
    };
    yield 0.08;
    const land = new SnowLand(track);
    yield 0.35;
    const flow = { tWisp: { value: bakeWisps(renderer) }, uTime: time };
    const soil = earthMaterial('snow', surfaces, true, GROUND, SAND_FLOW_GLSL, flow);
    const stone = earthMaterial('snow stone', surfaces, false, GROUND);

    // 헤어핀을 돌아 정상으로 오르는 곧은 비탈에 터널을 놓는다
    const from = track.project(238, -272).index;
    const to = track.project(130, -289).index;
    const inShed = (i: number, margin: number) => i > from - margin && i < to + margin;
    const shed = (x: number, z: number) => {
      if (x < 80 || x > 290 || z < -345 || z > -215) return false; // 트랙 투영은 느리므로 먼 곳은 바로 거른다
      const q = track.project(x, z);
      return inShed(q.index, 4) && Math.abs(q.d) < 30 && q.d > -13;
    };
    const vegetation = buildVegetation(renderer, track, land, surfaces, time, flora(land, shed));
    yield 0.6;

    // 제설차가 밀어 놓은 눈더미. 높이가 들쭉날쭉하다
    const W = track.wallOffset;
    const bank = [[0.3, -0.4], [0.42, 0.42], [0.8, 0.95], [1.5, 1.12], [2.4, 0.85], [3.4, 0.3], [4.4, -1.3]].map(([d, y]) => ({ d: W + d, y }));
    const tall = (i: number) => {
      const p = track.samples[i];
      return (0.65 + 0.9 * fbm(p.x / 26, p.z / 26, 3, 232)) * (inShed(i, 3) ? 0.15 : p.z > -3 && Math.abs(p.x - LAKE.x) < 190 ? 0.6 : 1); // 호숫가는 낮게
    };
    const n = track.samples.length;
    const banks = [bank, bank.map((q) => ({ d: -q.d, y: q.y }))].map((side, k) => snowDrift(track, soil, side, 0, n, 0.4, 240 + k * 3, tall));

    const rocks = buildRocks(land, stone, [-470, 960, -500, 700], (x, z, at, rand) => {
      if (at.road < 17 || lake(x, z) < 1.03 || shed(x, z)) return 0;
      const scree = at.slope > 0.55 && fbm(x / 30, z / 30, 3, 223) > 0.52;
      if (!(scree && rand() < 0.35) && rand() > 0.03) return 0;
      return 0.4 + rand() ** 3 * 3.4;
    });
    const dust = new Dust(renderer, land, time, {
      area: new Vector4(-560, -620, 1120, 960),
      plume: new Color(0.88, 0.91, 0.96),
      sheet: { color: new Color(0.88, 0.91, 0.96), alpha: 0.26 },
      sun: new Color(1.4, 1.38, 1.35),
      ambient: new Color(0.52, 0.6, 0.74),
      motes: { count: 1500, color: new Color(0.95, 0.97, 1.0), size: 1.9, fall: 1.5, alpha: 0.6 },
    });
    const road = buildRoad(track, surfaces, {
      center: 'rgba(214,160,40,0.93)',
      dirt: [0.52, 0.53, 0.55],
      rail: { color: [186, 191, 196], metalness: 0.8, roughness: 0.45 },
      dress: coverAsphalt('snow', surfaces.grass.color, flow, SNOWY),
    });
    yield 0.8;
    return {
      terrain: buildTerrain(land, soil),
      solid: [
        road,
        ...banks,
        buildGallery(track, soil, from, to),
        buildPoles(track),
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
