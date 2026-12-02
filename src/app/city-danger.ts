import type { DeepReadonly } from '../sim/deep-readonly.ts';
import type { CityId } from '../sim/ids.ts';
import { stormOdds } from '../sim/ai/situation.ts';
import { STORM_MAX_LOSS, STORM_MIN_CHANCE } from '../sim/ai/thresholds.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { menOf } from '../sim/systems/economy.ts';
import { BLOCKADE_ODDS, defendersAt, wallWear } from '../sim/systems/sieges.ts';

/** A week's notice, before the food runs out or the walls fall to where a storm can take the city. */
export const CITY_NOTICE_DAYS = 7;

/**
 * How long the player's besieged city holds against the men at it today: the days of food
 * left, and the days until its walls wear down to where the AI would storm it with the
 * siege leader's men (`storms` in `src/sim/ai/armies.ts`), Infinity when they never could.
 * Undefined when the city is not the player's, not besieged, or the besiegers are too few
 * to blockade it.
 */
export function cityHolds(
  game: DeepReadonly<GameState>,
  id: CityId,
): { food: number; storm: number; wear: number } | undefined {
  const city = game.cities[id];
  const siege = Object.values(game.sieges).find((s) => s.city === id);
  if (!city || !siege || city.owner !== game.player) return undefined;
  const armies = siege.besiegers.flatMap((id) => game.armies[id] ?? []);
  const men = armies.reduce((sum, army) => sum + menOf(game, army), 0);
  if (men < BLOCKADE_ODDS * city.garrison) return undefined;
  const wear = wallWear(game, armies);
  const leader = armies[0]?.owner;
  const stormers = armies.filter((army) => army.owner === leader);
  const storms = (walls: number) => {
    const odds = stormOdds(game, { ...city, walls: Math.max(0, walls) }, stormers);
    return odds.chance >= STORM_MIN_CHANCE && odds.loss <= STORM_MAX_LOSS * odds.men;
  };
  let storm = Infinity;
  if (!defendersAt(game, city) && storms(0)) {
    const last = wear > 0 ? Math.ceil(city.walls / wear) : 0;
    for (let day = 0; day <= last; day++)
      if (storms(city.walls - wear * day)) {
        storm = day;
        break;
      }
  }
  return { food: city.foodDays, storm, wear };
}

/** The days the player's besieged city holds against these men, the fewer of its food and a storm. */
export function holdingDays(holds: { food: number; storm: number }): number {
  return Math.min(Math.floor(holds.food), holds.storm);
}

export function cityDanger(game: DeepReadonly<GameState>, id: CityId): string | undefined {
  const holds = cityHolds(game, id);
  const city = game.cities[id];
  if (!holds || !city) return undefined;
  if (holds.food <= CITY_NOTICE_DAYS) return `${Math.floor(holds.food)} days of food remain`;
  if (holds.wear > 0 && city.walls <= 0) return 'the walls are down; a storm can take the city';
  if (holds.storm === 0) return 'a storm can take the city now';
  if (holds.storm <= CITY_NOTICE_DAYS)
    return `a storm can take the city within ${holds.storm} days at this strength`;
  if (holds.wear > 0 && city.walls <= holds.wear * CITY_NOTICE_DAYS)
    return `the walls may collapse within ${Math.ceil(city.walls / holds.wear)} days at this strength`;
  return undefined;
}
