import { rng } from '../render/noise';

/** 모든 소리는 여기서 파형으로 만든다. 반복하는 소리는 끝과 처음이 이어진다. */
export const RATE = 44100;
type Wave = Float32Array<ArrayBuffer>;

const TAU = Math.PI * 2;
const seconds = (s: number) => Math.round(s * RATE);

function make(n: number, fn: (t: number, i: number) => number): Wave {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = fn(i / RATE, i);
  return out;
}

function mix(...parts: [Wave, number][]) {
  const out = new Float32Array(parts[0][0].length);
  for (const [w, g] of parts) for (let i = 0; i < out.length; i++) out[i] += w[i] * g;
  return out;
}

function noise(n: number, seed: number) {
  const rand = rng(seed);
  return make(n, () => rand() * 2 - 1);
}

/** 2차 필터. loop면 두 바퀴 돌려 끝의 울림이 처음으로 이어지게 한다 */
function filter(x: Wave, kind: 'low' | 'high' | 'band', f: number, q = 0.7, loop = false): Wave {
  const w = (TAU * f) / RATE;
  const c = Math.cos(w);
  const a = Math.sin(w) / (2 * q);
  const g = 1 / (1 + a);
  const [b0, b1, b2] = kind === 'band' ? [a * g, 0, -a * g] : kind === 'low' ? [((1 - c) / 2) * g, (1 - c) * g, ((1 - c) / 2) * g] : [((1 + c) / 2) * g, -(1 + c) * g, ((1 + c) / 2) * g];
  const [a1, a2] = [-2 * c * g, (1 - a) * g];
  const out = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let pass = loop ? 0 : 1; pass < 2; pass++)
    for (let i = 0; i < x.length; i++) {
      const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x[i];
      y2 = y1;
      out[i] = y1 = y;
    }
  return out;
}

/** 반복음은 평균 크기를, 한 번 나는 소리는 최고점을 맞춘다 */
function toRms(x: Wave, rms: number) {
  const now = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  return x.map((v) => Math.tanh((v * rms) / now));
}
function toPeak(x: Wave, peak = 0.9) {
  const now = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return x.map((v) => (v * peak) / now);
}

/** 한 바퀴 돌아 제자리로 오는 -1..1의 느린 흔들림 */
function wander(n: number, seed: number, speeds: number[]) {
  const rand = rng(seed);
  const waves = speeds.map((k) => [k, rand() * TAU] as const);
  // 느리게 변하므로 64샘플마다 계산하고 사이는 잇는다
  const at = (i: number) => waves.reduce((s, [k, p]) => s + Math.sin((TAU * k * i) / n + p), 0) / waves.length;
  const knots = Float32Array.from({ length: Math.ceil(n / 64) + 1 }, (_, j) => at(j * 64));
  return (i: number) => {
    const j = i >> 6;
    const u = (i & 63) / 64;
    return knots[j] * (1 - u) + knots[j + 1] * u;
  };
}

/** 실린더마다 조금씩 다른 세기. 고른 톱니 소리 대신 으르렁거리는 소리가 된다. */
const CYLINDERS = [1, 0.7, 1.15, 0.85, 0.6, 1.2, 0.88, 1.02];

/** 8기통 엔진. 폭발 하나하나를 배기관 두 개에 울린다. load: 0 = 가속 페달을 뗌, 1 = 끝까지 밟음 */
export function engineLoop(rpm: number, load: number): Wave {
  const rand = rng(Math.round(rpm) + load * 7);
  const cycle = 120 / rpm; // 흡입-압축-폭발-배기 = 두 바퀴
  const cycles = Math.max(6, Math.round(1.1 / cycle));
  const n = seconds(cycles * cycle);
  const gap = n / (cycles * 8);
  const pipes = [new Float32Array(n), new Float32Array(n)];
  const width = RATE * (0.00042 - 0.00022 * load);
  for (let k = 0; k < cycles * 8; k++) {
    const start = Math.floor((k + (rand() - 0.5) * 0.06) * gap + n);
    const amp = CYLINDERS[k % 8] * (1 + (rand() - 0.5) * (0.5 - 0.25 * load));
    const pipe = pipes[k % 2];
    for (let i = 0; i < width * 26; i++) {
      const u = i / width;
      const push = u * Math.exp(1 - u) + 0.3 * (u / 4) * Math.exp(1 - u / 4) - 0.2 * (u / 7) * Math.exp(1 - u / 7);
      pipe[(start + i) % n] += amp * (push + (rand() - 0.5) * (0.3 + 0.7 * load) * Math.exp(-u * 0.3));
    }
  }
  // 관 끝에서 되돌아온 압력파가 겹친다
  const echoed = pipes.map((x, p) => {
    const delay = seconds([0.0043, 0.0057][p]);
    const y = new Float32Array(n);
    let soft = 0;
    for (let i = 0; i < n * 3; i++) {
      soft += (y[(i - delay + n * 3) % n] - soft) * 0.45;
      y[i % n] = x[i % n] - soft * 0.55;
    }
    return y;
  });
  const raw = mix([echoed[0], 1], [echoed[1], 1]);
  const body = mix(
    [filter(raw, 'low', 1100 + load * 4900, 0.7, true), 1],
    [filter(raw, 'band', 120, 0.9, true), 0.9],
    [filter(raw, 'band', 1250, 1.3, true), 0.5 + 0.5 * load],
    [filter(raw, 'band', 2700, 1.6, true), 0.6 * load],
  );
  const clean = toRms(filter(body, 'high', 38, 0.7, true), 0.5 + load * 0.35);
  return toRms(clean, 0.22);
}

/** 타이어 비명: 음높이가 제각각 흔들리는 마찰음 몇 개와 고무 긁히는 소리 */
function squeal() {
  const n = seconds(2.4);
  const voices = [610, 742, 905, 1130, 1395].map((f, v) => {
    const sway = wander(n, 40 + v, [2, 3, 7, 11, 17]);
    const swell = wander(n, 60 + v, [1, 4, 5, 9]);
    const turns = Math.round((f * n) / RATE);
    return make(n, (_, i) => {
      const p = (TAU * turns * i) / n + sway(i) * 9;
      return (Math.sin(p) + 0.45 * Math.sin(2 * p) + 0.22 * Math.sin(3 * p)) * (0.55 + 0.45 * swell(i)) * (1 - v * 0.13);
    });
  });
  const rub = filter(noise(n, 71), 'band', 1150, 1.4, true);
  return toRms(mix(...voices.map((w) => [w, 0.3] as [Wave, number]), [rub, 1.5]), 0.2);
}

/** 알갱이가 튀는 바닥. size가 작을수록 눈처럼 곱고 무르다 */
function grains(seed: number, perSecond: number, size: number, tone: number) {
  const n = seconds(2);
  const rand = rng(seed);
  const out = new Float32Array(n);
  for (let k = 0; k < perSecond * 2; k++) {
    const at = Math.floor(rand() * n);
    const amp = rand() ** 3;
    const len = RATE * size * (0.4 + rand());
    for (let i = 0; i < len * 4; i++) out[(at + i) % n] += (rand() * 2 - 1) * amp * Math.exp(-i / len);
  }
  const bed = filter(noise(n, seed + 1), 'low', tone * 0.4, 0.7, true);
  return toRms(mix([filter(out, 'low', tone, 0.7, true), 1], [bed, 0.35]), 0.2);
}

/** 바람: 휘파람처럼 울리는 높이가 천천히 오르내린다 */
function gusts(seed: number, tones: number[], q: number, length: number) {
  const n = seconds(length);
  const base = noise(n, seed);
  const parts = tones.map((f, k) => {
    const swell = wander(n, seed + 5 + k, [1, 2, 3, 5]);
    return filter(base, 'band', f, q, true).map((v, i) => v * (0.5 + 0.5 * swell(i)) ** 1.5);
  });
  return toRms(mix(...parts.map((w) => [w, 1] as [Wave, number]), [filter(base, 'low', 180, 0.7, true), 0.5]), 0.16);
}

/** 밀려와 부서지고 물러나는 파도 두 번 */
function waves() {
  const n = seconds(11);
  const deep = filter(noise(n, 91), 'low', 420, 0.7, true);
  const foam = filter(noise(n, 92), 'band', 2300, 0.5, true);
  const surge = (i: number, at: number, rise: number, fall: number) => {
    const u = (((i / n - at) % 1) + 1) % 1;
    return u < rise ? (u / rise) ** 2 : Math.max(0, 1 - (u - rise) / fall) ** 2;
  };
  return toRms(make(n, (_, i) => {
    const a = surge(i, 0, 0.16, 0.42) + 0.7 * surge(i, 0.47, 0.2, 0.36);
    const b = surge(i, 0.08, 0.1, 0.5) + 0.7 * surge(i, 0.57, 0.12, 0.42);
    return deep[i] * (0.3 + a) * 2.2 + foam[i] * b * 0.8;
  }), 0.15);
}

/** 두드린 금속판의 어긋난 울림들 */
const PLATE = [212, 347, 561, 823, 1190, 1734, 2480, 3560];
const ring = (x: Wave, q: number, loop: boolean) => mix(...PLATE.map((f, k) => [filter(x, 'band', f, q, loop), 1 / (1 + k * 0.22)] as [Wave, number]));

function scrape() {
  const n = seconds(1.7);
  const chatter = wander(n, 101, [13, 22, 31, 47]);
  const grit = noise(n, 102).map((v, i) => v * (0.6 + 0.4 * chatter(i)));
  return toRms(mix([ring(grit, 9, true), 1], [filter(grit, 'high', 2600, 0.7, true), 0.12]), 0.2);
}

const thud = (n: number, from: number, to: number, decay: number) => {
  let phase = 0;
  return make(n, (t) => {
    phase += (TAU * (to + (from - to) * Math.exp(-t * 26))) / RATE;
    return Math.sin(phase) * Math.exp(-t / decay) * Math.min(1, t * 900);
  });
};
const burst = (n: number, seed: number, decay: number) => noise(n, seed).map((v, i) => v * Math.exp(-i / RATE / decay));

/** 가드레일에 부딪힘 */
function clang() {
  const n = seconds(1.1);
  return toPeak(mix([thud(n, 170, 52, 0.11), 0.9], [ring(burst(n, 111, 0.012), 34, false), 9], [filter(burst(n, 112, 0.05), 'low', 1500), 0.7]));
}

/** 차끼리 부딪힘: 둔탁하고 짧다 */
function crunch() {
  const n = seconds(0.5);
  return toPeak(mix([thud(n, 140, 58, 0.09), 1], [filter(burst(n, 121, 0.045), 'low', 1900), 1.1], [ring(burst(n, 122, 0.02), 7, false), 2.2]));
}

/** 변속하거나 페달을 뗄 때 배기구에서 터지는 소리 */
function pop() {
  const n = seconds(0.3);
  const hits = [0, 0.042, 0.071, 0.128].map((at, k) => {
    const b = burst(n, 131 + k, 0.007);
    return make(n, (_, i) => (i < seconds(at) ? 0 : b[i - seconds(at)] * (1 - k * 0.2)));
  });
  const all = mix(...hits.map((h) => [h, 1] as [Wave, number]));
  return toPeak(mix([filter(all, 'band', 190, 0.8), 1.6], [filter(all, 'low', 1300), 0.8]));
}

/** 높이가 움직이는 바람 소리. 부스트 점화와 복귀에 쓴다 */
function whoosh(length: number, from: number, to: number, seed: number) {
  const n = seconds(length);
  const src = noise(n, seed);
  let [low, band] = [0, 0];
  return toPeak(make(n, (_, i) => {
    const u = i / n;
    const f = 2 * Math.sin((Math.PI * from * (to / from) ** u) / RATE);
    low += f * band;
    band += f * (src[i] - low - 0.5 * band);
    return (band + low * 0.6) * Math.sin(Math.PI * u ** 0.45);
  }));
}

/** 종소리 같은 신호음. notes = [주파수, 시작 시각] */
function chime(notes: [number, number][], decay: number, bright = 0.35) {
  const n = seconds(Math.max(...notes.map(([, at]) => at)) + decay * 4.5);
  return toPeak(make(n, (t) =>
    notes.reduce((s, [f, at]) => {
      const u = t - at;
      if (u < 0) return s;
      const p = TAU * f * u;
      return s + Math.min(1, u * 300) * Math.exp(-u / decay) * (Math.sin(p) + bright * Math.sin(2 * p) * Math.exp(-u * 9) + bright * 0.6 * Math.sin(3 * p) * Math.exp(-u * 16));
    }, 0) * Math.min(1, (n / RATE - t) * 60)));
}

/** 엔진 소리를 만들어 두는 회전수. 사이는 두 소리를 섞고 재생 속도를 맞춘다.
 * 한 주기가 정수 샘플(120 × RATE / rpm)이라 오래 반복해도 서로 박자가 밀리지 않는다. */
export const ENGINE_RPM = [900, 2100, 3600, 5400, 7350];

export function synthesize() {
  return {
    engineOn: ENGINE_RPM.map((r) => engineLoop(r, 1)),
    engineOff: ENGINE_RPM.map((r) => engineLoop(r, 0)),
    loops: {
      waves: waves(),
      desertWind: gusts(81, [240, 390, 610], 3, 7),
      snowWind: gusts(85, [430, 760, 1180], 6, 7),
      roll: toRms(mix([filter(noise(seconds(2), 11), 'band', 170, 0.6, true), 1], [filter(noise(seconds(2), 12), 'band', 720, 0.7, true), 0.3]), 0.2),
      gravel: grains(21, 900, 0.0011, 4200),
      powder: grains(25, 2600, 0.0022, 2300),
      squeal: squeal(),
      air: toRms(mix([filter(noise(seconds(3), 31), 'band', 480, 0.5, true), 1], [filter(noise(seconds(3), 32), 'band', 1900, 0.6, true), 0.35]), 0.2),
      jet: toRms(mix([filter(noise(seconds(2), 35), 'band', 230, 0.8, true), 1.3], [filter(noise(seconds(2), 36), 'band', 1500, 0.6, true), 0.7]), 0.22),
      scrape: scrape(),
    },
    shots: {
      clang: clang(),
      crunch: crunch(),
      pop: pop(),
      ignite: whoosh(0.7, 260, 3400, 141),
      reset: whoosh(0.45, 2600, 320, 142),
      count: chime([[440, 0]], 0.11),
      go: chime([[880, 0], [1320, 0]], 0.28),
      lap: chime([[784, 0], [1175, 0.1]], 0.26),
      best: chime([[784, 0], [988, 0.09], [1319, 0.18]], 0.32),
      finish: chime([[523, 0], [659, 0.13], [784, 0.26], [1047, 0.42], [1319, 0.42]], 0.5),
      warn: chime([[330, 0], [330, 0.17]], 0.07, 0.9),
      tick: chime([[1250, 0]], 0.014),
      select: chime([[660, 0], [990, 0.055]], 0.05),
    },
  };
}
export type Bank = ReturnType<typeof synthesize>;
