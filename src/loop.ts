/** 렌더 프레임 시간을 고정 timestep으로 나눠 실행한다. */
export class FixedStepper {
  private acc = 0;

  constructor(readonly dt: number) {}

  /** 밀린 step을 실행하고, 다음 step까지의 보간 비율(0..1)을 돌려준다. */
  advance(frameTime: number, step: () => void): number {
    this.acc += Math.min(frameTime, 0.1); // 탭 전환 뒤 한꺼번에 몰아 실행하는 것을 막는다
    while (this.acc >= this.dt - 1e-9) {
      step();
      this.acc -= this.dt;
    }
    return Math.max(0, this.acc / this.dt);
  }
}
