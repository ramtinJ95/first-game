import { warReadiness } from '../ai/war.ts';
import { NOTICE_SHARE } from '../ai/thresholds.ts';
import type { GameState } from '../state/game-state.ts';
import { truceBetween } from '../peace/truce.ts';
import { areAtWar, powersFighting } from '../wars.ts';
import type { World } from '../world/world.ts';

/**
 * Keeps for each great power the day it came to stand at NOTICE_SHARE of the strength it
 * needs to declare war on the player, by the rule the AI declares by, and forgets it on a
 * day it stands lower, is at war with the player, or keeps a truce with it. It also counts
 * the days it has stood there, which only a truce with the player, or a war any great power
 * wages on the player, forgets, so one war does not leave the next power bold.
 */
export function notice(state: GameState, world: World): void {
  const player = state.player;
  const fought = powersFighting(state, player, player).length > 0;
  for (const power of Object.values(state.factions)) {
    if (power.kind !== 'greatPower' || power.id === player) continue;
    const open =
      power.defeatedOn === null &&
      !areAtWar(state, power.id, player) &&
      !truceBetween(state, power.id, player);
    const near =
      open && (warReadiness(state, world, power.id, player)?.readiness ?? 0) >= NOTICE_SHARE;
    power.noticeSince = near ? (power.noticeSince ?? state.day) : null;
    power.noticeDays = open && !fought ? power.noticeDays + (near ? 1 : 0) : 0;
  }
}
