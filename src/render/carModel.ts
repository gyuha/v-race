import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Shape,
  SRGBColorSpace,
  TorusGeometry,
  Vector2,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lerp, smoothstep } from './noise';

/*
 * 차량 좌표: 앞 = +z, 위 = +y, 원점 = 바닥 중앙.
 * 차체는 앞뒤로 늘어놓은 단면을 이어 만든다. 바퀴집은 단면의 아래 끝을 원호로 잘라 낸다.
 */
const HALF = 2.25;
const WHEEL_R = 0.345;
const AXLE_F = 1.36;
const AXLE_R = -1.31;
const ARCH_R = 0.388;
const TRACK_W = 0.8;

/** 구간별 부드러운 보간 (z 내림차순 목록) */
function curve(points: [number, number][]) {
  return (z: number) => {
    if (z >= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [z1, v1] = points[i];
      const [z0, v0] = points[i - 1];
      if (z >= z1) return lerp(v0, v1, smoothstep(0, 1, (z0 - z) / (z0 - z1)) * 0.5 + ((z0 - z) / (z0 - z1)) * 0.5);
    }
    return points.at(-1)![1];
  };
}

const topY = curve([[2.25, 0.56], [1.75, 0.725], [1.36, 0.815], [1.0, 0.87], [0.2, 0.9], [-0.9, 0.93], [-1.7, 0.97], [-2.25, 0.93]]);
const planW = curve([[2.25, 0.76], [1.9, 0.87], [1.36, 0.95], [0.4, 0.915], [-0.5, 0.925], [-1.31, 0.975], [-1.9, 0.92], [-2.25, 0.84]]);
const floorY = curve([[2.25, 0.2], [1.7, 0.16], [-1.7, 0.18], [-1.95, 0.32], [-2.25, 0.4]]);
const bump = (z: number, c: number, w: number) => Math.exp(-(((z - c) / w) ** 2));

/** 앞뒤 모서리를 둥글리는 길이 */
const END = 0.27;

const SIDE = 14;
const TOP = 16;

function bodySection(z: number): [number, number][] {
  // 앞뒤 끝을 둥글게 오므린다
  const e = Math.max(0, (Math.abs(z) - (HALF - END)) / END);
  const round = 1 - Math.sqrt(Math.max(0, 1 - e * e));
  const w = planW(z) - round * 0.17;
  const top = topY(z) - round * 0.09;
  const shoulder = top - 0.13 + 0.1 * bump(z, AXLE_F, 0.42) + 0.085 * bump(z, AXLE_R, 0.5);
  let low = floorY(z) + round * 0.05;
  for (const a of [AXLE_F, AXLE_R]) {
    const d = z - a;
    if (Math.abs(d) < ARCH_R) low = Math.max(low, WHEEL_R + Math.sqrt(ARCH_R ** 2 - d * d));
  }
  const pts: [number, number][] = [];
  for (let j = 0; j <= SIDE; j++) {
    const y = lerp(low, shoulder, j / SIDE);
    const t = (y - 0.16) / (shoulder - 0.16);
    // 아래는 안으로 말리고 허리에서 가장 넓다. 문 아래쪽은 오목하게 파인다.
    let x = w * (0.94 + 0.06 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.62));
    x -= 0.035 * bump(z, -0.05, 0.75) * bump(y, 0.42, 0.13);
    pts.push([x, y]);
  }
  const [sx, sy] = pts[SIDE];
  for (let j = 1; j <= TOP; j++) {
    const a = (j / TOP) * (Math.PI / 2);
    pts.push([sx * Math.cos(a) ** 0.62, sy + (top - sy) * Math.sin(a) ** 0.62]);
  }
  return pts;
}

const roofY = curve([[1.12, 0.84], [0.75, 0.99], [0.3, 1.16], [-0.1, 1.225], [-0.55, 1.215], [-1.05, 1.13], [-1.55, 1.015], [-1.9, 0.945]]);
const cabinW = curve([[1.12, 0.6], [0.6, 0.76], [-0.1, 0.79], [-0.8, 0.77], [-1.9, 0.56]]);

function cabinSection(z: number): [number, number][] {
  const base = topY(z) - 0.07;
  const w = cabinW(z);
  const h = roofY(z) - base;
  const pts: [number, number][] = [];
  const n = SIDE + TOP;
  for (let j = 0; j <= n; j++) {
    const a = (j / n) * (Math.PI / 2);
    pts.push([w * Math.cos(a) ** 0.72, base + h * Math.sin(a) ** 0.86]);
  }
  return pts;
}

/** 단면을 이어 좌우 대칭 표면을 만든다. uv = (앞뒤 위치, 단면을 따라간 비율) */
function loft(stations: number[], section: (z: number) => [number, number][], caps: boolean) {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const n = SIDE + TOP + 1;
  const row = n * 2 - 1;
  stations.forEach((z, i) => {
    const half = section(z);
    for (let j = 0; j < row; j++) {
      const left = j < n;
      const [x, y] = half[left ? j : row - 1 - j];
      pos.push(left ? x : -x, y, z);
      uv.push((z + HALF) / (2 * HALF), (left ? j : row - 1 - j) / (n - 1));
    }
    if (i === 0) return;
    const a = (i - 1) * row;
    for (let j = 0; j < row - 1; j++) index.push(a + j, a + j + row, a + j + 1, a + j + 1, a + j + row, a + j + row + 1);
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  if (!caps) return g;

  const parts = [g.toNonIndexed()];
  for (const [i, dir] of [[0, 1], [stations.length - 1, -1]] as const) {
    const p: number[] = [];
    const at = (j: number) => pos.slice((i * row + j) * 3, (i * row + j) * 3 + 3);
    for (let j = 0; j < n - 1; j++) {
      const [a, b, c, d] = [at(j), at(j + 1), at(row - 1 - j), at(row - 2 - j)];
      const quad = [a, b, c, b, d, c];
      for (const q of dir > 0 ? quad : quad.slice().reverse()) p.push(...q);
    }
    const cap = new BufferGeometry();
    cap.setAttribute('position', new Float32BufferAttribute(p, 3));
    cap.setAttribute('uv', new Float32BufferAttribute(new Array((p.length / 3) * 2).fill(0.5), 2));
    cap.computeVertexNormals();
    parts.push(cap);
  }
  return mergeGeometries(parts);
}

function bodyStations() {
  const z = new Set<number>();
  for (let v = HALF; v >= -HALF; v -= 0.07) z.add(+v.toFixed(3));
  for (let k = 0; k <= 8; k++) for (const s of [1, -1]) z.add(+(s * (HALF - END * (1 - Math.sin((k / 8) * Math.PI * 0.5)))).toFixed(4));
  for (const a of [AXLE_F, AXLE_R]) {
    for (let k = 0; k <= 18; k++) z.add(+(a + ARCH_R * Math.cos((k / 18) * Math.PI)).toFixed(4));
    z.add(a + ARCH_R + 0.004);
    z.add(a - ARCH_R - 0.004);
  }
  return [...z].sort((a, b) => b - a);
}

/** 차체 텍스처의 도색 부분은 흰색으로 두고 재질 색으로 물들인다. 모든 차가 텍스처를 공유한다. */
const PAINT = '#ffffff';
const GLASS = '#07090b';

function panelTexture(draw: (g: CanvasRenderingContext2D, X: (z: number) => number, Y: (v: number) => number) => void) {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = 1024;
  const g = c.getContext('2d')!;
  g.fillStyle = PAINT;
  g.fillRect(0, 0, 2048, 1024);
  draw(g, (z) => ((z + HALF) / (2 * HALF)) * 2048, (v) => (1 - v) * 1024);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const bodyMap = () =>
  panelTexture((g, X, Y) => {
    const v = (j: number) => j / (SIDE + TOP);
    // 옆면 하단의 검은 사이드 스커트
    g.fillStyle = '#0d0e10';
    g.fillRect(X(AXLE_R + ARCH_R), Y(v(2.2)), X(AXLE_F - ARCH_R) - X(AXLE_R + ARCH_R), Y(0) - Y(v(2.2)));
    // 문 뒤 흡기구
    g.beginPath();
    g.moveTo(X(-0.58), Y(v(11.4)));
    g.lineTo(X(-0.78), Y(v(12)));
    g.lineTo(X(-0.7), Y(v(6.4)));
    g.lineTo(X(-0.6), Y(v(5)));
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(12,2,2,0.9)';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    // 문
    g.beginPath();
    g.moveTo(X(0.62), Y(v(SIDE + 1)));
    g.lineTo(X(0.7), Y(v(8)));
    g.lineTo(X(0.62), Y(v(2.6)));
    g.lineTo(X(-0.38), Y(v(2.6)));
    g.lineTo(X(-0.52), Y(v(SIDE + 1)));
    g.stroke();
    // 보닛, 트렁크
    g.beginPath();
    g.moveTo(X(2.02), Y(1));
    g.lineTo(X(1.98), Y(v(SIDE + 7)));
    g.lineTo(X(1.05), Y(v(SIDE + 4)));
    g.moveTo(X(-1.86), Y(1));
    g.lineTo(X(-1.86), Y(v(SIDE + 5)));
    g.stroke();
    // 보닛 배기구
    g.fillStyle = '#0d0e10';
    g.fillRect(X(1.36), Y(0.955), X(1.5) - X(1.36), Y(0.885) - Y(0.955));
    // 전조등: 검은 유리와 LED
    g.beginPath();
    g.moveTo(X(2.12), Y(0.85));
    g.lineTo(X(1.94), Y(0.86));
    g.lineTo(X(1.62), Y(0.62));
    g.lineTo(X(1.74), Y(0.55));
    g.lineTo(X(2.08), Y(0.6));
    g.closePath();
    g.fill();
    g.strokeStyle = '#f4f7fb';
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(X(2.08), Y(0.82));
    g.lineTo(X(2.05), Y(0.64));
    g.lineTo(X(1.78), Y(0.59));
    g.stroke();
    // 문 손잡이
    g.fillStyle = 'rgba(20,3,3,0.8)';
    g.fillRect(X(-0.36), Y(v(11.6)), X(-0.16) - X(-0.36), 14);
  });

const cabinMap = () =>
  panelTexture((g, X, Y) => {
    g.fillStyle = GLASS;
    const poly = (pts: [number, number][]) => {
      g.beginPath();
      pts.forEach(([z, v], i) => (i ? g.lineTo(X(z), Y(v)) : g.moveTo(X(z), Y(v))));
      g.closePath();
      g.fill();
      g.strokeStyle = '#111315';
      g.lineWidth = 10;
      g.lineJoin = 'round';
      g.stroke();
    };
    poly([[1.12, 1], [1.12, 0], [0.98, 0], [0.42, 0.44], [0.2, 0.56], [0.14, 1]]); // 앞유리
    poly([[0.78, 0.05], [0.34, 0.36], [0.05, 0.45], [-0.33, 0.46], [-0.33, 0.05]]); // 앞문 유리
    poly([[-0.41, 0.05], [-0.41, 0.46], [-0.78, 0.42], [-1.2, 0.12], [-1.15, 0.05]]); // 뒤 쪽창
    poly([[-0.72, 1], [-0.75, 0.62], [-1.62, 0.44], [-1.72, 1]]); // 뒷유리
    g.fillStyle = 'rgba(255,255,255,0.05)'; // 뒷유리 열선
    for (let z = -0.85; z > -1.6; z -= 0.075) g.fillRect(X(z), Y(1), 3, Y(0.6) - Y(1));
  });

function buildWheel(side: number, mats: Record<'tyre' | 'rim' | 'dark' | 'disc', Material>) {
  const spin = new Group();
  const w = 0.135;
  const profile = [
    [0.235, -w * 0.92], [0.262, -w], [0.31, -w * 1.02], [0.334, -w * 0.92], [WHEEL_R, -w * 0.72],
    [WHEEL_R, -w * 0.36], [WHEEL_R - 0.008, -w * 0.33], [WHEEL_R - 0.008, -w * 0.27], [WHEEL_R, -w * 0.24],
    [WHEEL_R, w * 0.24], [WHEEL_R - 0.008, w * 0.27], [WHEEL_R - 0.008, w * 0.33], [WHEEL_R, w * 0.36],
    [WHEEL_R, w * 0.72], [0.334, w * 0.92], [0.31, w * 1.02], [0.262, w], [0.235, w * 0.92],
  ].map(([r, y]) => new Vector2(r, y));
  const tyre = new Mesh(new LatheGeometry(profile, 40).rotateZ(Math.PI / 2), mats.tyre);
  const barrel = new Mesh(new LatheGeometry([[0.2, -w * 0.9], [0.222, -w * 0.4], [0.222, w * 0.7], [0.248, w * 0.95], [0.24, w * 1.0], [0.226, w * 0.9]].map(([r, y]) => new Vector2(r, y)), 40).rotateZ(-Math.PI / 2 * side), mats.rim);
  const spoke = new Shape([new Vector2(-0.028, 0.03), new Vector2(-0.014, 0.232), new Vector2(0.014, 0.232), new Vector2(0.028, 0.03)]);
  const bladeGeo = new ExtrudeGeometry(spoke, { depth: 0.022, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.005, bevelSegments: 2 });
  const blades: BufferGeometry[] = [];
  for (let k = 0; k < 10; k++) blades.push(bladeGeo.clone().rotateX(0.09).rotateZ((k / 10) * Math.PI * 2));
  const spokes = new Mesh(mergeGeometries(blades).translate(0, 0, w * 0.55).rotateY((Math.PI / 2) * side), mats.rim);
  const hub = new Mesh(new CylinderGeometry(0.045, 0.055, 0.05, 20).rotateZ(Math.PI / 2).translate(side * (w * 0.62 + 0.02), 0, 0), mats.dark);
  const disc = new Mesh(new CylinderGeometry(0.175, 0.175, 0.022, 32).rotateZ(Math.PI / 2), mats.disc);
  const back = new Mesh(new CylinderGeometry(0.225, 0.225, 0.01, 24).rotateZ(Math.PI / 2).translate(-side * w * 0.5, 0, 0), mats.dark);
  spin.add(tyre, barrel, spokes, hub, disc, back);
  for (const m of spin.children) m.castShadow = true;
  return spin;
}

export interface CarModel {
  root: Group;
  /** 차체 기울기를 주는 그룹 (바퀴 제외) */
  body: Group;
  look(paint: string, wing: boolean): void;
  update(state: { distance: number; steer: number; braking: boolean; boost: number; time: number }): void;
}

/** 같은 재질끼리 메시를 합쳐 draw call을 줄인다. */
function mergeByMaterial(group: Group, shadows: Set<Material>) {
  const byMat = new Map<Material, BufferGeometry[]>();
  for (const m of [...group.children] as Mesh[]) {
    m.updateMatrix();
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    g.applyMatrix4(m.matrix);
    const mat = m.material as Material;
    byMat.set(mat, [...(byMat.get(mat) ?? []), g]);
    group.remove(m);
  }
  for (const [mat, geos] of byMat) {
    const m = new Mesh(mergeGeometries(geos), mat);
    m.castShadow = shadows.has(mat);
    m.receiveShadow = true;
    group.add(m);
  }
}

let sharedMaps: { body: CanvasTexture; cabin: CanvasTexture } | undefined;

export function buildCar(): CarModel {
  const root = new Group();
  const body = new Group();
  root.add(body);

  const paintOpts = { metalness: 0.25, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.03, side: DoubleSide };
  sharedMaps ??= { body: bodyMap(), cabin: cabinMap() };
  const paint = new MeshPhysicalMaterial({ map: sharedMaps.body, ...paintOpts });
  const cabin = new MeshPhysicalMaterial({ map: sharedMaps.cabin, ...paintOpts, metalness: 0 });
  const solid = new MeshPhysicalMaterial(paintOpts);
  const carbon = new MeshPhysicalMaterial({ color: 0x0c0d0f, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.15 });
  const dark = new MeshStandardMaterial({ color: 0x08090a, roughness: 0.85, side: DoubleSide });
  const chrome = new MeshStandardMaterial({ color: 0xb8bcc0, metalness: 1, roughness: 0.22, side: DoubleSide });
  const tail = new MeshStandardMaterial({ color: 0x3a0204, emissive: 0xff1410, emissiveIntensity: 1.2, roughness: 0.25 });

  const add = (geo: BufferGeometry, mat: Material, x = 0, y = 0, z = 0, parent = body) => {
    const m = new Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  add(loft(bodyStations(), bodySection, true), paint);
  const cs: number[] = [];
  for (let v = 1.12; v >= -1.9; v -= 0.06) cs.push(v);
  add(loft(cs, cabinSection, false), cabin);

  // 바닥과 바퀴집 안쪽
  add(new BoxGeometry(1.5, 0.1, 3.9), dark, 0, 0.24, 0);
  for (const z of [AXLE_F, AXLE_R])
    for (const s of [1, -1]) add(new CylinderGeometry(ARCH_R + 0.004, ARCH_R + 0.004, 0.4, 28, 1, true, -0.25, Math.PI + 0.5).rotateZ(Math.PI / 2), dark, s * 0.71, WHEEL_R, z);
  add(new BoxGeometry(1.0, 0.36, 3.5), dark, 0, 0.44, 0);

  // 뒤: 검은 패널, 일자형 미등, 디퓨저, 배기구, 번호판
  add(new RoundedBoxGeometry(1.24, 0.19, 0.06, 3, 0.025), carbon, 0, 0.71, -2.235);
  for (const s of [1, -1]) {
    add(new RoundedBoxGeometry(0.38, 0.045, 0.03, 3, 0.014), tail, s * 0.395, 0.755, -2.27);
    add(new RoundedBoxGeometry(0.05, 0.12, 0.03, 3, 0.014), tail, s * 0.572, 0.712, -2.268);
    add(new CylinderGeometry(0.055, 0.055, 0.16, 24, 1, true).rotateX(Math.PI / 2), chrome, s * 0.4, 0.4, -2.22);
    add(new CylinderGeometry(0.047, 0.047, 0.02, 20).rotateX(Math.PI / 2), dark, s * 0.4, 0.4, -2.25);
  }
  add(new RoundedBoxGeometry(0.5, 0.02, 0.03, 2, 0.008), tail, 0, 0.755, -2.27);
  add(new RoundedBoxGeometry(1.3, 0.17, 0.14, 3, 0.03), dark, 0, 0.4, -2.17);
  for (let k = -3; k <= 3; k++) if (Math.abs(k) !== 2) add(new BoxGeometry(0.016, 0.13, 0.36), dark, k * 0.17, 0.28, -2.02);
  const plate = document.createElement('canvas');
  plate.width = 256;
  plate.height = 64;
  const pg = plate.getContext('2d')!;
  pg.fillStyle = '#e9e7df';
  pg.fillRect(0, 0, 256, 64);
  pg.fillStyle = '#17191c';
  pg.font = '700 50px "Helvetica Neue", Arial, sans-serif';
  pg.textAlign = 'center';
  pg.textBaseline = 'middle';
  pg.fillText('V·RACE 01', 128, 35);
  const plateMap = new CanvasTexture(plate);
  plateMap.colorSpace = SRGBColorSpace;
  add(new PlaneGeometry(0.46, 0.115).rotateY(Math.PI), new MeshStandardMaterial({ map: plateMap, roughness: 0.5 }), 0, 0.56, -2.256);

  // 리어 윙
  const wing = new Group();
  const foil = new Shape();
  foil.moveTo(-0.15, 0.012);
  foil.quadraticCurveTo(0.06, 0.05, 0.16, 0.0);
  foil.quadraticCurveTo(0.02, -0.004, -0.15, 0.002);
  add(new ExtrudeGeometry(foil, { depth: 1.56, bevelEnabled: false, curveSegments: 14 }).translate(0, 0, -0.78).rotateY(-Math.PI / 2), carbon, 0, 1.17, -1.98, wing);
  for (const s of [1, -1]) {
    add(new RoundedBoxGeometry(0.018, 0.1, 0.36, 2, 0.008), carbon, s * 0.785, 1.165, -1.98, wing);
    const strut = add(new BoxGeometry(0.02, 0.26, 0.13), carbon, s * 0.45, 1.05, -1.94, wing);
    strut.rotation.x = -0.25;
  }

  // 앞: 흡기구, 스플리터
  add(new RoundedBoxGeometry(0.98, 0.15, 0.06, 3, 0.03), dark, 0, 0.33, 2.232);
  add(new RoundedBoxGeometry(1.44, 0.025, 0.4, 2, 0.01), dark, 0, 0.19, 2.06);
  for (const s of [1, -1]) {
    // 사이드 미러
    add(new RoundedBoxGeometry(0.2, 0.12, 0.09, 4, 0.04), solid, s * 0.93, 0.985, 0.62);
    const arm = add(new BoxGeometry(0.16, 0.02, 0.05), carbon, s * 0.82, 0.93, 0.62);
    arm.rotation.z = s * 0.3;
  }

  // 바퀴
  const mats = {
    tyre: new MeshStandardMaterial({ color: 0x131415, roughness: 0.88 }),
    rim: new MeshStandardMaterial({ color: 0x8d9196, metalness: 0.95, roughness: 0.28, side: DoubleSide }),
    dark,
    disc: new MeshStandardMaterial({ color: 0x77716c, metalness: 0.9, roughness: 0.4 }),
  };
  const caliper = new MeshStandardMaterial({ color: 0xd8a214, roughness: 0.4 });
  const wheels = [AXLE_F, AXLE_R].flatMap((z) =>
    [1, -1].map((side) => {
      const hub = new Group();
      hub.position.set(side * TRACK_W, WHEEL_R, z);
      const spin = buildWheel(side, mats);
      hub.add(spin);
      add(new TorusGeometry(0.165, 0.03, 8, 12, 1.1).rotateY(Math.PI / 2), caliper, side * 0.012, 0, 0, hub);
      root.add(hub);
      return { hub, spin, front: z > 0 };
    }),
  );

  const shadows = new Set<Material>([paint, cabin, carbon, mats.tyre]);
  mergeByMaterial(body, shadows);
  mergeByMaterial(wing, shadows);
  body.add(wing);
  for (const w of wheels) mergeByMaterial(w.spin, shadows);

  // 접지 그림자: 실시간 그림자가 닿지 않는 차체 아래의 간접광 차폐
  const ao = document.createElement('canvas');
  ao.width = 128;
  ao.height = 256;
  const ag = ao.getContext('2d')!;
  ag.filter = 'blur(13px)';
  ag.fillStyle = '#000';
  ag.fillRect(26, 32, 76, 192);
  const blob = new Mesh(
    new PlaneGeometry(2.75, 5.6).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ map: new CanvasTexture(ao), transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  blob.position.y = 0.03;
  root.add(blob);

  // 부스트 화염
  const fade = document.createElement('canvas');
  fade.width = 4;
  fade.height = 64;
  const fg = fade.getContext('2d')!;
  const grad = fg.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, '#000');
  grad.addColorStop(0.55, '#1b2c8a');
  grad.addColorStop(0.85, '#3f8dff');
  grad.addColorStop(1, '#dff0ff');
  fg.fillStyle = grad;
  fg.fillRect(0, 0, 4, 64);
  const flameMat = new MeshBasicMaterial({ map: new CanvasTexture(fade), transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide });
  flameMat.color.setScalar(1.6);
  const flames = [1, -1].map((s) => {
    const f = new Mesh(new CylinderGeometry(0.044, 0.012, 1, 16, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5), flameMat);
    f.position.set(s * 0.4, 0.4, -2.3);
    body.add(f);
    return f;
  });

  return {
    root,
    body,
    look(color, hasWing) {
      for (const m of [paint, cabin, solid]) m.color.set(color);
      wing.visible = hasWing;
    },
    update({ distance, steer, braking, boost, time }) {
      for (const w of wheels) {
        w.spin.rotation.x = distance / WHEEL_R;
        if (w.front) w.hub.rotation.y = steer;
      }
      tail.emissiveIntensity = braking ? 7 : 1.2;
      for (const f of flames) {
        f.visible = boost > 0.02;
        f.scale.set(1, 1, boost * (0.5 + 0.14 * Math.sin(time * 90) + 0.08 * Math.sin(time * 57)));
      }
    },
  };
}
