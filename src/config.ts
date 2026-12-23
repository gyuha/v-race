/** 주행·트랙·카메라 튜닝 값. 단위: m, s, rad (따로 적힌 것 제외) */
export const CONFIG = {
  /** 고정 물리 timestep */
  physicsHz: 60,

  car: {
    // 최고속도 / 가속
    maxSpeed: 52, // 187 km/h
    accel: 16,
    brake: 34,
    coastDrag: 4,
    reverseSpeed: 11,
    reverseAccel: 12,
    /** 제한 속도를 넘었을 때(부스트 종료 직후) 줄어드는 정도 */
    overspeedDrag: 9,
    /** 경사가 속도에 주는 영향 (1 = 실제 중력) */
    slopeGravity: 0.9,

    // 조향: 실제 조향각 = steerAngle / (1 + (속도 / steerFalloffSpeed)^2)
    steerAngle: 0.55,
    steerFalloffSpeed: 12,
    steerInRate: 6,
    steerOutRate: 10,
    yawResponse: 11,
    wheelBase: 2.65,

    // 횡방향 접지력: 옆으로 미끄러지는 속도가 줄어드는 비율 (1/s)
    grip: 9,
    /** 드리프트가 끝난 뒤 접지력이 돌아오는 속도 (1/s) */
    gripRecovery: 5,
    /** 미끄러지며 잃는 속도를 되돌려 주는 비율. 1이면 드리프트로 감속하지 않음 */
    slideSpeedKeep: 0.78,

    halfWidth: 0.96,
    halfLength: 2.25,
  },

  drift: {
    grip: 2.7,
    minSpeed: 13,
    /** 시작에 필요한 조향 입력 */
    minSteer: 0.25,
    /** 유지하는 차체 각도 = slipBase ± slipRange (안쪽/바깥쪽 조향) */
    slipBase: 0.44,
    slipRange: 0.32,
    /** 목표 각도로 차체를 돌리는 세기 */
    slipGain: 4.5,
  },

  boost: {
    maxSpeed: 66, // 238 km/h
    accel: 20,
    /** 가득 찬 게이지를 다 쓰는 시간 */
    duration: 2.4,
    /** 충분한 각도로 드리프트할 때 게이지가 가득 차는 시간 */
    chargeTime: 2.8,
    /** 충전이 시작되는 차체 각도 */
    minSlip: 0.2,
  },

  offroad: {
    maxSpeed: 22,
    drag: 24,
    gripScale: 0.6,
  },

  wall: {
    /** 벽에 수직인 속도의 반사 비율 */
    restitution: 0.4,
    /** 충돌 후 벽과 나란한 속도의 유지 비율 */
    tangentKeep: 0.9,
    /** 충돌 후에도 보장하는 최소 진행 속도 */
    minSpeed: 7,
    /** 충돌 시 차체를 도로 방향으로 돌리는 비율 */
    alignRate: 0.6,
    /** 충돌 직후의 접지력 (이후 car.gripRecovery로 회복) */
    gripAfterHit: 1.5,
  },

  track: {
    width: 12,
    /** 도로 끝에서 벽까지의 갓길 폭 */
    shoulder: 4,
    checkpoints: 16,
    /** 출발선에서 뒤로 떨어진 출발 위치 */
    gridOffset: 14,
  },

  /** 차끼리 부딪혔을 때 */
  contact: {
    /** 차 한 대를 앞뒤 원 두 개로 본다 */
    radius: 1.0,
    offset: 1.2,
    restitution: 0.35,
  },

  race: {
    countdown: 3,
    /** 출발 대형: 앞뒤 간격, 좌우 간격 */
    gridSpacing: 7,
    gridSide: 2.6,
  },

  camera: {
    fovMin: 60,
    fovMax: 80,
    distance: 5.9,
    height: 2.15,
    lookAhead: 6,
    lookHeight: 1.0,
    /** 0 = 차체 방향, 1 = 이동 방향을 따라감. 클수록 드리프트 각도가 잘 보임 */
    velocityFollow: 0.7,
    yawLag: 5.5,
    fovLag: 3.5,
  },
};

/** 차량별로 위 기본값에서 달라지는 값만 적는다 */
export interface CarSpec {
  name: string;
  trait: string;
  paint: string;
  wing: boolean;
  car?: Partial<typeof CONFIG.car>;
  drift?: Partial<typeof CONFIG.drift>;
  boost?: Partial<typeof CONFIG.boost>;
}

export const CARS: CarSpec[] = [
  { name: 'GT', trait: '균형형. 다루기 쉽다', paint: '#a80f12', wing: true },
  {
    name: 'VELOCE',
    trait: '직선이 빠르고 코너가 둔하다',
    paint: '#c9ccd0',
    wing: false,
    car: { maxSpeed: 54.5, accel: 16.5, steerFalloffSpeed: 10.9 },
    boost: { maxSpeed: 69, chargeTime: 3.4 },
  },
  {
    name: 'SLIDE',
    trait: '잘 돌고 부스트가 빨리 찬다',
    paint: '#1247a8',
    wing: true,
    car: { maxSpeed: 51, accel: 16.5, steerFalloffSpeed: 13 },
    drift: { grip: 2.95 },
    boost: { chargeTime: 2.1 },
  },
];

export interface Difficulty {
  name: string;
  /** 상대가 코너에서 쓰는 횡가속도 (m/s²). 차의 한계는 약 28 */
  cornerGrip: number;
  /** 상대가 내는 최고속도 비율 */
  topSpeed: number;
}

export const DIFFICULTIES: Difficulty[] = [
  { name: '쉬움', cornerGrip: 13, topSpeed: 0.82 },
  { name: '보통', cornerGrip: 18, topSpeed: 0.91 },
  { name: '어려움', cornerGrip: 24, topSpeed: 1 },
];

export const RIVALS = [
  { name: '해일', paint: '#d98a0b' },
  { name: '돌풍', paint: '#0f6b3c' },
  { name: '번개', paint: '#e3c21a' },
  { name: '파도', paint: '#0d8a96' },
  { name: '유성', paint: '#5a2a8c' },
  { name: '태풍', paint: '#1b1d20' },
  { name: '노을', paint: '#c4481a' },
];
