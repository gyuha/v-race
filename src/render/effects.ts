import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, Points, ShaderMaterial, Vector3 } from 'three';
import { rng } from './noise';
import { softPuff } from './textures';

const PUFFS = 260;
const SPARKS = 140;
const MARKS = 900;

/** 타이어 연기, 흙먼지, 충돌 불꽃, 스키드 마크. 모두 미리 할당해 재사용한다. */
export class Effects {
  readonly group = new Group();
  private readonly rand = rng(401);
  private readonly smoke = makePoints(PUFFS, false);
  private readonly sparks = makePoints(SPARKS, true);
  private readonly markGeo = new BufferGeometry();
  private markHead = 0;
  private readonly lastMark = new Map<number, Vector3>();

  constructor() {
    const pos = new BufferAttribute(new Float32Array(MARKS * 4 * 3), 3);
    const alpha = new BufferAttribute(new Float32Array(MARKS * 4 * 4), 4);
    const index: number[] = [];
    for (let i = 0; i < MARKS; i++) index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2);
    this.markGeo.setAttribute('position', pos);
    this.markGeo.setAttribute('color', alpha);
    this.markGeo.setIndex(index);
    const marks = new Mesh(
      this.markGeo,
      new MeshBasicMaterial({ color: 0x0a0a0a, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, side: 2 }),
    );
    marks.frustumCulled = false;
    this.group.add(marks, this.smoke.points, this.sparks.points);
  }

  puff(p: Vector3, velocity: Vector3, dust: boolean, strength: number) {
    const r = this.rand;
    this.smoke.spawn(
      p.x + (r() - 0.5) * 0.3,
      p.y + 0.12,
      p.z + (r() - 0.5) * 0.3,
      velocity.x * 0.22 + (r() - 0.5) * 1.6,
      0.7 + r() * 1.1,
      velocity.z * 0.22 + (r() - 0.5) * 1.6,
      0.75 + r() * 0.75,
      0.7 + r() * 0.5,
      dust ? DUST : SMOKE,
      strength * (dust ? 0.5 : 0.42),
    );
  }

  impact(p: Vector3, velocity: Vector3, strength: number) {
    const r = this.rand;
    for (let k = 0; k < Math.min(45, 8 + strength * 2.2); k++)
      this.sparks.spawn(
        p.x,
        p.y + 0.35 + r() * 0.35,
        p.z,
        velocity.x * (0.3 + r() * 0.6) + (r() - 0.5) * 7,
        1 + r() * 5,
        velocity.z * (0.3 + r() * 0.6) + (r() - 0.5) * 7,
        0.25 + r() * 0.45,
        0.07,
        SPARK,
        1,
      );
  }

  /** 바퀴(차마다 고유 번호)의 접지점에서 스키드 마크를 잇는다. strength 0이면 끊는다. */
  mark(wheel: number, p: Vector3, strength: number) {
    const last = this.lastMark.get(wheel);
    if (strength <= 0) {
      this.lastMark.delete(wheel);
      return;
    }
    if (!last) {
      this.lastMark.set(wheel, p.clone());
      return;
    }
    const dx = p.x - last.x;
    const dz = p.z - last.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.45) return;
    const nx = (-dz / len) * 0.12;
    const nz = (dx / len) * 0.12;
    const pos = this.markGeo.getAttribute('position') as BufferAttribute;
    const col = this.markGeo.getAttribute('color') as BufferAttribute;
    const b = this.markHead * 4;
    pos.setXYZ(b, last.x + nx, last.y + 0.018, last.z + nz);
    pos.setXYZ(b + 1, last.x - nx, last.y + 0.018, last.z - nz);
    pos.setXYZ(b + 2, p.x + nx, p.y + 0.018, p.z + nz);
    pos.setXYZ(b + 3, p.x - nx, p.y + 0.018, p.z - nz);
    for (let k = 0; k < 4; k++) col.setXYZW(b + k, 1, 1, 1, strength * 0.55);
    pos.needsUpdate = col.needsUpdate = true;
    this.markHead = (this.markHead + 1) % MARKS;
    last.copy(p);
  }

  /** 코스를 바꿀 때 스키드 마크를 지운다 */
  clear() {
    const col = this.markGeo.getAttribute('color') as BufferAttribute;
    (col.array as Float32Array).fill(0);
    col.needsUpdate = true;
    this.lastMark.clear();
  }

  update(dt: number, viewHeight: number, fov: number) {
    const scale = viewHeight / (2 * Math.tan((fov * Math.PI) / 360));
    this.smoke.update(dt, scale, 0.4, 2.6);
    this.sparks.update(dt, scale, -14, 0);
  }
}

const SMOKE = new Color(0.62, 0.61, 0.6);
const DUST = new Color(0.5, 0.42, 0.31);
const SPARK = new Color(14, 6.5, 1.6);

function makePoints(count: number, additive: boolean) {
  const geo = new BufferGeometry();
  const pos = new BufferAttribute(new Float32Array(count * 3), 3);
  const col = new BufferAttribute(new Float32Array(count * 4), 4);
  const size = new BufferAttribute(new Float32Array(count), 1);
  geo.setAttribute('position', pos);
  geo.setAttribute('tint', col);
  geo.setAttribute('size', size);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count);
  const span = new Float32Array(count).fill(1);
  const base = new Float32Array(count * 2); // 크기, 불투명도
  let head = 0;
  const mat = new ShaderMaterial({
    uniforms: { map: { value: softPuff() }, scale: { value: 1 } },
    vertexShader: `attribute vec4 tint; attribute float size; uniform float scale; varying vec4 vTint;
      void main() { vTint = tint; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv; gl_PointSize = size * scale / max(0.3, -mv.z); }`,
    fragmentShader: `uniform sampler2D map; varying vec4 vTint;
      void main() { float a = texture2D(map, gl_PointCoord).a * vTint.a; if (a < 0.003) discard; gl_FragColor = vec4(vTint.rgb, a); }`,
    transparent: true,
    depthWrite: false,
    blending: additive ? 2 : 1,
  });
  const points = new Points(geo, mat);
  points.frustumCulled = false;
  return {
    points,
    spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, ttl: number, s: number, c: Color, a: number) {
      pos.setXYZ(head, x, y, z);
      vel.set([vx, vy, vz], head * 3);
      life[head] = span[head] = ttl;
      base.set([s, a], head * 2);
      col.setXYZW(head, c.r, c.g, c.b, 0);
      head = (head + 1) % count;
    },
    update(dt: number, scale: number, lift: number, growth: number) {
      mat.uniforms.scale.value = scale;
      const drag = Math.exp(-1.8 * dt);
      for (let i = 0; i < count; i++) {
        if (life[i] <= 0) {
          size.setX(i, 0);
          continue;
        }
        life[i] -= dt;
        vel[i * 3] *= drag;
        vel[i * 3 + 2] *= drag;
        vel[i * 3 + 1] += lift * dt;
        pos.setXYZ(i, pos.getX(i) + vel[i * 3] * dt, pos.getY(i) + vel[i * 3 + 1] * dt, pos.getZ(i) + vel[i * 3 + 2] * dt);
        const t = 1 - Math.max(0, life[i] / span[i]);
        size.setX(i, base[i * 2] * (1 + growth * t));
        col.setW(i, base[i * 2 + 1] * Math.min(1, t * 9) * (1 - t) ** 1.4);
      }
      pos.needsUpdate = col.needsUpdate = size.needsUpdate = true;
    },
  };
}
