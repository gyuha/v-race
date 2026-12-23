import { describe, expect, it } from 'vitest';
import { Car, NO_INPUT } from '../src/car';
import { CARS, CONFIG, DIFFICULTIES } from '../src/config';
import { COURSES } from '../src/courses';
import { LapTracker } from '../src/lap';
import { collideCars, Race } from '../src/race';
import { Track } from '../src/track';
import { botInput } from './bot';

describe.each(COURSES)('$name', (course) => {
  const track = new Track(course);
  const dt = 1 / CONFIG.physicsHz;
  const bot = (c: Car) => botInput(track, { ...c, s: c.proj.s, forwardSpeed: c.forwardSpeed });
  const start = (rivals: number, difficulty: number, laps: number) =>
    new Race(track, { spec: CARS[0], rivals, difficulty: DIFFICULTIES[difficulty], laps });

  describe('레이스', () => {
    it('카운트다운 동안 아무도 움직이지 않고, 출발 대형이 겹치지 않는다', () => {
      const race = start(7, 1, 1);
      const before = race.entries.map((e) => e.car.x);
      for (let t = 0; t < CONFIG.race.countdown - 0.05; t += dt) race.step({ ...NO_INPUT, throttle: 1 }, dt);
      expect(race.started).toBe(false);
      expect(race.entries.map((e) => e.car.x)).toEqual(before);
      for (const a of race.entries) {
        expect(Math.abs(a.car.proj.d)).toBeLessThan(track.halfWidth);
        for (const b of race.entries) if (a !== b) expect(Math.hypot(a.car.x - b.car.x, a.car.z - b.car.z)).toBeGreaterThan(5);
      }
      expect(race.standings.at(-1)).toBe(race.player);
    });

    it('난이도별로 상대 7대가 모두 완주하고, 어려울수록 빠르다', () => {
      const best = DIFFICULTIES.map((d, k) => {
        const race = start(7, k, 2);
        let bumps = 0;
        let walls = 0;
        let off = 0;
        let overlap = 0;
        let swaps = 0;
        let order = '';
        const input = () => (race.started ? bot(race.player.car) : NO_INPUT);
        while (race.time < 200 && race.entries.some((e) => e.finish === null)) {
          race.step(input(), dt);
          for (const e of race.entries.slice(0, -1)) {
            if (e.car.carImpact > 1) bumps++;
            if (e.car.wallImpact) walls++;
            if (e.car.offroad) off += dt;
            for (const o of race.entries) if (o !== e) overlap = Math.max(overlap, 1.9 - Math.hypot(e.car.x - o.car.x, e.car.z - o.car.z));
          }
          const now = race.standings.map((e) => e.name).join();
          if (now !== order) swaps++;
          order = now;
        }
        const rivals = race.entries.slice(0, -1);
        console.log(d.name, {
          finish: race.standings.map((e) => `${e.name} ${e.finish?.toFixed(1)}`).join(' '),
          lap: Math.min(...rivals.map((e) => e.lap.bestLap!)).toFixed(1),
          bumps, walls, off: off.toFixed(1), overlap: overlap.toFixed(2), swaps,
        });
        expect(rivals.every((e) => e.finish !== null)).toBe(true);
        expect(overlap).toBeLessThan(0.4);
        return Math.min(...rivals.map((e) => e.finish!));
      });
      expect(best[0]).toBeGreaterThan(best[1]);
      expect(best[1]).toBeGreaterThan(best[2]);
    });

    it('순위는 완주 시각, 그다음 진행 거리로 정해진다', () => {
      const race = start(2, 1, 1);
      race.countdown = 0;
      const [a, b] = race.entries;
      for (let s = -14; s < 30; s++) a.lap.update((s + track.length) % track.length, dt);
      b.lap.teleport(400); // 출발선을 통과하지 않고 건너뛴 거리는 순위에 반영되지 않는다
      expect(race.standings[0]).toBe(a);
      race.entries[2].finish = 50;
      expect(race.standings[0]).toBe(race.entries[2]);
    });

    it('거꾸로 밀려 멈춘 상대는 스스로 복귀한다', () => {
      const race = start(1, 1, 1);
      race.countdown = 0;
      const e = race.entries[0];
      for (let t = 0; t < 8; t += dt) race.step(NO_INPUT, dt);
      e.car.yaw += Math.PI;
      e.car.vx = e.car.vz = 0;
      for (let t = 0; t < 8; t += dt) race.step(NO_INPUT, dt);
      const p = track.at(e.car.proj.s);
      expect(e.car.vx * p.tx + e.car.vz * p.tz).toBeGreaterThan(10);
    });
  });

  describe('차끼리 충돌', () => {
    it('들이받은 차는 느려지고 앞차는 밀리며, 겹치지 않고 벽을 넘지 않는다', () => {
      const a = new Car(track);
      const b = new Car(track);
      a.placeAt(100, 9);
      b.placeAt(103.5, 9);
      a.vx = 40;
      b.vx = 20;
      collideCars([a, b]);
      expect(a.speed).toBeLessThan(35);
      expect(b.speed).toBeGreaterThan(22);
      expect(a.carImpact).toBeGreaterThan(15);
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(4);
      for (const c of [a, b]) expect(Math.abs(c.proj.d)).toBeLessThan(track.wallOffset);
    });
  });

  it('차량 3종의 랩 타임이 서로 크게 벌어지지 않는다', () => {
    const times = CARS.map((spec) => {
      const car = new Car(track, spec);
      const lap = new LapTracker(track, car.proj.s);
      for (let t = 0; t < 100 && lap.laps < 2; t += dt) {
        car.step(bot(car), dt);
        lap.update(car.proj.s, dt);
      }
      return lap.bestLap!;
    });
    console.log(times);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2);
  });
});
