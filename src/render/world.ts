import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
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
  type PerspectiveCamera,
} from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { Track } from '../track';
import { bakeSurface } from './bake';
import { LandShadow } from './landShadow';
import { buildRoad } from './road';
import { buildScenery } from './scenery';
import { buildSea, buildTerrain, Land } from './terrain';
import { buildVegetation, type Vegetation } from './vegetation';

const SUN = new Vector3(-0.42, 0.46, 0.78).normalize();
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

export class World {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly speedPass = new ShaderPass(SpeedShader);
  private readonly sun = new DirectionalLight(0xffe2bd, 6);
  private readonly sky = new Sky();
  private readonly seaTime: { value: number };
  private readonly vegetation: Vegetation;
  /** 풍경이 드리우는 그림자. 차처럼 나중에 더하는 물체에도 적용한다. */
  readonly landShadow: LandShadow;

  constructor(track: Track, private readonly camera: PerspectiveCamera, container: HTMLElement) {
    const { scene } = this;
    const renderer = (this.renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.62;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    container.append(renderer.domElement);

    // 하늘과, 하늘에서 얻는 환경광
    const u = this.sky.material.uniforms;
    u.rayleigh.value = 1.3;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.78;
    u.cloudCoverage.value = 0.42;
    u.cloudDensity.value = 0.45;
    u.sunPosition.value.copy(SUN);
    // 직사광·지면 밝기에 맞춰 하늘의 휘도를 낮춘다
    this.sky.material.fragmentShader = this.sky.material.fragmentShader.replace(
      '#include <tonemapping_fragment>',
      `gl_FragColor.rgb *= ${SKY_GAIN.toFixed(2)};\n#include <tonemapping_fragment>`,
    );
    this.sky.scale.setScalar(8000);
    this.sky.frustumCulled = false;
    const envScene = new Scene();
    const ground = new Mesh(new SphereGeometry(50, 32, 16, 0, Math.PI * 2, Math.PI * 0.51, Math.PI * 0.49), new MeshBasicMaterial({ color: new Color(0.16, 0.15, 0.12), side: 2 }));
    u.showSunDisc.value = 0;
    envScene.add(this.sky, ground);
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 10000).texture;
    scene.environmentIntensity = 1.4;
    pmrem.dispose();
    u.showSunDisc.value = 1;
    scene.add(this.sky);
    scene.fog = new FogExp2(new Color(0.5, 0.6, 0.72), 0.00042);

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

    const surfaces = {
      rock: bakeSurface(renderer, 'rock', 9),
      grass: bakeSurface(renderer, 'grass', 5),
      litter: bakeSurface(renderer, 'litter', 5),
      gravel: bakeSurface(renderer, 'gravel', 7),
    };
    const land = new Land(track);
    const sea = buildSea(land);
    this.seaTime = sea.time;
    this.vegetation = buildVegetation(renderer, track, land, surfaces, sea.time);
    const terrain = buildTerrain(land, surfaces);
    const world = [terrain, buildRoad(track, surfaces), buildScenery(track, land, surfaces), this.vegetation.group];
    scene.add(...world);
    this.landShadow = new LandShadow(renderer, scene, SUN, new Vector3(30, 0, -170), 560);
    for (const o of world) this.landShadow.apply(o);
    terrain.castShadow = false; // 지형 그림자는 구운 것으로 충분하다
    scene.add(sea.mesh);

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

  /** focus: 그림자를 선명하게 그릴 중심 */
  render(focus: Vector3, blur: number, time: number) {
    this.seaTime.value = time;
    this.sky.material.uniforms.time.value = time;
    this.speedPass.uniforms.amount.value = blur;
    // 그림자 텍셀 단위로 움직여 경계가 떨리지 않게 한다
    const snap = ((SHADOW_HALF * 2) / 2048) * 16;
    this.sun.target.position.set(Math.round(focus.x / snap) * snap, Math.round(focus.y / snap) * snap, Math.round(focus.z / snap) * snap);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN, 200);
    this.vegetation.update(this.camera.position.x, this.camera.position.z);
    this.composer.render();
  }
}
