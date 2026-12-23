import { Car, type CarInput } from './car';
import { CARS, CONFIG, RIVALS, type CarSpec, type Difficulty } from './config';
import { LapTracker } from './lap';
import { Driver } from './rival';
import type { Track } from './track';

export interface RaceOptions {
  spec: CarSpec;
  rivals: number;
  difficulty: Difficulty;
  laps: number;
}

export interface Entry {
  name: string;
  car: Car;
  lap: LapTracker;
  driver: Driver;
  /** 출발 신호부터 완주까지 걸린 시간 */
  finish: number | null;
}

/** 한 번의 레이스: 출발 대형, 카운트다운, 상대, 차끼리의 충돌, 순위 */
export class Race {
  readonly entries: Entry[];
  readonly player: Entry;
  countdown = CONFIG.race.countdown;
  /** 출발 신호 이후 시간 */
  time = 0;

  constructor(track: Track, readonly options: RaceOptions) {
    const { rivals, difficulty, spec } = options;
    // 플레이어는 맨 뒤에서 출발한다
    this.entries = Array.from({ length: rivals + 1 }, (_, i) => {
      const isPlayer = i === rivals;
      const car = new Car(track, isPlayer ? spec : CARS[0]);
      const side = rivals === 0 ? 0 : i % 2 ? 1 : -1;
      car.placeAt(-CONFIG.track.gridOffset - i * CONFIG.race.gridSpacing, side * CONFIG.race.gridSide);
      // 앞줄일수록 조금 빠르게 해서 대열이 자연스럽게 벌어진다
      const pace = 1.03 - 0.06 * (i / Math.max(1, rivals));
      return {
        name: isPlayer ? '나' : RIVALS[i].name,
        car,
        lap: new LapTracker(track, car.proj.s),
        driver: new Driver(track, car, difficulty, side * 1.8, pace),
        finish: null,
      };
    });
    this.player = this.entries[rivals];
  }

  get started() {
    return this.countdown <= 0;
  }

  /** 앞선 순서. 완주한 차는 완주 시각, 나머지는 진행 거리로 정한다. */
  get standings(): Entry[] {
    return [...this.entries].sort((a, b) => {
      if (a.finish !== null || b.finish !== null) return (a.finish ?? Infinity) - (b.finish ?? Infinity);
      return b.lap.progress - a.lap.progress;
    });
  }

  /** 출발선 또는 마지막 체크포인트로 되돌린다 */
  reset(e: Entry) {
    e.car.placeAt(e.lap.lastCheckpoint ?? -CONFIG.track.gridOffset);
    e.lap.teleport(e.car.proj.s);
  }

  /** 물리 step 한 번. 이번 step에 랩을 마친 참가자를 돌려준다. */
  step(playerInput: CarInput, dt: number): Entry[] {
    if (!this.started) {
      this.countdown -= dt;
      return [];
    }
    this.time += dt;
    const cars = this.entries.map((e) => e.car);
    for (const e of this.entries) {
      const auto = e !== this.player || e.finish !== null; // 완주한 뒤에는 플레이어 차도 스스로 달린다
      e.car.step(auto ? e.driver.input(cars, dt) : playerInput, dt);
      if (auto && e.driver.isStuck(dt)) this.reset(e);
    }
    collideCars(cars);

    const done: Entry[] = [];
    for (const e of this.entries) {
      if (!e.lap.update(e.car.proj.s, dt)) continue;
      done.push(e);
      if (e.lap.laps === this.options.laps) e.finish = this.time;
    }
    return done;
  }
}

/** 겹친 차를 밀어내고 부딪힌 방향의 속도를 주고받는다. */
export function collideCars(cars: Car[]) {
  const { radius, offset, restitution } = CONFIG.contact;
  for (let i = 0; i < cars.length; i++)
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i];
      const b = cars[j];
      if (Math.hypot(a.x - b.x, a.z - b.z) > 2 * (radius + offset)) continue;
      let depth = 0;
      let nx = 0;
      let nz = 0;
      for (const p of [offset, -offset])
        for (const q of [offset, -offset]) {
          const dx = b.x + Math.sin(b.yaw) * q - a.x - Math.sin(a.yaw) * p;
          const dz = b.z + Math.cos(b.yaw) * q - a.z - Math.cos(a.yaw) * p;
          const dist = Math.hypot(dx, dz);
          if (2 * radius - dist <= depth || dist < 1e-6) continue;
          depth = 2 * radius - dist;
          nx = dx / dist;
          nz = dz / dist;
        }
      if (depth <= 0) continue;
      const push = depth / 2;
      a.x -= nx * push;
      a.z -= nz * push;
      b.x += nx * push;
      b.z += nz * push;
      const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
      if (closing > 0) {
        const kick = (closing * (1 + restitution)) / 2;
        a.vx -= nx * kick;
        a.vz -= nz * kick;
        b.vx += nx * kick;
        b.vz += nz * kick;
        a.carImpact = Math.max(a.carImpact, closing);
        b.carImpact = Math.max(b.carImpact, closing);
      }
      a.settle();
      b.settle();
    }
}
