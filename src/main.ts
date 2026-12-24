import { Vector3 } from 'three';
import { Sound } from './audio/sound';
import { CONFIG, RIVALS } from './config';
import { COURSES, type Course } from './courses';
import { Hud } from './hud';
import { Keyboard } from './input';
import { loading, nextPaint } from './loading';
import { FixedStepper } from './loop';
import { Menu, type Setup } from './menu';
import { Minimap } from './minimap';
import { Race } from './race';
import { blurFor, CarView, DUST_RANGE, EFFECT_RANGE } from './render/carView';
import { ChaseCamera } from './render/chaseCamera';
import { Effects } from './render/effects';
import { LandShadow } from './render/landShadow';
import { World } from './render/world';
import { Track } from './track';

/** 메뉴에서 차를 세워 두는 위치 */
const SHOWCASE_S = 150;
/** 완주 후 결과 화면이 뜨기까지의 시간 */
const RESULT_DELAY = 2;

const tracks = new Map(COURSES.map((c) => [c, new Track(c)]));
const stepper = new FixedStepper(1 / CONFIG.physicsHz);
const hud = new Hud();
const minimap = new Minimap();
const chase = new ChaseCamera();
const sound = new Sound();
const world = new World(chase.camera, document.getElementById('view')!);
const effects = new Effects();
world.scene.add(effects.group);

// 0번 = 플레이어, 나머지는 상대. 레이스마다 다시 쓴다.
const views = Array.from({ length: RIVALS.length + 1 }, (_, i) => new CarView(i, effects));
views.forEach((v, i) => {
  if (i > 0) v.model.look(RIVALS[i - 1].paint, i % 3 !== 0);
  LandShadow.apply(v.model.root);
  world.scene.add(v.model.root);
});
const [playerView] = views;
/** 이번 레이스의 [참가자, 화면] 짝 */
let pairs: { entry: Race['player']; view: CarView }[] = [];

let mode: 'loading' | 'menu' | 'race' | 'pause' | 'results' = 'loading';
let race: Race;
let setup: Setup;
let track: Track;
let wrongWayTime = 0;
let now = 0;

const keyboard = new Keyboard(() => {
  if (!race.started || race.player.finish !== null) return;
  race.reset(race.player);
  playerView.jump();
  chase.snap(playerView.target(1));
  sound.play('reset', 0.28);
});

const menu = new Menu({
  preview,
  start: startRace,
  resume: () => setMode('race'),
  restart: () => startRace(setup),
  quit: () => {
    showcase(menu.options);
    setMode('menu');
  },
});

function setMode(next: Exclude<typeof mode, 'loading'>) {
  mode = next;
  keyboard.enabled = mode === 'race';
  keyboard.clear();
  menu.show(mode === 'race' ? null : mode);
}

function load(next: Setup, rivals: number) {
  setup = next;
  world.dust?.clear();
  race = new Race(track, { ...setup, rivals });
  pairs = race.entries.map((entry, i) => ({ entry, view: entry === race.player ? playerView : views[i + 1] }));
  playerView.model.look(race.options.spec.paint, race.options.spec.wing);
  for (const v of views) v.model.root.visible = false;
  for (const { entry, view } of pairs) {
    view.attach(entry.car, track, world.dust);
    view.model.root.visible = true;
  }
  wrongWayTime = 0;
  hud.reset();
}

/** 코스를 바꾼다. 처음 고른 코스는 만드는 동안 로딩 화면을 띄운다. */
async function enter(course: Course) {
  mode = 'loading';
  track = tracks.get(course)!;
  await world.show(course, track, (done) => loading.show(course.name, done));
  minimap.show(track);
  effects.clear();
}

/** 메뉴에서 고른 코스와 차를 보여 준다 */
async function preview(next: Setup) {
  const change = tracks.get(next.course) !== track;
  if (change) await enter(next.course);
  showcase(next);
  if (!change) return;
  mode = 'menu';
  if (loading.active) {
    // 셰이더를 준비하는 첫 프레임까지 그린 뒤에 걷는다
    await loading.show(next.course.name, 1);
    await nextPaint();
    loading.hide();
    setMode('menu');
  }
}

function showcase(next: Setup) {
  load(next, 0);
  race.player.car.placeAt(SHOWCASE_S, 1.5);
  playerView.jump();
}

function startRace(next: Setup) {
  load(next, next.rivals);
  chase.snap(playerView.target(1));
  setMode('race');
  sound.play('count', 0.3);
}

const muteHint = document.getElementById('mute')!;
const showMute = () => (muteHint.textContent = sound.muted ? '소리 켜기' : '소리 끄기');
showMute();
addEventListener('keydown', (e) => {
  if (e.code !== 'KeyM' || e.repeat || e.metaKey || e.ctrlKey) return;
  sound.toggleMute();
  showMute();
});

// 메뉴 소리: 항목 이동과 선택, 버튼
addEventListener('change', () => sound.play('tick', 0.18));
addEventListener('focusin', () => sound.play('tick', 0.18));
addEventListener('click', (e) => (e.target as Element).closest('button') && sound.play('select', 0.25));

addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || e.repeat) return;
  if (mode === 'race') setMode('pause');
  else if (mode === 'pause') setMode('race');
});

function step() {
  const dt = stepper.dt;
  const { player } = race;
  const count = Math.ceil(race.countdown);
  const done = race.step(keyboard.read(), dt);
  if (Math.ceil(race.countdown) !== count) sound.play(race.started ? 'go' : 'count', 0.3);
  if (done.includes(player) && player.lap.laps <= race.options.laps) {
    hud.lapDone(race, now);
    sound.play(player.finish !== null ? 'finish' : player.lap.lastLap === player.lap.bestLap ? 'best' : 'lap', 0.3);
  }

  const { car } = player;
  const range = world.dust ? DUST_RANGE : EFFECT_RANGE;
  for (const { entry, view } of pairs) view.step(dt, Math.hypot(entry.car.x - car.x, entry.car.z - car.z) < range);
  if (car.wallImpact) {
    chase.shake(0.25 + car.wallImpact * 0.025);
    sound.play('clang', Math.min(0.9, 0.15 + car.wallImpact * 0.05), 0.9 + Math.random() * 0.25);
  }
  if (car.carImpact > 2) {
    const dist = (e: Race['player']) => Math.hypot(e.car.x - car.x, e.car.z - car.z);
    const other = race.entries.filter((e) => e !== player).sort((a, b) => dist(a) - dist(b))[0];
    playerView.spark(other.car);
    chase.shake(0.2 + car.carImpact * 0.02);
    sound.play('crunch', Math.min(0.9, 0.2 + car.carImpact * 0.05), 0.85 + Math.random() * 0.3);
  }

  const pose = track.at(car.proj.s);
  const facing = Math.sin(car.yaw) * pose.tx + Math.cos(car.yaw) * pose.tz;
  const along = car.vx * pose.tx + car.vz * pose.tz;
  wrongWayTime = facing < -0.2 && along < -3 ? wrongWayTime + dt : 0;
}

const focus = new Vector3();
let last = performance.now();
let resultsAt = 0;
let warnAt = 0;

function frame(t: number) {
  const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
  last = t;
  sound.update(mode, setup?.course.id, race, keyboard.read().throttle, chase.camera, dt);
  if (mode === 'loading') {
    requestAnimationFrame(frame);
    return;
  }
  const paused = mode === 'pause';
  if (!paused) now += dt;
  const running = mode === 'race' || mode === 'results';
  const alpha = running ? stepper.advance(dt, step) : 1;
  if (!paused) {
    for (const { view } of pairs) view.render(alpha, now);
    effects.update(dt, world.renderer.domElement.height, chase.camera.fov);
  }

  const v = playerView.target(alpha);
  if (mode === 'menu') chase.showcase(v, now);
  else if (!paused) chase.update(v, dt);

  if (running) {
    hud.update(race, track.checkpoints.length, wrongWayTime > 0.5, now);
    if (mode === 'race' && wrongWayTime > 0.5 && now > warnAt) {
      sound.play('warn', 0.3);
      warnAt = now + 1.2;
    }
    minimap.update(race);
  }
  const { finish } = race.player;
  if (mode === 'race' && finish !== null && race.time > finish + RESULT_DELAY) setMode('results');
  if (mode === 'results' && t > resultsAt) {
    menu.results(race); // 아직 달리는 상대의 기록을 계속 갱신
    resultsAt = t + 250;
  }

  const ahead = mode === 'menu' ? 0 : 38;
  focus.set(v.x + Math.sin(v.yaw) * ahead, v.y, v.z + Math.cos(v.yaw) * ahead);
  world.render(focus, mode === 'menu' ? 0 : blurFor(v.speed, playerView.boostGlow), now);
  requestAnimationFrame(frame);
}
void preview(menu.options);
requestAnimationFrame(frame);

// 자동 주행 검증(scripts/)에서 상태를 읽기 위한 통로. 배포 빌드에는 포함되지 않는다.
if (import.meta.env.DEV) {
  const handle = { world, chase, sound };
  Object.defineProperties(handle, {
    track: { get: () => track },
    race: { get: () => race },
    mode: { get: () => mode },
    car: { get: () => race.player.car },
    lap: { get: () => race.player.lap },
  });
  Object.assign(window, { __race: handle });
}
