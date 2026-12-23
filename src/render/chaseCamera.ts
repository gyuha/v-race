import { PerspectiveCamera, Vector3 } from 'three';
import { CONFIG } from '../config';
import { smoothstep } from './noise';

export interface CameraTarget {
  x: number;
  y: number;
  z: number;
  yaw: number;
  slip: number;
  speed: number;
  /** 도로 경사 (차가 향한 방향 기준) */
  pitch: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class ChaseCamera {
  readonly camera = new PerspectiveCamera(CONFIG.camera.fovMin, 1, 0.2, 9000);
  private yaw = 0;
  private pitch = 0;
  private trauma = 0;
  private time = 0;
  private readonly look = new Vector3();

  /** 순간이동 직후 카메라를 바로 뒤에 붙인다 */
  snap(t: CameraTarget) {
    this.yaw = t.yaw;
    this.pitch = t.pitch;
  }

  shake(amount: number) {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  update(t: CameraTarget, dt: number) {
    const C = CONFIG.camera;
    const ease = (rate: number) => 1 - Math.exp(-rate * dt);
    // 이동 방향을 따라가서 드리프트 중 차체 옆면이 보인다. 저속에서는 차체 방향 기준.
    const follow = C.velocityFollow * smoothstep(4, 14, t.speed);
    this.yaw += wrap(t.yaw - t.slip * follow - this.yaw) * ease(C.yawLag);
    this.pitch += (t.pitch - this.pitch) * ease(4);

    const speed = Math.min(1, t.speed / CONFIG.boost.maxSpeed);
    const fov = C.fovMin + (C.fovMax - C.fovMin) * speed;
    this.camera.fov += (fov - this.camera.fov) * ease(C.fovLag);

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const { camera, look } = this;
    camera.position.set(t.x - sin * C.distance, t.y + C.height - this.pitch * C.distance, t.z - cos * C.distance);
    look.set(t.x + sin * C.lookAhead, t.y + C.lookHeight + this.pitch * C.lookAhead, t.z + cos * C.lookAhead);

    this.time += dt;
    this.trauma = Math.max(0, this.trauma - 1.8 * dt);
    const amp = this.trauma ** 2 * 0.35;
    camera.position.x += amp * Math.sin(this.time * 61);
    camera.position.y += amp * Math.sin(this.time * 73 + 1);
    camera.position.z += amp * Math.sin(this.time * 67 + 2);
    camera.lookAt(look);
    camera.filmOffset = 0;
    camera.updateProjectionMatrix();
  }

  /** 메뉴: 화면 오른쪽에 차를 두고 천천히 돈다 */
  showcase(t: CameraTarget, time: number) {
    const { camera, look } = this;
    const a = t.yaw + 2.45 + Math.sin(time * 0.16) * 0.75;
    camera.fov = 34;
    camera.position.set(t.x + Math.sin(a) * 8.2, t.y + 1.75, t.z + Math.cos(a) * 8.2);
    camera.lookAt(look.set(t.x, t.y + 0.75, t.z));
    camera.filmOffset = -8;
    camera.updateProjectionMatrix();
  }
}
