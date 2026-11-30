import type { FactionId } from '../../../src/sim/ids.ts';
import type { MapPoint } from '../../../src/sim/state/map-point.ts';
import { armyOf, camera, map, openGame, pause, playDays } from '../../../e2e/support.ts';
import { newGame } from '../../../src/sim/new-game.ts';
import { loadSave } from '../../../e2e/watch.ts';
import { defineScenario } from '../scenario.ts';

const MACEDON = 'macedon' as FactionId;
const COMO_WEST: MapPoint = { x: 2270, y: 1828.2 };
const COMO_EAST: MapPoint = { x: 2330, y: 1828.2 };
const URMIA: MapPoint = { x: 5262, y: 2760 };

export default defineScenario({
  name: 'lakes-flags-folds',
  title:
    "Macedon and the minors at the widest zoom, Macedon's army marching round Lake Como, and the folds round Lake Urmia",
  async run({ page, shot }) {
    await openGame(page);
    await pause(page);
    const start = newGame(map, { seed: 1, player: 'macedon' });
    await loadSave(page, start);
    const view = camera(page);
    // Loading another power's game frames its land, so zoom out until both cameras clamp.
    await view.zoom({ x: 640, y: 360 }, -30);
    await page.waitForTimeout(800);
    await shot(
      'minors-widest',
      "The widest zoom as Macedon on day 1: Macedon's blue flag and land beside the minors' flags",
    );

    const army = armyOf(start, MACEDON);
    army.activity = { kind: 'idle', position: COMO_WEST };
    await loadSave(
      page,
      playDays(start, 1, [{ kind: 'moveArmy', faction: MACEDON, army: army.id, to: COMO_EAST }]),
    );
    await view.jumpTo({ x: 2300, y: 1835 }, 4);
    await page.waitForTimeout(1500);
    await shot(
      'lake-como',
      'An army a day into a march from west of Lake Como to east of it, on its way round the foot of the lake',
    );
    await view.jumpTo(URMIA, 0.1);
    await view.jumpTo(URMIA, 1.1);
    await page.waitForTimeout(2500);
    await shot('urmia-folds', 'The folds of the ranges round Lake Urmia at the middle zoom');
  },
});
