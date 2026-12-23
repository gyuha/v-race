import type { Race } from './race';

const el = (id: string) => document.getElementById(id)!;

export function formatTime(t: number | null) {
  if (t === null) return '–:––.–––';
  const ms = Math.floor(t * 1000 + 1e-6);
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export class Hud {
  private readonly speed = el('speed');
  private readonly gauge = el('gauge');
  private readonly fill = el('fill');
  private readonly lap = el('lap');
  private readonly time = el('time');
  private readonly last = el('last');
  private readonly best = el('best');
  private readonly cp = el('cp');
  private readonly place = el('place');
  private readonly count = el('count');
  private readonly notice = el('notice');
  private flashUntil = 0;

  reset() {
    this.flashUntil = 0;
  }

  lapDone(race: Race, now: number) {
    const { lap, finish } = race.player;
    const what = finish !== null ? '완주' : lap.lastLap === lap.bestLap ? '최고 기록' : '랩 완료';
    this.notice.textContent = `${what}  ${formatTime(finish ?? lap.lastLap)}`;
    this.flashUntil = now + 2.5;
  }

  update(race: Race, checkpoints: number, wrongWay: boolean, now: number) {
    const { car, lap } = race.player;
    this.speed.textContent = String(Math.round(car.speed * 3.6));
    this.fill.style.transform = `scaleX(${car.boostGauge})`;
    this.gauge.dataset.state = car.boosting ? 'boost' : car.driftDir ? 'charge' : '';
    this.lap.textContent = `${Math.min(lap.laps + 1, race.options.laps)}/${race.options.laps}`;
    this.time.textContent = formatTime(lap.time);
    this.last.textContent = formatTime(lap.lastLap);
    this.best.textContent = formatTime(lap.bestLap);
    this.cp.textContent = `${lap.passed} / ${checkpoints}`;
    this.place.hidden = race.options.rivals === 0;
    this.place.innerHTML = `<b>${race.standings.indexOf(race.player) + 1}</b>/${race.entries.length}`;
    this.count.textContent = race.started ? (race.time < 0.8 ? '출발!' : '') : String(Math.ceil(race.countdown));
    if (wrongWay) this.notice.textContent = '역주행! R 키로 복귀';
    this.notice.dataset.state = wrongWay ? 'warn' : now < this.flashUntil ? 'lap' : '';
  }
}
