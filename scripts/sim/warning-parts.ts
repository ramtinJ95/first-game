import { strengthNear, strengthOf } from '../../src/sim/ai/situation.ts';
import { WAR_FRONT_KM } from '../../src/sim/ai/thresholds.ts';
import { warReadiness } from '../../src/sim/ai/war.ts';
import { weighedGarrison } from '../../src/sim/guards.ts';
import type { FactionId } from '../../src/sim/ids.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import type { World } from '../../src/sim/world/world.ts';

/**
 * A great power's reckoning of war on Rome on one day, with both of its paths: the odds, which
 * hold back each enemy's field armies and weigh Rome's defence at the front with the treasury
 * and stay-home shares off the odds it needs, and rival pressure, which holds back the greater of
 * each enemy's field armies and its front's blockade garrison and weighs all Rome's armies with
 * the stay-home share alone.
 */
export interface Parts {
  readiness: number;
  pressed: boolean;
  own: number;
  free: number;
  pressureFree: number;
  /** Rome's field armies near the front with the city's garrison and guards, and all Rome's armies. */
  front: number;
  all: number;
  hoard: number;
  stayedHome: number;
  heldBy: readonly FactionId[];
}

export function partsOf(
  state: GameState,
  world: World,
  power: FactionId,
  rome: FactionId,
): Parts | undefined {
  const r = warReadiness(state, world, power, rome);
  const city = r && state.cities[r.front];
  if (!r || !city) return undefined;
  const romans = Object.values(state.armies).filter((a) => a.owner === rome);
  return {
    readiness: r.readiness,
    pressed: r.pressed,
    own: r.own,
    free: r.free,
    pressureFree: r.pressureFree,
    front:
      strengthNear(state, romans, city.position, WAR_FRONT_KM) + weighedGarrison(city, state.day),
    all: romans.reduce((s, a) => s + strengthOf(state, a), 0),
    hoard: r.hoard,
    stayedHome: r.stayedHome,
    heldBy: r.heldBy,
  };
}

/**
 * By how much each part of the path the power weighed at the warning, changed alone from `at` to
 * `now` in this order, multiplied its readiness: its own strength, what its wars hold back,
 * Rome's defence and the odds it needs. Below 1 lowered it.
 */
export function factorsOf(at: Parts, now: Parts) {
  const pressed = at.pressed;
  const heldOf = (p: Parts) => p.own - (pressed ? p.pressureFree : p.free);
  const free = (own: number, held: number) => Math.max(1, own - held);
  const defence = (p: Parts) => Math.max(1, pressed ? p.all : p.front);
  const needs = (p: Parts) => (pressed ? 1 : 1 - p.hoard) * (1 - p.stayedHome);
  return {
    own: free(now.own, heldOf(at)) / free(at.own, heldOf(at)),
    held: free(now.own, heldOf(now)) / free(now.own, heldOf(at)),
    defence: defence(at) / defence(now),
    needs: needs(at) / needs(now),
  };
}

export type EndedBy =
  | 'rome answered'
  | "rome's spent treasury"
  | 'odds it needs rose'
  | 'its own armies fell'
  | 'held back by a new war on a minor'
  | 'held back by a new war on a great power'
  | 'held back by a war it already fought';

/** The part that lowered the power's readiness most from the warning to the day its stand ended. */
export function endedBy(
  at: Parts,
  now: Parts,
  isGreatPower: (faction: FactionId) => boolean,
): EndedBy {
  const [worst] = Object.entries(factorsOf(at, now)).sort((x, y) => x[1] - y[1]);
  if (worst?.[0] === 'defence') return 'rome answered';
  if (worst?.[0] === 'needs')
    return !at.pressed && now.hoard < at.hoard ? "rome's spent treasury" : 'odds it needs rose';
  if (worst?.[0] === 'own') return 'its own armies fell';
  const newly = now.heldBy.filter((e) => !at.heldBy.includes(e));
  if (newly.length === 0) return 'held back by a war it already fought';
  return newly.some(isGreatPower)
    ? 'held back by a new war on a great power'
    : 'held back by a new war on a minor';
}
