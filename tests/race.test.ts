import { describe, expect, it } from 'vitest';
import { Car, NO_INPUT, type CarInput } from '../src/car';
import { CONFIG } from '../src/config';
import { COURSES } from '../src/courses';
import { LapTracker } from '../src/lap';
import { FixedStepper } from '../src/loop';
import { Track } from '../src/track';
import { botInput } from './bot';

describe.each(COURSES)('$name', (course) => {
  const track = new Track(course);
  const dt = 1 / CONFIG.physicsHz;
  const view = (c: Car) => ({ ...c, s: c.proj.s, forwardSpeed: c.forwardSpeed });

  function drive(car: Car, seconds: number, input: (t: number) => Partial<CarInput>, each?: () => void) {
    for (let t = 0; t < seconds; t += dt) {
      car.step({ ...NO_INPUT, ...input(t) }, dt);
      each?.();
    }
  }

  describe('트랙', () => {
    const S = track.samples;
    const run = (ok: (k: number) => boolean) => {
      let best = 0;
      let cur = 0;
      for (const p of [...S, ...S]) {
        cur = ok(p.curvature) ? cur + 1 : 0;
        best = Math.max(best, cur);
      }
      return best * track.step;
    };

    it('닫혀 있고 끊긴 곳이 없다', () => {
      S.forEach((p, i) => {
        const q = S[(i + 1) % S.length];
        expect(Math.hypot(q.x - p.x, q.z - p.z)).toBeLessThan(1.1);
        expect(p.tx * q.tx + p.tz * q.tz).toBeGreaterThan(0.99);
        expect(Math.abs(p.y - q.y)).toBeLessThan(0.16);
      });
    });

    it('직선, 고속 코너, 헤어핀, S자, 고저차를 포함한다', () => {
      const minRadius = 1 / Math.max(...S.map((p) => Math.abs(p.curvature)));
      const ys = S.map((p) => p.y);
      console.log({
        length: track.length,
        straight: run((k) => Math.abs(k) < 1 / 800),
        fast: run((k) => Math.abs(k) > 1 / 120 && Math.abs(k) < 1 / 75),
        minRadius,
        height: [Math.min(...ys), Math.max(...ys)],
        grade: [Math.min(...S.map((p) => p.grade)), Math.max(...S.map((p) => p.grade))],
      });
      expect(run((k) => Math.abs(k) < 1 / 800)).toBeGreaterThan(200);
      expect(run((k) => Math.abs(k) > 1 / 120 && Math.abs(k) < 1 / 75)).toBeGreaterThan(80);
      expect(minRadius).toBeLessThan(24);
      expect(minRadius).toBeGreaterThan(track.wallOffset + 4);
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(20);
      // S자: 방향이 연속으로 바뀌는 코너
      const signs: number[] = [];
      for (const p of S) if (Math.abs(p.curvature) > 1 / 80 && signs.at(-1) !== Math.sign(p.curvature)) signs.push(Math.sign(p.curvature));
      expect(signs.length).toBeGreaterThanOrEqual(4);
    });

    it('서로 다른 구간의 벽이 겹치지 않는다', () => {
      let min = Infinity;
      for (let i = 0; i < S.length; i += 3)
        for (let j = i + 3; j < S.length; j += 3)
          if (Math.abs(track.delta(i * track.step, j * track.step)) > 75)
            min = Math.min(min, Math.hypot(S[i].x - S[j].x, S[i].z - S[j].z));
      expect(min).toBeGreaterThan(track.wallOffset * 2 + 6);
    });
  });

  describe('차량', () => {
    it('최고속도, 부스트 속도를 지킨다', () => {
      const car = new Car(track);
      drive(car, 8, () => ({ throttle: 1 }));
      expect(car.speed).toBeGreaterThan(CONFIG.car.maxSpeed * 0.85);
      expect(car.speed).toBeLessThanOrEqual(CONFIG.car.maxSpeed + 0.5);
      car.placeAt(0);
      car.boostGauge = 1;
      drive(car, 2.3, () => ({ throttle: 1, boost: true }));
      expect(car.speed).toBeGreaterThan(CONFIG.car.maxSpeed);
    });

    it('고속일수록 선회 반경이 커지고, 드리프트는 옆으로 미끄러지며 게이지를 채운다', () => {
      const radius = (v: number) => {
        const car = new Car(track);
        car.placeAt(20);
        car.vx = v;
        drive(car, 0.35, () => ({ steer: 1, throttle: 1 }));
        return car.speed / car.yawRate;
      };
      expect(radius(45)).toBeGreaterThan(radius(15) * 2);

      const slide = (drift: boolean) => {
        const car = new Car(track);
        car.placeAt(20);
        car.vx = 30;
        drive(car, 0.6, () => ({ steer: 1, throttle: 1, drift }));
        return car;
      };
      expect(slide(true).slip).toBeGreaterThan(slide(false).slip * 2);
      expect(slide(true).boostGauge).toBeGreaterThan(0.08);
      expect(slide(false).boostGauge).toBe(0);
    });

    it('갓길에서 감속한다', () => {
      const car = new Car(track);
      const p = track.at(30);
      car.placeAt(30);
      car.z = p.z + 7.5;
      car.vx = 45;
      drive(car, 1.5, () => ({ throttle: 1 }));
      expect(car.offroad).toBe(true);
      expect(car.speed).toBeLessThan(CONFIG.offroad.maxSpeed + 1);
    });

    it('어떤 각도와 속도로 부딪혀도 벽을 넘지 않고 멈추지 않는다', () => {
      for (const deg of [10, 30, 60, 90, 120]) {
        for (const v of [12, 30, 52, 66]) {
          const car = new Car(track);
          car.placeAt(100);
          car.yaw += (deg * Math.PI) / 180;
          car.vx = Math.sin(car.yaw) * v;
          car.vz = Math.cos(car.yaw) * v;
          let hit = false;
          let slowest = Infinity;
          drive(car, 6, () => ({ throttle: 1 }), () => {
            hit ||= car.wallImpact > 0;
            if (hit) slowest = Math.min(slowest, car.speed);
            expect(Math.abs(car.proj.d)).toBeLessThan(track.wallOffset);
          });
          expect(hit).toBe(true);
          expect(slowest).toBeGreaterThan(3);
        }
      }
    });
  });

  describe('랩 판정', () => {
    const run = (from: number, to: number, lap = new LapTracker(track, from), v = 0.8) => {
      const dir = Math.sign(to - from);
      for (let s = from; dir * s < dir * to; s += dir * v) lap.update(((s % track.length) + track.length) % track.length, dt);
      return lap;
    };
    const L = track.length;

    it('정방향 한 바퀴를 인정한다', () => {
      expect(run(-14, L - 5).laps).toBe(0);
      expect(run(-14, L + 5).laps).toBe(1);
    });

    it('역주행 한 바퀴는 인정하지 않는다', () => {
      expect(run(-14, -L * 2 - 5).laps).toBe(0);
      const lap = run(-14, 5);
      run(5, -L - 20, lap);
      run(-L - 20, -L + 5, lap); // 되돌아와 출발선을 정방향으로 다시 통과
      expect(lap.laps).toBe(0);
    });

    it('출발선 왕복은 인정하지 않는다', () => {
      const lap = run(-14, 5);
      for (let i = 0; i < 3; i++) {
        run(5, -10, lap);
        run(-10, 5, lap);
      }
      expect(lap.laps).toBe(0);
    });

    it('체크포인트를 건너뛴 지름길은 인정하지 않는다', () => {
      const lap = run(-14, L * 0.3);
      lap.update(L * 0.8, dt); // 다른 구간으로 순간이동
      run(L * 0.8, L + 5, lap);
      expect(lap.laps).toBe(0);
    });
  });

  describe('주행', () => {
    const lapTime = (useDrift: boolean) => {
      const car = new Car(track);
      const lap = new LapTracker(track, car.proj.s);
      let hits = 0;
      let off = 0;
      let min = Infinity;
      let driftTime = 0;
      let t = 0;
      for (; t < 150 && lap.laps < 1; t += dt) {
        car.step(botInput(track, view(car), useDrift), dt);
        lap.update(car.proj.s, dt);
        if (car.wallImpact) hits++;
        if (car.offroad) off += dt;
        if (car.driftDir) driftTime += dt;
        if (t > 5) min = Math.min(min, car.speed);
      }
      const r = { useDrift, lap: lap.lastLap, hits, off, min, driftTime, avg: L0 / (lap.lastLap ?? 1) };
      console.log(r);
      return r;
    };
    const L0 = track.length;

    it('봇이 한 바퀴를 완주한다 (드리프트 유무)', () => {
      expect(lapTime(false).lap).not.toBeNull();
      expect(lapTime(true).lap).not.toBeNull();
    });

    it('렌더 FPS가 달라도 물리 결과가 같다', () => {
      const at = (fps: number) => {
        const car = new Car(track);
        const stepper = new FixedStepper(dt);
        for (let i = 0; i < fps * 10; i++) stepper.advance(1 / fps, () => car.step(botInput(track, view(car)), dt));
        return car;
      };
      const base = at(60);
      for (const fps of [30, 144, 240]) {
        expect(at(fps).x).toBeCloseTo(base.x, 6);
        expect(at(fps).z).toBeCloseTo(base.z, 6);
      }
    });
  });
});
