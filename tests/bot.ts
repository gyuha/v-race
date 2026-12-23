import type { CarInput } from '../src/car';
import type { Track } from '../src/track';

export interface BotView {
  x: number;
  z: number;
  yaw: number;
  slip: number;
  s: number;
  forwardSpeed: number;
  boostGauge: number;
  driftDir: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** 사람처럼 on/off 키만 쓰는 검증용 봇 */
export function botInput(track: Track, car: BotView, useDrift = true): CarInput {
  const v = Math.max(car.forwardSpeed, 5);
  const target = track.at(car.s + 7 + v * 0.42);
  const err = wrap(Math.atan2(target.x - car.x, target.z - car.z) - car.yaw);

  let allowed = 99;
  let sharp = 0;
  for (let a = 0; a < 90; a += 3) {
    const c = Math.abs(track.at(car.s + a).curvature);
    if (a < 14) sharp = Math.max(sharp, c);
    const corner = Math.sqrt(24 / Math.max(c, 0.001));
    allowed = Math.min(allowed, Math.sqrt(corner ** 2 + 2 * 24 * a));
  }
  // 드리프트 중에는 차체가 아니라 이동 방향을 목표에 맞춘다
  const pathErr = wrap(err + car.slip);
  const drift = useDrift && (car.driftDir ? sharp > 1 / 70 && pathErr * car.driftDir > -0.12 : sharp > 1 / 50 && Math.abs(err) > 0.12);
  const dead = 0.035;
  const aim = car.driftDir ? pathErr - car.driftDir * 0.12 : err;
  return {
    throttle: v < allowed ? 1 : 0,
    brake: v > allowed + 3 ? 1 : 0,
    steer: aim > dead ? 1 : aim < -dead ? -1 : 0,
    drift,
    boost: allowed > 60 && car.boostGauge > 0.3,
  };
}
