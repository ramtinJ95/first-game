import { describe, expect, it } from 'vitest';
import type { Order } from '../sim/orders/orders.ts';
import { unrestDaysLeft, unrestText } from '../ui/describe.ts';
import { changeCityOwner } from '../sim/cities.ts';
import { buildFixture, FIXTURE as f, fixtureWorld } from '../sim/fixture.ts';
import mapData from '../../data/map/map.json' with { type: 'json' };
import type { CityId, FactionId } from '../sim/ids.ts';
import { parseMap } from '../sim/map.ts';
import { newGame } from '../sim/new-game.ts';
import { expectConsistent } from '../sim/references.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { newWar, warKey } from '../sim/state/war.ts';
import { tick } from '../sim/tick.ts';
import { buildWorld } from '../sim/world/world.ts';
import { cityBalance } from '../ui/describe.ts';
import { fullDefences } from '../sim/systems/sieges.ts';
import { notice } from '../sim/systems/notice.ts';
import { SYSTEMS } from '../sim/systems.ts';
import { dailyText, fateChoices, holdText, type FateChoice } from './fates.ts';

const map = parseMap(mapData);
const world = buildWorld(map);
const rome = 'rome' as FactionId;
const mediolanum = 'mediolanum' as CityId;

/** The tester's game: Rome's army stands at Mediolanum, whose garrison is gone, and takes it the next day. */
function mediolanumFalls(): GameState {
  const state = newGame(map, { seed: 1, player: 'rome' });
  const city = state.cities[mediolanum];
  const army = Object.values(state.armies).find((a) => a.owner === rome);
  if (!city || !army) throw new Error('the new game changed');
  state.wars[warKey(rome, city.owner)] = newWar(rome, city.owner, state.day);
  army.activity = { kind: 'idle', position: { ...city.position } };
  city.garrison = 0;
  city.foodDays = 0;
  return tick(state, [], world).state;
}

/** The day less the AI's notice, its costliest system here, which writes only what the AI reads. */
const DAY = SYSTEMS.filter((system) => system !== notice);

function play(state: GameState, choice: FateChoice, days: number): GameState {
  let current = tick(state, choice.order ? [choice.order] : [], world, DAY).state;
  for (let i = 1; i < days; i++) current = tick(current, [], world, DAY).state;
  return current;
}

function yieldOf(state: GameState) {
  const city = state.cities[mediolanum];
  if (!city) throw new Error('no Mediolanum');
  return cityBalance(state, city);
}

/** Mediolanum fallen to Rome, with its three fates in the order the prompt gives them. */
function fates() {
  const fallen = mediolanumFalls();
  const [occupy, sack, enslave] = fateChoices(fallen, world, mediolanum);
  if (!occupy || !sack || !enslave) throw new Error('three fates');
  return { fallen, occupy, sack, enslave };
}

describe('fateChoices', () => {
  it("gives each fate's yield in unrest, as the city yields it the next day", () => {
    const { fallen, occupy, sack, enslave } = fates();
    expect(fallen.cities[mediolanum]?.owner).toBe(rome);

    expect(occupy.unrestDays).toBe(fallen.cities[mediolanum]?.unrestDays);
    expect(occupy.calm.gold).toBeGreaterThan(occupy.unrest.gold * 2);
    // Unrest cuts only gold and manpower: the people grow their own food from the first day.
    expect(occupy.calm.food).toBeCloseTo(occupy.unrest.food, 6);

    // A day of unrest passes before the next day's yield, which raises it a little.
    for (const choice of [occupy, sack, enslave]) {
      const nextDay = yieldOf(play(fallen, choice, 1));
      expect(Math.abs(nextDay.gold - choice.unrest.gold)).toBeLessThan(0.05 * nextDay.gold);
      expect(Math.abs(nextDay.food - choice.unrest.food)).toBeLessThan(0.5);
    }
    expect(sack.calm.gold).toBeLessThan(occupy.calm.gold);
  });

  it('gives the yield of an occupied city once calm, as the city yields it a hundred days on', () => {
    const { fallen, occupy } = fates();
    const hundredDaysOn = play(fallen, occupy, 100);
    expect(hundredDaysOn.cities[mediolanum]?.unrestDays).toBe(0);
    const calm = yieldOf(hundredDaysOn);
    expect(occupy.calm.gold).toBeCloseTo(calm.gold, 0);
    expect(Math.abs(occupy.calm.food - calm.food)).toBeLessThan(0.1 * Math.abs(calm.food) + 0.5);
    expect(Math.abs(occupy.calm.manpower - calm.manpower)).toBeLessThan(0.1 * calm.manpower);
    expectConsistent(hundredDaysOn);
  });

  it.each([
    ['sacked', 'sack'],
    ['enslaved', 'enslave'],
  ] as const)(
    'gives the yield of the city once calm after it is %s, as it yields it the day its unrest ends',
    (_, kind) => {
      const { fallen, [kind]: choice } = fates();
      const after = play(fallen, choice, choice.unrestDays + 1);
      expect(after.cities[mediolanum]?.unrestDays).toBe(0);
      const real = yieldOf(after);
      expect(Math.abs(choice.calm.gold - real.gold)).toBeLessThan(0.1 * real.gold);
      expect(Math.abs(choice.calm.food - real.food)).toBeLessThan(0.1 * Math.abs(real.food) + 0.5);
      expectConsistent(after);
    },
  );

  it('writes a day of yield with its sign', () => {
    expect(dailyText({ gold: 2.14, food: -0.4, manpower: 120 })).toBe(
      '+2.1 gold, −0.4 food, +120 manpower',
    );
  });
});

/** Carthago fell to Rome today with a Forum and Towers, and Rome's army stands at it. */
function carthagoFallen() {
  const state = buildFixture();
  const carthago = state.cities[f.carthago];
  const army = state.armies[f.romanArmy];
  if (!carthago || !army) throw new Error('no Carthago or no Roman army');
  carthago.buildings = ['forum', 'towers'];
  changeCityOwner(state, f.carthago, f.rome);
  carthago.fellOn = state.day;
  army.activity = { kind: 'idle', position: { ...carthago.position } };
  return state;
}

describe('fateChoices and buildings', () => {
  it('says that occupying and enslaving keep the buildings, and that a sack destroys them', () => {
    const choices = fateChoices(carthagoFallen(), fixtureWorld(), f.carthago);
    const byKind = Object.fromEntries(choices.map((choice) => [choice.kind, choice]));
    expect(byKind['occupy']).toMatchObject({
      buildingsKept: ['forum', 'towers'],
      buildingsLost: [],
    });
    expect(byKind['enslave']).toMatchObject({
      buildingsKept: ['forum', 'towers'],
      buildingsLost: [],
    });
    expect(byKind['sack']).toMatchObject({ buildingsKept: [], buildingsLost: ['forum', 'towers'] });
  });
});

describe('fateChoices and a temple', () => {
  /** Carthago fell to Rome today with a Temple, which counts its unrest down faster while it stands. */
  function carthagoWithTemple() {
    const state = buildFixture();
    const carthago = state.cities[f.carthago];
    const army = state.armies[f.romanArmy];
    if (!carthago || !army) throw new Error('no Carthago or no Roman army');
    carthago.buildings = ['temple'];
    changeCityOwner(state, f.carthago, f.rome);
    carthago.fellOn = state.day;
    army.activity = { kind: 'idle', position: { ...carthago.position } };
    return state;
  }

  function daysUntilCalm(start: GameState, order: Order | undefined): number {
    let state = tick(start, order ? [order] : [], fixtureWorld()).state;
    let days = 1;
    while ((state.cities[f.carthago]?.unrestDays ?? 0) > 0) {
      state = tick(state, [], fixtureWorld()).state;
      days += 1;
    }
    expectConsistent(state);
    return days;
  }

  it('counts the days of unrest at the pace the rules count them, with the temple kept or sacked', () => {
    const fallen = carthagoWithTemple();
    const [occupy, sack, enslave] = fateChoices(fallen, fixtureWorld(), f.carthago);
    if (!occupy || !sack || !enslave) throw new Error('three fates');
    expect(occupy.buildingsKept).toEqual(['temple']);
    expect(sack.buildingsLost).toEqual(['temple']);
    for (const choice of [occupy, sack, enslave]) {
      expect(daysUntilCalm(fallen, choice.order)).toBe(choice.unrestDays);
    }
    expect(occupy.unrestDays).toBeLessThan(fallen.cities[f.carthago]?.unrestDays ?? 0);
    expect(enslave.unrestDays).toBeLessThan(sack.unrestDays);
    const carthago = fallen.cities[f.carthago];
    if (carthago)
      expect(unrestText(unrestDaysLeft(fallen, carthago))).toBe(`${occupy.unrestDays} days left`);
  });
});

describe('the stores of a fallen city', () => {
  it('tells the player the food, walls, and garrison the city holds, and how to keep it', () => {
    const state = mediolanumFalls();
    const city = state.cities[mediolanum];
    if (!city) throw new Error('no Mediolanum');
    const full = fullDefences(city);
    expect(holdText(city)).toBe(
      `It holds ${Math.floor(full.foodDays / 2)} of ${full.foodDays} days of food, walls of ${Math.round(city.walls)} of ${full.walls}, and a garrison of ${city.garrison} of ${full.garrison.toLocaleString('en')}. A siege cannot take it while an army of yours stands at it.`,
    );
  });
});
