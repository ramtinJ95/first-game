import { expect } from '@playwright/test';
import {
  openGame,
  pause,
  resume,
  rome,
  romaFallsTomorrow,
  untilDay,
} from '../../../e2e/support.ts';
import {
  foodShortfall,
  foodShortUnlessWaiting,
  loadWarnings,
  ownCityInDangerTomorrow,
  ownSiegeTomorrow,
  ownStormDangerTomorrow,
  ownStormSiegeTomorrow,
  ownWallsDownTomorrow,
  ownWallsDownFewTomorrow,
  ownSiegeReliefTomorrow,
  showOwnCity,
  slowFoodDeficit,
  smallSallyTomorrow,
} from '../../../e2e/warnings-game.ts';
import {
  arretiumOutlookTomorrow,
  hostTurnsTomorrow,
  type Told,
} from '../../../e2e/siege-lines-game.ts';
import { dropSave } from '../../../e2e/support.ts';
import { pageData } from '../../../src/app/page.ts';
import { saveGame } from '../../../src/sim/save.ts';
import { defineScenario } from '../scenario.ts';

export default defineScenario({
  name: 'warnings',
  title:
    'A cautious player sees the cost of waiting: recruitment upkeep, continuing desertion, own-city siege pauses, quiet sallies and a modal defeat',
  async run({ page, shot }) {
    await openGame(page, { query: 'draw=full', pauses: true });
    await loadWarnings(page, foodShortfall());
    await showOwnCity(page, 'Roma');
    await page
      .getByTestId('city-panel')
      .getByRole('button', { name: /^Spearmen/ })
      .click();
    await page.getByTestId('recruit-warning').scrollIntoViewIfNeeded();
    await shot(
      'recruit-shortfall',
      'A lasting deficit warns at any distance: 8 days of food and 826 days of gold, as the top bar counts them, both red, and the raise asks Raise anyway',
    );

    await loadWarnings(page, foodShortUnlessWaiting());
    await showOwnCity(page, 'Roma');
    await page
      .getByTestId('city-panel')
      .getByRole('button', { name: /^Spearmen/ })
      .click();
    await page.getByTestId('recruit-warning').scrollIntoViewIfNeeded();
    await shot(
      'recruit-wait',
      'A regiment the filling granary would carry later names the day: food lasts about 669 days now, raised in about 251 days the men are fed as the people grow, and Raise anyway stays',
    );

    await loadWarnings(page, slowFoodDeficit());
    await showOwnCity(page, 'Roma');
    await page.getByTestId('recruit-forecast').scrollIntoViewIfNeeded();
    await shot(
      'recruit-growth-closes',
      "With Spearmen selected, a small deficit the growing people close stays plain: 2,808 days at today's yields, no warning, and a plain Raise troops",
    );

    const hungry = foodShortfall();
    const stores = hungry.factions[rome]?.stores;
    if (!stores) throw new Error('Rome missing');
    stores.food = -1000;
    await loadWarnings(page, hungry);
    await resume(page);
    await untilDay(page, hungry.day + 3);
    await pause(page);
    await page.keyboard.press('Escape');
    await page.getByTestId('desertion-standing').waitFor();
    await shot(
      'standing-desertion',
      'Hunger stays visible each day after its first notice; the Chronicle tracks start, a tenth lost and the final total instead of daily spam',
    );

    for (const [name, make, line, title] of [
      [
        'own-siege-begins',
        ownSiegeTomorrow,
        /besieges Capua/,
        'The siege of your own city pauses on its first day, says it holds 59 days of food against 2,000 men, and that your nearest army of 1,500 is too few to break them: raise men or seek peace',
      ],
      [
        'own-siege-storm',
        ownStormSiegeTomorrow,
        /besieges Capua: it holds about 9 days against these men/,
        'Against 6,500 men who can storm Capua once its walls wear down, the siege line says it holds about 9 days, and that 1,500 men are too few to break them',
      ],
      [
        'own-siege-relief',
        ownSiegeReliefTomorrow,
        /besieges Capua: it holds about 9 days against these men\. Your First Legion, 10,000 men, can break it/,
        'With 10,000 men who can reach Capua within those 9 days and break the 6,500 by the odds the AI relieves its own cities at, the line names the First Legion and says to relieve it',
      ],
      [
        'own-storm-danger',
        ownStormDangerTomorrow,
        /Capua is in danger: a storm can take the city within 7 days/,
        'A week before the besiegers could storm it, with the walls still above 160 of 200, the danger line pauses the game and weighs the 1,500 men against the 6,500',
      ],
      [
        'own-city-danger',
        ownCityInDangerTomorrow,
        /Capua is in danger: 7 days of food/,
        'Seven days of food left: a second pause says 1,500 men are too few to break 2,000, so raise men or seek peace',
      ],
      [
        'own-walls-down',
        ownWallsDownTomorrow,
        /Capua is in danger: the walls are down/,
        'A siege by 6,500 on bare walls warns of a storm they can make now, and that no army can reach Capua in time',
      ],
      [
        'own-walls-down-few',
        ownWallsDownFewTomorrow,
        /besieges Capua: it holds about 59 days/,
        'On bare walls 2,000 men are too few to storm, so no danger line says a storm can take Capua: the siege line counts its 59 days of food',
      ],
    ] as const) {
      await loadWarnings(page, make());
      await resume(page);
      const alert = page.getByTestId('alerts').getByRole('button').filter({ hasText: line });
      await expect(alert).toContainText('Paused');
      await alert.click();
      await shot(name, title);
    }

    for (const [name, make, line, title] of [
      [
        'own-siege-outlook',
        arretiumOutlookTomorrow,
        /Arretium now holds about \d+ days against these men and the 2,410 marching to join them, not \d+\./,
        'A second host of 2,410 sets out to join the siege of Arretium: the siege is told again, now about 20 days and not 55, with no stop, as the city holds more than a week',
      ],
      [
        'host-turned',
        () => hostTurnsTomorrow(false),
        /has turned from Capua and is marching on Arretium/,
        'A host told marching on Capua turns on Arretium: the new line names the city it turned from',
      ],
      [
        'host-turned-away',
        () => hostTurnsTomorrow(true),
        /has turned away from Capua/,
        "A host told marching on Capua turns off Rome's land: a quiet line says it has turned away",
      ],
    ] as const satisfies readonly (readonly [string, () => Told, RegExp, string])[]) {
      const { state, told } = make();
      await pause(page);
      await dropSave(
        page,
        saveGame(
          state,
          pageData({
            chronicle: [],
            camera: undefined,
            selection: undefined,
            panel: undefined,
            occupied: new Map(),
            told: new Set(told),
            weakSieges: new Map(),
          }),
        ),
      );
      await page
        .getByTestId('time-controls-day')
        .and(page.locator(`[data-day="${state.day}"]`))
        .waitFor();
      await resume(page);
      const alert = page.getByTestId('alerts').getByRole('button').filter({ hasText: line });
      await alert.first().waitFor();
      await pause(page);
      await alert.first().click();
      await shot(name, title);
    }

    const small = smallSallyTomorrow();
    await loadWarnings(page, small);
    await resume(page);
    await untilDay(page, small.day + 3);
    await pause(page);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Chronicle', exact: true }).click();
    await shot(
      'quiet-sally',
      'A one-day 100-man sally does not pause a realm with a reserve: one quiet result in the corner, details in the Chronicle',
    );
    await page.getByRole('button', { name: 'Chronicle', exact: true }).click();

    await loadWarnings(page, romaFallsTomorrow());
    await resume(page);
    await page.getByRole('dialog', { name: 'Rome has fallen' }).waitFor();
    await shot(
      'defeat-dialog',
      'Defeat is a native modal dialog: focus stays inside it and the backdrop makes the game beneath inert',
    );
  },
});
