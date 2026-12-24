import { describe, expect, it } from 'vitest';
import { Gearbox, IDLE } from '../src/audio/gearbox';
import { ENGINE_RPM, RATE, synthesize } from '../src/audio/synth';

const bank = synthesize();
const loops: [string, Float32Array][] = [
  ...Object.entries(bank.loops),
  ...bank.engineOn.map((w, i) => [`엔진 가속 ${ENGINE_RPM[i]}`, w] as [string, Float32Array]),
  ...bank.engineOff.map((w, i) => [`엔진 감속 ${ENGINE_RPM[i]}`, w] as [string, Float32Array]),
];

describe('합성한 소리', () => {
  it.each([...loops, ...Object.entries(bank.shots)])('%s: 유한하고 넘치지 않으며 소리가 있다', (_, w) => {
    expect(w.every(Number.isFinite)).toBe(true);
    const peak = w.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.2);
    expect(peak).toBeLessThanOrEqual(1);
  });

  it.each(loops)('%s: 끝과 처음이 튀지 않고 이어진다', (_, w) => {
    let step = 0;
    for (let i = 1; i < w.length; i++) step = Math.max(step, Math.abs(w[i] - w[i - 1]));
    expect(Math.abs(w[0] - w[w.length - 1])).toBeLessThanOrEqual(step);
  });

  it.each(Object.entries(bank.shots))('%s: 조용히 끝난다', (_, w) => {
    expect(w.slice(-20).every((v) => Math.abs(v) < 0.05)).toBe(true);
  });

  it('엔진 음높이는 회전수를 따른다', () => {
    // 8기통은 두 바퀴에 여덟 번 폭발한다
    for (const [i, rpm] of ENGINE_RPM.entries()) {
      const power = (f: number) => {
        let [re, im] = [0, 0];
        bank.engineOn[i].forEach((v, k) => {
          re += v * Math.cos((2 * Math.PI * f * k) / RATE);
          im += v * Math.sin((2 * Math.PI * f * k) / RATE);
        });
        return Math.hypot(re, im);
      };
      const fire = (rpm / 120) * 8;
      expect(power(fire)).toBeGreaterThan(5 * power(fire * 1.29));
    }
  });
});

describe('변속기', () => {
  const dt = 1 / 60;
  it('가속하면 6단까지 차례로 올라가고 회전수는 한계를 넘지 않는다', () => {
    const g = new Gearbox();
    const ups: number[] = [];
    for (let v = 0; v < 66; v += 16 * dt) {
      if (g.step(v, 1, 0, false, dt)) ups.push(g.gear);
      expect(g.rpm).toBeGreaterThanOrEqual(IDLE);
      expect(g.rpm).toBeLessThan(7800);
    }
    expect(ups).toEqual([1, 2, 3, 4, 5]);
  });

  it('어떤 속도로 달려도 단이 오락가락하지 않는다', () => {
    for (let v = 0; v <= 68; v += 0.5) {
      const g = new Gearbox();
      for (let i = 0; i < 120; i++) g.step(v, 1, 0, false, dt);
      const settled = g.gear;
      for (let i = 0; i < 120; i++) g.step(v + Math.sin(i) * 0.3, 1, 0, false, dt);
      expect(Math.abs(g.gear - settled)).toBeLessThanOrEqual(1);
      const after = g.gear;
      let changes = 0;
      for (let i = 0, last = after; i < 240; i++) {
        g.step(v + Math.sin(i) * 0.3, 1, 0, false, dt);
        if (g.gear !== last) changes++;
        last = g.gear;
      }
      expect(changes).toBe(0);
    }
  });

  it('멈추면 1단 공회전으로 돌아온다', () => {
    const g = new Gearbox();
    for (let i = 0; i < 200; i++) g.step(50, 1, 0, false, dt);
    for (let i = 0; i < 200; i++) g.step(0, 0, 0, false, dt);
    expect(g.gear).toBe(0);
    expect(g.rpm).toBeCloseTo(IDLE, 0);
  });
});
