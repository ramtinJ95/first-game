import { describe, expect, it } from 'vitest';
import { buildFixture, FIXTURE as f } from '../fixture.ts';
import { expectConsistent } from '../references.ts';
import type { GameState } from '../state/game-state.ts';
import { reliefOf } from './armies.ts';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}

/** Capua's 1,500 against Carthage's host, with Rome's army weighed twice as two reliefs that meet it as `meets` says. */
function weighed(state: GameState, meets: { days: number; atWalls: boolean }[]) {
  const capua = required(state.cities[f.capua]);
  const host = required(state.armies[f.punicArmy]);
  const legion = required(state.armies[f.romanArmy]);
  const near = meets.map((met) => ({ army: legion, met }));
  return reliefOf(
    state,
    capua,
    [host],
    near,
    () => true,
    ({ met }) => met,
  );
}

describe('the garrison in a relief', () => {
  it('weighs beside the relief when the first army to meet the besiegers meets them at the walls', () => {
    const state = buildFixture();
    expect(
      weighed(state, [
        { days: 1, atWalls: true },
        { days: 3, atWalls: false },
      ]).garrison,
    ).toBe(required(state.cities[f.capua]).garrison);
    expectConsistent(state);
  });

  it('weighs not when an army the relief needs meets the besiegers out of reach of the walls on that same day, as the battle begins there', () => {
    const state = buildFixture();
    required(state.formations[f.citizenSpears]).men = 30_000;
    expect(
      weighed(state, [
        { days: 2, atWalls: true },
        { days: 2, atWalls: false },
      ]).garrison,
    ).toBe(0);
    expect(
      weighed(state, [
        { days: 3, atWalls: true },
        { days: 2, atWalls: false },
      ]).garrison,
    ).toBe(0);
    expectConsistent(state);
  });
});
