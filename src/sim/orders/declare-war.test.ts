import { describe, expect, test } from 'vitest';
import { buildFixture, FIXTURE, fixtureWorld } from '../fixture.ts';
import { removeRecord } from '../records.ts';
import { expectConsistent } from '../references.ts';
import { warKey } from '../state/war.ts';
import { areAtWar } from '../wars.ts';
import { executeOrder } from './orders.ts';

const f = FIXTURE;
const world = fixtureWorld();

describe('one great power at a time', () => {
  test('a great power declares no war on a realm another great power fights', () => {
    const state = buildFixture();
    const carthage = {
      kind: 'declareWar',
      faction: f.carthage,
      against: f.syracusaeFaction,
    } as const;
    const rome = { kind: 'declareWar', faction: f.rome, against: f.syracusaeFaction } as const;
    expect(executeOrder(state, carthage, world)).toBeUndefined();
    expect(executeOrder(state, rome, world)?.reason).toBe(
      'syracusae is at war with carthage, and a great power declares no war on a realm another great power fights',
    );
    expect(areAtWar(state, f.rome, f.syracusaeFaction)).toBe(false);
    expectConsistent(state);
  });

  test('declares once the other great power has made its peace', () => {
    const state = buildFixture();
    const rome = { kind: 'declareWar', faction: f.rome, against: f.syracusaeFaction } as const;
    executeOrder(
      state,
      { kind: 'declareWar', faction: f.carthage, against: f.syracusaeFaction },
      world,
    );
    removeRecord(state.wars, warKey(f.carthage, f.syracusaeFaction));
    expect(executeOrder(state, rome, world)).toBeUndefined();
    expect(areAtWar(state, f.rome, f.syracusaeFaction)).toBe(true);
    expectConsistent(state);
  });
});
