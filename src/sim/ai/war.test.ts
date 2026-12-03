import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { changeCityOwner } from '../cities.ts';
import type { CityId, FactionId } from '../ids.ts';
import { parseMap } from '../map.ts';
import { newGame } from '../new-game.ts';
import { executeOrder } from '../orders/orders.ts';
import { expectConsistent } from '../references.ts';
import type { Day } from '../state/day.ts';
import type { GameState } from '../state/game-state.ts';
import { warKey } from '../state/war.ts';
import { ADMIN_CITIES, limitsOf } from '../systems/economy.ts';
import { buildWorld } from '../world/world.ts';
import { buildFixture, FIXTURE, fixtureWorld, onNotice } from '../fixture.ts';
import { decideOrders } from './decide.ts';
import {
  HOARD_ODDS_SHARE,
  MUSTER_SHARE,
  NOTICE_SHARE,
  STAY_HOME_CAP,
  STAY_HOME_PER_YEAR,
} from './thresholds.ts';
import { warReadiness } from './war.ts';
import { GUARD_BAND, GUARD_DAYS, GUARD_DETER_DAYS } from '../guards.ts';

const map = parseMap(
  JSON.parse(readFileSync(new URL('../../../data/map/map.json', import.meta.url), 'utf8')),
);
const world = buildWorld(map);
const rome = 'rome' as FactionId;
const carthage = 'carthage' as FactionId;

/** Eight minor cities west of Carthago, which grow Carthage to twelve, a third past ADMIN_CITIES. */
const WEST: readonly CityId[] = [
  'caralis',
  'cirta',
  'iol-caesarea',
  'cidamus',
  'tarraco',
  'carthago-nova',
  'numantia',
  'burdigala',
] as CityId[];

function spearmenOf(state: GameState, owner: FactionId) {
  const army = Object.values(state.armies).find((a) => a.owner === owner);
  const spearmen = army && state.formations[army.formations[0] as never];
  if (!spearmen) throw new Error(`no spearmen of ${owner}`);
  return spearmen;
}

/**
 * Carthage with `carthaginians` spearmen, 6,500 unless named, grown by the cities WEST names
 * when `grown`, and in a truce with every minor, beside a Rome of 4,000 spearmen whose
 * treasury is full or empty.
 */
function carthageAndRome({
  grown,
  full,
  carthaginians = 6500,
}: {
  grown: boolean;
  full: boolean;
  carthaginians?: number;
}): GameState {
  const state = newGame(map, { seed: 1, player: 'rome' });
  if (grown) for (const id of WEST) changeCityOwner(state, id, carthage);
  for (const faction of Object.values(state.factions))
    if (faction.kind === 'minor')
      state.truces[warKey(carthage, faction.id)] = {
        since: state.day,
        endsOn: (state.day + 365) as Day,
      };
  spearmenOf(state, carthage).men = carthaginians;
  spearmenOf(state, rome).men = 4000;
  const romans = state.factions[rome];
  if (!romans) throw new Error('no Rome');
  romans.stores.gold = full ? (limitsOf(state).get(rome)?.gold ?? 0) : 0;
  onNotice(state, carthage);
  return state;
}

const declarations = (state: GameState) =>
  decideOrders(state, world, carthage).filter((order) => order.kind === 'declareWar');

describe('the odds a power needs against a rival great power', () => {
  test('are no more than even: Carthage declares on Rome at odds of about 1.1, which once held it back', () => {
    const state = carthageAndRome({ grown: false, full: false, carthaginians: 5400 });
    const readiness = warReadiness(state, world, carthage, rome)?.readiness ?? 0;
    expect(readiness).toBeGreaterThan(1);
    expect(readiness).toBeLessThan(1.2);
    expect(declarations(state)).toEqual([{ kind: 'declareWar', faction: carthage, against: rome }]);
    expectConsistent(state);
  });
});

describe('a rival great power with a full treasury', () => {
  test('draws a war from a power that has grown, at odds it would not take against an empty treasury', () => {
    const full = carthageAndRome({ grown: true, full: true });
    const empty = carthageAndRome({ grown: true, full: false });
    expect(declarations(full)).toEqual([{ kind: 'declareWar', faction: carthage, against: rome }]);
    expect(declarations(empty)).not.toContainEqual(expect.objectContaining({ against: rome }));
    expectConsistent(full);
    expectConsistent(empty);
  });

  test('weighs no treasury for a power within ADMIN_CITIES', () => {
    const full = carthageAndRome({ grown: false, full: true });
    const empty = carthageAndRome({ grown: false, full: false });
    expect(warReadiness(full, world, carthage, rome)?.hoard).toBe(0);
    expect(warReadiness(full, world, carthage, rome)?.readiness).toBeCloseTo(
      warReadiness(empty, world, carthage, rome)?.readiness ?? 0,
    );
    expectConsistent(full);
  });

  test('tells how near the power stands to war and how much the treasury takes off', () => {
    const full = warReadiness(carthageAndRome({ grown: true, full: true }), world, carthage, rome);
    const empty = warReadiness(
      carthageAndRome({ grown: true, full: false }),
      world,
      carthage,
      rome,
    );
    expect(full?.hoard).toBeCloseTo(HOARD_ODDS_SHARE * (1 - ADMIN_CITIES / 12));
    expect(empty?.hoard).toBe(0);
    expect(full?.readiness).toBeGreaterThanOrEqual(1);
    expect(empty?.readiness).toBeLessThan(1);
    expect(full?.readiness).toBeCloseTo((empty?.readiness ?? 0) / (1 - (full?.hoard ?? 0)));
  });

  test('tells nothing of a power already at war with the faction', () => {
    const state = carthageAndRome({ grown: true, full: true });
    expect(
      executeOrder(state, { kind: 'declareWar', faction: carthage, against: rome }, world),
    ).toBeUndefined();
    expect(warReadiness(state, world, carthage, rome)).toBeUndefined();
    expectConsistent(state);
  });
});

describe('a realm another great power fights', () => {
  test('draws no war and no notice from a power that would declare on it at peace', () => {
    const macedon = 'macedon' as FactionId;
    const state = carthageAndRome({ grown: true, full: true });
    expect(declarations(state)).toEqual([{ kind: 'declareWar', faction: carthage, against: rome }]);
    expect(
      executeOrder(state, { kind: 'declareWar', faction: macedon, against: rome }, world),
    ).toBeUndefined();
    expect(declarations(state)).not.toContainEqual(expect.objectContaining({ against: rome }));
    expect(warReadiness(state, world, carthage, rome)).toBeUndefined();
    expectConsistent(state);
  });
});

describe('a rival great power while the power fights elsewhere', () => {
  test('needs no more than RIVAL_ODDS, however far its front: distance raises only the odds against a minor', () => {
    const cirta = 'cirta' as FactionId;
    const atPeace = carthageAndRome({ grown: false, full: false });
    const atWar = carthageAndRome({ grown: false, full: false });
    atWar.truces = Object.fromEntries(
      Object.entries(atWar.truces).filter(([key]) => key !== warKey(carthage, cirta)),
    );
    executeOrder(atWar, { kind: 'declareWar', faction: carthage, against: cirta }, world);
    const peace = warReadiness(atPeace, world, carthage, rome);
    const war = warReadiness(atWar, world, carthage, rome);
    expect(war?.heldBy).toEqual([cirta]);
    expect(war?.readiness).toBeCloseTo(peace?.readiness ?? 0);
    expect(war?.pressed).toBe(false);
    expectConsistent(atWar);
  });
});

describe('a rival great power that stays in the cities the map gave it', () => {
  /** `carthageAndRome` with Rome's treasury empty, on the day the given years into the game. */
  function inYear(years: number): GameState {
    const state = carthageAndRome({ grown: true, full: false });
    state.day = Math.round(years * 365) as Day;
    return state;
  }

  test('lowers the odds a power needs by STAY_HOME_PER_YEAR a year, to at most STAY_HOME_CAP', () => {
    const start = warReadiness(inYear(0), world, carthage, rome);
    const four = warReadiness(inYear(4), world, carthage, rome);
    const twenty = warReadiness(inYear(20), world, carthage, rome);
    expect(start?.stayedHome).toBe(0);
    expect(four?.stayedHome).toBeCloseTo(4 * STAY_HOME_PER_YEAR);
    expect(four?.readiness).toBeCloseTo((start?.readiness ?? 0) / (1 - 4 * STAY_HOME_PER_YEAR));
    expect(twenty?.stayedHome).toBeCloseTo(STAY_HOME_CAP);
    expect(twenty?.readiness).toBeCloseTo((start?.readiness ?? 0) / (1 - STAY_HOME_CAP));
  });

  test('lowers the pressure a power needs on the rival field armies by the same share', () => {
    const at = (years: number) => {
      const state = inYear(years);
      spearmenOf(state, carthage).men = 8000;
      const roma = state.cities['roma' as CityId];
      if (!roma) throw new Error('no Roma');
      roma.garrison = 80_000;
      return warReadiness(state, world, carthage, rome);
    };
    expect(at(0)?.pressed).toBe(true);
    expect(at(4)?.pressed).toBe(true);
    expect(at(4)?.readiness).toBeCloseTo((at(0)?.readiness ?? 0) / (1 - 4 * STAY_HOME_PER_YEAR));
  });

  test('counts cities, not conquests: a rival that lost a city and took another holds no more than the map gave it', () => {
    const state = inYear(4);
    changeCityOwner(state, 'capua' as CityId, carthage);
    changeCityOwner(state, 'deva' as CityId, rome);
    expect(warReadiness(state, world, carthage, rome)?.stayedHome).toBeCloseTo(
      4 * STAY_HOME_PER_YEAR,
    );
    changeCityOwner(state, 'capua' as CityId, rome);
    expect(warReadiness(state, world, carthage, rome)?.stayedHome).toBe(0);
    expectConsistent(state);
  });

  test('ends while the rival holds a city more than the map gave it, and weighs it so again once lost', () => {
    const state = inYear(4);
    changeCityOwner(state, 'mediolanum' as CityId, rome);
    expect(warReadiness(state, world, carthage, rome)?.stayedHome).toBe(0);
    changeCityOwner(state, 'mediolanum' as CityId, carthage);
    expect(warReadiness(state, world, carthage, rome)?.stayedHome).toBeCloseTo(
      4 * STAY_HOME_PER_YEAR,
    );
    expectConsistent(state);
  });
});

describe('how near a power stands to war', () => {
  const tiny = fixtureWorld();

  test('counts the pressure on a rival great power that keeps to its homeland', () => {
    const state = buildFixture();
    const hastati = state.formations[FIXTURE.hastati];
    const spears = state.formations[FIXTURE.citizenSpears];
    if (!hastati || !spears) throw new Error('no fixture formations');
    hastati.men = 2000;
    spears.men = 500;
    expect(
      executeOrder(
        state,
        { kind: 'declareWar', faction: FIXTURE.rome, against: FIXTURE.syracusaeFaction },
        tiny,
      ),
    ).toBeUndefined();
    expect(decideOrders(state, tiny, FIXTURE.rome)).toContainEqual({
      kind: 'declareWar',
      faction: FIXTURE.rome,
      against: FIXTURE.carthage,
    });
    const readiness = warReadiness(state, tiny, FIXTURE.rome, FIXTURE.carthage);
    expect(readiness?.readiness).toBeGreaterThanOrEqual(1);
    expect(readiness?.pressed).toBe(true);
    expectConsistent(state);
  });

  test('stands at nothing while its wars hold back all its strength', () => {
    const state = buildFixture();
    expect(
      executeOrder(
        state,
        { kind: 'declareWar', faction: FIXTURE.carthage, against: FIXTURE.rome },
        tiny,
      ),
    ).toBeUndefined();
    const punic = state.armies[FIXTURE.punicArmy];
    const spears = state.formations[FIXTURE.citizenSpears];
    if (!punic || !spears) throw new Error('no Punic army');
    spears.men = 5000;
    punic.activity = { kind: 'idle', position: { x: 2229.9, y: 2865.1 } };
    expect(warReadiness(state, tiny, FIXTURE.rome, FIXTURE.syracusaeFaction)?.readiness).toBe(0);
    expectConsistent(state);
  });
});

describe('guards a great power weighs before it declares', () => {
  const unguarded = () => carthageAndRome({ grown: true, full: true, carthaginians: 5400 });
  /** The full state with its front city's walls held by `bands` bands hired `ago` days before. */
  function guarded(bands: number, ago: number): { state: GameState; front: CityId } {
    const state = unguarded();
    const front = warReadiness(state, world, carthage, rome)?.front;
    const city = front && state.cities[front];
    if (!city) throw new Error('no front city');
    city.guards = Array.from({ length: bands }, () => ({
      until: (state.day + GUARD_DAYS - ago) as Day,
    }));
    city.garrison += bands * GUARD_BAND;
    return { state, front: city.id };
  }

  test(`count for their first ${GUARD_DETER_DAYS} days, and hold back the war while they do`, () => {
    const { state, front } = guarded(3, 0);
    const open = unguarded();
    expect(declarations(open)).toEqual([{ kind: 'declareWar', faction: carthage, against: rome }]);
    expect(warReadiness(state, world, carthage, rome)?.front).toBe(front);
    expect(warReadiness(state, world, carthage, rome)?.readiness ?? 0).toBeLessThan(
      warReadiness(open, world, carthage, rome)?.readiness ?? 0,
    );
    expect(declarations(state)).toEqual([]);
    expectConsistent(state);
  });

  test(`count for nothing after ${GUARD_DETER_DAYS} days, though they still stand on the walls`, () => {
    const { state } = guarded(3, GUARD_DETER_DAYS);
    const open = unguarded();
    expect(warReadiness(state, world, carthage, rome)?.readiness).toBeCloseTo(
      warReadiness(open, world, carthage, rome)?.readiness ?? 0,
    );
    expect(declarations(state)).toEqual([{ kind: 'declareWar', faction: carthage, against: rome }]);
    expectConsistent(state);
  });
});

describe('a power near war with the player in years 2 to 4', () => {
  const caralis = 'caralis' as FactionId;

  /** Carthage at peace with all, free to declare on Caralis alone, beside Rome with `romans` spearmen on the given day. */
  function nearRome(day: number, romans: number): GameState {
    const state = newGame(map, { seed: 1, player: 'rome' });
    for (const faction of Object.values(state.factions))
      if (faction.kind === 'minor' && faction.id !== caralis)
        state.truces[warKey(carthage, faction.id)] = {
          since: state.day,
          endsOn: (day + 365) as Day,
        };
    state.day = day as Day;
    spearmenOf(state, carthage).men = 6500;
    spearmenOf(state, rome).men = romans;
    return state;
  }
  const yearTwo = 366;
  const readiness = (state: GameState) => warReadiness(state, world, carthage, rome)?.readiness;

  test(`keeps its armies for the player at ${MUSTER_SHARE * 100}% or more of what it needs, though a minor lies open`, () => {
    const state = nearRome(yearTwo, 8000);
    expect(readiness(state)).toBeGreaterThanOrEqual(MUSTER_SHARE);
    expect(readiness(state)).toBeLessThan(NOTICE_SHARE);
    expect(declarations(state)).toEqual([]);
    expectConsistent(state);
  });

  test('declares on the minor when it stands lower against the player', () => {
    const state = nearRome(yearTwo, 12_000);
    expect(readiness(state)).toBeLessThan(MUSTER_SHARE);
    expect(declarations(state)).toEqual([
      { kind: 'declareWar', faction: carthage, against: caralis },
    ]);
    expectConsistent(state);
  });

  test('keeps them to the last day of the fourth year', () => {
    const state = nearRome(4 * 365, 8000);
    expect(readiness(state)).toBeGreaterThanOrEqual(MUSTER_SHARE);
    expect(declarations(state)).toEqual([]);
    expectConsistent(state);
  });

  test('declares on the minor in the first year and from the fifth', () => {
    for (const day of [yearTwo - 1, 4 * 365 + 1]) {
      const state = nearRome(day, 8000);
      expect(readiness(state)).toBeGreaterThanOrEqual(MUSTER_SHARE);
      expect(declarations(state)).toEqual([
        { kind: 'declareWar', faction: carthage, against: caralis },
      ]);
      expectConsistent(state);
    }
  });
});
