import type { Car, CarInput } from './car';
import { CONFIG, type Difficulty } from './config';
import type { Track } from './track';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** 상대 운전자. 플레이어와 같은 입력만 내고, 속도는 같은 차량 물리가 정한다. */
export class Driver {
  /** 지금 따라가는 차선 (중심선에서 오른쪽 거리) */
  private lane: number;
  private stuck = 0;

  /**
   * @param home 앞이 비었을 때 달리는 차선
   * @param pace 난이도에 곱하는 개인 실력 (약 0.95..1.05)
   */
  constructor(
    private readonly track: Track,
    private readonly car: Car,
    private readonly difficulty: Difficulty,
    private readonly home: number,
    private readonly pace: number,
  ) {
    this.lane = car.proj.d;
  }

  input(others: Car[], dt: number): CarInput {
    const { track, car } = this;
    const v = Math.max(5, car.forwardSpeed);

    // 코너 안쪽으로 붙는 주행선
    let bend = 0;
    for (let a = 5; a < 45; a += 8) bend += track.at(car.proj.s + a).curvature / 5;
    let lane = clamp(this.home - bend * 90, -4, 4);

    // 앞차가 길을 막으면 여유가 있는 쪽으로 비켜 간다
    let follow = Infinity;
    for (const o of others) {
      if (o === car) continue;
      const gap = track.delta(car.proj.s, o.proj.s);
      const closing = v - o.forwardSpeed;
      if (gap < -3 || gap > 12 + Math.max(0, closing) * 1.3) continue;
      if (Math.abs(o.proj.d - lane) < 2.7) {
        const left = o.proj.d - 2.8;
        const right = o.proj.d + 2.8;
        const useLeft = right > 4.8 || (left > -4.8 && Math.abs(left - car.proj.d) < Math.abs(right - car.proj.d));
        lane = clamp(useLeft ? left : right, -4.8, 4.8);
      }
      if (gap > 3 && gap < 9 && Math.abs(o.proj.d - car.proj.d) < 2) follow = Math.min(follow, o.forwardSpeed - 1 + (gap - 6));
    }
    this.lane += clamp(lane - this.lane, -4 * dt, 4 * dt);

    const p = track.at(car.proj.s + 6 + v * 0.38);
    const err = wrap(Math.atan2(p.x - p.tz * this.lane - car.x, p.z + p.tx * this.lane - car.z) - car.yaw);

    // 앞쪽 코너를 돌 수 있는 속도까지 미리 줄인다
    let target = CONFIG.car.maxSpeed * this.difficulty.topSpeed * this.pace;
    const grip = this.difficulty.cornerGrip * this.pace;
    for (let a = 0; a < 100; a += 4) {
      const corner = grip / Math.max(Math.abs(track.at(car.proj.s + a).curvature), 0.001);
      target = Math.min(target, Math.sqrt(corner + 2 * 20 * a));
    }
    target = Math.min(target, Math.max(8, follow));

    return {
      throttle: clamp((target - v) * 0.6 + 0.35, 0, 1),
      brake: clamp((v - target - 1) * 0.25, 0, 1),
      steer: clamp(err * 5, -1, 1),
      drift: false,
      boost: false,
    };
  }

  /** 뒤집힌 방향으로 밀리거나 멈춘 채 3초가 지나면 true */
  isStuck(dt: number): boolean {
    const p = this.track.at(this.car.proj.s);
    const along = this.car.vx * p.tx + this.car.vz * p.tz;
    this.stuck = along < 3 ? this.stuck + dt : 0;
    if (this.stuck < 3) return false;
    this.stuck = 0;
    return true;
  }
}
