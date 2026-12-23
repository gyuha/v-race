import type { CarInput } from './car';

const KEYS = {
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  drift: ['Space'],
  boost: ['ShiftLeft', 'ShiftRight'],
};
const HANDLED = new Set(Object.values(KEYS).flat());

export class Keyboard {
  /** 레이스 중에만 키를 가로챈다. 메뉴에서는 브라우저 기본 동작을 쓴다. */
  enabled = false;
  private readonly down = new Set<string>();

  constructor(onReset: () => void) {
    addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      if (HANDLED.has(e.code)) {
        e.preventDefault(); // 스페이스, 방향키로 페이지가 스크롤되는 것을 막는다
        this.down.add(e.code);
      } else if (e.code === 'KeyR' && !e.repeat && !e.metaKey && !e.ctrlKey) onReset();
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  clear() {
    this.down.clear();
  }

  read(): CarInput {
    const on = (codes: string[]) => (codes.some((c) => this.down.has(c)) ? 1 : 0);
    return {
      throttle: on(KEYS.up),
      brake: on(KEYS.down),
      steer: on(KEYS.left) - on(KEYS.right),
      drift: on(KEYS.drift) > 0,
      boost: on(KEYS.boost) > 0,
    };
  }
}
