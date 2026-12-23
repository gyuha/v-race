import { CARS, CONFIG, DIFFICULTIES } from './config';
import { formatTime } from './hud';
import { COURSES, type Course } from './courses';
import type { Race, RaceOptions } from './race';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const RIVAL_CHOICES = [0, 1, 3, 5, 7];
const LAP_CHOICES = [1, 3, 5];

/** 메뉴에서 고른 것 */
export interface Setup extends RaceOptions {
  course: Course;
}

type Screen = 'menu' | 'pause' | 'results' | null;

export interface MenuActions {
  /** 메뉴에서 코스와 차를 바꿔 보는 중 */
  preview(setup: Setup): void;
  start(setup: Setup): void;
  resume(): void;
  restart(): void;
  quit(): void;
}

function radios(name: string, items: { label: string; html?: string }[], selected: number) {
  return items
    .map(
      ({ label, html }, i) =>
        `<label><input type="radio" name="${name}" value="${i}" ${i === selected ? 'checked' : ''} /><span>${html ?? label}</span></label>`,
    )
    .join('');
}

/** 능력치 막대. 차량 3종 사이의 상대 비교 (0.35..1) */
function stats() {
  const rows: [string, (i: number) => number][] = [
    ['최고속도', (i) => CARS[i].car?.maxSpeed ?? CONFIG.car.maxSpeed],
    ['코너링', (i) => CARS[i].car?.steerFalloffSpeed ?? CONFIG.car.steerFalloffSpeed],
    ['부스트 충전', (i) => 1 / (CARS[i].boost?.chargeTime ?? CONFIG.boost.chargeTime)],
  ];
  return CARS.map((_, i) =>
    rows
      .map(([label, value]) => {
        const all = CARS.map((_, k) => value(k));
        const lo = Math.min(...all);
        const fill = 0.35 + (0.65 * (value(i) - lo)) / (Math.max(...all) - lo);
        return `<i>${label}<b style="--fill:${fill.toFixed(2)}"></b></i>`;
      })
      .join(''),
  );
}

export class Menu {
  private readonly form = el<HTMLFormElement>('menu');
  private readonly rows = el('results-rows');

  constructor(actions: MenuActions) {
    const bars = stats();
    el('pick-course').insertAdjacentHTML('beforeend', radios('course', COURSES.map((c) => ({ label: c.name })), 0));
    el('pick-car').insertAdjacentHTML(
      'beforeend',
      radios('car', CARS.map((c, i) => ({ label: c.name, html: `<strong>${c.name}</strong><em>${c.trait}</em>${bars[i]}` })), 0),
    );
    el('pick-rivals').insertAdjacentHTML('beforeend', radios('rivals', RIVAL_CHOICES.map((n) => ({ label: n ? `${n}대` : '혼자' })), 4));
    el('pick-difficulty').insertAdjacentHTML('beforeend', radios('difficulty', DIFFICULTIES.map((d) => ({ label: d.name })), 1));
    el('pick-laps').insertAdjacentHTML('beforeend', radios('laps', LAP_CHOICES.map((n) => ({ label: `${n}랩` })), 1));

    const sync = () => {
      el<HTMLFieldSetElement>('pick-difficulty').disabled = this.options.rivals === 0;
      actions.preview(this.options);
    };
    this.form.addEventListener('change', sync);
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      actions.start(this.options);
    });
    el('resume').onclick = actions.resume;
    for (const b of document.querySelectorAll<HTMLElement>('[data-act=restart]')) b.onclick = actions.restart;
    for (const b of document.querySelectorAll<HTMLElement>('[data-act=quit]')) b.onclick = actions.quit;

    // 위아래 방향키는 줄 이동, 좌우는 브라우저 기본 동작(라디오 선택), Enter는 출발
    addEventListener('keydown', (e) => {
      const screen = document.body.dataset.screen;
      if (!screen) return;
      const root = el(screen);
      if (e.key === 'Enter' && screen === 'menu' && !e.repeat) {
        e.preventDefault();
        this.form.requestSubmit();
      }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const stops = [...root.querySelectorAll<HTMLElement>('input:checked:enabled, button')].filter((x) => !x.closest('fieldset:disabled'));
      const at = stops.findIndex((x) => x === document.activeElement);
      stops[(at + (e.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length].focus();
    });
  }

  get options(): Setup {
    const data = new FormData(this.form);
    const pick = (name: string) => Number(data.get(name) ?? 0);
    return {
      course: COURSES[pick('course')],
      spec: CARS[pick('car')],
      rivals: RIVAL_CHOICES[pick('rivals')],
      difficulty: DIFFICULTIES[pick('difficulty')],
      laps: LAP_CHOICES[pick('laps')],
    };
  }

  show(screen: Screen) {
    document.body.dataset.screen = screen ?? '';
    if (screen) el(screen).querySelector<HTMLElement>('input:checked, button')!.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }

  results(race: Race) {
    const list = race.standings;
    const place = list.indexOf(race.player) + 1;
    el('results-title').textContent = race.options.rivals === 0 ? '완주' : place === 1 ? '우승!' : `${place}위`;
    this.rows.innerHTML = list
      .map(
        (e, i) =>
          `<tr class="${e === race.player ? 'me' : ''}"><td>${i + 1}</td><td>${e.name}</td><td>${e.finish === null ? '주행 중' : formatTime(e.finish)}</td><td>${formatTime(e.lap.bestLap)}</td></tr>`,
      )
      .join('');
  }
}
