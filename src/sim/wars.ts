import type { DeepReadonly } from './deep-readonly.ts';
import type { FactionId } from './ids.ts';
import type { GameState } from './state/game-state.ts';
import { warKey } from './state/war.ts';

/**
 * The great powers other than `by` at war with the realm. While any is, `by`, if a great power,
 * may not declare on it, so wars on one realm come one great power at a time.
 */
export function powersFighting(
  state: DeepReadonly<GameState>,
  realm: FactionId,
  by: FactionId,
): FactionId[] {
  return Object.values(state.factions)
    .filter(
      (power) =>
        power.kind === 'greatPower' &&
        power.id !== by &&
        power.id !== realm &&
        power.defeatedOn === null &&
        areAtWar(state, power.id, realm),
    )
    .map((power) => power.id)
    .sort();
}

export function areAtWar(state: DeepReadonly<GameState>, a: FactionId, b: FactionId): boolean {
  return a !== b && Object.hasOwn(state.wars, warKey(a, b));
}
