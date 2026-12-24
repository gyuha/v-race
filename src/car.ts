import { CARS, CONFIG, type CarSpec } from './config';
import type { Track, TrackProjection } from './track';

export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  /** +1 = 왼쪽, -1 = 오른쪽 */
  steer: number;
  drift: boolean;
  boost: boolean;
}

export const NO_INPUT: CarInput = { throttle: 0, brake: 0, steer: 0, drift: false, boost: false };

const approach = (v: number, target: number, amount: number) =>
  v < target ? Math.min(v + amount, target) : Math.max(v - amount, target);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 아케이드 차량. 수평면에서만 움직이고 높이는 도로를 따른다. 전방 = (sin yaw, cos yaw) */
export class Car {
  x = 0;
  z = 0;
  y = 0;
  yaw = 0;
  vx = 0;
  vz = 0;
  yawRate = 0;
  steer = 0;
  /** 전방 속도 */
  forwardSpeed = 0;
  /** 이동 방향 대비 차체 각도. 양수 = 차체가 왼쪽을 향함 */
  slip = 0;
  /** 드리프트 방향. 0 = 드리프트 아님, 1 = 왼쪽, -1 = 오른쪽 */
  driftDir = 0;
  boostGauge = 0;
  boosting = false;
  offroad = false;
  /** 이번 step에서 벽에 부딪힌 속도 (없으면 0) */
  wallImpact = 0;
  /** 벽에 닿아 있음 */
  onWall = false;
  proj: TrackProjection = { s: 0, d: 0, index: 0 };
  /** 다른 차와 부딪힌 속도 (없으면 0) */
  carImpact = 0;
  private grip = CONFIG.car.grip;
  private readonly tune;

  constructor(private readonly track: Track, spec: CarSpec = CARS[0]) {
    this.tune = {
      car: { ...CONFIG.car, ...spec.car },
      drift: { ...CONFIG.drift, ...spec.drift },
      boost: { ...CONFIG.boost, ...spec.boost },
    };
    this.placeAt(-CONFIG.track.gridOffset);
  }

  get speed() {
    return Math.hypot(this.vx, this.vz);
  }

  /** 정방향으로 정지 상태로 놓는다. d = 중심선에서 오른쪽 거리. 부스트 게이지는 유지한다. */
  placeAt(s: number, d = 0) {
    const p = this.track.at(s);
    this.x = p.x - p.tz * d;
    this.y = p.y;
    this.z = p.z + p.tx * d;
    this.yaw = Math.atan2(p.tx, p.tz);
    this.vx = this.vz = this.yawRate = this.steer = this.forwardSpeed = this.slip = this.driftDir = 0;
    this.boosting = this.offroad = false;
    this.wallImpact = this.carImpact = 0;
    this.grip = this.tune.car.grip;
    this.proj = this.track.project(this.x, this.z);
  }

  step(input: CarInput, dt: number) {
    const { car: C, drift: D, boost: B } = this.tune;
    const O = CONFIG.offroad;
    this.wallImpact = this.carImpact = 0;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    let vf = this.vx * sin + this.vz * cos;
    let vr = -this.vx * cos + this.vz * sin; // 오른쪽으로 미끄러지는 속도
    const speed = Math.hypot(vf, vr);
    const pose = this.track.at(this.proj.s);
    this.offroad = Math.abs(this.proj.d) > this.track.halfWidth;

    // --- 조향 입력 ---
    const rate = input.steer === 0 || input.steer * this.steer < 0 ? C.steerOutRate : C.steerInRate;
    this.steer = approach(this.steer, input.steer, rate * dt);

    // --- 드리프트 상태 ---
    if (this.driftDir === 0) {
      if (input.drift && vf > D.minSpeed && Math.abs(this.steer) > D.minSteer) this.driftDir = Math.sign(this.steer);
    } else if (!input.drift || vf < D.minSpeed * 0.7) {
      this.driftDir = 0;
    }
    const drifting = this.driftDir !== 0;

    // --- 부스트 ---
    this.boosting = input.boost && this.boostGauge > 0 && vf > 0;
    if (this.boosting) {
      this.boostGauge = Math.max(0, this.boostGauge - dt / B.duration);
    } else if (drifting && !this.offroad && Math.abs(this.slip) > B.minSlip) {
      const quality = clamp(Math.abs(this.slip) / D.slipBase, 0.5, 1.4);
      this.boostGauge = Math.min(1, this.boostGauge + (quality * dt) / B.chargeTime);
    }

    // --- 전후 방향 ---
    let limit = this.boosting ? B.maxSpeed : C.maxSpeed;
    if (this.offroad) limit = this.boosting ? O.maxSpeed * 1.5 : O.maxSpeed;
    if (input.brake > 0) {
      vf = vf > 0.5 ? Math.max(0, vf - C.brake * input.brake * dt) : approach(vf, -C.reverseSpeed, C.reverseAccel * dt);
    } else if ((input.throttle > 0 || this.boosting) && vf < limit) {
      const power = C.accel * input.throttle + (this.boosting ? B.accel : 0);
      const fade = vf > 0 ? 1 - (vf / limit) ** 2 : 1.6;
      vf = Math.min(limit, vf + power * fade * dt);
    } else if (vf <= limit) {
      vf = approach(vf, 0, C.coastDrag * dt);
    }
    if (vf > limit) vf = Math.max(limit, vf - (this.offroad ? O.drag : C.overspeedDrag) * dt);
    const facing = sin * pose.tx + cos * pose.tz;
    if (speed > 1 || input.throttle > 0) vf -= 9.8 * C.slopeGravity * pose.grade * facing * dt;

    // --- 횡방향 접지력 ---
    this.grip = drifting ? D.grip : approach(this.grip, C.grip, C.gripRecovery * dt);
    const grip = this.grip * (this.offroad ? O.gripScale : 1);
    const before = Math.hypot(vf, vr);
    vr *= Math.exp(-grip * dt);
    const after = Math.hypot(vf, vr);
    if (after > 0.1) {
      const keep = 1 + (before / after - 1) * C.slideSpeedKeep;
      vf *= keep;
      vr *= keep;
    }
    this.slip = vf > 1 ? Math.atan2(vr, vf) : 0;

    // --- 차체 회전 ---
    let yawTarget: number;
    if (drifting) {
      const slipTarget = this.driftDir * D.slipBase + this.steer * D.slipRange;
      const pathTurn = grip * Math.sin(this.slip) * Math.cos(this.slip);
      yawTarget = pathTurn + (slipTarget - this.slip) * D.slipGain;
    } else {
      const angle = (this.steer * C.steerAngle) / (1 + (vf / C.steerFalloffSpeed) ** 2);
      yawTarget = (vf * Math.tan(angle)) / C.wheelBase;
    }
    this.yawRate += (yawTarget - this.yawRate) * (1 - Math.exp(-C.yawResponse * dt));

    // --- 적분 ---
    this.vx = vf * sin - vr * cos;
    this.vz = vf * cos + vr * sin;
    this.yaw += this.yawRate * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.settle();
  }

  /** 위치가 바뀐 뒤 벽 안쪽으로 되돌리고 트랙 좌표, 높이, 속도를 맞춘다 */
  settle() {
    this.proj = this.track.project(this.x, this.z, this.proj.index);
    this.collideWall();
    this.y = this.track.at(this.proj.s).y;
    this.forwardSpeed = this.vx * Math.sin(this.yaw) + this.vz * Math.cos(this.yaw);
  }

  private collideWall() {
    const { car: C, wall: W } = CONFIG;
    const pose = this.track.at(this.proj.s);
    const rel = this.yaw - Math.atan2(pose.tx, pose.tz);
    const extent = Math.abs(C.halfLength * Math.sin(rel)) + Math.abs(C.halfWidth * Math.cos(rel));
    const over = Math.abs(this.proj.d) - (this.track.wallOffset - extent);
    this.onWall = over > 0;
    if (over <= 0) return;

    // 바깥쪽 법선
    const side = Math.sign(this.proj.d);
    const nx = -pose.tz * side;
    const nz = pose.tx * side;
    this.x -= nx * over;
    this.z -= nz * over;
    this.proj = this.track.project(this.x, this.z, this.proj.index);

    const vn = this.vx * nx + this.vz * nz;
    if (vn <= 0) return;
    let vt = this.vx * pose.tx + this.vz * pose.tz;
    let bounce = 0;
    if (vn > 1.5) {
      this.wallImpact = vn;
      bounce = vn * W.restitution;
      vt *= W.tangentKeep;
      // 진행하던 쪽으로, 정면 충돌이면 차체가 향한 쪽으로 계속 나아간다
      const dir = Math.abs(vt) > 1 ? Math.sign(vt) : Math.cos(rel) >= 0 ? 1 : -1;
      if (Math.abs(vt) < W.minSpeed) vt = W.minSpeed * dir;
      const face = Math.cos(rel) >= 0 ? 1 : -1;
      const parallel = Math.atan2(pose.tx * face, pose.tz * face);
      const diff = Math.atan2(Math.sin(parallel - this.yaw), Math.cos(parallel - this.yaw));
      this.yaw += diff * W.alignRate;
      this.yawRate *= 0.3;
      this.grip = Math.min(this.grip, W.gripAfterHit); // 튕긴 속도가 접지력에 바로 지워지지 않게
      if (vn > 7) this.driftDir = 0;
    }
    this.vx = vt * pose.tx - bounce * nx;
    this.vz = vt * pose.tz - bounce * nz;
  }
}
