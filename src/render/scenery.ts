import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Track } from '../track';
import { fbm, rng } from './noise';
import { landMaterial, type Land, type Surfaces } from './terrain';

function instances(geo: BufferGeometry, mat: Material, count: number, place: (o: Object3D, i: number) => Color | void, shadow = true) {
  const mesh = new InstancedMesh(geo, mat, count);
  const o = new Object3D();
  for (let i = 0; i < count; i++) {
    o.rotation.set(0, 0, 0);
    o.scale.setScalar(1);
    const c = place(o, i);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    if (c) mesh.setColorAt(i, c);
  }
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** 바위: 각지게 깎은 덩어리 몇 가지를 해안과 비탈에 무리 지어 놓는다 */
function buildRocks(land: Land, surfaces: Surfaces) {
  const rand = rng(301);
  const group = new Group();
  const mat = landMaterial(surfaces, false);
  const v = new Vector3();
  for (let kind = 0; kind < 3; kind++) {
    const geo = mergeVertices(new IcosahedronGeometry(1, 7).deleteAttribute('uv').deleteAttribute('normal'));
    const p = geo.getAttribute('position');
    // 임의의 평면들로 깎아 쪼개진 면을 만들고 잔굴곡을 더한다
    const cuts = Array.from({ length: 13 }, () => ({ n: new Vector3(rand() - 0.5, (rand() - 0.5) * 0.8, rand() - 0.5).normalize(), d: 0.58 + rand() * 0.3 }));
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      for (const c of cuts) {
        const over = v.dot(c.n) - c.d;
        if (over > 0) v.addScaledVector(c.n, -over * 0.92);
      }
      const n = fbm(v.x * 3 + 9 + kind * 5, v.y * 3 + v.z * 2.3 + 9, 4, 19) - 0.5;
      v.multiplyScalar(1 + n * 0.22);
      p.setXYZ(i, v.x, v.y * 0.75, v.z);
    }
    geo.computeVertexNormals();
    const spots: { x: number; y: number; z: number; s: number }[] = [];
    for (let k = 0; k < 9000 && spots.length < 260; k++) {
      const x = -420 + rand() * 900;
      const z = -330 + rand() * 460;
      const at = land.at(x, z);
      const shore = at.y > -2.5 && at.y < 2.5;
      const outcrop = fbm(x / 30, z / 30, 3, 65) > 0.6 && at.slope > 0.2;
      if (!shore && !(outcrop && rand() < 0.5) && rand() > 0.012) continue;
      if (at.road < 17) continue;
      const s = shore ? 0.6 + rand() ** 3 * 4.6 : 0.35 + rand() ** 2 * 2;
      spots.push({ x, y: at.y - s * 0.18, z, s });
      // 큰 바위 둘레에 부스러기
      for (let c = 0; c < (s > 1.4 ? 4 : 0); c++) {
        const a = rand() * 6.28;
        const [cx, cz] = [x + Math.cos(a) * s * (0.9 + rand() * 0.6), z + Math.sin(a) * s * (0.9 + rand() * 0.6)];
        const cs = s * (0.12 + rand() * 0.22);
        spots.push({ x: cx, y: land.at(cx, cz).y - cs * 0.15, z: cz, s: cs });
      }
    }
    group.add(
      instances(geo, mat, spots.length, (o, i) => {
        const { x, y, z, s } = spots[i];
        o.position.set(x, y, z);
        o.rotation.set((rand() - 0.5) * 0.5, rand() * 6.28, (rand() - 0.5) * 0.5);
        o.scale.set(s * (0.8 + rand() * 0.5), s * (0.75 + rand() * 0.5), s * (0.8 + rand() * 0.5));
      }),
    );
  }
  return group;
}

function signTexture(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!, w, h);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** 급코너 바깥쪽의 갈매기 표지 */
function buildChevrons(track: Track) {
  const group = new Group();
  const map = signTexture(
    (g, w, h) => {
      g.fillStyle = '#b3151b';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#eceae2';
      g.beginPath();
      // 진행 방향에서 보아 왼쪽을 가리키는 화살
      g.moveTo(w * 0.58, h * 0.08);
      g.lineTo(w * 0.88, h * 0.08);
      g.lineTo(w * 0.46, h * 0.5);
      g.lineTo(w * 0.88, h * 0.92);
      g.lineTo(w * 0.58, h * 0.92);
      g.lineTo(w * 0.14, h * 0.5);
      g.fill();
    },
    128,
    160,
  );
  const spots: { s: number; dir: number }[] = [];
  let last = -99;
  track.samples.forEach((p, i) => {
    if (Math.abs(p.curvature) > 1 / 52 && i - last >= 9) {
      spots.push({ s: i * track.step, dir: Math.sign(p.curvature) });
      last = i;
    }
  });
  const face = new MeshStandardMaterial({ map, roughness: 0.5 });
  const post = new MeshStandardMaterial({ color: 0x8b8f92, metalness: 0.8, roughness: 0.45 });
  const put = (o: Object3D, i: number, y: number, back: number) => {
    const p = track.at(spots[i].s);
    const d = spots[i].dir * (track.wallOffset + 0.95 + back);
    o.position.set(p.x - p.tz * d, p.y + y, p.z + p.tx * d);
    // 다가오는 차를 비스듬히 바라본다
    o.rotation.y = Math.atan2(-p.tx, -p.tz) - spots[i].dir * 0.55;
  };
  const left = spots.map((_, i) => i);
  group.add(
    instances(new BoxGeometry(0.85, 1.05, 0.04), face, left.length, (o, i) => {
      put(o, i, 1.45, 0);
      if (spots[i].dir < 0) o.rotation.z = Math.PI;
    }),
    instances(new BoxGeometry(0.07, 2.6, 0.07), post, left.length, (o, i) => put(o, i, 0.35, 0.06)),
  );
  return group;
}

/** 출발선 아치 */
function buildGantry(track: Track) {
  const group = new Group();
  const steel = new MeshStandardMaterial({ color: 0x2b2f33, metalness: 0.7, roughness: 0.42 });
  const parts: BufferGeometry[] = [];
  const bar = (a: Vector3, b: Vector3, r: number) => {
    const len = a.distanceTo(b);
    const g = new CylinderGeometry(r, r, len, 8).toNonIndexed();
    g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), b.clone().sub(a).normalize()));
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    parts.push(g);
  };
  const W = track.wallOffset + 0.9;
  const corners = [-0.35, 0.35];
  for (const side of [-W, W])
    for (const dx of corners) for (const dz of corners) bar(new Vector3(side + dx, -1.2, dz), new Vector3(side + dx, 7.6, dz), 0.06);
  for (const side of [-W, W])
    for (let y = 0; y < 7.4; y += 0.9)
      for (const dz of corners) {
        const f = Math.round(y / 0.9) % 2 ? 1 : -1;
        bar(new Vector3(side - 0.35 * f, y, dz), new Vector3(side + 0.35 * f, y + 0.9, dz), 0.028);
      }
  for (const y of [6.5, 7.5]) for (const dz of corners) bar(new Vector3(-W, y, dz), new Vector3(W, y, dz), 0.06);
  for (let k = 0; k < 20; k++) {
    const x0 = -W + (k * 2 * W) / 20;
    for (const dz of corners) bar(new Vector3(x0, k % 2 ? 6.5 : 7.5, dz), new Vector3(x0 + W / 10, k % 2 ? 7.5 : 6.5, dz), 0.028);
  }
  const frame = new Mesh(mergeGeometries(parts), steel);
  const banner = new Mesh(
    new BoxGeometry(11, 1.25, 0.06),
    new MeshStandardMaterial({
      roughness: 0.6,
      map: signTexture(
        (g, w, h) => {
          g.fillStyle = '#f0eee8';
          g.fillRect(0, 0, w, h);
          for (let i = 0; i < 6; i++)
            for (let j = 0; j < 4; j++) {
              g.fillStyle = (i + j) % 2 ? '#15171a' : '#f0eee8';
              g.fillRect((i * h) / 4, (j * h) / 4, h / 4, h / 4);
              g.fillRect(w - ((i + 1) * h) / 4, (j * h) / 4, h / 4, h / 4);
            }
          g.fillStyle = '#15171a';
          g.font = `italic 900 ${h * 0.74}px "Helvetica Neue", Arial, sans-serif`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('V-RACE', w / 2, h * 0.54);
        },
        1408,
        160,
      ),
    }),
  );
  banner.position.set(0, 7, -0.45);
  banner.rotation.y = Math.PI;
  for (const m of [frame, banner]) m.castShadow = true;
  group.add(frame, banner);
  const p = track.at(0);
  group.position.set(p.x, p.y, p.z);
  group.rotation.y = Math.atan2(p.tx, p.tz);
  return group;
}

export function buildScenery(track: Track, land: Land, surfaces: Surfaces) {
  const group = new Group();
  group.add(buildRocks(land, surfaces), buildChevrons(track), buildGantry(track));
  return group;
}
