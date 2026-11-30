import { expect } from '@playwright/test';
import { camera, cityPoint, map, openGame, pause, untilDrawn } from '../../../e2e/support.ts';
import { loadSave } from '../../../e2e/watch.ts';
import type { FactionId } from '../../../src/sim/ids.ts';
import { newGame } from '../../../src/sim/new-game.ts';
import { TROOPS, troopsFor } from '../../../src/sim/troops.ts';
import { ownTroopText } from '../../../src/ui/signature-text.ts';
import { defineScenario } from '../scenario.ts';

export default defineScenario({
  name: 'own-troop-lines',
  title:
    "Rome's recruit cards at Roma: the Legionaries and the Triarii each say what they do better than the troop they stand in for, and what they cost",
  viewport: { width: 1280, height: 720 },
  async run({ page, shot }) {
    const rome = 'rome' as FactionId;
    await openGame(page, { power: 'rome' });
    await pause(page);
    const state = newGame(map, { seed: 1, player: 'rome' });
    const stores = state.factions[rome]?.stores;
    if (stores) Object.assign(stores, { gold: 20_000, food: 5_000, manpower: 6_000 });
    await loadSave(page, state);
    await untilDrawn(page);
    const roma = cityPoint('roma');
    const point = camera(page).screen({ x: roma.x, y: roma.y + 40 });
    await page.mouse.click(point.x, point.y);
    await expect(page.getByTestId('city-name')).toHaveText('Roma');
    const own = troopsFor(rome).filter((troop) => TROOPS[troop].signature);
    const lines = page.getByTestId('recruit-own');
    await expect(lines).toHaveText(own.map((troop) => ownTroopText(troop) ?? ''));
    await lines.last().scrollIntoViewIfNeeded();
    await shot('cards-rome', "Rome's own two troops last, each with its line");
  },
});
