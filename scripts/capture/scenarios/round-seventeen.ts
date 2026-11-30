import { expect } from '@playwright/test';
import {
  camera,
  cityPoint,
  map,
  openGame,
  pause,
  resume,
  untilDrawn,
} from '../../../e2e/support.ts';
import { loadSave } from '../../../e2e/watch.ts';
import type { FactionId, FormationId } from '../../../src/sim/ids.ts';
import { newGame } from '../../../src/sim/new-game.ts';
import { defineScenario } from '../scenario.ts';

export default defineScenario({
  name: 'round-seventeen',
  title:
    "At 1280 × 720: a Rome whose food feeds two more formations is told once, at peace, that food will soon cap its army, with the Canals and their price; and Carthage's Numidian horse card says only that they march faster",
  viewport: { width: 1280, height: 720 },
  async run({ page, shot }) {
    await openGame(page, { power: 'rome' });
    await pause(page);
    const rome = newGame(map, { seed: 1, player: 'rome' });
    const army = Object.values(rome.armies).find((a) => a.owner === ('rome' as FactionId));
    const formation = army && rome.formations[army.formations[0] as FormationId];
    if (!formation) throw new Error('no Roman formation');
    formation.men = 1500;
    await loadSave(page, rome);
    await untilDrawn(page);
    await resume(page);
    const line = page
      .getByTestId('alerts')
      .getByRole('listitem')
      .filter({
        hasText:
          /Food will soon cap your army: it feeds only two more formations of Skirmishers, and men raised past them would desert\. Canals at /,
      });
    await expect(line).toHaveCount(1);
    await pause(page);
    await untilDrawn(page);
    await shot(
      'food-cap-line',
      'Rome at peace, its food feeding only two more formations of Skirmishers, is told once that food will soon cap its army, with the Canals that feed more men and their price; the game runs on',
    );

    await openGame(page, { power: 'carthage' });
    await pause(page);
    const carthage = newGame(map, { seed: 1, player: 'carthage' });
    const stores = carthage.factions['carthage' as FactionId]?.stores;
    if (stores) Object.assign(stores, { gold: 20_000, food: 5_000, manpower: 6_000 });
    await loadSave(page, carthage);
    await untilDrawn(page);
    const carthago = cityPoint('carthago');
    const point = camera(page).screen({ x: carthago.x, y: carthago.y + 40 });
    await page.mouse.click(point.x, point.y);
    await expect(page.getByTestId('city-name')).toHaveText('Carthago');
    const numidian = page.getByTestId('recruit-own').filter({ hasText: /^Fast horse: / });
    await expect(numidian).toHaveText(
      'Fast horse: marches faster than light cavalry, but hits softer. Costs more.',
    );
    await numidian.scrollIntoViewIfNeeded();
    await untilDrawn(page);
    await shot(
      'numidian-card',
      "Carthage's Numidian horse card: fast horse that marches faster than light cavalry and hits softer, with no word of raiding",
    );
  },
});
