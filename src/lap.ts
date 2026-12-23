import type { Track } from './track';

/** 체크포인트를 순서대로, 정방향으로 통과해야만 랩을 인정한다. */
export class LapTracker {
  /** 다음에 통과해야 할 체크포인트. 0 = 출발선 */
  next = 0;
  laps = 0;
  /** 출발선을 처음 통과하기 전에는 시간이 흐르지 않는다 */
  started = false;
  time = 0;
  lastLap: number | null = null;
  bestLap: number | null = null;
  private s: number;

  constructor(private readonly track: Track, startS: number) {
    this.s = startS;
  }

  /** 마지막으로 통과한 체크포인트 거리. 출발 전이면 null */
  get lastCheckpoint(): number | null {
    if (!this.started) return null;
    const n = this.track.checkpoints.length;
    return this.track.checkpoints[(this.next - 1 + n) % n];
  }

  /** 순위 비교용 총 진행 거리. 체크포인트를 건너뛰어도 늘지 않는다. */
  get progress(): number {
    const n = this.track.checkpoints.length;
    if (!this.started) return Math.min(0, this.track.delta(0, this.s));
    const gap = this.track.length / n;
    const ahead = this.track.delta(this.lastCheckpoint!, this.s);
    return (this.laps + (this.passed - 1) / n) * this.track.length + Math.min(gap, ahead);
  }

  /** 현재 랩에서 통과한 체크포인트 수 */
  get passed(): number {
    if (!this.started) return 0;
    return this.next === 0 ? this.track.checkpoints.length : this.next;
  }

  /** 순간이동(R 복귀). 통과 판정 없이 위치만 옮긴다. */
  teleport(s: number) {
    this.s = s;
  }

  /** 물리 step마다 호출. 랩이 완료되면 true */
  update(s: number, dt: number): boolean {
    const moved = this.track.delta(this.s, s);
    const toNext = this.track.delta(this.s, this.track.checkpoints[this.next]);
    this.s = s;
    if (this.started) this.time += dt;
    // 한 step에 갈 수 없는 거리는 통과로 보지 않는다
    if (moved <= 0 || moved > 5 || toNext <= 0 || toNext > moved) return false;

    const atLine = this.next === 0;
    this.next = (this.next + 1) % this.track.checkpoints.length;
    if (!atLine) return false;
    const completed = this.started;
    if (completed) {
      this.laps++;
      this.lastLap = this.time;
      this.bestLap = Math.min(this.time, this.bestLap ?? Infinity);
    }
    this.started = true;
    this.time = 0;
    return completed;
  }
}
