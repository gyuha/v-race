import { CatmullRomCurve3, Vector3 } from 'three';
import { CONFIG } from './config';

/** 코너 꼭짓점. 직선으로 잇고 반지름 r의 원호로 깎은 뒤 닫힌 스플라인의 제어점으로 쓴다. */
interface Corner {
  x: number;
  z: number;
  r: number;
  y: number;
}

const LAYOUT: Corner[] = [
  { x: 20, z: 0, r: 0, y: 15 }, // 해안 직선 중간의 완만한 언덕
  { x: 255, z: 0, r: 95, y: 12 }, // 고속 코너
  { x: 300, z: -235, r: 48, y: 25 }, // 오르막
  { x: 205, z: -255, r: 42, y: 30 }, // S자
  { x: 125, z: -190, r: 42, y: 34 },
  { x: 40, z: -252, r: 42, y: 38 },
  { x: -80, z: -240, r: 20, y: 43 }, // 정상 헤어핀 (꼭짓점 2개로 180도)
  { x: -74, z: -192, r: 20, y: 42 },
  { x: 120, z: -128, r: 21, y: 24 }, // 내리막 끝 헤어핀
  { x: 96, z: -78, r: 21, y: 22 },
  { x: -80, z: -92, r: 70, y: 17 }, // 완만한 꺾임
  { x: -250, z: -72, r: 34, y: 11 }, // 해안으로 복귀
  { x: -250, z: 0, r: 34, y: 11 },
];

/** 출발선: 해안 직선 위의 x 좌표 */
const START_X = -140;

const mod = (a: number, n: number) => ((a % n) + n) % n;

function controlPoints(): Vector3[] {
  const n = LAYOUT.length;
  const flat: Vector3[] = [];
  const knots: { index: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const p = LAYOUT[i];
    const a = LAYOUT[mod(i - 1, n)];
    const b = LAYOUT[(i + 1) % n];
    const d1 = new Vector3(p.x - a.x, 0, p.z - a.z).normalize();
    const d2 = new Vector3(b.x - p.x, 0, b.z - p.z).normalize();
    const theta = Math.atan2(d1.x * d2.z - d1.z * d2.x, d1.dot(d2));
    const cut = p.r * Math.tan(Math.abs(theta) / 2);
    const side = new Vector3(-d1.z, 0, d1.x).multiplyScalar(Math.sign(theta) * p.r);
    const start = new Vector3(p.x, 0, p.z).addScaledVector(d1, -cut);
    const center = start.clone().add(side);
    const steps = Math.max(1, Math.ceil((p.r * Math.abs(theta)) / 8));

    // 이전 코너 끝에서 이 코너 시작까지의 직선 구간
    const prev = flat.at(-1);
    if (prev) fillLine(flat, prev.clone(), start);
    for (let k = 0; k <= steps; k++) {
      if (k > 0 && cut < 1e-6) break;
      const ang = (theta * k) / steps;
      const arm = start.clone().sub(center);
      flat.push(
        new Vector3(
          center.x + arm.x * Math.cos(ang) - arm.z * Math.sin(ang),
          0,
          center.z + arm.x * Math.sin(ang) + arm.z * Math.cos(ang),
        ),
      );
    }
    knots.push({ index: flat.length - 1 - Math.floor(steps / 2) * (cut < 1e-6 ? 0 : 1), y: p.y });
  }
  fillLine(flat, flat.at(-1)!.clone(), flat[0]);

  // 높이: 코너마다 지정한 값을 거리 기준으로 선형 보간
  const dist = [0];
  for (let i = 1; i <= flat.length; i++) dist.push(dist[i - 1] + flat[i - 1].distanceTo(flat[i % flat.length]));
  const total = dist[flat.length];
  knots.forEach((k, j) => {
    const next = knots[(j + 1) % knots.length];
    const d0 = dist[k.index];
    const span = mod(dist[next.index] - d0, total);
    for (let i = k.index; mod(i, flat.length) !== next.index; i++) {
      const q = mod(i, flat.length);
      flat[q].y = k.y + (next.y - k.y) * (mod(dist[q] - d0, total) / span);
    }
  });
  return flat;
}

function fillLine(out: Vector3[], from: Vector3, to: Vector3) {
  const parts = Math.floor(from.distanceTo(to) / 18);
  for (let k = 1; k < parts; k++) out.push(from.clone().lerp(to, k / parts));
}

export interface TrackPose {
  x: number;
  y: number;
  z: number;
  /** 진행 방향 단위 벡터 (수평) */
  tx: number;
  tz: number;
  /** 진행 방향 경사 dy/ds */
  grade: number;
  /** 곡률 1/r. 양수 = 왼쪽 코너 */
  curvature: number;
}

export interface TrackProjection {
  /** 출발선부터의 거리 */
  s: number;
  /** 중심선에서 벗어난 거리. 양수 = 진행 방향 오른쪽 */
  d: number;
  index: number;
}

export class Track {
  readonly halfWidth = CONFIG.track.width / 2;
  readonly wallOffset = CONFIG.track.width / 2 + CONFIG.track.shoulder;
  readonly length: number;
  /** 약 1m 간격의 중심선 표본. samples[0] = 출발선 */
  readonly samples: TrackPose[];
  readonly step: number;
  /** 출발선부터의 체크포인트 거리. [0] = 출발선 */
  readonly checkpoints: number[];

  constructor() {
    const curve = new CatmullRomCurve3(controlPoints(), true, 'centripetal');
    curve.arcLengthDivisions = 6000;
    const count = Math.round(curve.getLength());
    let points = curve.getSpacedPoints(count).slice(0, count);

    // 출발선이 samples[0]이 되도록 회전
    let first = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.z) < 1 && Math.abs(p.x - START_X) < Math.abs(points[first].x - START_X)) first = i;
    });
    if (Math.abs(points[first].z) > 1) throw new Error('출발선이 직선 위에 없습니다');
    points = [...points.slice(first), ...points.slice(0, first)];

    // 경사가 갑자기 꺾이지 않도록 높이를 앞뒤로 평균
    const smooth = (ys: number[], w: number) =>
      ys.map((_, i) => {
        let sum = 0;
        for (let k = -w; k <= w; k++) sum += ys[mod(i + k, count)];
        return sum / (2 * w + 1);
      });
    const ys = smooth(smooth(points.map((p) => p.y), 18), 18);

    this.length = 0;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[(i + 1) % count];
      this.length += Math.hypot(b.x - a.x, b.z - a.z);
    }
    this.step = this.length / count;
    const heading = points.map((_, i) => {
      const a = points[mod(i - 1, count)];
      const b = points[(i + 1) % count];
      return Math.atan2(b.x - a.x, b.z - a.z);
    });
    this.samples = points.map((p, i) => {
      const turn = heading[(i + 3) % count] - heading[mod(i - 3, count)];
      return {
        x: p.x,
        y: ys[i],
        z: p.z,
        tx: Math.sin(heading[i]),
        tz: Math.cos(heading[i]),
        grade: (ys[(i + 1) % count] - ys[mod(i - 1, count)]) / (2 * this.step),
        curvature: Math.atan2(Math.sin(turn), Math.cos(turn)) / (6 * this.step),
      };
    });
    const n = CONFIG.track.checkpoints;
    this.checkpoints = Array.from({ length: n }, (_, i) => (i * this.length) / n);
  }

  /** 거리 s의 중심선 자세 */
  at(s: number): TrackPose {
    const f = mod(s, this.length) / this.step;
    const i = Math.floor(f) % this.samples.length;
    const a = this.samples[i];
    const b = this.samples[(i + 1) % this.samples.length];
    const t = f - Math.floor(f);
    const mix = (k: keyof TrackPose) => a[k] + (b[k] - a[k]) * t;
    const tx = mix('tx');
    const tz = mix('tz');
    const len = Math.hypot(tx, tz);
    return {
      x: mix('x'),
      y: mix('y'),
      z: mix('z'),
      tx: tx / len,
      tz: tz / len,
      grade: mix('grade'),
      curvature: mix('curvature'),
    };
  }

  /** 좌표를 중심선에 투영. hint를 주면 그 근처만 찾아 가까운 다른 구간으로 건너뛰지 않는다. */
  project(x: number, z: number, hint?: number): TrackProjection {
    const n = this.samples.length;
    const from = hint === undefined ? 0 : hint - 12;
    const to = hint === undefined ? n - 1 : hint + 12;
    let best = 0;
    let bestSq = Infinity;
    for (let k = from; k <= to; k++) {
      const p = this.samples[mod(k, n)];
      const sq = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (sq < bestSq) {
        bestSq = sq;
        best = mod(k, n);
      }
    }
    const p = this.samples[best];
    const along = (x - p.x) * p.tx + (z - p.z) * p.tz;
    return {
      s: mod(best * this.step + along, this.length),
      d: (x - p.x) * -p.tz + (z - p.z) * p.tx,
      index: best,
    };
  }

  /** a에서 b까지 가장 짧은 부호 있는 진행 거리 */
  delta(a: number, b: number): number {
    return mod(b - a + this.length / 2, this.length) - this.length / 2;
  }
}
