import { expect } from '@playwright/test';
import { carthageNearsWar, dropSave, openGame, pause, untilDrawn } from '../../../e2e/support.ts';
import type { FactionId } from '../../../src/sim/ids.ts';
import { newWar, warKey } from '../../../src/sim/state/war.ts';
import { defineScenario } from '../scenario.ts';

export default defineScenario({
  name: 'one-at-a-time',
  title:
    'Macedon is at war with Rome, so Carthage, near the strength it needs, may not declare: the At peace list says why and the share it would stand at once that war ends',
  async run({ page, shot }) {
    await openGame(page);
    const state = carthageNearsWar();
    const macedon = 'macedon' as FactionId;
    state.wars[warKey(state.player, macedon)] = newWar(macedon, state.player, state.day);
    await pause(page);
    await dropSave(page, state);
    await expect(page.getByTestId('time-controls-day')).toHaveAttribute(
      'data-day',
      String(state.day),
    );
    await untilDrawn(page);
    await page.getByTestId('wars-button').click();
    const row = page
      .getByTestId('wars-panel')
      .getByTestId('threat-row')
      .filter({ hasText: /Carthage may not declare war on you now: Macedon is at war with you/ });
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await shot(
      'one-at-a-time-at-peace',
      '1280 × 720: Carthage may not declare while Macedon is at war with Rome, and the row gives the share it would stand at once that war ends',
    );
  },
});
