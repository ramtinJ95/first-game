import { expect, type Page } from '@playwright/test';
import {
  armyOf,
  carthage,
  carthageNearsWar,
  cityPoint,
  declareWar,
  dropSave,
  map,
  openGame,
  pause,
  playDays,
  resume,
  rome,
  untilDrawn,
  withFormations,
} from '../../../e2e/support.ts';
import { FOOD_CAP_KEY } from '../../../src/app/food-cap.ts';
import { THREAT_BAND } from '../../../src/app/threat-news.ts';
import { pageData } from '../../../src/app/page.ts';
import { nameNewArmy } from '../../../src/sim/army-names.ts';
import { allocateId, type CityId, type FormationId } from '../../../src/sim/ids.ts';
import { newGame } from '../../../src/sim/new-game.ts';
import { removeRecord } from '../../../src/sim/records.ts';
import { saveGame } from '../../../src/sim/save.ts';
import { sightOf } from '../../../src/sim/sight.ts';
import type { Day } from '../../../src/sim/state/day.ts';
import type { GameState } from '../../../src/sim/state/game-state.ts';
import { buildWorld } from '../../../src/sim/world/world.ts';
import { defineScenario } from '../scenario.ts';

/** The save of the game with what its page was told. */
const withTold = (state: GameState, told: readonly string[]) =>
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
  );

/** Carthage by Roma on day 400, on one notice since day 300 whose warning of day 306 stopped the game at 100%: its reminder runs on. */
function reminderRunsOn(): string {
  const state = carthageNearsWar();
  state.day = 400 as Day;
  for (const truce of Object.values(state.truces)) truce.endsOn = (400 + 365) as Day;
  const punic = state.factions[carthage];
  if (!punic) throw new Error('no Carthage');
  punic.noticeSince = 300 as Day;
  // Fed, Rome hears no food line that day to push the reminder out of the corner's five.
  for (const city of Object.values(state.cities))
    if (city.owner === rome) city.buildings.push('canals', 'reservoirs');
  return withTold(state, [
    'threat:carthage:306',
    'threat-stop:carthage:306:100:roma:100:330',
    `threat-band:carthage:300:${100 / THREAT_BAND}:306`,
  ]);
}

/** Rome near its food cap on day 60, told of it on day 20 when it could not pay for the Canals at Roma, and now holding 9,000 gold. */
function foodLineAgain(): string {
  const state = newGame(map, { seed: 1, player: 'rome' });
  state.day = 60 as Day;
  const formation = state.formations[armyOf(state, rome).formations[0] as FormationId];
  const stores = state.factions[rome]?.stores;
  if (!formation || !stores) throw new Error('no Roman formation or stores');
  formation.men = 1500;
  stores.gold = 9000;
  return withTold(state, [FOOD_CAP_KEY, 'foodCap-unpaid:20:roma:canals']);
}

/**
 * Carthage at war with Rome besieging Roma's 2,500 with 3,000 men, and its 1,500 marching on Roma
 * from Massalia, saved the day before Rome first sees them: too few alone to starve Roma, and
 * joining a siege that can, as round eighteen's 800 Macedonians on a besieged Roma.
 */
function marchJoinsSiege(): GameState {
  const world = buildWorld(map);
  const state = newGame(map, { seed: 1, player: 'rome' });
  declareWar(state, rome, carthage);
  for (const army of Object.values(state.armies))
    if (army.owner === rome) {
      for (const id of army.formations) removeRecord(state.formations, id);
      removeRecord(state.armies, army.id);
    }
  const roma = state.cities['roma' as CityId];
  if (!roma) throw new Error('no Roma');
  roma.garrison = 2500;
  const marcher = withFormations(state, armyOf(state, carthage), [['spearmen', 1500]]);
  marcher.activity = { kind: 'idle', position: cityPoint('massalia') };
  const camp = allocateId(state, 'army');
  state.armies[camp] = {
    ...marcher,
    id: camp,
    name: nameNewArmy(state, carthage),
    formations: [],
    activity: { kind: 'idle', position: cityPoint('roma') },
  };
  const besiegers = state.armies[camp];
  if (!besiegers) throw new Error('no camp');
  withFormations(state, besiegers, [['spearmen', 3000]]);
  let current = playDays(state, 1, [
    { kind: 'moveArmy', faction: carthage, army: marcher.id, to: cityPoint('roma') },
  ]);
  for (let day = 0; day < 60; day++) {
    const next = playDays(current, 1);
    if (sightOf(next, world, rome).armies.has(marcher.id)) return current;
    current = next;
  }
  throw new Error("Carthage's march never came into Rome's sight");
}

async function lineOf(page: Page, save: GameState | string, line: RegExp) {
  await pause(page);
  await dropSave(page, save);
  await untilDrawn(page);
  await resume(page);
  const item = page.getByTestId('alerts').getByRole('listitem').filter({ hasText: line });
  await item.first().waitFor({ state: 'attached' });
  await pause(page);
  await expect(item.first().getByTestId('alert-paused')).toHaveCount(0);
  await item.first().scrollIntoViewIfNeeded();
  await untilDrawn(page);
}

export default defineScenario({
  name: 'round-eighteen',
  title:
    'At 1280 × 720, the lines of round eighteen that run the game on: a reminder of a notice that has stopped the game, the food line again once the treasury can pay, and a march too few alone that joins a siege',
  viewport: { width: 1280, height: 720 },
  async run({ page, shot }) {
    await openGame(page, { pauses: true });
    await lineOf(
      page,
      reminderRunsOn(),
      /Carthage still stands near war, as warned on Year 1, day 306: \d+% near Roma, and it may declare any day now if it holds it\. The game ran on: it stopped for this threat on Year 1, day 306\. See At peace in Wars\./,
    );
    await shot(
      'reminder-ran-on',
      'Carthage still stands near war 94 days after the warning that stopped the game: the reminder is told in a line and the game runs on',
    );

    await lineOf(
      page,
      foodLineAgain(),
      /You can now pay for what feeds more men, as told on Year 1, day 20: Canals at Roma, 4,000 gold, feed [\d,]+ more men\./,
    );
    await shot(
      'food-line-again',
      'Rome, told on day 20 of the Canals it could not pay for, is told once more on the first day its treasury can; the game runs on',
    );

    await openGame(page, { pauses: false });
    await lineOf(
      page,
      marchJoinsSiege(),
      /is marching on Roma, too few alone to starve its garrison of [\d,]+, but it joins the [\d,]+ men besieging it/,
    );
    await shot(
      'march-joins-siege',
      "Carthage's 1,500 marching on a besieged Roma: too few alone to starve its garrison, but it joins the 3,000 besieging it",
    );
  },
});
