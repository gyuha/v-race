import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Car } from '../car';
import { CONFIG } from '../config';
import type { Track } from '../track';
import { buildCar } from './carModel';
import type { CameraTarget } from './chaseCamera';
import type { Dust } from './dust';
import type { Effects } from './effects';

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const snapshot = (car: Car) => ({ x: car.x, y: car.y, z: car.z, yaw: car.yaw, slip: car.slip, speed: car.speed, steer: car.steer });

const velocity = new Vector3();
const point = new Vector3();
const wheel = new Vector3();
const up = new Vector3();
const forward = new Vector3();
const right = new Vector3();
const basis = new Matrix4();

/** 물리 차량 한 대를 화면에 그린다: 보간, 차체 기울기, 바퀴, 연기와 자국 */
export class CarView {
  readonly model = buildCar();
  boostGlow = 0;
  private car!: Car;
  private track!: Track;
  private dust: Dust | null = null;
  private prev!: ReturnType<typeof snapshot>;
  private curr!: ReturnType<typeof snapshot>;
  private lastSpeed = 0;
  private distance = 0;
  private roll = 0;
  private pitch = 0;
  private braking = false;
  private readonly heading = new Quaternion();

  constructor(private readonly id: number, private readonly effects: Effects) {}

  /** dust: 먼지나 눈이 날리는 코스에서만 준다 */
  attach(car: Car, track: Track, dust: Dust | null) {
    this.car = car;
    this.track = track;
    this.dust = dust;
    this.roll = this.pitch = this.boostGlow = 0;
    this.braking = false;
    this.jump();
  }

  /** 순간이동: 이전 위치에서 보간하지 않는다 */
  jump() {
    this.prev = this.curr = snapshot(this.car);
    this.lastSpeed = this.car.forwardSpeed;
    for (const i of [0, 1]) this.effects.mark(this.id * 2 + i, wheel, 0);
  }

  /** 물리 step 직후 호출 */
  step(dt: number, near: boolean) {
    const { car, effects } = this;
    this.prev = this.curr;
    this.curr = snapshot(car);
    if (Math.hypot(this.curr.x - this.prev.x, this.curr.z - this.prev.z) > 5) this.jump();

    // 차체 기울기: 가속도의 반대쪽으로 쏠린다
    const accel = (car.forwardSpeed - this.lastSpeed) / dt;
    this.lastSpeed = car.forwardSpeed;
    this.pitch += (clamp(-accel / 34, -1, 1) * 0.04 - this.pitch) * 0.1;
    this.roll += (clamp((car.yawRate * car.forwardSpeed) / 28, -1, 1) * 0.05 - this.roll) * 0.12;
    this.braking = accel < -12;
    this.distance += car.forwardSpeed * dt;
    this.boostGlow += ((car.boosting ? 1 : 0) - this.boostGlow) * 0.2;

    if (!near) return;
    const pose = this.track.at(car.proj.s);
    velocity.set(car.vx, 0, car.vz);
    const slide = clamp((Math.abs(car.slip) - 0.13) * 2.6, 0, 1) * Math.min(1, car.speed / 14);
    const sin = Math.sin(car.yaw);
    const cos = Math.cos(car.yaw);
    for (const i of [0, 1]) {
      const side = i ? 0.8 : -0.8;
      const ox = cos * side - sin * 1.31;
      const oz = -sin * side - cos * 1.31;
      wheel.set(car.x + ox, car.y + pose.grade * (ox * pose.tx + oz * pose.tz), car.z + oz);
      effects.mark(this.id * 2 + i, wheel, car.offroad ? 0 : slide);
      if (this.dust) {
        // 노면에도 모래나 눈이 얇게 깔려 있어 빠르거나 미끄러지면 먼지가 인다
        const fast = clamp((car.speed - 12) / 40, 0, 1);
        const amount = car.offroad ? clamp((car.speed - 2) / 14, 0, 1) : Math.max(fast * 0.34, slide * 0.85);
        this.dust.wheel(this.id * 2 + i, wheel, velocity, amount);
      } else if (car.offroad && car.speed > 6) effects.puff(wheel, velocity, true, Math.min(1, car.speed / 22));
      else if (!car.offroad && slide > 0.1) effects.puff(wheel, velocity, false, slide);
    }
    if (car.wallImpact) {
      const side = Math.sign(car.proj.d) * 1.1;
      effects.impact(point.set(car.x - pose.tz * side, car.y, car.z + pose.tx * side), velocity, car.wallImpact);
    }
  }

  target(alpha: number): CameraTarget {
    const { prev, curr } = this;
    const pose = this.track.at(this.car.proj.s);
    const yaw = mix(prev.yaw, curr.yaw, alpha);
    return {
      x: mix(prev.x, curr.x, alpha),
      y: mix(prev.y, curr.y, alpha),
      z: mix(prev.z, curr.z, alpha),
      yaw,
      slip: mix(prev.slip, curr.slip, alpha),
      speed: mix(prev.speed, curr.speed, alpha),
      pitch: pose.grade * (Math.sin(yaw) * pose.tx + Math.cos(yaw) * pose.tz),
    };
  }

  render(alpha: number, now: number) {
    const v = this.target(alpha);
    const { root, body } = this.model;
    // 도로 경사에 맞춘 차체 자세
    const pose = this.track.at(this.car.proj.s);
    up.set(-pose.tx * pose.grade, 1, -pose.tz * pose.grade).normalize();
    forward.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
    right.crossVectors(up, forward).normalize();
    forward.crossVectors(right, up);
    root.position.set(v.x, v.y, v.z);
    root.quaternion.copy(this.heading.setFromRotationMatrix(basis.makeBasis(right, up, forward)));
    body.rotation.set(this.pitch, 0, this.roll);
    const slipSteer = this.car.driftDir ? -v.slip * 0.8 : 0; // 드리프트 중에는 카운터 스티어
    this.model.update({
      distance: this.distance,
      steer: clamp(mix(this.prev.steer, this.curr.steer, alpha) * 0.35 + slipSteer, -0.6, 0.6),
      braking: this.braking,
      boost: this.boostGlow,
      time: now,
    });
  }

  /** 다른 차와 부딪힌 자리에 불꽃을 튀긴다 */
  spark(other: Car) {
    const { car } = this;
    velocity.set((car.vx + other.vx) / 2, 0, (car.vz + other.vz) / 2);
    this.effects.impact(point.set((car.x + other.x) / 2, car.y, (car.z + other.z) / 2), velocity, car.carImpact);
  }
}

/** 이 거리보다 먼 차는 연기와 자국을 만들지 않는다. 날리는 먼지와 눈은 멀리서도 보인다. */
export const EFFECT_RANGE = 90;
export const DUST_RANGE = 260;
export const blurFor = (speed: number, glow: number) => 0.05 * Math.max(0, speed / CONFIG.car.maxSpeed - 0.55) + glow * 0.055;
