import { BufferGeometry, Float32BufferAttribute, Mesh, type Material } from 'three';
import type { Track } from '../track';
import { fbm, lerp, rng, smoothstep, valueNoise } from './noise';

/* 사암 지형물. 높이 격자로는 수직 절벽을 만들 수 없어 따로 만든 메시를 땅에 꽂는다. */

export interface Mesa {
  x: number;
  z: number;
  /** 꼭대기 반지름 */
  r: number;
  h: number;
  /** 길쭉한 정도와 방향 */
  long: number;
  spin: number;
  seed: number;
}

/** 비탈까지 포함해 메사가 차지하는 반지름 */
export const mesaFoot = (m: Mesa) => (m.r * 1.25 + m.h * 0.52) * m.long;

function mesh(pos: number[], index: number[], mat: Material) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const m = new Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** 메사 하나: 평평한 꼭대기, 단단한 층과 무른 층이 번갈아 튀어나온 절벽, 무너져 쌓인 비탈 */
export function buildMesa(m: Mesa, mat: Material, ground: (x: number, z: number) => number) {
  const rand = rng(m.seed);
  const off = rand() * 90 + 20;
  const segs = Math.round(Math.min(260, Math.max(110, m.r * 2.6)));
  const base = ground(m.x, m.z);
  const cos = Math.cos(m.spin);
  const sin = Math.sin(m.spin);
  const pos: number[] = [];
  const index: number[] = [];
  const cliffTop = m.h;
  const cliffFoot = m.h * (0.34 + rand() * 0.1);
  const CAP = 5;
  const CLIFF = 30;
  const TALUS = 12;

  // 위에서 본 윤곽: 큰 굴곡 + 세로로 갈라진 기둥
  const outline = Array.from({ length: segs }, (_, i) => {
    const a = (i / segs) * Math.PI * 2;
    const [cx, cz] = [Math.cos(a), Math.sin(a)];
    const big = (fbm(cx * 1.5 + off, cz * 1.5 + off, 4, 81) - 0.5) * 0.75;
    const joint = Math.abs(fbm(cx * m.r * 0.075 + off, cz * m.r * 0.075 + off, 3, 82) - 0.5) * 2;
    return { cx, cz, r: m.r * (1 + big), joint: 1 - smoothstep(0, 0.16, joint) };
  });
  const row = (at: (o: (typeof outline)[number]) => { r: number; y: number }) => {
    for (const o of outline) {
      const { r, y } = at(o);
      const lx = o.cx * r * m.long;
      const lz = (o.cz * r) / m.long;
      pos.push(m.x + lx * cos - lz * sin, y, m.z + lx * sin + lz * cos);
    }
  };
  const ledge = (y: number) => {
    // 층마다 다른 단단함. 계단처럼 끊어지게 만든다
    const hard = valueNoise(y / (m.h * 0.085) + off, 3.3, 83);
    return (smoothstep(0.35, 0.65, hard) - 0.5) * Math.min(4.2, m.r * 0.085) + (valueNoise(y / 2.6 + off, 1.1, 84) - 0.5) * 1.6;
  };

  for (let k = 0; k < CAP; k++) {
    const f = (k + 0.15) / CAP;
    row((o) => ({ r: o.r * f, y: base + cliffTop + (fbm(o.cx * f * 3 + off, o.cz * f * 3, 3, 85) - 0.5) * m.h * 0.07 * (1 - f) }));
  }
  for (let k = 0; k <= CLIFF; k++) {
    const t = k / CLIFF;
    const y = lerp(cliffTop, cliffFoot, t);
    row((o) => {
      const rough = (fbm(o.cx * m.r * 0.16 + off, y * 0.045 + o.cz * m.r * 0.16, 4, 86) - 0.5) * Math.min(9, m.r * 0.16);
      const crack = o.joint * Math.min(6, m.r * 0.11) * (0.35 + 0.65 * smoothstep(0, 0.25, t));
      const edge = k === 0 ? Math.min(2.2, m.r * 0.04) : 0;
      return { r: o.r + ledge(y) + rough - crack - edge - (1 - smoothstep(0, 0.16, t)) * m.r * 0.05 + t * m.h * 0.12, y: base + y + (k === 0 ? 0.2 : 0) };
    });
  }
  for (let k = 1; k <= TALUS; k++) {
    const t = k / TALUS;
    row((o) => {
      const gully = (fbm(o.cx * m.r * 0.07 + off, o.cz * m.r * 0.07 + off, 4, 87) - 0.5) * m.h * 0.24 * Math.sin(t * Math.PI * 0.8);
      const r = o.r + m.h * 0.12 + t ** 1.25 * m.h * 0.56 + gully;
      const lx = o.cx * r * m.long;
      const lz = (o.cz * r) / m.long;
      const g = ground(m.x + lx * cos - lz * sin, m.z + lx * sin + lz * cos);
      const bump = (fbm(o.cx * m.r * 0.3 + off, o.cz * m.r * 0.3 + t * 5, 3, 88) - 0.5) * 4 * (1 - t);
      return { r, y: lerp(base + cliffFoot, g - 1.5, 1 - (1 - t) ** 1.35) + bump };
    });
  }
  const rows = CAP + CLIFF + 1 + TALUS;
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < segs; i++) {
      const [a, b] = [j * segs + i, j * segs + ((i + 1) % segs)];
      index.push(a, b, a + segs, b, b + segs, a + segs);
    }
  // 가운데를 막는다
  const middle = pos.length / 3;
  pos.push(m.x, base + cliffTop + m.h * 0.01, m.z);
  for (let i = 0; i < segs; i++) index.push(middle, (i + 1) % segs, i);
  return mesh(pos, index, mat);
}

/** 도로를 가로지르는 자연 아치 */
export function buildArch(track: Track, s: number, mat: Material) {
  const p = track.at(s);
  const pos: number[] = [];
  const index: number[] = [];
  const ALONG = 90;
  const AROUND = 34;
  const half = 19; // 다리 중심까지의 거리. 벽(8 m) 바깥에 충분히 떨어진다
  const top = 15;
  for (let i = 0; i <= ALONG; i++) {
    const t = i / ALONG;
    const a = Math.PI * (1.16 - 1.32 * t); // 다리 끝은 땅속까지
    const c = { d: Math.cos(a) * half, y: Math.sin(a) * top };
    const foot = 1 - Math.sin(Math.min(Math.PI, Math.max(0, a)));
    const thick = 2.7 + foot ** 1.5 * 4.6 + (fbm(t * 7 + 4, 2, 3, 91) - 0.5) * 2.4;
    for (let j = 0; j < AROUND; j++) {
      const b = (j / AROUND) * Math.PI * 2;
      // 단면: 도로를 가로지르는 면 안의 바깥 방향과 도로 진행 방향
      const n = { d: Math.cos(a) * Math.cos(b), y: Math.sin(a) * Math.cos(b), f: Math.sin(b) };
      const y0 = c.y + n.y * thick;
      const layer = (smoothstep(0.42, 0.58, valueNoise(y0 / 1.7 + 9, 4.2, 92)) - 0.5) * 0.9;
      const rough = (fbm(t * 26 + 3, Math.cos(b) * 2.2 + 7 + Math.sin(b) * 1.7, 4, 93) - 0.5) * 3.4;
      // 안쪽(도로 쪽)으로는 덜 튀어나오게 해서 지나갈 공간을 지킨다
      const r = thick + (layer + rough) * (Math.cos(b) < -0.2 ? 0.45 : 1);
      const d = c.d + n.d * r;
      const f = n.f * r * 1.25;
      pos.push(p.x - p.tz * d + p.tx * f, p.y - 0.8 + c.y + n.y * r, p.z + p.tx * d + p.tz * f);
    }
  }
  for (let i = 0; i < ALONG; i++)
    for (let j = 0; j < AROUND; j++) {
      const [a, b] = [i * AROUND + j, i * AROUND + ((j + 1) % AROUND)];
      index.push(a, b, a + AROUND, b, b + AROUND, a + AROUND);
    }
  return mesh(pos, index, mat);
}
