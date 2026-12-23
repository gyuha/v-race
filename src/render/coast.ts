import { Color, FogExp2, Vector3 } from 'three';
import { bakeSurface } from './bake';
import { fbm } from './noise';
import { buildRoad } from './road';
import { buildRocks, buildScenery } from './scenery';
import { buildSea, buildTerrain, CoastLand, landMaterial } from './terrain';
import { buildVegetation, coastFlora } from './vegetation';
import type { Look } from './world';

/** 지중해풍 해안도로 */
export const coast: Look = {
  sun: { dir: new Vector3(-0.42, 0.46, 0.78).normalize(), color: 0xffe2bd, power: 6 },
  sky: { rayleigh: 1.3, mie: 0.004, mieG: 0.78, cloudCoverage: 0.42, cloudDensity: 0.45 },
  ground: new Color(0.16, 0.15, 0.12),
  fog: new FogExp2(new Color(0.5, 0.6, 0.72), 0.00042),
  shadow: { center: new Vector3(30, 0, -170), half: 560 },
  *build(renderer, track, time) {
    const surfaces = {
      rock: bakeSurface(renderer, 'rock', 9),
      grass: bakeSurface(renderer, 'grass', 5),
      litter: bakeSurface(renderer, 'litter', 5),
      gravel: bakeSurface(renderer, 'gravel', 7),
    };
    yield 0.08;
    const land = new CoastLand(track);
    yield 0.35;
    const vegetation = buildVegetation(renderer, track, land, surfaces, time, coastFlora(land));
    yield 0.6;
    const rocks = buildRocks(land, landMaterial(surfaces, false), [-420, 900, -330, 460], (x, z, at, rand) => {
      const shore = at.y > -2.5 && at.y < 2.5;
      const outcrop = fbm(x / 30, z / 30, 3, 65) > 0.6 && at.slope > 0.2;
      if (!shore && !(outcrop && rand() < 0.5) && rand() > 0.012) return 0;
      if (at.road < 17) return 0;
      return shore ? 0.6 + rand() ** 3 * 4.6 : 0.35 + rand() ** 2 * 2;
    });
    const road = buildRoad(track, surfaces, {
      center: 'rgba(226,224,214,0.93)',
      dirt: [0.24, 0.2, 0.15],
      rail: { color: [196, 199, 200], metalness: 0.85, roughness: 0.42 },
    });
    yield 0.8;
    return {
      terrain: buildTerrain(land, landMaterial(surfaces, true)),
      solid: [
        road,
        rocks,
        buildScenery(track),
        vegetation.group,
      ],
      loose: [buildSea(land, time)],
      vegetation,
      dust: null,
    };
  },
};
