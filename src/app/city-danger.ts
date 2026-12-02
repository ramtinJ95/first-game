import { reliefOf } from '../sim/ai/armies.ts';
import type { DeepReadonly } from '../sim/deep-readonly.ts';
import type { ArmyId, CityId } from '../sim/ids.ts';
import { canFight, stormOdds } from '../sim/ai/situation.ts';
import { REMNANT_MEN, STORM_MAX_LOSS, STORM_MIN_CHANCE } from '../sim/ai/thresholds.ts';
import { armyKmPerDay, marchPath, travelDaysAlong } from '../sim/march.ts';
import type { Army } from '../sim/state/army.ts';
import type { GameState } from '../sim/state/game-state.ts';
import type { MapPoint } from '../sim/state/map-point.ts';
import { menOf } from '../sim/systems/economy.ts';
import { BLOCKADE_ODDS, defendersAt, SIEGE_DISTANCE, wallWear } from '../sim/systems/sieges.ts';
import { distance } from '../sim/world/find-path.ts';
import type { World } from '../sim/world/world.ts';
import { whole } from './names.ts';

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

/**
 * The danger line's clause for the player's besieged city, and the days it names: a week
 * before the food runs out, a storm can take the city, or the walls collapse. Bare walls are
 * no danger of their own while the besiegers are too few to storm or an army of the player
 * stands at the city, as the city holds then until its food is gone.
 */
export function dangerOf(
  game: DeepReadonly<GameState>,
  id: CityId,
): { text: string; days: number } | undefined {
  const holds = cityHolds(game, id);
  const city = game.cities[id];
  if (!holds || !city) return undefined;
  const food = Math.floor(holds.food);
  if (holds.food <= CITY_NOTICE_DAYS) return { text: `${food} days of food remain`, days: food };
  if (holds.wear > 0 && city.walls <= 0)
    return holds.storm === Infinity
      ? undefined
      : { text: 'the walls are down; a storm can take the city', days: 0 };
  if (holds.storm === 0) return { text: 'a storm can take the city now', days: 0 };
  if (holds.storm <= CITY_NOTICE_DAYS)
    return {
      text: `a storm can take the city within ${holds.storm} days at this strength`,
      days: holds.storm,
    };
  if (holds.wear > 0 && city.walls <= holds.wear * CITY_NOTICE_DAYS) {
    const days = Math.ceil(city.walls / holds.wear);
    return { text: `the walls may collapse within ${days} days at this strength`, days };
  }
  return undefined;
}

export function cityDanger(game: DeepReadonly<GameState>, id: CityId): string | undefined {
  return dangerOf(game, id)?.text;
}

/** The player's armies a siege line weighs against the besiegers of its city. */
export interface Relief {
  /** Nearest first: those that break the siege together, or, when too few, all that arrive in time. */
  armies: ArmyId[];
  /** Whether they weigh what the AI needs to relieve a city of its own (`reliefOf`). */
  enough: boolean;
  men: number;
  besiegers: number;
}

/**
 * The player's armies that march to the besieged city within `days` and break its siege, by
 * the AI's own reckoning for relieving a city of its own (`reliefOf`): nearest first, each
 * idle or marching army that can fight, is no remnant, stands at no other besieged city of
 * the player and is not in `except`, until together they weigh RELIEF_ODDS times the
 * besiegers. Undefined when the city is not besieged.
 */
export function reliefWithin(
  game: DeepReadonly<GameState>,
  world: World,
  id: CityId,
  days: number,
  except: ReadonlySet<ArmyId> = new Set(),
): Relief | undefined {
  const city = game.cities[id];
  const siege = Object.values(game.sieges).find((s) => s.city === id);
  if (!city || !siege) return undefined;
  const besiegers = siege.besiegers.flatMap((army) => game.armies[army] ?? []);
  const atOther = (point: DeepReadonly<MapPoint>) =>
    Object.values(game.sieges).some((other) => {
      const at = game.cities[other.city];
      return (
        other.city !== id &&
        at?.owner === game.player &&
        distance(at.position, point) <= SIEGE_DISTANCE
      );
    });
  const near = Object.values(game.armies)
    .flatMap((army) => {
      const { activity } = army;
      if (army.owner !== game.player || except.has(army.id)) return [];
      if (activity.kind !== 'idle' && activity.kind !== 'marching') return [];
      if (!canFight(game, army) || menOf(game, army) < REMNANT_MEN || atOther(activity.position))
        return [];
      return [{ army, at: activity.position }];
    })
    .sort((a, b) => distance(a.at, city.position) - distance(b.at, city.position));
  const arrives = ({ army, at }: { army: DeepReadonly<Army>; at: DeepReadonly<MapPoint> }) => {
    const path = marchPath(world, at, city.position);
    return (
      typeof path !== 'string' &&
      travelDaysAlong(game, game.player, at, path, armyKmPerDay(game, army)) <= days
    );
  };
  const { relief, enough } = reliefOf(game, besiegers, near, arrives);
  const men = (armies: readonly DeepReadonly<Army>[]) =>
    armies.reduce((sum, army) => sum + menOf(game, army), 0);
  return {
    armies: relief.map(({ army }) => army.id),
    enough,
    men: men(relief.map(({ army }) => army)),
    besiegers: men(besiegers),
  };
}

/**
 * What a siege line of the player's city advises when its armies are too few to break the
 * siege in time: what it weighs, and the choice left. Undefined when they are enough.
 */
export function tooFewText(relief: Relief): string | undefined {
  if (relief.enough) return undefined;
  const against = `too few to break ${whole(relief.besiegers)}`;
  const short =
    relief.armies.length === 0
      ? 'No army of yours can reach it in time'
      : relief.armies.length === 1
        ? `Your nearest army, ${whole(relief.men)} men, is ${against}`
        : `Your ${relief.armies.length} armies in reach, ${whole(relief.men)} men, are ${against}`;
  return `${short}; raise men or seek peace in Wars.`;
}
