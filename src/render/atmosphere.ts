import { Color, Vector3 } from 'three';

/**
 * 공기 중 먼지: 낮은 곳일수록 짙고, 해를 향해 볼수록 환하게 빛난다.
 * 모든 재질이 같은 uniform을 공유하고, 코스를 바꿀 때 값만 바꾼다. uHaze.x = 0이면 꺼진다.
 */
export const air = {
  /** 지면에서의 농도(1/m), 1/두께(m), 기준 높이 */
  uHaze: { value: new Vector3() },
  uHazeColor: { value: new Color() },
  uHazeGlow: { value: new Color() },
  uSunDir: { value: new Vector3(0, 1, 0) },
};

export const AIR_GLSL = /* glsl */ `
  uniform vec3 uHaze, uHazeColor, uHazeGlow, uSunDir;
  vec3 hazeColor(vec3 dir) {
    float s = max(dot(dir, uSunDir), 0.0);
    return mix(uHazeColor, uHazeGlow, pow(s, 4.0) * 0.55 + pow(s, 24.0) * 0.45);
  }
  float hazeAmount(vec3 ray) {
    float dy = max(ray.y * uHaze.y, -20.0);
    float path = abs(dy) > 1e-3 ? (1.0 - exp(-dy)) / dy : 1.0;
    return 1.0 - exp(-uHaze.x * length(ray) * exp(-max(cameraPosition.y - uHaze.z, -20.0) * uHaze.y) * path);
  }`;
