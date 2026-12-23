import {
  ACESFilmicToneMapping,
  DirectionalLight,
  Group,
  HalfFloatType,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type Color,
  type FogExp2,
  type Object3D,
  type PerspectiveCamera,
  type Texture,
} from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { Course } from '../courses';
import type { Track } from '../track';
import { AIR_GLSL, air } from './atmosphere';
import { coast } from './coast';
import { desert } from './desert';
import type { Dust } from './dust';
import { LandShadow } from './landShadow';
import { snow } from './snow';
import type { Vegetation } from './vegetation';

const SHADOW_HALF = 60;
const SKY_GAIN = 0.4;

/** 속도감용 방사형 흐림 + 비네트 */
const SpeedShader = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; varying vec2 vUv;
    void main() {
      vec2 c = vUv - vec2(0.5, 0.52);
      float r = length(c * vec2(1.25, 1.0));
      float k = amount * smoothstep(0.24, 0.8, r);
      vec3 sum = vec3(0.0);
      for (int i = 0; i < 10; i++) sum += texture2D(tDiffuse, vUv - c * k * (float(i) / 9.0)).rgb;
      // 태양 주변의 극단적인 밝기가 블룸으로 번져 화면을 덮지 않게 자른다
      gl_FragColor = vec4(min(sum / 10.0, vec3(5.0)) * (1.0 - 0.36 * smoothstep(0.42, 1.0, r)), 1.0);
    }`,
};

/** 코스마다 다른 하늘, 빛, 공기와 풍경을 만드는 방법 */
export interface Look {
  sun: { dir: Vector3; color: number; power: number };
  sky: { rayleigh: number; mie: number; mieG: number; cloudCoverage: number; cloudDensity: number };
  /** 환경광에 섞이는 지면 반사색 */
  ground: Color;
  fog: FogExp2;
  /** 낮게 깔린 먼지. 두께(m) 위로 갈수록 옅어진다 */
  haze?: { density: number; thickness: number; base: number; color: Color; glow: Color };
  shadow: { center: Vector3; half: number };
  /** 오래 걸리므로 단계마다 진행률(0..1)을 내놓고 쉰다 */
  build(renderer: WebGLRenderer, track: Track, time: { value: number }): Generator<number, Landscape>;
}

export interface Landscape {
  terrain: Mesh;
  /** 그림자를 드리우는 나머지 풍경 */
  solid: Object3D[];
  /** 바다, 먼지처럼 그림자를 드리우지 않는 것 */
  loose: Object3D[];
  vegetation: Vegetation;
  dust: Dust | null;
}

/** 만들어 둔 코스 하나. 다시 고르면 그대로 쓴다. */
interface Stage {
  look: Look;
  land: Landscape;
  root: Group;
  shadow: LandShadow;
  environment: Texture;
}

const LOOKS: Record<Course['id'], Look> = { coast, desert, snow };

export class World {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly speedPass = new ShaderPass(SpeedShader);
  private readonly sun = new DirectionalLight();
  private readonly sky = new Sky();
  private readonly time = { value: 0 };
  private readonly stages = new Map<Course['id'], Stage>();
  private stage!: Stage;

  constructor(private readonly camera: PerspectiveCamera, container: HTMLElement) {
    const { scene } = this;
    const renderer = (this.renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.62;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    container.append(renderer.domElement);

    // 직사광·지면 밝기에 맞춰 하늘의 휘도를 낮추고, 지평선 가까이에는 먼지를 덮는다
    const mat = this.sky.material;
    Object.assign(mat.uniforms, air);
    mat.fragmentShader = mat.fragmentShader
      .replace('void main() {', `${AIR_GLSL}\nvoid main() {`)
      .replace(
        '#include <tonemapping_fragment>',
        `gl_FragColor.rgb *= ${SKY_GAIN.toFixed(2)};
        if (uHaze.x > 0.0) gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(direction), hazeAmount(vec3(direction.x, max(direction.y, 0.0), direction.z) * 20000.0));
        #include <tonemapping_fragment>`,
      );
    this.sky.scale.setScalar(8000);
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    scene.environmentIntensity = 1.4;

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -SHADOW_HALF;
    cam.right = cam.top = SHADOW_HALF;
    cam.near = 1;
    cam.far = 420;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.bias = -0.0002;
    scene.add(this.sun, this.sun.target);

    const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(this.speedPass);
    this.composer.addPass(new UnrealBloomPass(new Vector2(1, 1), 0.05, 0.4, 2.2));
    this.composer.addPass(new OutputPass());

    const resize = () => {
      camera.aspect = innerWidth / innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(innerWidth, innerHeight);
      this.composer.setPixelRatio(renderer.getPixelRatio());
      this.composer.setSize(innerWidth, innerHeight);
    };
    addEventListener('resize', resize);
    resize();
  }

  /** 코스를 화면에 올린다. 처음 고른 코스는 이때 만들며, 단계마다 progress를 기다린다. */
  async show(course: Course, track: Track, progress: (done: number) => Promise<void>) {
    const look = LOOKS[course.id];
    this.sun.color.set(look.sun.color);
    this.sun.intensity = look.sun.power;
    this.scene.fog = look.fog;
    air.uSunDir.value.copy(look.sun.dir);
    air.uHaze.value.set(look.haze?.density ?? 0, 1 / (look.haze?.thickness ?? 1), look.haze?.base ?? 0);
    if (look.haze) {
      air.uHazeColor.value.copy(look.haze.color);
      air.uHazeGlow.value.copy(look.haze.glow);
    }
    const u = this.sky.material.uniforms;
    u.rayleigh.value = look.sky.rayleigh;
    u.mieCoefficient.value = look.sky.mie;
    u.mieDirectionalG.value = look.sky.mieG;
    u.cloudCoverage.value = look.sky.cloudCoverage;
    u.cloudDensity.value = look.sky.cloudDensity;
    u.sunPosition.value.copy(look.sun.dir);

    let stage = this.stages.get(course.id);
    if (!stage) {
      const job = this.build(look, track);
      let step = job.next();
      for (; !step.done; step = job.next()) await progress(step.value);
      this.stages.set(course.id, (stage = step.value));
    }
    for (const s of this.stages.values()) s.root.visible = s === stage;
    this.scene.environment = stage.environment;
    stage.shadow.use();
    this.stage = stage;
  }

  /** 바퀴가 일으키는 먼지나 눈가루. 날리지 않는 코스면 null */
  get dust() {
    return this.stage.land.dust;
  }

  private *build(look: Look, track: Track): Generator<number, Stage> {
    const { renderer, scene } = this;
    yield 0;
    // 하늘에서 얻는 환경광
    const envScene = new Scene();
    const ground = new Mesh(new SphereGeometry(50, 32, 16, 0, Math.PI * 2, Math.PI * 0.51, Math.PI * 0.49), new MeshBasicMaterial({ color: look.ground, side: 2 }));
    const u = this.sky.material.uniforms;
    u.showSunDisc.value = 0;
    envScene.add(this.sky, ground);
    const pmrem = new PMREMGenerator(renderer);
    const environment = pmrem.fromScene(envScene, 0, 0.1, 10000).texture;
    pmrem.dispose();
    u.showSunDisc.value = 1;
    scene.add(this.sky);

    const land = yield* look.build(renderer, track, this.time);
    yield 0.88;
    const root = new Group();
    root.add(land.terrain, ...land.solid);
    // 다른 코스와 차가 함께 찍히지 않도록 따로 떼어 놓고 그림자를 굽는다
    const alone = new Scene();
    alone.add(root);
    const shadow = new LandShadow(renderer, alone, look.sun.dir, look.shadow.center, look.shadow.half);
    LandShadow.apply(root);
    land.terrain.castShadow = false; // 지형 그림자는 구운 것으로 충분하다
    root.add(...land.loose);
    scene.add(root);
    return { look, land, root, shadow, environment };
  }

  /** focus: 그림자를 선명하게 그릴 중심 */
  render(focus: Vector3, blur: number, time: number) {
    this.time.value = time;
    this.sky.material.uniforms.time.value = time;
    this.speedPass.uniforms.amount.value = blur;
    // 그림자 텍셀 단위로 움직여 경계가 떨리지 않게 한다
    const snap = ((SHADOW_HALF * 2) / 2048) * 16;
    this.sun.target.position.set(Math.round(focus.x / snap) * snap, Math.round(focus.y / snap) * snap, Math.round(focus.z / snap) * snap);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.stage.look.sun.dir, 200);
    this.stage.land.vegetation.update(this.camera.position.x, this.camera.position.z);
    this.stage.land.dust?.update(this.camera);
    this.composer.render();
  }
}
