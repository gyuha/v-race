import { RIVALS } from './config';
import type { Race } from './race';
import type { Track } from './track';

/** 트랙 바깥 여백 (m) */
const MARGIN = 24;

/** 위에서 내려다본 트랙 전체 지도. SVG 좌표 = 월드의 (x, z) 그대로 쓴다. */
export class Minimap {
  private readonly rivals: SVGElement[];
  private readonly player: SVGElement;

  constructor(track: Track) {
    const xs = track.samples.map((p) => p.x);
    const zs = track.samples.map((p) => p.z);
    const x = Math.min(...xs) - MARGIN;
    const z = Math.min(...zs) - MARGIN;
    const svg = document.getElementById('map')!;
    svg.setAttribute('viewBox', `${x} ${z} ${Math.max(...xs) + MARGIN - x} ${Math.max(...zs) + MARGIN - z}`);

    const line = track.samples.filter((_, i) => i % 4 === 0).map((p) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`).join(' ');
    const { x: sx, z: sz, tx, tz } = track.samples[0];
    svg.innerHTML = `
      <polygon class="edge" points="${line}" />
      <polygon class="road" points="${line}" />
      <path class="start" d="M${sx - tz * 13} ${sz + tx * 13}L${sx + tz * 13} ${sz - tx * 13}" />
      ${RIVALS.map((r) => `<circle r="11" fill="${r.paint}" />`).join('')}
      <path class="me" d="M0 27L17 -18L0 -10L-17 -18Z" />`;
    this.rivals = [...svg.querySelectorAll('circle')];
    this.player = svg.querySelector('.me')!;
  }

  update(race: Race) {
    // entries는 상대가 RIVALS 순서대로 앞에, 플레이어가 맨 뒤에 있다
    this.rivals.forEach((dot, i) => {
      const shown = i < race.options.rivals;
      dot.style.display = shown ? '' : 'none';
      if (shown) dot.setAttribute('transform', `translate(${race.entries[i].car.x} ${race.entries[i].car.z})`);
    });
    const { car } = race.player;
    this.player.setAttribute('transform', `translate(${car.x} ${car.z}) rotate(${(-car.yaw * 180) / Math.PI})`);
  }
}
