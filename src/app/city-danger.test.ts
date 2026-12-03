import { describe, expect, it } from 'vitest';
import { decideOrders } from '../sim/ai/decide.ts';
import { buildFixture, FIXTURE as f, fixtureWorld } from '../sim/fixture.ts';
import { expectConsistent } from '../sim/references.ts';
import type { ArmyId, FormationId } from '../sim/ids.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { newWar, warKey } from '../sim/state/war.ts';
import { tick } from '../sim/tick.ts';
import { alertsOfDay } from './alerts.ts';
import { cityDanger, cityHolds } from './city-danger.ts';

const world = fixtureWorld();

/** Carthage's host of `men` spearmen stands at Capua, a town of 1,500 men, on the day before it besieges it. */
function atCapua(men: number, walls: number): GameState {
  const state = buildFixture();
  state.wars[warKey(f.rome, f.carthage)] = newWar(f.rome, f.carthage, state.day);
  required(state.formations[f.citizenSpears]).men = men;
  required(state.formations[f.citizenSpears]).morale = 1;
  required(state.armies[f.punicArmy]).activity = {
    kind: 'idle',
    position: required(state.cities[f.capua]).position,
  };
  required(state.cities[f.capua]).walls = walls;
  return state;
}

function siegeLine(before: GameState, kind: 'siegeBegan' | 'cityInDanger' = 'siegeBegan') {
  const next = tick(before, [], world);
  expectConsistent(next.state);
  return {
    state: next.state,
    line: alertsOfDay(before, next.state, next.events, undefined, undefined, world).find(
      (a) => a.kind === kind,
    )?.text,
  };
}

/** `atCapua`, with Rome's army of `men` spearmen and 300 horse where it stands, two days' march from Capua. */
function relievedBy(men: number, before: GameState): GameState {
  required(before.formations[f.hastati]).men = men;
  return before;
}

function stormsCapua(state: GameState): boolean {
  return decideOrders(state, world, f.carthage).some(
    (order) => order.kind === 'storm' && order.city === f.capua,
  );
}

describe('the danger to a besieged city of the player', () => {
  it('warns of a storm the besiegers can make before the walls fall, on the day the AI could make it', () => {
    let { state } = siegeLine(atCapua(6500, 100));
    expect(cityDanger(state, f.capua)).toBe(
      'a storm can take the city within 2 days at this strength',
    );
    for (let day = 0; day < 2; day++) {
      expect(stormsCapua(state)).toBe(false);
      state = tick(state, [], world).state;
    }
    expect(cityDanger(state, f.capua)).toBe('a storm can take the city now');
    expect(stormsCapua(state)).toBe(true);
    expectConsistent(state);
  });

  it('tells the danger line while the walls stand more than a week, when a storm is within one', () => {
    // 10,000 men wear down 20 points of wall a day and can storm Capua's 1,500 at walls 166.
    let state = atCapua(10_000, 300);
    let told: string | undefined;
    let walls = 0;
    for (let day = 0; day < 10 && !told; day++) {
      const next = tick(state, [], world);
      told = alertsOfDay(state, next.state, next.events).find(
        (a) => a.kind === 'cityInDanger',
      )?.text;
      state = next.state;
      walls = required(state.cities[f.capua]).walls;
    }
    expect(told).toBe(
      'Capua is in danger: a storm can take the city within 6 days at this strength. Relieve it with an army, sally with troops at the city, or seek peace in Wars.',
    );
    expect(walls).toBeGreaterThan(7 * 20);
    expectConsistent(state);
  });

  it('counts no storm while an army of the player stands at the city', () => {
    const { state } = siegeLine(atCapua(6500, 70));
    expect(cityDanger(state, f.capua)).toContain('storm');
    required(state.armies[f.romanArmy]).activity = {
      kind: 'idle',
      position: required(state.cities[f.capua]).position,
    };
    expectConsistent(state);
    expect(cityDanger(state, f.capua) ?? '').not.toContain('storm');
  });
});

describe('the walls of a besieged city of the player that are down', () => {
  it('are no danger of their own while the besiegers are too few to storm', () => {
    const { state } = siegeLine(atCapua(1600, 0));
    expect(cityHolds(state, f.capua)?.storm).toBe(Infinity);
    expect(cityDanger(state, f.capua)).toBeUndefined();
  });

  it('are no danger of their own while an army of the player stands at the city', () => {
    const { state } = siegeLine(atCapua(6500, 0));
    expect(cityDanger(state, f.capua)).toBe('the walls are down; a storm can take the city');
    required(state.armies[f.romanArmy]).activity = {
      kind: 'idle',
      position: required(state.cities[f.capua]).position,
    };
    expectConsistent(state);
    expect(cityDanger(state, f.capua)).toBeUndefined();
  });

  it('leave the food to be told once it runs short', () => {
    const before = atCapua(1600, 0);
    required(before.cities[f.capua]).foodDays = 6;
    expect(cityDanger(siegeLine(before).state, f.capua)).toBe('5 days of food remain');
  });
});

describe('the relief a siege line of the player own city weighs', () => {
  it('advises the relief when the armies that arrive in time can break the siege, as the AI reckons it', () => {
    expect(siegeLine(relievedBy(9000, atCapua(6500, 200))).line).toBe(
      'Carthage besieges Capua: it holds about 9 days against these men. Your First Legion, 9,300 men, can break it; relieve it, or seek peace in Wars.',
    );
  });

  it('says the nearest army is too few, and names the choice, when it cannot', () => {
    expect(siegeLine(atCapua(6500, 200)).line).toBe(
      'Carthage besieges Capua: it holds about 9 days against these men. Your nearest army, 1,500 men, is too few to break 6,500; raise men or seek peace in Wars.',
    );
  });

  it('weighs every army that arrives in time together, nearest first', () => {
    const before = relievedBy(3000, atCapua(6500, 200));
    const legion = required(before.armies[f.romanArmy]);
    before.armies['army-second' as ArmyId] = {
      ...legion,
      id: 'army-second' as ArmyId,
      name: 'Second Legion',
      formations: ['formation-second' as FormationId],
    };
    before.formations['formation-second' as FormationId] = {
      ...required(before.formations[f.hastati]),
      id: 'formation-second' as FormationId,
      army: 'army-second' as ArmyId,
    };
    expectConsistent(before);
    expect(siegeLine(before).line).toBe(
      'Carthage besieges Capua: it holds about 9 days against these men. Your 2 armies in reach, 6,300 men, are too few to break 6,500; raise men or seek peace in Wars.',
    );
    required(before.formations['formation-second' as FormationId]).men = 6000;
    expect(siegeLine(before).line).toContain(
      'Your First Legion and Second Legion, 9,300 men, can break it; relieve it',
    );
  });

  it('says no army can reach the city in time when none arrives within the days the line names', () => {
    expect(siegeLine(relievedBy(9000, atCapua(6500, 60))).line).toBe(
      'Carthage besieges Capua: these men can storm it now. No army of yours can reach it in time; raise men or seek peace in Wars.',
    );
  });

  it('weighs the relief on the danger line within the days it names, to the day it meets the besiegers', () => {
    let state = atCapua(10_000, 300);
    let told: string | undefined;
    for (let day = 0; day < 10 && !told; day++) {
      const next = tick(state, [], world);
      told = alertsOfDay(state, next.state, next.events, undefined, undefined, world).find(
        (a) => a.kind === 'cityInDanger',
      )?.text;
      state = next.state;
    }
    expect(told).toBe(
      'Capua is in danger: a storm can take the city within 6 days at this strength. Your nearest army, 1,500 men, is too few to break 10,000; raise men or seek peace in Wars.',
    );
  });
});

describe('the siege-began line of the player own city', () => {
  it('says how long the city holds against these men, and what to do', () => {
    expect(siegeLine(atCapua(6500, 100)).line).toBe(
      'Carthage besieges Capua: it holds about 2 days against these men. No army of yours can reach it in time; raise men or seek peace in Wars.',
    );
    expect(siegeLine(atCapua(6500, 60)).line).toBe(
      'Carthage besieges Capua: these men can storm it now. No army of yours can reach it in time; raise men or seek peace in Wars.',
    );
  });

  it('counts the food when the besiegers are too few to storm', () => {
    expect(siegeLine(atCapua(2000, 200)).line).toBe(
      'Carthage besieges Capua: it holds about 59 days against these men. Your nearest army, 1,500 men, is too few to break 2,000; raise men or seek peace in Wars.',
    );
  });

  it('says the food is gone, not that a storm can take it, when the besiegers are too few to storm', () => {
    const before = atCapua(2000, 200);
    required(before.cities[f.capua]).foodDays = 0;
    expect(siegeLine(before).line).toBe(
      'Carthage besieges Capua: its food is gone. No army of yours can reach it in time; raise men or seek peace in Wars.',
    );
  });

  it('adds nothing when the besiegers are too few to blockade it', () => {
    expect(siegeLine(atCapua(1000, 200)).line).toBe('Carthage besieges Capua');
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}
