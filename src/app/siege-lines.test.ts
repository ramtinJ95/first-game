import { describe, expect, it } from 'vitest';
import {
  ARRETIUM,
  arretiumBesiegedTomorrow,
  marchOnArretium,
  arretiumGarrisonReliefTomorrow,
  punicHost,
} from '../../e2e/siege-lines-game.ts';
import {
  armyOf,
  carthage,
  cityPoint,
  declareWar,
  map,
  rome,
  startGame,
  withFormations,
} from '../../e2e/support.ts';
import { decideOrders } from '../sim/ai/decide.ts';
import { allocateId, type ArmyId, type CityId } from '../sim/ids.ts';
import type { Order } from '../sim/orders/orders.ts';
import { expectConsistent } from '../sim/references.ts';
import { sightOf } from '../sim/sight.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { tick } from '../sim/tick.ts';
import { buildWorld } from '../sim/world/world.ts';
import { alertsOfDay, sightingsOfDay, type Alert } from './alerts.ts';
import { cityDanger, reliefWithin } from './city-danger.ts';

const world = buildWorld(map);

/**
 * One day played, with Carthage's AI giving its orders, but none to the army `held`, and the
 * player `orders`, and the player's news of it.
 */
function day(state: GameState, told: Set<string>, orders: Order[] = [], held?: ArmyId) {
  const ai = decideOrders(state, world, carthage).filter((o) => !('army' in o) || o.army !== held);
  const next = tick(state, [...ai, ...orders], world);
  expectConsistent(next.state);
  const sees = sightOf(next.state, world, rome);
  const lines = alertsOfDay(state, next.state, next.events, undefined, told, world, sees);
  return { state: next.state, lines };
}

/** Plays until a line of the kind comes, at most `days` days, and returns it and the day after it. */
function until(
  start: GameState,
  kind: Alert['kind'],
  told = new Set<string>(),
  days = 40,
  orders: (state: GameState) => Order[] = () => [],
) {
  let state = start;
  for (let i = 0; i < days; i++) {
    const next = day(state, told, orders(state));
    state = next.state;
    const line = next.lines.find((a) => a.kind === kind);
    if (line) return { state, line, told };
  }
  throw new Error(`no ${kind} line in ${days} days`);
}

/** The day Arretium falls, playing on with Carthage's AI. */
function fallsOn(start: GameState, days = 60): number | undefined {
  let state = start;
  for (let i = 0; i < days; i++) {
    state = day(state, new Set()).state;
    if (state.cities[ARRETIUM]?.owner !== rome) return state.day;
  }
  return undefined;
}

const march = (state: GameState): Order => ({
  kind: 'moveArmy',
  faction: rome,
  army: armyOf(state, rome).id,
  to: cityPoint('arretium'),
});

describe("the siege line of the tester's Arretium", () => {
  it('reckons the days on the besiegers and the host marching to join them, as the city falls', () => {
    const { state, line } = until(arretiumBesiegedTomorrow(), 'siegeBegan');
    expect(line.text).toBe(
      'Carthage besieges Arretium: it holds about 22 days against these men and the 2,410 marching to join them. Your nearest army, 5,400 men, is too few to break 4,410; raise men or seek peace in Wars.',
    );
    const fell = fallsOn(state);
    expect(fell).toBeDefined();
    expect(Math.abs((fell ?? 0) - state.day - 22)).toBeLessThanOrEqual(1);
  });

  it('counts a host marching on the city only once the player sees it', () => {
    const start = arretiumBesiegedTomorrow();
    const told = new Set<string>();
    const next = tick(start, [], world);
    const blind = { ...sightOf(next.state, world, rome), armies: new Set<never>() };
    const line = alertsOfDay(start, next.state, next.events, undefined, told, world, blind).find(
      (a) => a.kind === 'siegeBegan',
    );
    expect(line?.text).toContain('it holds about 59 days against these men.');
  });
});

describe('the siege of a city told again', () => {
  /** Arretium besieged by the Host of Hanno alone, with Carthage's second host standing four days away. */
  function secondHostSetsOut() {
    const told = new Set<string>();
    let state = arretiumBesiegedTomorrow({ joins: false });
    const second = Object.values(state.armies).find(
      (army) =>
        army.owner === carthage &&
        army.activity.kind === 'idle' &&
        army.id !== armyOf(state, carthage).id,
    )?.id;
    if (!second) throw new Error('no second host');
    for (let i = 0; i < 4; i++) state = day(state, told, [], second).state;
    const host = state.armies[second];
    if (!host) throw new Error('no second host');
    marchOnArretium(host);
    return { state, told };
  }

  it('comes, without a stop, once a host marching to join the besiegers cuts how long the city holds', () => {
    const { state, told } = secondHostSetsOut();
    const { lines, state: after } = day(state, told);
    const again = lines.filter((a) => a.kind === 'siegeOutlook');
    expect(again.map((a) => a.text)).toEqual([
      'Arretium now holds about 20 days against these men and the 2,410 marching to join them, not 55. Your nearest army, 5,400 men, is too few to break 4,410; raise men or seek peace in Wars.',
    ]);
    expect(again[0]?.pause).toBeUndefined();
    expect(day(after, told).lines.filter((a) => a.kind === 'siegeOutlook')).toEqual([]);
  });

  it('comes with a stop when the relief it named can no longer break the siege within a week', () => {
    const told = new Set<string>();
    const { state, line } = until(arretiumBesiegedTomorrow({ legion: 7000 }), 'cityInDanger', told);
    expect(line.text).toContain('Your First Legion, 7,000 men, can break it');
    withFormations(state, armyOf(state, rome), [['spearmen', 1000]]);
    const again = day(state, told).lines.find((a) => a.kind === 'siegeOutlook');
    expect(again?.text).toBe(
      'Arretium now holds about 6 days against these men. No army of yours can reach it in time; raise men or seek peace in Wars.',
    );
    expect(again?.pause).toEqual({ kind: 'ownCity' });
  });
});

describe("the danger line of the tester's Arretium", () => {
  it('counts the army that meets the besiegers before the storm, which then breaks the siege', () => {
    const { state, line } = until(arretiumBesiegedTomorrow(), 'cityInDanger');
    expect(line.text).toBe(
      'Arretium is in danger: a storm can take the city within 7 days at this strength. Your nearest army, 5,400 men, is too few to break 4,410; raise men or seek peace in Wars.',
    );
    const { line: battle, state: fought } = until(state, 'battleBegan', new Set(), 10, (s) =>
      s.day === state.day ? [march(s)] : [],
    );
    expect(battle.text).toBe('Battle at Arretium against Carthage');
    expect(fought.cities[ARRETIUM]?.owner).toBe(rome);
    expect(until(fought, 'battleEnded').line.text).toMatch(/^You held the field at Arretium/);
  });
});

describe('the garrison in the relief a siege line weighs', () => {
  it('counts it beside an army that meets the besiegers at the walls, where it fights', () => {
    expect(until(arretiumGarrisonReliefTomorrow(), 'siegeBegan').line.text).toBe(
      "Carthage besieges Arretium: it holds about 20 days against these men. Your First Legion, 5,400 men, and the garrison's 1,500 can break it; relieve it, or seek peace in Wars.",
    );
  });

  it('counts it not beside an army that meets them out of reach of the walls', () => {
    expect(until(arretiumGarrisonReliefTomorrow(cityPoint('roma')), 'siegeBegan').line.text).toBe(
      'Carthage besieges Arretium: it holds about 20 days against these men. Your nearest army, 5,400 men, is too few to break 4,410; raise men or seek peace in Wars.',
    );
  });
});

describe('the relief a siege line names', () => {
  it('names the army that can break the siege', () => {
    expect(until(arretiumBesiegedTomorrow({ legion: 7000 }), 'siegeBegan').line.text).toBe(
      'Carthage besieges Arretium: it holds about 22 days against these men and the 2,410 marching to join them. Your First Legion, 7,000 men, can break it; relieve it, or seek peace in Wars.',
    );
  });

  it('names two armies, and counts three or more', () => {
    const start = arretiumBesiegedTomorrow({ legion: 4400 });
    const legion = armyOf(start, rome);
    const more = (name: string) => {
      const id = allocateId(start, 'army');
      start.armies[id] = { ...legion, id, name, formations: [] };
      withFormations(start, start.armies[id], [['spearmen', 2000]]);
    };
    more('Second Legion');
    expect(until(start, 'siegeBegan').line.text).toContain(
      'Your First Legion and Second Legion, 6,400 men, can break it',
    );
    withFormations(start, legion, [
      ['spearmen', 1800],
      ['lightCavalry', 400],
    ]);
    more('Third Legion');
    expect(until(start, 'siegeBegan').line.text).toContain(
      'Your 3 armies, 6,200 men, can break it',
    );
  });
});

describe('the march line of a host that changes its course', () => {
  /** Plays the days with Carthage's orders of each day from `plan`, and gives the sightings of each. */
  function sightings(start: GameState, days: number, plan: (day: number) => Order[]) {
    const told = new Set<string>();
    const lines: string[] = [];
    let state = start;
    for (let i = 0; i < days; i++) {
      const next = tick(state, plan(i), world);
      expectConsistent(next.state);
      for (const line of sightingsOfDay(
        state,
        next.state,
        sightOf(state, world, rome),
        sightOf(next.state, world, rome),
        world,
        told,
      ))
        lines.push(`${i} ${line.kind}: ${line.text}`);
      state = next.state;
    }
    return lines;
  }

  it('names the city it turned from, and tells when it turns away', () => {
    const state = startGame();
    declareWar(state, rome, carthage);
    const roma = cityPoint('roma');
    const host = punicHost(state, 3000, { x: roma.x + 60, y: roma.y + 40 }).id;
    const to = (point: { x: number; y: number }): Order[] => [
      { kind: 'moveArmy', faction: carthage, army: host, to: point },
    ];
    const plan = [
      to(cityPoint('capua')),
      [],
      to(cityPoint('arretium')),
      [],
      to(cityPoint('massalia')),
    ];
    expect(sightings(state, 5, (i) => plan[i] ?? [])).toEqual([
      "0 enemySighted: Carthage's Host of Hamilcar with 3,000 men is marching on Capua",
      "2 enemySighted: Carthage's Host of Hamilcar with 3,000 men has turned from Capua and is marching on Arretium",
      "4 enemyTurned: Carthage's Host of Hamilcar with 3,000 men has turned away from Arretium",
    ]);
  });

  it('tells a fleet by the city its armies march on once they land', () => {
    const state = startGame();
    declareWar(state, rome, carthage);
    const host = punicHost(state, 1500, cityPoint('carthago')).id;
    const sail: Order = {
      kind: 'embark',
      faction: carthage,
      army: host,
      to: 'ariminum' as CityId,
      then: cityPoint('arretium'),
    };
    expect(sightings(state, 72, (i) => (i === 0 ? [sail] : []))).toEqual([
      "70 enemySighted: A fleet of Carthage with Carthage's Host of Hamilcar, 1,500 men, is sailing for Ariminum to march on Arretium",
    ]);
  });
});

describe('the danger line of a siege a host comes into sight to join', () => {
  it('comes on the day the host is first seen, though the host would have made yesterday as grave', () => {
    let state = arretiumBesiegedTomorrow({ joins: false });
    for (let i = 0; i < 40; i++) {
      const before = structuredClone(state);
      const point = cityPoint('arretium');
      const host = punicHost(before, 3000, { x: point.x + 40, y: point.y + 10 });
      marchOnArretium(host);
      const after = tick(before, decideOrders(before, world, carthage), world).state;
      const seen = sightOf(before, world, rome);
      const saw = { ...seen, armies: new Set([...seen.armies].filter((id) => id !== host.id)) };
      if (!cityDanger(before, ARRETIUM, saw) && cityDanger(before, ARRETIUM, seen)) {
        expectConsistent(after);
        const sees = sightOf(after, world, rome);
        const lines = alertsOfDay(before, after, [], undefined, new Set(), world, sees, saw);
        expect(lines.find((line) => line.kind === 'cityInDanger')?.text).toMatch(
          /^Arretium is in danger: a storm can take the city within \d+ days at this strength\./,
        );
        return;
      }
      state = tick(state, decideOrders(state, world, carthage), world).state;
    }
    throw new Error('no day on which the host alone makes yesterday grave');
  });
});

describe('a host marching to join the besiegers in the relief a siege line weighs', () => {
  /** The tester's Arretium with a legion of `legion`, and a second host of 3,000 marching from `from`. */
  function joinedFrom(from: { x: number; y: number }, legion: number) {
    const state = arretiumBesiegedTomorrow({ legion, second: 0 });
    marchOnArretium(punicHost(state, 3000, from));
    return until(state, 'siegeBegan').line.text;
  }

  it('is weighed only when it arrives by the day the relief meets the besiegers', () => {
    const capua = cityPoint('capua');
    expect(joinedFrom({ x: capua.x + 120, y: capua.y + 110 }, 5400)).toMatch(
      /Your First Legion, 5,400 men, can break it;/,
    );
    expect(joinedFrom(cityPoint('ariminum'), 5400)).toMatch(
      /Your nearest army, 5,400 men, is too few to break 5,000;/,
    );
  });
});

describe('the relief weighed against a host that arrives between its armies', () => {
  it('begins its battle with the army soonest to meet the besiegers, though another stands nearer', () => {
    const start = arretiumBesiegedTomorrow({ legion: 4400, second: 0 });
    const point = cityPoint('arretium');
    marchOnArretium(punicHost(start, 2000, { x: point.x - 300, y: point.y - 150 }));
    const { state } = until(start, 'siegeBegan');
    const legion = armyOf(state, rome);
    // 234 km out beyond the Apennines, it meets the besiegers on the 16th day, after the host
    // of 2,000 marching to join them has come.
    legion.activity = { kind: 'idle', position: { x: point.x + 180, y: point.y - 150 } };
    const id = allocateId(state, 'army');
    state.armies[id] = { ...legion, id, name: 'Second Legion', formations: [] };
    // 242 km out on open ground, it meets them on the 9th, before that host.
    withFormations(state, required(state.armies[id]), [['spearmen', 1000]]);
    required(state.armies[id]).activity = {
      kind: 'idle',
      position: { x: point.x + 120, y: point.y + 210 },
    };
    expectConsistent(state);
    const relief = required(reliefWithin(state, world, ARRETIUM, 30));
    expect(relief.armies[0]).toBe(id);
    expect(relief.besiegers).toBe(2000);
    expect(relief.enough).toBe(true);
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
