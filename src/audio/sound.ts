import type { Camera } from 'three';
import { Vector3 } from 'three';
import type { Car } from '../car';
import type { Course } from '../courses';
import type { Race } from '../race';
import { Gearbox, IDLE } from './gearbox';
import { ENGINE_RPM, RATE, synthesize, type Bank } from './synth';

type Loop = keyof Bank['loops'];
export type Shot = keyof Bank['shots'];

/** 코스마다 다른 소리: 환경음, 길 밖의 바닥, 타이어 비명의 크기, 노면에서 가루가 밀리는 소리 */
const SCENES: Record<Course['id'], { ambience: Loop; level: number; ground: Loop; squeal: number; powder: number }> = {
  coast: { ambience: 'waves', level: 0.3, ground: 'gravel', squeal: 1, powder: 0 },
  desert: { ambience: 'desertWind', level: 0.26, ground: 'gravel', squeal: 0.6, powder: 0.3 },
  snow: { ambience: 'snowWind', level: 0.22, ground: 'powder', squeal: 0.12, powder: 0.9 },
};

/** 화면별 게임 소리의 크기 */
const LEVEL = { loading: 0, menu: 0.45, race: 1, pause: 0, results: 0.45 };
const VOLUME = 0.55;
const MUTE_KEY = 'v-race.mute';
/** 상대 차에는 엔진 소리를 두 개만 쓴다 (ENGINE_RPM의 번호) */
const RIVAL_RPM = [1, 3];
/** 소리의 속도 (m/s) */
const AIR = 343;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** 켜 놓고 크기와 재생 속도만 바꾸는 반복음 */
interface Voice {
  gain: AudioParam;
  rate: AudioParam;
}

interface Rival {
  engine: Voice[];
  tone: AudioParam;
  gain: AudioParam;
  pan: AudioParam;
  box: Gearbox;
}

/** 브라우저는 첫 입력 전에 소리를 막으므로, 파형만 먼저 만들고 나머지는 첫 입력 때 준비한다. */
export class Sound {
  muted = localStorage.getItem(MUTE_KEY) === '1';
  private readonly bank = synthesize();
  private mixer: Mixer | null = null;

  constructor() {
    const wake = () => {
      this.mixer ??= new Mixer(this.bank, this.muted);
      if (!document.hidden) void this.mixer.ctx.resume();
    };
    addEventListener('pointerup', wake, true);
    addEventListener('keydown', wake, true);
    // 가려진 탭에서는 화면이 멈추므로 엔진 소리도 멈춘다
    document.addEventListener('visibilitychange', () => void (document.hidden ? this.mixer?.ctx.suspend() : this.mixer?.ctx.resume()));
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    this.mixer?.mute(this.muted);
  }

  play(shot: Shot, gain = 1, rate = 1) {
    this.mixer?.play(shot, gain, rate);
  }

  /** 매 프레임: 지금 화면과 차들의 상태를 소리에 옮긴다. throttle: 플레이어의 가속 페달 */
  update(mode: keyof typeof LEVEL, course: Course['id'], race: Race | undefined, throttle: number, camera: Camera, dt: number) {
    this.mixer?.update(mode, course, race, throttle, camera, dt);
  }
}

class Mixer {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' });
  private readonly master = this.ctx.createGain();
  private readonly limiter = this.ctx.createDynamicsCompressor();
  /** 게임 속 소리. 일시정지하면 이것만 줄인다 */
  private readonly game = this.ctx.createGain();
  private readonly loops: Record<Loop, Voice>;
  private readonly shots: Record<Shot, AudioBuffer>;
  private readonly on: Voice[];
  private readonly off: Voice[];
  private readonly airTone: AudioParam;
  private readonly rivals: Rival[] = [];
  private readonly lastPlayed = new Map<Shot, number>();
  private readonly speeds = new WeakMap<Car, number>();
  private box = new Gearbox();
  private car: Car | null = null;
  private boosting = false;
  private load = 0;

  constructor(private readonly bank: Bank, muted: boolean) {
    const { ctx, master, game } = this;
    // 여러 소리가 겹쳐도 넘치지 않게 누른다
    const { limiter } = this;
    limiter.threshold.value = -12;
    limiter.knee.value = 10;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.16;
    master.connect(limiter).connect(ctx.destination);
    master.gain.value = muted ? 0 : VOLUME;
    game.gain.value = 0;
    game.connect(master);

    const engine = ctx.createGain();
    engine.connect(game);
    this.on = this.engine(this.bank.engineOn, ENGINE_RPM, engine);
    this.off = this.engine(this.bank.engineOff, ENGINE_RPM, engine);
    const air = ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.connect(game);
    this.airTone = air.frequency;
    this.loops = Object.fromEntries(Object.entries(this.bank.loops).map(([k, w]) => [k, this.loop(w, k === 'air' ? air : game)])) as Record<Loop, Voice>;
    this.shots = Object.fromEntries(Object.entries(this.bank.shots).map(([k, w]) => [k, this.buffer(w)])) as Record<Shot, AudioBuffer>;
  }

  private buffer(wave: Float32Array<ArrayBuffer>) {
    const b = this.ctx.createBuffer(1, wave.length, RATE);
    b.copyToChannel(wave, 0);
    return b;
  }

  /** 한 엔진의 소리들은 같은 순간에 같은 박자로 시작해야 섞었을 때 하나로 들린다 */
  private engine(waves: Float32Array<ArrayBuffer>[], grid: number[], out: AudioNode) {
    const at = this.ctx.currentTime + 0.1;
    return waves.map((w, i) => this.loop(w, out, IDLE / grid[i], at));
  }

  private loop(wave: Float32Array<ArrayBuffer>, out: AudioNode, rate = 1, at = 0): Voice {
    const src = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    src.buffer = this.buffer(wave);
    src.loop = true;
    src.playbackRate.value = rate;
    gain.gain.value = 0;
    src.connect(gain).connect(out);
    src.start(at);
    return { gain: gain.gain, rate: src.playbackRate };
  }

  /** 매 프레임 바뀌는 값을 계단 없이 따라가게 한다 */
  private ease(p: AudioParam, value: number, time = 0.03) {
    p.setTargetAtTime(value, this.ctx.currentTime, time);
  }

  mute(muted: boolean) {
    this.ease(this.master.gain, muted ? 0 : VOLUME);
  }

  play(shot: Shot, gain: number, rate: number) {
    const { ctx } = this;
    const now = ctx.currentTime;
    if (now - (this.lastPlayed.get(shot) ?? -1) < 0.09) return;
    this.lastPlayed.set(shot, now);
    const src = ctx.createBufferSource();
    const g = ctx.createGain();
    src.buffer = this.shots[shot];
    src.playbackRate.value = rate;
    g.gain.value = gain;
    src.connect(g).connect(this.master);
    src.start();
  }

  /** 회전수 양옆의 두 소리를 섞는다. 재생 속도의 비가 늘 같아서 폭발 박자가 어긋나지 않는다. */
  private rev(voices: Voice[], grid: number[], rpm: number, gain: number, pitch = 1) {
    let k = 0;
    while (k < grid.length - 2 && rpm > grid[k + 1]) k++;
    const u = clamp((rpm - grid[k]) / (grid[k + 1] - grid[k]));
    voices.forEach((v, i) => {
      this.ease(v.rate, (rpm / grid[i]) * pitch);
      this.ease(v.gain, gain * (i === k ? 1 - u : i === k + 1 ? u : 0));
    });
  }

  private rival(i: number): Rival {
    if (this.rivals[i]) return this.rivals[i];
    const { ctx } = this;
    const tone = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    tone.type = 'lowpass';
    gain.gain.value = 0;
    tone.connect(gain).connect(pan).connect(this.game);
    const engine = this.engine(RIVAL_RPM.map((k) => this.bank.engineOn[k]), RIVAL_RPM.map((k) => ENGINE_RPM[k]), tone);
    return (this.rivals[i] = { engine, tone: tone.frequency, gain: gain.gain, pan: pan.pan, box: new Gearbox() });
  }

  update(mode: keyof typeof LEVEL, course: Course['id'], race: Race | undefined, throttle: number, camera: Camera, dt: number) {
    this.ease(this.game.gain, LEVEL[mode], 0.08);
    if (!race || LEVEL[mode] === 0) return;
    const { car, finish } = race.player;
    const scene = SCENES[course];
    if (car !== this.car) {
      this.car = car;
      this.box = new Gearbox();
      for (const r of this.rivals) r.box = new Gearbox();
      this.boosting = false;
    }

    /** 스스로 달리는 차의 페달: 속도가 줄지 않으면 밟고 있는 것으로 본다 */
    const pedal = (c: Car) => {
      const slower = c.speed < (this.speeds.get(c) ?? 0) - 6 * dt;
      this.speeds.set(c, c.speed);
      return slower || c.speed < 0.5 ? 0 : 1;
    };

    // ---- 내 차의 엔진
    const { speed } = car;
    const slide = clamp((Math.abs(car.slip) - 0.13) * 2.6) * clamp(speed / 14);
    const press = mode === 'menu' ? 0 : finish !== null ? pedal(car) : car.boosting ? 1 : throttle;
    const { box } = this;
    const up = box.step(speed, press, slide, !race.started, dt);
    if ((up || (this.load > 0.6 && press === 0)) && box.rpm > 4600) this.play('pop', 0.12 + Math.random() * 0.1, 0.85 + Math.random() * 0.3);
    this.load = press;
    this.rev(this.on, ENGINE_RPM, box.rpm, (0.24 + 0.2 * (box.rpm / 7500)) * box.load);
    this.rev(this.off, ENGINE_RPM, box.rpm, (0.2 + 0.06 * (box.rpm / 7500)) * (1 - box.load));

    // ---- 타이어, 노면, 바람
    const { loops } = this;
    const road = car.offroad ? 0 : 1;
    const set = (k: Loop, gain: number, rate = 1) => {
      this.ease(loops[k].gain, gain);
      this.ease(loops[k].rate, rate);
    };
    const fast = clamp(speed / 52, 0, 1.3);
    set('squeal', slide * road * scene.squeal * 0.3, 0.86 + 0.22 * fast + 0.1 * slide);
    set('roll', fast * road * 0.17, 0.7 + 0.5 * fast);
    const dirt = car.offroad ? clamp(speed / 16) * 0.4 : 0;
    const dusting = road * scene.powder * (0.1 * fast + 0.28 * slide);
    set('gravel', scene.ground === 'gravel' ? dirt : 0, 0.7 + 0.5 * fast);
    set('powder', (scene.ground === 'powder' ? dirt : 0) + dusting, 0.75 + 0.45 * fast);
    set('air', fast ** 2 * 0.2);
    this.ease(this.airTone, 500 + 3800 * fast);
    set('scrape', car.onWall ? clamp(speed / 30) * 0.25 : 0, 0.8 + 0.4 * fast);

    // ---- 부스트
    if (car.boosting && !this.boosting) this.play('ignite', 0.32, 1);
    this.boosting = car.boosting;
    set('jet', car.boosting ? 0.34 : 0, 0.9 + 0.3 * fast);

    // ---- 코스의 환경음
    for (const k of ['waves', 'desertWind', 'snowWind'] as const) this.ease(loops[k].gain, k === scene.ambience ? scene.level : 0, 0.3);

    // ---- 상대의 엔진: 거리, 좌우, 다가오고 멀어질 때의 음높이
    const others = race.entries.filter((e) => e !== race.player);
    camera.getWorldPosition(ear);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    others.forEach(({ car: c }, i) => {
      const r = this.rival(i);
      const [dx, dz] = [c.x - ear.x, c.z - ear.z];
      const dist = Math.max(3, Math.hypot(dx, dz));
      const away = ((c.vx - car.vx) * dx + (c.vz - car.vz) * dz) / dist;
      r.box.step(c.speed, race.started ? pedal(c) : 0, 0, !race.started, dt);
      const pitch = (AIR / (AIR + clamp(away, -60, 60))) * (0.9 + 0.035 * i); // 차마다 조금씩 다른 소리
      this.rev(r.engine, RIVAL_RPM.map((k) => ENGINE_RPM[k]), r.box.rpm, 1, pitch);
      this.ease(r.gain, (0.45 + 0.55 * r.box.load) * 0.3 * Math.min(1, (7 / dist) ** 1.25));
      this.ease(r.tone, 500 + 6500 * Math.exp(-dist / 45));
      this.ease(r.pan, clamp((dx * right.x + dz * right.z) / dist, -1, 1) * 0.75);
    });
    for (const r of this.rivals.slice(others.length)) this.ease(r.gain, 0);
  }
}
const ear = new Vector3();
const right = new Vector3();
