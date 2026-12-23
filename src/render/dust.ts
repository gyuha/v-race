import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  FloatType,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  Points,
  RedFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  type IUniform,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { AIR_GLSL, air } from './atmosphere';
import { NOISE, renderOnce } from './bake';
import { LAND_SHADOW_GLSL, landUniforms } from './landShadow';
import { rng } from './noise';
import type { Land } from './terrain';

/** 바람이 부는 방향과 속도 (m/s). 출발 직선을 오른쪽 앞에서 왼쪽으로 가로지른다. */
export const WIND = new Vector3(-2.6, 0, -6.4);

const PLUME = 2600;
const SHEETS = 110;
const DEVIL = 150;

/** 매끈한 구름무늬. 네 채널에 서로 다른 무늬가 들어 있다. */
export const bakeWisps = (renderer: WebGLRenderer) =>
  renderOnce(renderer, 512, `${NOISE} void main() { gl_FragColor = vec4(fbm(vUv, 8.0, 1.0), fbm(vUv, 16.0, 21.0), fbm(vUv, 5.0, 41.0), fbm(vUv, 32.0, 61.0)); }`);

/** 뭉게뭉게한 먼지 덩이 4종. xy = 표면의 방향, z = 짙기, w = 흩어질 때 쓰는 잔무늬 */
const bakePuffs = (renderer: WebGLRenderer) =>
  renderOnce(
    renderer,
    1024,
    `${NOISE}
    vec2 puff(vec2 uv) {
      vec2 q = uv * 2.0, cell = floor(q), p = (fract(q) * 2.0 - 1.0) * 1.08;
      float id = cell.x + cell.y * 2.0;
      vec2 w = p + 0.34 * (vec2(fbm(uv, 10.0, id * 9.0 + 1.0), fbm(uv, 10.0, id * 9.0 + 2.0)) - 0.5) + 0.12 * (vec2(fbm(uv, 34.0, 3.0), fbm(uv, 34.0, 4.0)) - 0.5);
      float height = 0.0, dense = 0.0;
      for (int i = 0; i < 18; i++) {
        vec2 r = h2(vec2(float(i), id), 97.0, 5.0), s = h2(vec2(float(i), id), 97.0, 6.0);
        vec2 c = vec2(cos(r.x * 6.2832), sin(r.x * 6.2832)) * sqrt(r.y) * 0.58;
        float rad = 0.2 + 0.26 * s.x;
        float d = 1.0 - dot(w - c, w - c) / (rad * rad);
        if (d > 0.0) { height = max(height, sqrt(d) * rad + 0.25 * s.y); dense += d * d; }
      }
      float rim = smoothstep(1.0, 0.45, length(p) + (fbm(uv, 12.0, 8.0) - 0.5) * 0.5);
      return vec2(height, (1.0 - exp(-dense * 1.15)) * rim);
    }
    void main() {
      vec2 e = vec2(0.004, 0.0);
      vec2 c = puff(vUv);
      vec2 g = vec2(puff(vUv - e.xy).x - puff(vUv + e.xy).x, puff(vUv - e.yx).x - puff(vUv + e.yx).x) / (e.x * 4.0);
      vec3 n = normalize(vec3(g * 0.55 + (fract(vUv * 2.0) * 2.0 - 1.0) * 0.7, 1.0));
      gl_FragColor = vec4(n.xy * 0.5 + 0.5, c.y, fbm(vUv, 26.0, 50.0));
    }`,
  );

/** 바람 결을 따라 땅 위를 기어가는 모래. 지형과 노면 재질이 함께 쓴다. */
export const SAND_FLOW_GLSL = /* glsl */ `
  uniform sampler2D tWisp; uniform float uTime;
  float sandFlow(vec2 p) {
    const vec2 w = vec2(${WIND.x.toFixed(2)}, ${WIND.z.toFixed(2)}) / ${WIND.length().toFixed(3)};
    float v = dot(p, w), u = dot(p, vec2(-w.y, w.x));
    u += (texture2D(tWisp, vec2(u * 0.005, v * 0.006 - uTime * 0.012)).b - 0.5) * 16.0;
    float a = texture2D(tWisp, vec2(u * 0.1, v * 0.0062 - uTime * 0.062)).r;
    float b = texture2D(tWisp, vec2(u * 0.23 + 0.3, v * 0.015 - uTime * 0.19)).g;
    float gust = smoothstep(0.4, 0.6, texture2D(tWisp, p * 0.0031 - w * uTime * 0.02).b);
    return smoothstep(0.5, 0.72, a * 0.62 + b * 0.42) * gust;
  }`;

const VARYINGS = 'varying vec2 vUv; varying vec4 vDust; varying vec3 vPos; varying vec2 vGround; varying vec2 vTurn;';

const VERTEX = /* glsl */ `
  uniform float uTime; uniform vec3 uWind; uniform sampler2D tGround; uniform vec4 uArea;
  ${VARYINGS}
  ${LAND_SHADOW_GLSL}
  float groundAt(vec2 p) { return texture2D(tGround, (p - uArea.xy) / uArea.zw).r; }
  // vDust = 불투명도, 나이, 햇빛. near = 카메라에 이만큼 다가오면 사라진다
  void billboard(vec3 center, vec2 size, float turn, float alpha, float age, float variant, float ground, float soft, vec2 near) {
    vec4 mv = viewMatrix * vec4(center, 1.0);
    alpha *= smoothstep(near.x, near.y, -mv.z);
    if (alpha < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vTurn = vec2(cos(turn), sin(turn));
    vec2 o = mat2(vTurn.x, vTurn.y, -vTurn.y, vTurn.x) * position.xy * size;
    mv.xy += o;
    vPos = center + vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]) * o.x + vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]) * o.y;
    vUv = (position.xy + 0.5 + vec2(mod(variant, 2.0), floor(variant * 0.5))) * 0.5;
    vDust = vec4(alpha, age, landShadow(center + vec3(0.0, 0.6, 0.0)), 0.0);
    vGround = vec2(ground, soft);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D tPuff; uniform vec3 uAlbedo, uSunLight, uAmbient;
  ${VARYINGS}
  ${AIR_GLSL}
  void main() {
    vec4 t = texture2D(tPuff, vUv);
    // 나이가 들수록 옅은 곳부터 갈라지며 흩어진다
    float a = smoothstep(vDust.y * 0.32, vDust.y * 0.32 + 0.8, t.z * (0.72 + 0.56 * t.w)) * vDust.x;
    a *= smoothstep(-0.1 * vGround.y, vGround.y, vPos.y - vGround.x);
    if (a < 0.004) discard;
    vec2 n2 = t.xy * 2.0 - 1.0;
    n2 = mat2(vTurn.x, vTurn.y, -vTurn.y, vTurn.x) * n2;
    vec3 n = normalize(vec3(n2, 1.1)) * mat3(viewMatrix);
    vec3 ray = vPos - cameraPosition, dir = normalize(ray);
    float toward = max(dot(dir, uSunDir), 0.0);
    // 해를 등지면 덩이의 굴곡이, 마주 보면 옅은 가장자리가 빛난다
    float lit = max(dot(n, uSunDir) * 0.45 + 0.55, 0.0) * 0.8 + (0.12 + 1.5 * pow(toward, 5.0)) * (1.0 - 0.6 * t.z);
    vec3 col = uAlbedo * (uAmbient * (0.75 + 0.25 * n.y) + uSunLight * lit * vDust.z);
    gl_FragColor = vec4(mix(col, hazeColor(dir), hazeAmount(ray)), a);
  }`;

function quads(count: number) {
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0]), 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  g.instanceCount = count;
  return g;
}

export interface DustLook {
  /** 땅 높이를 읽어 둘 범위 (x, z, 폭, 깊이) */
  area: Vector4;
  /** 바퀴가 일으키는 먼지의 색 */
  plume: Color;
  sheet: { color: Color; alpha: number };
  /** 먼지에 닿는 햇빛과 하늘빛 */
  sun: Color;
  ambient: Color;
  devils?: { color: Color; at: Vector2[] };
  /** 떠다니는 알갱이 또는 눈송이. fall = 떨어지는 속도(m/s) */
  motes: { count: number; color: Color; size: number; fall: number; alpha: number };
}

/** 바람에 날리는 가루(사막의 먼지, 설산의 눈): 바퀴가 일으킨 것, 낮게 깔려 흐르는 것, 회오리, 떠다니는 알갱이 */
export class Dust {
  readonly group = new Group();
  private head = 0;
  private readonly plume = quads(PLUME);
  private readonly rand = rng(733);
  private readonly last = new Map<number, Vector3>();
  private readonly uEye = { value: new Vector3() };

  constructor(renderer: WebGLRenderer, land: Land, private readonly time: { value: number }, look: DustLook) {
    const { area } = look;
    const n = 512;
    const heights = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = land.at(area.x + ((i + 0.5) / n) * area.z, area.y + ((j + 0.5) / n) * area.w).y;
    const tGround = new DataTexture(heights, n, n, RedFormat, FloatType);
    tGround.minFilter = tGround.magFilter = LinearFilter;
    tGround.needsUpdate = true;

    const uniforms = (albedo: Color, puff: Texture): Record<string, IUniform> => ({
      ...landUniforms,
      ...air,
      uTime: time,
      uEye: this.uEye,
      uWind: { value: WIND },
      tGround: { value: tGround },
      uArea: { value: area },
      tPuff: { value: puff },
      uAlbedo: { value: albedo },
      uSunLight: { value: look.sun },
      uAmbient: { value: look.ambient },
    });
    const puffs = bakePuffs(renderer);
    const wisps = bakeWisps(renderer);
    const add = (geo: InstancedBufferGeometry, albedo: Color, header: string, main: string, order: number) => {
      const mat = new ShaderMaterial({
        uniforms: { ...uniforms(albedo, puffs), tWisp: { value: wisps } },
        vertexShader: `${VERTEX}\n${header}\nvoid main() { ${main} }`,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthWrite: false,
      });
      const m = new Mesh(geo, mat);
      m.frustumCulled = false;
      m.renderOrder = order;
      this.group.add(m);
    };

    // ---- 바퀴 먼지: 태어난 순간의 값만 저장하고 이후의 움직임은 셰이더가 계산한다
    for (const [name, size] of [['aPos', 3], ['aVel', 3], ['aInfo', 4], ['aLook', 3]] as const)
      this.plume.setAttribute(name, new InstancedBufferAttribute(new Float32Array(PLUME * size).fill(name === 'aInfo' ? -99 : 0), size));
    add(
      this.plume,
      look.plume,
      'attribute vec3 aPos, aVel; attribute vec4 aInfo; attribute vec3 aLook; // aInfo = 태어난 때, 수명, 크기, 짙기 / aLook = 난수, 종류, 땅 높이',
      `float t = uTime - aInfo.x, age = t / max(aInfo.y, 0.01);
      if (t < 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
      float glide = (1.0 - exp(-2.4 * t)) / 2.4;
      vec3 p = aPos + aVel * glide + uWind * (t - glide) * 0.55;
      p.y += t * 0.5 * (0.6 + aLook.x);
      p.xz += vec2(sin(aLook.x * 40.0 + t * 1.3), cos(aLook.x * 57.0 + t * 1.1)) * 0.35 * t;
      float size = aInfo.z * (1.0 + 5.4 * pow(age, 0.6));
      billboard(p, vec2(size), aLook.x * 6.28 + (aLook.x - 0.5) * t * 0.9, aInfo.w * min(1.0, t * 9.0) * pow(1.0 - age, 1.35), age, aLook.y, aLook.z, 0.25 + size * 0.22, vec2(1.2, 4.5));`,
      3,
    );

    // ---- 땅에 낮게 깔려 바람을 따라 흐르는 먼지. 카메라 둘레의 칸을 끝없이 돌려 쓴다
    const sheets = quads(SHEETS);
    const seeds = (count: number) => new InstancedBufferAttribute(Float32Array.from({ length: count * 4 }, () => this.rand()), 4);
    sheets.setAttribute('aSeed', seeds(SHEETS));
    add(
      sheets,
      look.sheet.color,
      'attribute vec4 aSeed; uniform vec3 uEye; uniform sampler2D tWisp;',
      `const float L = 190.0;
      vec2 home = aSeed.xy * L + uWind.xz * uTime * (0.75 + 0.5 * aSeed.z);
      vec2 p = uEye.xz + mod(home - uEye.xz, L) - L * 0.5;
      float away = length(p - uEye.xz);
      float gust = smoothstep(0.42, 0.62, texture2D(tWisp, p * 0.0031 - uWind.xz * uTime * 0.0029).b);
      float size = 9.0 + 13.0 * aSeed.w, ground = groundAt(p);
      billboard(vec3(p.x, ground + size * 0.13, p.y), vec2(size, size * 0.42), (aSeed.z - 0.5) * 0.24, ${look.sheet.alpha.toFixed(2)} * gust * smoothstep(95.0, 60.0, away), 0.25, floor(aSeed.w * 4.0), ground, 1.6, vec2(6.0, 20.0));`,
      1,
    );

    // ---- 회오리바람: 나선을 그리며 솟아오른다
    const devils = look.devils?.at ?? [];
    const spiral = quads(DEVIL * devils.length);
    spiral.setAttribute('aSeed', seeds(DEVIL * devils.length));
    spiral.setAttribute('aHome', new InstancedBufferAttribute(Float32Array.from({ length: DEVIL * devils.length * 2 }, (_, i) => devils[Math.floor(i / 2 / DEVIL)].getComponent(i % 2)), 2));
    if (look.devils) add(
      spiral,
      look.devils.color,
      'attribute vec4 aSeed; attribute vec2 aHome;',
      `float f = fract(aSeed.x + uTime * (0.07 + 0.03 * aSeed.w));
      float h = pow(f, 1.25), id = aHome.x * 0.13;
      vec2 c = aHome + vec2(sin(uTime * 0.11 + id), cos(uTime * 0.083 + id * 1.7)) * 22.0;
      float y = h * 34.0;
      c += vec2(sin(y * 0.09 + uTime * 0.7 + id), cos(y * 0.07 + uTime * 0.6)) * h * 3.2; // 기둥이 휘청인다
      float r = (0.9 + 4.4 * h + 2.6 * pow(1.0 - f, 9.0)) * (0.55 + 0.6 * aSeed.y);
      float a = aSeed.z * 6.283 + uTime * 5.2 / (0.55 + h * 1.6);
      float ground = groundAt(c);
      billboard(vec3(c.x + cos(a) * r, ground + 0.3 + y, c.y + sin(a) * r), vec2(3.4 + 8.5 * h + 3.0 * pow(1.0 - f, 6.0)), a, 0.5 * smoothstep(0.0, 0.05, f) * pow(1.0 - f, 0.9), f * 0.5, floor(aSeed.w * 4.0), ground, 1.2, vec2(4.0, 12.0));`,
      2,
    );

    // ---- 햇빛에 반짝이며 떠다니는 알갱이 또는 눈송이
    const { count, color, size, fall, alpha } = look.motes;
    const motes = new BufferGeometry();
    motes.setAttribute('position', new BufferAttribute(Float32Array.from({ length: count * 3 }, () => this.rand()), 3));
    const mote = new ShaderMaterial({
      uniforms: { ...air, uTime: time, uEye: this.uEye, uWind: { value: WIND }, uFall: { value: fall }, uTint: { value: color }, uScale: { value: renderer.getPixelRatio() * size } },
      vertexShader: `uniform float uTime, uScale, uFall; uniform vec3 uWind, uEye; varying float vA; varying vec3 vRay;
        void main() {
          const vec3 L = vec3(34.0, 9.0, 34.0);
          vec3 p = position * L + uWind * uTime * (0.6 + 0.6 * position.y) + vec3(sin(uTime * 1.7 + position.x * 60.0), sin(uTime * 1.1 + position.z * 60.0), 0.0) * 0.5;
          p.y -= uFall * uTime * (0.7 + 0.6 * position.x);
          p = uEye + mod(p - uEye, L) - L * 0.5;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          vRay = p - cameraPosition;
          vA = smoothstep(17.0, 8.0, -mv.z) * smoothstep(1.0, 3.0, -mv.z);
          gl_PointSize = uScale * (1.0 + 2.2 * position.y) * clamp(9.0 / -mv.z, 0.7, 2.2);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform vec3 uTint; varying float vA; varying vec3 vRay; ${AIR_GLSL}
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float toward = max(dot(normalize(vRay), uSunDir), 0.0);
          gl_FragColor = vec4(uTint * (0.7 + 2.2 * pow(toward, 6.0)), smoothstep(0.5, 0.1, d) * vA * (${alpha.toFixed(2)} + 0.4 * pow(toward, 4.0)));
        }`,
      transparent: true,
      depthWrite: false,
    });
    const cloud = new Points(motes, mote);
    cloud.frustumCulled = false;
    cloud.renderOrder = 4;
    this.group.add(cloud);
  }

  /** 바퀴 하나가 지나간 자리에 먼지를 일으킨다. amount 0..1, 1이면 모래밭을 달릴 때의 짙은 먼지 */
  wheel(id: number, p: Vector3, velocity: Vector3, amount: number) {
    const last = this.last.get(id);
    if (amount <= 0) return;
    // 시간이 아니라 달린 거리마다 만들어 속도와 상관없이 줄기가 이어지게 한다
    if (last && last.distanceToSquared(p) < (1.6 - 0.6 * amount) ** 2) return;
    this.last.set(id, (last ?? new Vector3()).copy(p));
    const r = this.rand;
    const speed = Math.hypot(velocity.x, velocity.z);
    const kick = 0.16 + 0.14 * r();
    this.write('aPos', [p.x + (r() - 0.5) * 0.4, p.y + 0.12, p.z + (r() - 0.5) * 0.4]);
    this.write('aVel', [velocity.x * kick + (r() - 0.5) * 2.4, (0.5 + r() * 1.1) * (0.5 + amount) * Math.min(1.4, speed / 25), velocity.z * kick + (r() - 0.5) * 2.4]);
    this.write('aInfo', [this.time.value, 1.3 + r() * 1.0 + amount * 1.9, 0.72 + amount * 0.35 + r() * 0.35, 0.05 + 0.56 * amount]);
    this.write('aLook', [r(), Math.floor(r() * 4), p.y]);
    this.head = (this.head + 1) % PLUME;
  }

  private write(name: string, v: number[]) {
    const a = this.plume.getAttribute(name) as InstancedBufferAttribute;
    a.set(v, this.head * a.itemSize);
    a.needsUpdate = true;
  }

  /** 레이스를 새로 시작할 때 이전 먼지를 지운다 */
  clear() {
    const info = this.plume.getAttribute('aInfo') as InstancedBufferAttribute;
    info.array.fill(-99);
    info.needsUpdate = true;
    this.last.clear();
  }

  update(camera: PerspectiveCamera) {
    this.uEye.value.copy(camera.position);
  }
}
