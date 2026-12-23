const el = (id: string) => document.getElementById(id)!;

/** 지금까지 바꾼 화면이 실제로 그려질 때까지 기다린다. 가려진 탭은 그리지 않으므로 기다리지 않는다. */
export const nextPaint = () => new Promise<void>((done) => (document.hidden ? done() : requestAnimationFrame(() => setTimeout(done))));

/** 코스를 만드는 동안 진행률을 보여 주는 화면. 떠 있는 동안 메뉴는 조작할 수 없다. */
export const loading = {
  get active() {
    return document.body.dataset.loading !== undefined;
  },
  show(course: string, done: number) {
    const { dataset } = document.body;
    dataset.loading ??= 'course';
    const first = dataset.loading === 'first';
    el('loading').classList.toggle('beside', !first);
    el('menu').inert = true;
    if (!first) el('loading-name').textContent = course;
    el('loading-text').textContent = first ? `${course} 코스를 만드는 중` : '코스를 만드는 중';
    const { style } = el('loading-fill');
    style.transition = done ? '' : 'none'; // 지난번에 찬 막대가 줄어드는 모습은 보이지 않게
    style.transform = `scaleX(${done})`;
    return nextPaint();
  },
  hide() {
    delete document.body.dataset.loading;
    el('menu').inert = false;
  },
};
