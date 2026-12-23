import { CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { fbm, rng, smoothstep, valueNoise } from './noise';

export type RGB = [number, number, number];

function finish<T extends Texture>(t: T, srgb: boolean): T {
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 16;
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** 픽셀 함수(0..255 RGB)로 이어 붙는 텍스처를 만든다. */
function pixels(size: number, srgb: boolean, fn: (u: number, v: number, i: number) => RGB) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i++) {
      const [r, g, b] = fn(x / size, y / size, i);
      data.set([Math.min(255, r), Math.min(255, g), Math.min(255, b), 255], i * 4);
    }
  return finish(new DataTexture(data, size, size), srgb);
}

function heightField(size: number, fn: (u: number, v: number) => number) {
  const h = new Float32Array(size * size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) h[i] = fn(x / size, y / size);
  return h;
}

function normalMap(h: Float32Array, size: number, strength: number) {
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  return pixels(size, false, (_u, _v, i) => {
    const x = i % size;
    const y = Math.floor(i / size);
    const nx = (at(x - 1, y) - at(x + 1, y)) * strength;
    const ny = (at(x, y - 1) - at(x, y + 1)) * strength;
    const len = Math.hypot(nx, ny, 1);
    return [(nx / len) * 127 + 128, (ny / len) * 127 + 128, (1 / len) * 127 + 128];
  });
}

/** 아스팔트 골재의 미세 요철 (약 1.5m 타일) */
export function asphaltNormal() {
  const n = 512;
  return normalMap(
    heightField(n, (u, v) => valueNoise(u * 170, v * 170, 3, 170) * 0.7 + valueNoise(u * 85, v * 85, 4, 85) * 0.6),
    n,
    1.1,
  );
}

/** 노면: 가로 = 도로 폭, 세로 = tile m. 차선, 타이어 자국, 이음새, 균열 포함 */
export function roadColor(width: number, tile: number, center: string) {
  const w = 1024;
  const h = 4096;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const px = w / width;
  const py = h / tile;
  const rand = rng(11);

  const img = g.createImageData(w, h);
  for (let y = 0, i = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++, i += 4) {
      const u = x / w;
      const m = u * width - width / 2;
      const stain = fbm(u * 6, v * 24, 4, 21, 0);
      const seam = smoothstep(0, 0.05, v) * smoothstep(1, 0.95, v); // 위아래 이음매에서 얼룩을 없앤다
      const wear = Math.exp(-(((Math.abs(Math.abs(m) - 2.6) - 0.85) / 0.42) ** 2));
      let l = 74 + (rand() - 0.5) * 34 + (stain - 0.5) * 20 * seam - wear * 13;
      l += rand() > 0.985 ? 38 : 0; // 밝은 골재
      img.data[i] = l * 1.015;
      img.data[i + 1] = l;
      img.data[i + 2] = l * 0.975;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  // 가는 균열: 갈라지며 이어지는 실금
  g.lineCap = 'round';
  for (let k = 0; k < 7; k++) {
    let x = rand() * w;
    let y = 200 + rand() * (h - 900);
    let dir = (rand() - 0.5) * 0.8;
    for (let j = 0; j < 90; j++) {
      const nx = x + Math.sin(dir) * 7 + (rand() - 0.5) * 4;
      const ny = y + Math.cos(dir) * 7;
      g.strokeStyle = `rgba(22,22,24,${0.18 + rand() * 0.3})`;
      g.lineWidth = 0.8 + rand() * 1.5;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(nx, ny);
      g.stroke();
      dir = Math.max(-1.2, Math.min(1.2, dir + (rand() - 0.5) * 0.5));
      [x, y] = [nx, ny];
    }
  }

  // 차선: 닳은 느낌을 위해 점 단위로 지운다
  const paint = (x: number, y: number, pw: number, ph: number, color = 'rgba(226,224,214,0.93)') => {
    g.fillStyle = color;
    g.fillRect(x, y, pw, ph);
    g.fillStyle = 'rgba(84,84,84,0.55)';
    const chips = (pw * ph) / 130;
    for (let k = 0; k < chips; k++) g.fillRect(x + rand() * pw, y + rand() * ph, 1 + rand() * 3, 1 + rand() * 4);
  };
  const line = 0.16 * px;
  paint(0.42 * px, 0, line, h);
  paint(w - 0.42 * px - line, 0, line, h);
  for (let m = 0; m < tile; m += 8) paint(w / 2 - line / 2, (m + 2) * py, line, 3 * py, center);
  return finish(new CanvasTexture(c), true);
}

export function waterNormal() {
  return normalMap(heightField(512, (u, v) => fbm(u * 8, v * 8, 5, 61, 8) * 4), 512, 3.2);
}

/** 콘크리트·금속 표면의 얼룩 */
export function grimeColor(base: RGB, spread: number) {
  return pixels(256, true, (u, v) => {
    const n = fbm(u * 6, v * 6, 5, 71, 6);
    const l = 1 + (n - 0.5) * spread;
    return [base[0] * l, base[1] * l, base[2] * l];
  });
}

/** 거푸집 이음매와 물 흘러내린 자국이 있는 콘크리트 (한 변 = 6 m) */
export function concreteColor() {
  return pixels(512, true, (u, v) => {
    const seam = (t: number, n: number) => Math.min(1, (Math.abs(((t * n + 0.5) % 1) - 0.5) / n) * 170);
    const joint = 0.72 + 0.28 * Math.min(seam(u, 3), seam(v, 2));
    const plate = 1 + (((Math.floor(u * 3) * 5 + Math.floor(v * 2) * 3) % 4) - 1.5) * 0.025;
    const stain = fbm(u * 3, v * 34, 3, 73, 34) - 0.5; // 진행 방향으로는 촘촘하고 높이로는 길다
    const l = joint * plate * (1 + stain * 0.42 + (fbm(u * 24, v * 24, 3, 74, 24) - 0.5) * 0.2);
    return [172 * l, 171 * l, 166 * l];
  });
}

function cutout(size: number, draw: (g: CanvasRenderingContext2D, rand: () => number) => void, seed: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d')!, rng(seed));
  const t = finish(new CanvasTexture(c), true);
  t.wrapS = t.wrapT = 1001; // ClampToEdge
  return t;
}

/** 연기·입자용 부드러운 원 */
export function softPuff() {
  return cutout(
    128,
    (g, rand) => {
      for (let k = 0; k < 34; k++) {
        const a = rand() * Math.PI * 2;
        const r = Math.sqrt(rand()) * 34;
        const x = 64 + Math.cos(a) * r;
        const y = 64 + Math.sin(a) * r;
        const s = 10 + rand() * 18;
        const grad = g.createRadialGradient(x, y, 0, x, y, s);
        grad.addColorStop(0, 'rgba(255,255,255,0.13)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
      }
    },
    84,
  );
}
