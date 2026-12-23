import {
  BufferGeometry,
  CatmullRomCurve3,
  DataTexture,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { readFloat } from './bake';
import { rng, valueNoise } from './noise';

/* 나무와 관목의 모양: 잎 텍스처, 가지 구조, 원거리용 이미지 */

type Pixels = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };

/**
 * 잘라내기(alpha test)용 텍스처. 축소본마다 불투명 면적을 원본과 맞춰 멀어져도 잎이 성겨지지 않고,
 * 투명한 곳의 색을 잎 색으로 채워 가장자리에 검은 테두리가 생기지 않는다.
 */
function cutoutTexture(img: Pixels): DataTexture {
  const base = new Uint8Array(img.data);
  const mean = [0, 0, 0];
  let weight = 1e-6;
  for (let i = 0; i < base.length; i += 4) {
    weight += base[i + 3];
    for (let c = 0; c < 3; c++) mean[c] += base[i + c] * base[i + 3];
  }
  for (let i = 0; i < base.length; i += 4)
    if (base[i + 3] < 8) for (let c = 0; c < 3; c++) base[i + c] = mean[c] / weight;

  const coverage = (d: Uint8Array, k: number) => {
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] * k > 127) n++;
    return n / (d.length / 4);
  };
  const goal = coverage(base, 1);
  const mipmaps = [{ data: base, width: img.width, height: img.height }];
  while (mipmaps.at(-1)!.width > 1 || mipmaps.at(-1)!.height > 1) {
    const src = mipmaps.at(-1)!;
    const w = Math.max(1, src.width >> 1);
    const h = Math.max(1, src.height >> 1);
    const d = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 4; c++) {
          const at = (dx: number, dy: number) =>
            src.data[(Math.min(src.height - 1, y * 2 + dy) * src.width + Math.min(src.width - 1, x * 2 + dx)) * 4 + c];
          d[(y * w + x) * 4 + c] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
        }
    mipmaps.push({ data: d, width: w, height: h });
  }
  const rand = rng(7);
  for (const m of mipmaps.slice(1)) {
    // 평균 낸 알파는 매끈한 덩어리가 된다. 픽셀마다 흔들어 멀리서도 가장자리가 잎 단위로 부서지게 한다.
    for (let i = 3; i < m.data.length; i += 4) m.data[i] *= 0.65 + rand() * 0.35;
    let lo = 0.5;
    let hi = 6;
    for (let k = 0; k < 9; k++) {
      const mid = (lo + hi) / 2;
      if (coverage(m.data, mid) < goal) lo = mid;
      else hi = mid;
    }
    for (let i = 3; i < m.data.length; i += 4) m.data[i] = Math.min(255, m.data[i] * hi);
  }
  const t = new DataTexture(base, img.width, img.height);
  t.mipmaps = mipmaps;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = 4;
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export type LeafKind = 'pine' | 'oak' | 'olive' | 'broom' | 'grass' | 'dryGrass' | 'cactus' | 'yucca' | 'sage' | 'twig' | 'fir';

const TONES: Record<LeafKind, [number, number, number][]> = {
  pine: [[74, 94, 46], [94, 114, 54], [112, 130, 64], [118, 118, 62]],
  oak: [[70, 88, 42], [86, 104, 50], [106, 122, 60], [124, 130, 72]],
  olive: [[88, 98, 66], [112, 120, 84], [136, 142, 106], [98, 100, 62]],
  broom: [[70, 92, 38], [92, 114, 48], [112, 130, 58], [90, 104, 44]],
  fir: [[38, 56, 42], [48, 68, 50], [58, 78, 54], [42, 60, 50]],
  cactus: [[88, 104, 62], [96, 112, 68], [82, 98, 58], [104, 118, 74]],
  yucca: [[96, 110, 66], [118, 128, 80], [134, 136, 90], [148, 132, 88]],
  sage: [[126, 132, 104], [142, 146, 118], [156, 156, 130], [120, 116, 86]],
  twig: [[134, 108, 80], [156, 130, 98], [112, 88, 66], [170, 146, 112]],
  grass: [[74, 90, 34], [98, 112, 44], [122, 128, 58], [146, 138, 76]],
  dryGrass: [[150, 130, 78], [174, 152, 96], [192, 172, 116], [120, 116, 62]],
};

export function leafTexture(kind: LeafKind): DataTexture {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const rand = rng(kind.length * 97 + kind.charCodeAt(0));
  const tone = (light: number) => {
    const t = TONES[kind][Math.floor(rand() * 4)];
    return `rgb(${t.map((v) => Math.min(255, v * light) | 0).join()})`;
  };
  g.lineCap = 'round';

  if (kind === 'fir') {
    // 왼쪽(줄기)에서 오른쪽(끝)으로 뻗은 가지 하나. 위쪽 잔가지에 눈이 두껍게 얹혀 있다.
    const stem = (t: number) => S * (0.52 - 0.05 * Math.sin(t * 3));
    const snow: { x: number; y: number; r: number }[] = [];
    for (let pass = 0; pass < 2; pass++)
      for (let k = 0; k < 34; k++) {
        const t = 0.02 + (0.93 * k) / 34;
        for (const side of [-1, 1]) {
          const len = S * 0.44 * (1 - t) ** 0.62 * Math.min(1, 0.45 + t * 5) * (0.7 + rand() * 0.4);
          const a = side * (0.95 - t * 0.35 + (rand() - 0.5) * 0.3);
          const [dx, dy] = [Math.cos(a), Math.sin(a)];
          const x0 = S * t;
          const y0 = stem(t);
          g.strokeStyle = 'rgb(58,44,34)';
          g.lineWidth = 3;
          g.beginPath();
          g.moveTo(x0, y0);
          g.lineTo(x0 + dx * len, y0 + dy * len);
          g.stroke();
          for (let j = 0; j < len / 2.6; j++) {
            const f = (j * 2.6) / len;
            const na = a + (rand() > 0.5 ? 1 : -1) * (0.55 + rand() * 0.5);
            const nl = (13 + rand() * 9) * (1 - f * 0.4);
            const x = x0 + dx * len * f;
            const y = y0 + dy * len * f;
            g.strokeStyle = tone((pass ? 1.05 : 0.62) * (0.8 + rand() * 0.4));
            g.lineWidth = 2.6;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + Math.cos(na) * nl, y + Math.sin(na) * nl);
            g.stroke();
            if (pass && rand() < (side < 0 ? 0.13 : 0.03)) snow.push({ x, y: y - 3, r: 6 + rand() * 10 });
          }
        }
      }
    for (const { x, y, r } of snow) {
      g.fillStyle = 'rgb(150,168,196)';
      g.beginPath();
      g.ellipse(x, y + r * 0.3, r * 1.5, r * 0.72, 0, 0, 7);
      g.fill();
    }
    for (const { x, y, r } of snow) {
      const v = 226 + rand() * 24;
      g.fillStyle = `rgb(${v - 8 | 0},${v - 3 | 0},${v | 0})`;
      g.beginPath();
      g.ellipse(x, y, r * 1.45, r * 0.6, (rand() - 0.5) * 0.5, 0, 7);
      g.fill();
    }
  } else if (kind === 'cactus') {
    // 골 하나의 겉면. 가운데가 능선이고 가시 뭉치가 줄지어 있다. 가로로 반복해 두른다.
    const shade = g.createLinearGradient(0, 0, S, 0);
    shade.addColorStop(0, tone(0.5));
    shade.addColorStop(0.5, tone(1.1));
    shade.addColorStop(1, tone(0.5));
    g.fillStyle = shade;
    g.fillRect(0, 0, S, S);
    for (let k = 0; k < 900; k++) {
      g.fillStyle = `rgba(${rand() > 0.5 ? '150,150,104' : '52,60,34'},0.16)`;
      g.fillRect(rand() * S, rand() * S, 4 + rand() * 26, 2 + rand() * 9);
    }
    for (let y = S / 24; y < S; y += S / 12) {
      g.fillStyle = 'rgb(108,92,66)';
      g.beginPath();
      g.ellipse(S / 2, y, 22, 9, 0, 0, 7);
      g.fill();
      for (let k = 0; k < 15; k++) {
        const a = rand() * 6.283;
        const len = 40 + rand() * 80;
        g.strokeStyle = `rgba(${225 - rand() * 50 | 0},${206 - rand() * 50 | 0},166,0.9)`;
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(S / 2, y);
        g.lineTo(S / 2 + Math.cos(a) * len * 1.7, y + Math.sin(a) * len * 0.4);
        g.stroke();
      }
    }
  } else if (kind === 'yucca') {
    // 한 점에서 사방으로 뻗은 뾰족한 칼 모양 잎
    for (let k = 0; k < 110; k++) {
      const a = rand() * 6.283;
      const len = S * (0.26 + rand() * 0.22);
      const w = 5 + rand() * 4;
      const depth = 0.5 + (0.65 * k) / 110;
      const [cx, cy] = [Math.cos(a), Math.sin(a)];
      const fill = g.createLinearGradient(S / 2, S / 2, S / 2 + cx * len, S / 2 + cy * len);
      fill.addColorStop(0, tone(depth * 0.55));
      fill.addColorStop(0.75, tone(depth * 1.1));
      fill.addColorStop(1, `rgb(${120 * depth | 0},${84 * depth | 0},${52 * depth | 0})`);
      g.fillStyle = fill;
      g.beginPath();
      g.moveTo(S / 2 - cy * w * 0.5, S / 2 + cx * w * 0.5);
      g.quadraticCurveTo(S / 2 + cx * len * 0.4 - cy * w, S / 2 + cy * len * 0.4 + cx * w, S / 2 + cx * len, S / 2 + cy * len);
      g.quadraticCurveTo(S / 2 + cx * len * 0.4 + cy * w, S / 2 + cy * len * 0.4 - cx * w, S / 2 + cy * w * 0.5, S / 2 - cx * w * 0.5);
      g.fill();
    }
  } else if (kind === 'grass' || kind === 'dryGrass') {
    for (let k = 0; k < 150; k++) {
      const x = S * (0.08 + rand() * 0.84);
      const h = S * (0.35 + rand() * 0.6) * (1 - Math.abs(x / S - 0.5) * 0.7);
      const lean = (rand() - 0.5) * S * 0.42 + (x - S / 2) * 0.35;
      const w = 2.5 + rand() * 4;
      const fill = g.createLinearGradient(0, S, 0, S - h);
      fill.addColorStop(0, tone(0.55));
      fill.addColorStop(1, tone(1.05 + rand() * 0.2));
      g.fillStyle = fill;
      g.beginPath();
      g.moveTo(x - w, S);
      g.quadraticCurveTo(x - w * 0.4 + lean * 0.2, S - h * 0.6, x + lean, S - h);
      g.quadraticCurveTo(x + w * 0.8 + lean * 0.25, S - h * 0.55, x + w, S);
      g.fill();
      if (kind === 'dryGrass' && rand() > 0.6) {
        g.save();
        g.translate(x + lean, S - h);
        g.rotate(lean / h);
        g.fillStyle = tone(1.05);
        g.beginPath();
        g.ellipse(0, 0, 4, 17, 0, 0, 7);
        g.fill();
        g.restore();
      }
    }
  } else {
    // 카드 전체에 흩어진 잔가지에 잎을 단다 (한 점에서 뻗으면 카드가 큰 단풍잎처럼 보인다). 뒤쪽 가지일수록 어둡게.
    const twigs = 54;
    for (let k = 0; k < twigs; k++) {
      const depth = 0.5 + (0.62 * k) / twigs;
      const a = k * 2.399 + rand() * 0.5;
      const from = S * 0.31 * Math.sqrt(rand());
      const reach = S * (0.09 + rand() * 0.09);
      const bend = (rand() - 0.5) * 1.8;
      for (let t = 0.12; t <= 1; t += kind === 'pine' ? 0.16 : 0.19) {
        const dir = a + bend * t;
        const x = S / 2 + Math.cos(a) * from + Math.cos(dir) * reach * t;
        const y = S / 2 + Math.sin(a) * from + Math.sin(dir) * reach * t;
        g.strokeStyle = `rgb(${66 * depth | 0},${50 * depth | 0},${36 * depth | 0})`;
        g.lineWidth = 3 * (1.2 - t);
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x - Math.cos(dir) * reach * 0.19, y - Math.sin(dir) * reach * 0.19);
        g.stroke();
        const n = kind === 'pine' ? 15 : kind === 'twig' ? 5 : kind === 'broom' ? 7 : 6;
        for (let j = 0; j < n; j++) {
          const la = dir + (rand() - 0.5) * (kind === 'pine' ? 2.6 : 3.4);
          const light = depth * (0.8 + rand() * 0.45);
          g.fillStyle = g.strokeStyle = tone(light);
          if (kind === 'pine' || kind === 'twig') {
            const len = (18 + rand() * 17) * (kind === 'twig' ? 1.5 : 1);
            g.lineWidth = 2.1;
            g.beginPath();
            g.moveTo(x, y);
            g.quadraticCurveTo(x + Math.cos(la) * len * 0.6, y + Math.sin(la) * len * 0.6, x + Math.cos(la + 0.12) * len, y + Math.sin(la + 0.12) * len);
            g.stroke();
            continue;
          }
          const flower = kind === 'broom' && rand() > 0.4;
          const slim = kind === 'olive' || kind === 'sage';
          const long = slim ? 15 : flower ? 6 : 11;
          const wide = slim ? 3.2 : flower ? 5 : 5.6;
          g.save();
          g.translate(x + Math.cos(la) * long, y + Math.sin(la) * long);
          g.rotate(la);
          if (flower) g.fillStyle = `rgb(${225 * light | 0},${182 * light | 0},${38 * light | 0})`;
          g.beginPath();
          g.ellipse(0, 0, long, wide, 0, 0, 7);
          g.fill();
          if (!flower) {
            g.strokeStyle = 'rgba(200,205,150,0.25)';
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(-long, 0);
            g.lineTo(long, 0);
            g.stroke();
          }
          g.restore();
        }
      }
    }
  }
  // DataTexture는 아래에서 위로 읽으므로 세로로 뒤집는다
  const img = g.getImageData(0, 0, S, S);
  const flipped = new Uint8Array(img.data.length);
  for (let y = 0; y < S; y++) flipped.set(img.data.subarray(y * S * 4, (y + 1) * S * 4), (S - 1 - y) * S * 4);
  const t = cutoutTexture({ data: flipped, width: S, height: S });
  if (kind === 'cactus') t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

// ---------------------------------------------------------------- 모양

export interface PlantShape {
  wood: BufferGeometry | null;
  leaves: BufferGeometry;
  leaf: LeafKind;
  /** 먼 거리 이미지에서 잎 사이에 뚫는 틈 (0..1). 빽빽할수록 작다 */
  gaps: number;
}

interface Lobe {
  c: Vector3;
  r: Vector3;
}

/** 점들을 잇는, 끝으로 갈수록 가늘어지는 가지 */
function limb(points: Vector3[], r0: number, r1: number, sides: number, segments: number) {
  const curve = new CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(segments);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const length = curve.getLength();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = curve.getPoint(t);
    const r = r0 + (r1 - r0) * t ** 0.8;
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const n = frames.normals[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
      nor.push(n.x, n.y, n.z);
      uv.push(j / sides, (t * length) / 1.6);
    }
  }
  const w = sides + 1;
  for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) index.push(i * w + j, i * w + j + 1, (i + 1) * w + j, i * w + j + 1, (i + 1) * w + j + 1, (i + 1) * w + j);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** 잎 뭉치(lobe)마다 잎 카드를 붙인다. 법선은 뭉치와 수관 전체의 바깥 방향을 섞어 덩어리 음영을 만든다. */
function foliage(lobes: Lobe[], perLobe: number, size: number, rand: () => number) {
  const center = lobes.reduce((s, l) => s.add(l.c), new Vector3()).divideScalar(lobes.length);
  const top = Math.max(...lobes.map((l) => l.c.y + l.r.y));
  const bottom = Math.min(...lobes.map((l) => l.c.y - l.r.y));
  const parts: BufferGeometry[] = [];
  const m = new Matrix4();
  for (const lobe of lobes) {
    const count = Math.max(4, Math.round(perLobe * (0.8 + rand() * 0.4)));
    for (let k = 0; k < count; k++) {
      // 피보나치 구로 고르게 두고 흔들어, 뭉치 겉면에 빈틈이 생기지 않게 한다
      const y = 1 - (2 * (k + 0.5)) / count;
      const a = k * 2.39996 + rand() * 0.9;
      const s = Math.sqrt(1 - y * y);
      const dir = new Vector3(Math.cos(a) * s, y, Math.sin(a) * s);
      const p = dir.clone().multiplyScalar(0.55 + 0.45 * rand()).multiply(lobe.r).add(lobe.c);
      const face = dir.clone().add(new Vector3(rand() - 0.5, (rand() - 0.2) * 0.9, rand() - 0.5).multiplyScalar(1.3)).normalize();
      const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), face).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rand() * 6.28));
      const scale = size * (0.72 + rand() * 0.6);
      const card = new PlaneGeometry(1, 1).applyMatrix4(m.compose(p, q, new Vector3(scale, scale, scale)));
      const out = p.clone().sub(center).normalize();
      const n = dir.clone().multiplyScalar(0.75).add(out.multiplyScalar(0.55)).add(new Vector3(0, 0.3, 0)).normalize();
      const height = (p.y - bottom) / (top - bottom);
      const shade = Math.min(1, 0.36 + 0.4 * height + 0.34 * (dir.y * 0.5 + 0.5)) * (0.88 + rand() * 0.2);
      card.setAttribute('normal', new Float32BufferAttribute([0, 1, 2, 3].flatMap(() => n.toArray()), 3));
      card.setAttribute('color', new Float32BufferAttribute(new Array(12).fill(shade), 3));
      parts.push(card);
    }
  }
  return mergeGeometries(parts);
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** 우산소나무: 휘어 자란 줄기가 위에서 갈라지고 납작한 수관이 여러 덩어리로 얹힌다 */
export function umbrellaPine(seed: number): PlantShape {
  const rand = rng(seed);
  const H = 8.5 + rand() * 2;
  const lean = (rand() - 0.5) * 1.8;
  const lean2 = (rand() - 0.5) * 1.8;
  const fork = V(lean, H * 0.58, lean2);
  const wood = [limb([V(0, -0.6, 0), V(lean * 0.15 + (rand() - 0.5) * 0.5, H * 0.22, lean2 * 0.1), V(lean * 0.8, H * 0.42, lean2 * 0.6), fork], 0.34, 0.2, 9, 9)];
  wood.push(limb([V(0, -0.5, 0), V(0, 0.35, 0)], 0.52, 0.32, 9, 2)); // 뿌리목
  const lobes: Lobe[] = [];
  const arms = 6 + Math.floor(rand() * 2);
  for (let k = 0; k < arms; k++) {
    const a = (k / arms) * 6.283 + rand() * 0.7;
    const reach = k === 0 ? 0.6 : 1.7 + rand() * 1.7;
    const y = H * (0.86 + rand() * 0.1) - reach * 0.16;
    const tip = V(fork.x + Math.cos(a) * reach, y, fork.z + Math.sin(a) * reach);
    const start = fork.clone().add(V(0, -H * 0.1 * rand(), 0));
    wood.push(limb([start, start.clone().lerp(tip, 0.5).add(V(0, -0.35 + rand() * 0.3, 0)), tip], 0.13, 0.035, 6, 5));
    lobes.push({ c: tip.clone().add(V(0, 0.25, 0)), r: V(1.35 + rand() * 0.6, 0.72 + rand() * 0.25, 1.35 + rand() * 0.6) });
    if (rand() > 0.35) {
      const b = a + (rand() - 0.5) * 1.6;
      const side = tip.clone().add(V(Math.cos(b) * 1.2, -0.25 + rand() * 0.5, Math.sin(b) * 1.2));
      wood.push(limb([start.clone().lerp(tip, 0.6), side], 0.06, 0.025, 5, 2));
      lobes.push({ c: side, r: V(0.95, 0.5, 0.95) });
    }
  }
  // 아래쪽에 남은 마른 가지
  for (let k = 0; k < 3; k++) {
    const a = rand() * 6.283;
    const y = H * (0.3 + rand() * 0.22);
    const f = y / fork.y;
    const base = V(fork.x * f * 0.8, y, fork.z * f * 0.6);
    wood.push(limb([base, base.clone().add(V(Math.cos(a) * 0.9, 0.25, Math.sin(a) * 0.9))], 0.045, 0.012, 4, 2));
  }
  return { wood: mergeGeometries(wood), leaves: foliage(lobes, 44, 0.98, rand), leaf: 'pine', gaps: 0.42 };
}

/** 털가시나무: 짧은 줄기, 크고 둥근 여러 덩어리의 짙은 수관 */
export function holmOak(seed: number): PlantShape {
  const rand = rng(seed);
  const H = 5.2 + rand() * 1.8;
  const fork = V((rand() - 0.5) * 0.6, H * 0.3, (rand() - 0.5) * 0.6);
  const wood = [limb([V(0, -0.6, 0), V(fork.x * 0.3, H * 0.14, fork.z * 0.6), fork], 0.38, 0.25, 9, 5)];
  const lobes: Lobe[] = [];
  const arms = 8 + Math.floor(rand() * 3);
  for (let k = 0; k < arms; k++) {
    const a = k * 2.4 + rand() * 0.6;
    const up = 0.36 + 0.5 * ((k + 0.5) / arms);
    const reach = (1.1 + rand() * 1.1) * Math.sqrt(1 - ((up - 0.5) / 0.62) ** 2);
    const tip = V(fork.x + Math.cos(a) * reach, H * up, fork.z + Math.sin(a) * reach);
    wood.push(limb([fork, fork.clone().lerp(tip, 0.55).add(V(0, 0.2, 0)), tip], 0.14, 0.03, 5, 4));
    const r = 1.0 + rand() * 0.55;
    lobes.push({ c: tip, r: V(r, r * 0.78, r) });
  }
  return { wood: mergeGeometries(wood), leaves: foliage(lobes, 42, 0.88, rand), leaf: 'oak', gaps: 0.42 };
}

/** 사이프러스: 위로 뾰족한 좁은 원뿔 */
export function cypress(seed: number): PlantShape {
  const rand = rng(seed);
  const H = 7.5 + rand() * 3;
  const lobes: Lobe[] = [];
  for (let k = 0; k < 9; k++) {
    const t = k / 8;
    const r = (0.92 - 0.72 * t ** 1.4) * (0.85 + rand() * 0.3);
    lobes.push({ c: V((rand() - 0.5) * 0.25, 0.9 + (H - 1.4) * t, (rand() - 0.5) * 0.25), r: V(r, H * 0.1, r) });
  }
  return { wood: limb([V(0, -0.5, 0), V(0, 1.6, 0)], 0.17, 0.12, 7, 2), leaves: foliage(lobes, 22, 0.8, rand), leaf: 'pine', gaps: 0.15 };
}

/** 관목: 땅에 붙은 잎 뭉치 몇 개 */
export function shrub(seed: number, leaf: LeafKind): PlantShape {
  const rand = rng(seed);
  const lobes: Lobe[] = [];
  for (let k = 0; k < 4; k++) {
    const a = k * 1.7 + rand();
    const d = k === 0 ? 0 : 0.45 + rand() * 0.35;
    const r = 0.42 + rand() * 0.3;
    lobes.push({ c: V(Math.cos(a) * d, r * 0.65, Math.sin(a) * d), r: V(r, r * 0.8, r) });
  }
  return { wood: null, leaves: foliage(lobes, 12, 0.6, rand), leaf, gaps: 0.42 };
}

/** 눈 쌓인 전나무: 아래로 처진 가지가 층층이 돌려난다. wide = 폭의 비율 */
export function fir(seed: number, wide: number): PlantShape {
  const rand = rng(seed);
  const H = 10 + rand() * 4;
  const R = H * wide;
  const parts: BufferGeometry[] = [];
  const m = new Matrix4();
  const up = V(0, 1, 0);
  const card = (at: Vector3, dir: Vector3, lift: Vector3, len: number, width: number, shade: number) => {
    const y = lift.clone().addScaledVector(dir, -lift.dot(dir)).normalize();
    const n = dir.clone().multiplyScalar(0.45).add(up).normalize();
    const c = new PlaneGeometry(1, 1).translate(0.5, 0, 0);
    c.scale(len, width, 1).applyMatrix4(m.makeBasis(dir, y, new Vector3().crossVectors(dir, y)).setPosition(at));
    c.setAttribute('normal', new Float32BufferAttribute([0, 1, 2, 3].flatMap(() => n.toArray()), 3));
    // 줄기 쪽은 그늘지고 가지 끝은 밝다
    c.setAttribute('color', new Float32BufferAttribute([0.5, 1, 0.5, 1].flatMap((v) => [v * shade, v * shade, v * shade]), 3));
    parts.push(c);
  };
  const tiers = 17;
  for (let k = 0; k < tiers; k++) {
    const t = k / (tiers - 1);
    const y = H * (0.1 + 0.85 * t);
    const reach = R * (1 - t) ** 0.85 + 0.35;
    const n = Math.round(4 + 4 * (1 - t));
    for (let j = 0; j < n; j++) {
      const a = k * 1.9 + (j / n) * 6.283 + (rand() - 0.5) * 0.5;
      const droop = 0.42 - t * 0.75 + (rand() - 0.5) * 0.22;
      const dir = V(Math.cos(a) * Math.cos(droop), -Math.sin(droop), Math.sin(a) * Math.cos(droop));
      const side = V(-Math.sin(a), 0, Math.cos(a));
      const len = reach * (0.8 + rand() * 0.35);
      const at = V(0, y + (rand() - 0.5) * 0.4, 0);
      const shade = (0.66 + 0.34 * t) * (0.88 + rand() * 0.2);
      for (const s of [-1, 1]) card(at, dir, side.clone().multiplyScalar(s * 0.85).add(V(0, 0.55, 0)), len, len * 0.8, shade);
    }
  }
  for (const a of [0.4, 1.97]) card(V(0, H * 0.9, 0), up, V(Math.cos(a), 0, Math.sin(a)), H * 0.13, H * 0.07, 1); // 꼭대기
  return { wood: limb([V(0, -0.6, 0), V(0, H * 0.5, 0), V(0, H * 0.97, 0)], 0.24, 0.03, 7, 4), leaves: mergeGeometries(parts), leaf: 'fir', gaps: 0.12 };
}

/** 골이 진 선인장 기둥. 끝은 둥글게 오므린다. */
function cactusStem(points: Vector3[], radius: number, ribs: number, segments: number) {
  const curve = new CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(segments);
  const length = curve.getLength();
  const sides = ribs * 4;
  const pos: number[] = [];
  const uv: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = 1 - (1 - i / segments) ** 1.6; // 둥근 끝을 촘촘하게
    const left = (1 - t) * length;
    const cap = Math.sqrt(Math.max(0, 1 - Math.max(0, 1 - left / radius) ** 2));
    const p = curve.getPointAt(t);
    const r = radius * (0.86 + 0.14 * Math.sin(Math.min(1, t * 1.4) * Math.PI)) * Math.max(0.03, cap);
    const f = Math.round(t * segments);
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const ridge = 0.5 - 0.5 * Math.cos(a * ribs);
      const n = frames.normals[f].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[f], Math.sin(a));
      const k = r * (0.84 + 0.16 * ridge);
      pos.push(p.x + n.x * k, p.y + n.y * k, p.z + n.z * k);
      uv.push((j / sides) * ribs, (t * length) / 1.5);
      const shade = 0.5 + 0.5 * ridge;
      color.push(shade, shade, shade);
    }
  }
  const w = sides + 1;
  for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) index.push(i * w + j, i * w + j + 1, (i + 1) * w + j, i * w + j + 1, (i + 1) * w + j + 1, (i + 1) * w + j);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new Float32BufferAttribute(color, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 사와로 선인장: 굵은 기둥에서 팔이 옆으로 나와 위로 꺾인다 */
export function saguaro(seed: number, arms: number): PlantShape {
  const rand = rng(seed);
  const H = 5.4 + rand() * 2.6;
  const sway = (rand() - 0.5) * 0.35;
  const parts = [cactusStem([V(0, -0.5, 0), V(sway * 0.3, H * 0.4, 0), V(sway, H, sway * 0.5)], 0.34, 14, 16)];
  for (let k = 0; k < arms; k++) {
    const a = k * 2.5 + rand() * 0.8;
    const y = H * (0.32 + rand() * 0.24);
    const out = 0.75 + rand() * 0.35;
    const up = H * (0.2 + rand() * 0.24);
    const [cx, cz] = [Math.cos(a), Math.sin(a)];
    parts.push(cactusStem([V(cx * 0.15, y, cz * 0.15), V(cx * out * 0.75, y + 0.06, cz * out * 0.75), V(cx * out, y + 0.5, cz * out), V(cx * out * 1.05, y + 0.5 + up, cz * out * 1.05)], 0.2 + rand() * 0.04, 10, 14));
  }
  const wood = limb([V(0, -0.5, 0), V(0, 0.25, 0)], 0.33, 0.3, 9, 1); // 나무처럼 굳은 밑동
  return { wood, leaves: mergeGeometries(parts), leaf: 'cactus', gaps: 0 };
}

/** 조슈아나무: 뒤틀린 가지가 갈라지고 끝마다 칼 모양 잎이 뭉친다 */
export function joshua(seed: number): PlantShape {
  const rand = rng(seed);
  const wood: BufferGeometry[] = [];
  const lobes: Lobe[] = [];
  const grow = (from: Vector3, dir: Vector3, len: number, r: number, depth: number) => {
    const tip = from.clone().addScaledVector(dir, len);
    const mid = from.clone().lerp(tip, 0.5).add(V((rand() - 0.5) * len * 0.3, 0, (rand() - 0.5) * len * 0.3));
    wood.push(limb([from, mid, tip], r, r * 0.8, 7, 4));
    if (depth === 0) {
      lobes.push({ c: tip.clone().addScaledVector(dir, 0.15), r: V(0.34, 0.38, 0.34) });
      return;
    }
    const n = 2 + (rand() > 0.55 ? 1 : 0);
    const turn = rand() * 6.283;
    for (let k = 0; k < n; k++) {
      const a = turn + (k / n) * 6.283;
      const next = dir.clone().multiplyScalar(0.75).add(V(Math.cos(a) * 0.75, 0.38, Math.sin(a) * 0.75)).normalize();
      grow(tip, next, len * (0.6 + rand() * 0.25), r * 0.76, depth - 1);
    }
  };
  grow(V(0, -0.4, 0), V((rand() - 0.5) * 0.25, 1, (rand() - 0.5) * 0.25).normalize(), 1.7 + rand() * 0.7, 0.23, 3);
  return { wood: mergeGeometries(wood), leaves: foliage(lobes, 11, 0.92, rand), leaf: 'yucca', gaps: 0.2 };
}

// ---------------------------------------------------------------- 원거리용 이미지

export interface Impostor {
  map: Texture;
  geometry: BufferGeometry;
}

/** 나무를 옆에서 그린 그림을 교차한 판에 붙인다. 도로에서 먼 나무에만 쓴다. */
export function bakeImpostor(renderer: WebGLRenderer, shape: PlantShape, leafMap: Texture, planes: number): Impostor {
  shape.leaves.computeBoundingBox();
  const box = shape.leaves.boundingBox!;
  const half = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z) * 0.98;
  const y0 = Math.min(box.min.y, shape.wood ? -0.1 : box.min.y);
  const y1 = box.max.y;
  const h = 256;
  const w = 128 * Math.max(1, Math.round((h / 128) * ((2 * half) / (y1 - y0))));

  const scene = new Scene();
  const flat = (map: Texture | null) =>
    new ShaderMaterial({
      side: 2,
      vertexColors: map !== null,
      uniforms: { t: { value: map } },
      vertexShader: `varying vec2 vUv; varying float vShade;
        void main() { vUv = uv; vShade = ${map ? 'color.r' : '1.0'}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: map
        ? 'uniform sampler2D t; varying vec2 vUv; varying float vShade; void main() { vec4 c = texture2D(t, vUv); if (c.a < 0.45) discard; gl_FragColor = vec4(c.rgb * vShade, 1.0); }'
        : 'void main() { gl_FragColor = vec4(0.075, 0.055, 0.04, 1.0); }',
    });
  scene.add(new Mesh(shape.leaves, flat(leafMap)));
  if (shape.wood) scene.add(new Mesh(shape.wood, flat(null)));
  const cam = new OrthographicCamera(-half, half, y1, y0, 0, 60);
  cam.position.set(0, 0, 30);
  const px = readFloat(renderer, w, h, () => renderer.render(scene, cam));
  const bytes = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) bytes[i] = 255 * (i % 4 === 3 ? px[i] : Math.max(0, px[i]) ** (1 / 2.2));
  // 축소하면 잎 사이 틈이 메워져 속이 찬 덩어리가 되고, 실제 모델과 바뀔 때 눈에 띈다.
  // 잎에만(가지는 붉은 기가 더 많다) 몇 픽셀 크기의 틈을 뚫어 둔다.
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (bytes[i] <= bytes[i + 1] && valueNoise(x / 4, y / 4, 11) < shape.gaps) bytes[i + 3] = 0;
    }

  const cards: BufferGeometry[] = [];
  for (let k = 0; k < planes; k++) {
    const g = new PlaneGeometry(2 * half, y1 - y0).translate(0, (y0 + y1) / 2, 0);
    // 네 귀퉁이 법선을 바깥으로 벌려 둥근 수관처럼 빛을 받게 한다
    g.setAttribute('normal', new Float32BufferAttribute([-0.6, 0.75, 0.35, 0.6, 0.75, 0.35, -0.75, 0.2, 0.6, 0.75, 0.2, 0.6], 3));
    g.setAttribute('color', new Float32BufferAttribute(new Array(12).fill(1), 3));
    cards.push(g.rotateY((k * Math.PI) / planes));
  }
  return { map: cutoutTexture({ data: bytes, width: w, height: h }), geometry: mergeGeometries(cards) };
}
