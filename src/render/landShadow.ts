import {
  DirectionalLight,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  ShaderChunk,
  type Object3D,
  type Texture,
  type Vector3,
  type WebGLRenderer,
} from 'three';
import { AIR_GLSL, air } from './atmosphere';

/** 지금 보이는 코스의 그림자. 모든 재질이 이 uniform을 함께 쓴다. */
export const landUniforms = { tLand: { value: null as Texture | null }, uLand: { value: new Matrix4() } };

export const LAND_SHADOW_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tLand; uniform mat4 uLand;
  float landShadow(vec3 wp) {
    vec3 p = (uLand * vec4(wp, 1.0)).xyz;
    if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
    float e = 0.9 / 4096.0, sum = 0.0;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) sum += texture(tLand, vec3(p.xy + vec2(x, y) * e, p.z - 0.00035));
    return sum / 9.0;
  }`;

/**
 * 풍경 전체의 그림자. 태양과 풍경이 움직이지 않으므로 시작할 때 한 번만 그려 두고 계속 쓴다.
 * 가까운 곳의 선명한 그림자(매 프레임)와 곱해진다.
 */
export class LandShadow {
  private readonly map: Texture;
  private readonly matrix = new Matrix4();
  /** 역광을 받는 잎이 쓰는 그림자 반영 햇빛 */
  static readonly sunVariable = 'gSunLight';

  constructor(renderer: WebGLRenderer, scene: Scene, sun: Vector3, center: Vector3, half: number, size = 4096) {
    const light = new DirectionalLight();
    light.castShadow = true;
    light.target.position.copy(center);
    light.position.copy(center).addScaledVector(sun, 1200);
    light.shadow.mapSize.set(size, size);
    const c = light.shadow.camera;
    c.left = c.bottom = -half;
    c.right = c.top = half;
    c.near = 10;
    c.far = 2600;
    scene.add(light, light.target);
    // 아무것도 보지 않는 카메라로 그려 그림자 패스만 실행한다
    const nowhere = new PerspectiveCamera(1, 1, 0.1, 0.2);
    nowhere.position.set(0, 9000, 0);
    nowhere.lookAt(0, 20000, 1);
    nowhere.updateMatrixWorld();
    renderer.render(scene, nowhere);
    this.map = light.shadow.map!.depthTexture!;
    this.matrix.copy(light.shadow.matrix);
    light.shadow.map = null; // 텍스처는 계속 쓰므로 해제하지 않는다
    scene.remove(light, light.target);
  }

  /** 이 코스의 그림자를 쓴다 */
  use() {
    landUniforms.tLand.value = this.map;
    landUniforms.uLand.value = this.matrix;
  }

  /** root 아래 모든 조명 재질이 구운 그림자와 공기 중 먼지를 받게 한다 */
  static apply(root: Object3D) {
    const seen = new Set<MeshStandardMaterial>();
    root.traverse((o) => {
      const m = (o as Mesh).material;
      if (m instanceof MeshStandardMaterial) seen.add(m);
    });
    for (const m of seen) LandShadow.patch(m);
  }

  private static patch(m: MeshStandardMaterial) {
    if (m.userData.landShadow) return;
    m.userData.landShadow = true;
    const inner = m.onBeforeCompile.bind(m);
    const key = m.customProgramCacheKey();
    m.onBeforeCompile = (s, renderer) => {
      inner(s, renderer);
      Object.assign(s.uniforms, landUniforms, air);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLandPos;').replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 landPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          landPos = instanceMatrix * landPos;
        #endif
        vLandPos = (modelMatrix * landPos).xyz;`,
      );
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vLandPos; vec3 gSunLight = vec3(0.0);
          ${LAND_SHADOW_GLSL}
          ${AIR_GLSL}`,
        )
        .replace(
          '#include <fog_fragment>',
          `if (uHaze.x > 0.0) {
            vec3 ray = vLandPos - cameraPosition;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(normalize(ray)), hazeAmount(ray));
          } else {
            #include <fog_fragment>
          }`,
        )
        .replace(
          '#include <lights_fragment_begin>',
          ShaderChunk.lights_fragment_begin.replace(
            'vDirectionalShadowCoord[ i ] ) : 1.0;',
            'vDirectionalShadowCoord[ i ] ) : 1.0;\n\t\tdirectLight.color *= landShadow(vLandPos); gSunLight = directLight.color;',
          ),
        );
    };
    m.customProgramCacheKey = () => `${key}|land`;
  }
}
