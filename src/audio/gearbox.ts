/** 각 단에서 회전수 한계에 닿는 속도 (m/s) */
const TOP = [11, 18, 26, 35, 46, 68];
const REDLINE = 7500;
export const IDLE = 950;
const SHIFT_TIME = 0.14;

/** 소리만을 위한 변속기. 주행에는 영향을 주지 않는다. */
export class Gearbox {
  gear = 0;
  rpm = IDLE;
  /** 엔진이 힘을 쓰는 정도 (0..1) */
  load = 0;
  private shifting = 0;

  /** spin: 바퀴가 헛도는 정도(0..1). free: 출발 전이라 페달만큼 헛돈다. 이번에 단을 올렸으면 true */
  step(speed: number, throttle: number, spin: number, free: boolean, dt: number) {
    let up = false;
    this.shifting -= dt;
    if (this.shifting <= 0) {
      if (this.gear < TOP.length - 1 && speed > TOP[this.gear] * 0.985) {
        this.gear++;
        this.shifting = SHIFT_TIME;
        up = true;
      }
      while (this.gear > 0 && speed < TOP[this.gear - 1] * 0.7) this.gear--;
    }
    const wheel = (REDLINE * speed) / TOP[this.gear];
    const launch = IDLE + throttle * 2600 * Math.max(0, 1 - speed / 10); // 클러치가 미끄러지는 동안
    const target = free ? IDLE + throttle * 4600 : Math.min(REDLINE * 1.03, Math.max(wheel, launch) + spin * 900);
    this.rpm += (target - this.rpm) * (1 - Math.exp(-(free ? 5 : 16) * dt));
    const load = this.shifting > 0 ? 0 : throttle;
    this.load += (load - this.load) * (1 - Math.exp(-22 * dt));
    return up;
  }
}
