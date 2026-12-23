// 실제 Chrome에서 키보드 이벤트만으로 주행을 검증한다.
// 사용법: npm run dev 실행 후  node scripts/drive.mjs [race|lap|reverse|edge|menu|shots <거리...>|car]   (COURSE=1 사막, 2 설산)
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const mode = process.argv[2] ?? 'lap';
const url = process.env.URL ?? 'http://localhost:5188/';
const out = 'artifacts';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
const problems = [];
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
const loadStart = Date.now();
await page.goto(url);
await page.waitForFunction(() => window.__race && !document.body.dataset.loading, null, { timeout: 60000 });
console.log('로딩(ms):', Date.now() - loadStart);
await page.waitForTimeout(800);

/** 메뉴에서 라디오를 골라 출발한다 (번호는 메뉴의 순서) */
async function startRace({ course = Number(process.env.COURSE ?? 0), car = 0, rivals = 0, difficulty = 1, laps = 0 } = {}) {
  for (const [name, i] of Object.entries({ course, car, rivals, difficulty, laps })) {
    await page.evaluate(([name, i]) => document.querySelector(`input[name=${name}][value="${i}"]`).click(), [name, i]);
    await page.waitForFunction(() => !document.body.dataset.loading && window.__race.mode === 'menu'); // 코스를 바꾸면 로딩이 끝나기를 기다린다
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__race.mode === 'race' && window.__race.race.started);
}
const RIVALS = Number(process.env.RIVALS ?? 4);
if (mode === 'race') await startRace({ rivals: RIVALS, difficulty: Number(process.env.LEVEL ?? 1), laps: 0 });
else if (mode !== 'menu') await startRace();

await page.evaluate(async () => {
  const { botInput } = await import('/tests/bot.ts');
  const { track, world } = window.__race;
  const info = world.renderer.info;
  info.autoReset = false;
  let frames = 0;
  let worst = 0;
  let prev = performance.now();
  const tick = (t) => {
    frames++;
    worst = Math.max(worst, t - prev);
    prev = t;
    window.__stats = { calls: info.render.calls, triangles: info.render.triangles };
    info.reset();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__perf = () => {
    const r = { frames, worst };
    frames = worst = 0;
    return r;
  };
  window.__poll = () => {
    const { car, lap, race, mode } = window.__race;
    return {
    mode,
    place: race.standings.indexOf(race.player) + 1,
    keys: botInput(track, { ...car, s: car.proj.s }),
    s: car.proj.s,
    d: car.proj.d,
    speed: car.speed,
    slip: car.slip,
    drift: car.driftDir,
    boosting: car.boosting,
    gauge: car.boostGauge,
    laps: lap.laps,
    next: lap.next,
    time: lap.time,
    lastLap: lap.lastLap,
    length: track.length,
    notice: document.getElementById('notice').dataset.state,
    };
  };
});

const CODE = { throttle: 'KeyW', brake: 'KeyS', left: 'KeyA', right: 'KeyD', drift: 'Space', boost: 'ShiftLeft' };
const held = {};
async function press(want) {
  for (const [name, code] of Object.entries(CODE)) {
    if (!!want[name] === !!held[name]) continue;
    held[name] = !!want[name];
    await (held[name] ? page.keyboard.down(code) : page.keyboard.up(code));
  }
}
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });
const poll = () => page.evaluate(() => window.__poll());
const bot = (k) => ({ throttle: k.throttle, brake: k.brake, left: k.steer > 0, right: k.steer < 0, drift: k.drift, boost: k.boost });

if (mode === 'menu') {
  // 키보드만으로 메뉴 → 출발 → 일시정지 → 재개 → 다시 → 메뉴
  await shot('menu-0');
  const state = () => page.evaluate(() => ({ mode: window.__race.mode, spec: window.__race.race.options.spec.name, n: window.__race.race.entries.length, laps: window.__race.race.options.laps, x: window.__race.car.x, countdown: window.__race.race.countdown }));
  const keys = async (...list) => {
    for (const k of list) await page.keyboard.press(k);
    await page.waitForTimeout(150);
  };
  await keys('ArrowDown', 'ArrowRight');
  await shot('menu-1');
  await keys('ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowDown', 'ArrowRight');
  await shot('menu-2');
  console.log('선택:', await state());
  await keys('Enter');
  await page.waitForTimeout(500);
  await shot('countdown');
  console.log('출발:', await state());
  await page.waitForFunction(() => window.__race.race.time > 1);
  await keys('Escape');
  const a = await state();
  await page.waitForTimeout(400);
  const b = await state();
  await shot('pause');
  console.log('일시정지:', a.mode, '멈춤:', a.x === b.x);
  await keys('Enter');
  console.log('재개:', (await state()).mode);
  await keys('Escape', 'ArrowDown', 'Enter');
  console.log('다시:', await state());
  await keys('Escape', 'ArrowUp', 'Enter');
  console.log('메뉴로:', await state());
} else if (mode === 'shots') {
  // 지정한 위치(인자: 거리들)에 세워 두고 풍경을 확인한다
  for (const s of process.argv.slice(3).map(Number)) {
    await page.evaluate((s) => {
      const { car, track, chase } = window.__race;
      car.placeAt(s);
      const p = track.at(s);
      chase.snap({ yaw: car.yaw, pitch: p.grade });
    }, s);
    await page.waitForTimeout(700);
    await shot(`at-${s}`);
  }
} else if (mode === 'car') {
  // 차량 모델을 네 방향에서 가까이 본다
  await page.evaluate(() => {
    document.getElementById('hud').hidden = true;
    const { car, chase, track } = window.__race;
    car.placeAt(200);
    chase.update = () => {
      const [a, h, r] = window.__orbit;
      const p = track.at(car.proj.s);
      chase.camera.fov = 35;
      chase.camera.position.set(car.x + Math.sin(car.yaw + a) * r, p.y + h, car.z + Math.cos(car.yaw + a) * r);
      chase.camera.lookAt(car.x, p.y + 0.6, car.z);
      chase.camera.updateProjectionMatrix();
    };
    window.__orbit = [0.6, 1.5, 8];
  });
  for (const [name, orbit] of Object.entries({ front: [0.6, 1.3, 7.5], side: [-1.57, 1.0, 8], rear: [2.6, 1.6, 7.5] })) {
    await page.evaluate((o) => (window.__orbit = o), orbit);
    await page.waitForTimeout(250);
    await shot(`car-${name}`);
  }
} else if (mode === 'edge') {
  // 벽 충돌과 R 복귀
  await press({ throttle: true });
  while ((await poll()).s > 1000 || (await poll()).s < 130) await page.waitForTimeout(30);
  await press({ throttle: true, right: true });
  let slowest = Infinity;
  let maxD = 0;
  let hit = false;
  for (const t0 = Date.now(); Date.now() - t0 < 3500; ) {
    const p = await poll();
    maxD = Math.max(maxD, Math.abs(p.d));
    if (Math.abs(p.d) > 8 && !hit) {
      hit = true;
      await shot('wall');
    }
    if (hit) slowest = Math.min(slowest, p.speed);
  }
  await shot('offroad');
  await press({});
  const before = await poll();
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  const after = await poll();
  await shot('reset');
  console.log({ hit, slowestAfterHit: slowest, maxD, resetFrom: before.s, resetTo: after.s, checkpoint: ((after.next - 1) * after.length) / 16, speed: after.speed });
} else if (mode === 'reverse') {
  // 유턴해서 역주행으로 한 바퀴 넘게 달린다
  await page.evaluate(() => (window.__race.car.yaw += Math.PI));
  let travelled = 0;
  let last = (await poll()).s;
  let warned = false;
  const t0 = Date.now();
  const lapLength = (await poll()).length;
  while (travelled > -lapLength - 60 && Date.now() - t0 < 180000) {
    const k = await page.evaluate(() => {
      const { car, track } = window.__race;
      const v = Math.max(5, car.forwardSpeed);
      const p = track.at(car.proj.s - 7 - v * 0.42);
      const e = Math.atan2(p.x - car.x, p.z - car.z) - car.yaw;
      let c = 0;
      for (let a = 0; a < 50; a += 4) c = Math.max(c, Math.abs(track.at(car.proj.s - a).curvature));
      return { err: Math.atan2(Math.sin(e), Math.cos(e)), v, max: Math.sqrt(22 / Math.max(c, 0.001)) };
    });
    await press({ throttle: k.v < k.max, brake: k.v > k.max + 4, left: k.err > 0.03, right: k.err < -0.03 });
    const p = await poll();
    let ds = p.s - last;
    if (ds > p.length / 2) ds -= p.length;
    if (ds < -p.length / 2) ds += p.length;
    travelled += ds;
    last = p.s;
    if (p.notice === 'warn' && !warned) {
      warned = true;
      await page.waitForTimeout(300); // 알림이 다 나타난 뒤 찍는다
      await shot('reverse');
    }
  }
  const p = await poll();
  console.log({ travelled, length: p.length, laps: p.laps, warned });
} else {
  const marks = [60, 120, 330, 430, 560, 700, 780, 900, 985, 1100, 1240, 1290, 1420, 1600];
  let next = 0;
  let p = await poll();
  let maxSpeed = 0;
  let boosted = false;
  const t0 = Date.now();
  await page.evaluate(() => window.__perf());
  const places = [];
  while (p.laps < 1 && Date.now() - t0 < 120000) {
    await press(bot(p.keys));
    p = await poll();
    maxSpeed = Math.max(maxSpeed, p.speed);
    if (places.at(-1) !== p.place) places.push(p.place);
    if (p.boosting && !boosted) {
      boosted = true;
      await shot(`${mode}-boost`);
    }
    if (p.next > 0 && p.s > marks[next]) {
      await shot(`${mode}-${String(marks[next]).padStart(4, '0')}`);
      next++;
    }
  }
  const secs = (Date.now() - t0) / 1000;
  const perf = await page.evaluate(() => window.__perf());
  await page.waitForTimeout(150);
  await shot(`${mode}-finish`);
  await press({});
  await page.waitForFunction(() => window.__race.mode === 'results');
  await page.waitForTimeout(400);
  await shot(`${mode}-results`);
  console.log('순위 변화:', places.join(' → '), '| 화면:', (await poll()).mode);
  console.log({ laps: p.laps, lastLap: p.lastLap, maxKmh: maxSpeed * 3.6, fps: perf.frames / secs, worstFrameMs: perf.worst, stats: await page.evaluate(() => window.__stats) });
}
console.log('gpu:', await page.evaluate(() => {
  const g = document.createElement('canvas').getContext('webgl2');
  return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
}));
console.log('콘솔 문제:', problems.length ? problems : '없음');
await browser.close();
