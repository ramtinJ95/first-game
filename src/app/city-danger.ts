import { reliefMeeting, reliefOf } from '../sim/ai/armies.ts';
import type { DeepReadonly } from '../sim/deep-readonly.ts';
import type { ArmyId, CityId } from '../sim/ids.ts';
import { canFight, stormOdds } from '../sim/ai/situation.ts';
import { REMNANT_MEN, STORM_MAX_LOSS, STORM_MIN_CHANCE } from '../sim/ai/thresholds.ts';
import { armyKmPerDay, marchPath, travelDaysAlong } from '../sim/march.ts';
import type { Sight } from '../sim/sight.ts';
import type { Army } from '../sim/state/army.ts';
import type { City } from '../sim/state/city.ts';
import type { GameState } from '../sim/state/game-state.ts';
import type { MapPoint } from '../sim/state/map-point.ts';
import { menOf } from '../sim/systems/economy.ts';
import { BLOCKADE_ODDS, defendersAt, SIEGE_DISTANCE, wallWear } from '../sim/systems/sieges.ts';
import { areAtWar } from '../sim/wars.ts';
import { distance } from '../sim/world/find-path.ts';
import type { World } from '../sim/world/world.ts';
import { armyTitle, whole } from './names.ts';

/** A week's notice, before the food runs out or the walls fall to where a storm can take the city. */
export const CITY_NOTICE_DAYS = 7;

/**
 * A march or a crossing heads for the player's land when it ends on one of the player's
 * provinces or this close to one of the player's cities, in km, which takes in its harbour.
 */
export const THREAT_KM = 40;

/** The player's city a march or a crossing that ends at the point is bound for: the nearest within THREAT_KM. */
export function cityBoundFor(
  game: DeepReadonly<GameState>,
  to: DeepReadonly<MapPoint>,
): DeepReadonly<City> | undefined {
  let best: DeepReadonly<City> | undefined;
  for (const city of Object.values(game.cities)) {
    if (city.owner !== game.player) continue;
    const km = distance(city.position, to);
    if (km <= THREAT_KM && (!best || km < distance(best.position, to))) best = city;
  }
  return best;
}

/** The enemy armies at the player's besieged city, and those on their way to it. */
export interface SiegeForces {
  /** The besiegers, in the order they came. */
  at: DeepReadonly<Army>[];
  /**
   * The armies of a power at war with the player whose march ends at the city
   * (`cityBoundFor`), as the march line tells them, with the days each takes to get there.
   */
  coming: { army: DeepReadonly<Army>; days: number }[];
}

/**
 * The besiegers of the player's city and the enemy armies marching on it, of those `sees`
 * shows the player; every one when it is not given. Undefined when the city is not the
 * player's or not besieged.
 */
export function siegeForces(
  game: DeepReadonly<GameState>,
  id: CityId,
  sees?: Sight,
): SiegeForces | undefined {
  const city = game.cities[id];
  const siege = Object.values(game.sieges).find((s) => s.city === id);
  if (!city || !siege || city.owner !== game.player) return undefined;
  const at = siege.besiegers.flatMap((army) => game.armies[army] ?? []);
  const coming = Object.values(game.armies).flatMap((army) => {
    const { activity } = army;
    if (activity.kind !== 'marching' || siege.besiegers.includes(army.id)) return [];
    if (!areAtWar(game, army.owner, game.player) || (sees && !sees.armies.has(army.id))) return [];
    const to = activity.waypoints.at(-1);
    if (!to || cityBoundFor(game, to)?.id !== id) return [];
    const days = travelDaysAlong(
      game,
      army.owner,
      activity.position,
      activity.waypoints,
      armyKmPerDay(game, army),
    );
    return [{ army, days }];
  });
  return { at, coming: coming.sort((a, b) => a.days - b.days) };
}

/**
 * How long the player's besieged city holds against the men at it and those marching on it
 * (`siegeForces`), each counted from the day it arrives: the days of food left, which fall
 * from the first day the men there blockade it, and the days until its walls wear down to
 * where the AI would storm it with the siege leader's men (`storms` in
 * `src/sim/ai/armies.ts`), Infinity when they never could, and the days until the walls are
 * down when that is within CITY_NOTICE_DAYS, else Infinity. `wear` is what the besiegers
 * wear today, and `coming` the men on their way. Undefined when the city is not the player's,
 * not besieged, or all those men are too few to blockade it.
 */
export function cityHolds(
  game: DeepReadonly<GameState>,
  id: CityId,
  sees?: Sight,
): { food: number; storm: number; wear: number; collapse: number; coming: number } | undefined {
  const city = game.cities[id];
  const forces = siegeForces(game, id, sees);
  if (!city || !forces) return undefined;
  const men = (armies: readonly DeepReadonly<Army>[]) =>
    armies.reduce((sum, army) => sum + menOf(game, army), 0);
  const there = (day: number) => [
    ...forces.at,
    ...forces.coming.filter((c) => c.days <= day).map((c) => c.army),
  ];
  const allIn = forces.coming.at(-1)?.days ?? 0;
  let blockade = 0;
  while (men(there(blockade)) < BLOCKADE_ODDS * city.garrison) {
    if (blockade >= allIn) return undefined;
    blockade = forces.coming.find((c) => c.days > blockade)?.days ?? allIn;
  }
  const leader = forces.at[0]?.owner;
  const storms = (walls: number, armies: readonly DeepReadonly<Army>[]) => {
    const stormers = armies.filter((army) => army.owner === leader);
    if (stormers.length === 0) return false;
    const odds = stormOdds(game, { ...city, walls: Math.max(0, walls) }, stormers);
    return odds.chance >= STORM_MIN_CHANCE && odds.loss <= STORM_MAX_LOSS * odds.men;
  };
  const ever = !defendersAt(game, city) && storms(0, there(allIn));
  let storm = Infinity;
  let collapse = city.walls <= 0 ? 0 : Infinity;
  let walls = city.walls;
  for (let day = 0; ; day++) {
    const armies = there(day);
    const wear = wallWear(game, armies);
    if (day > 0) walls = Math.max(0, walls - wear);
    if (walls <= 0 && collapse === Infinity && day <= CITY_NOTICE_DAYS) collapse = day;
    if (ever && storm === Infinity && storms(walls, armies)) storm = day;
    const settled = day >= allIn && (walls <= 0 || wear <= 0);
    if (settled || ((storm !== Infinity || !ever) && day >= CITY_NOTICE_DAYS)) break;
  }
  return {
    food: city.foodDays + blockade,
    storm,
    wear: wallWear(game, forces.at),
    collapse,
    coming: men(forces.coming.map((c) => c.army)),
  };
}

/** The days the player's besieged city holds against these men, the fewer of its food and a storm. */
export function holdingDays(holds: { food: number; storm: number }): number {
  return Math.min(Math.floor(holds.food), holds.storm);
}

/**
 * The danger line's clause for the player's besieged city, and the days it names: a week
 * before the food runs out, a storm can take the city, or the walls collapse, reckoned on the
 * men at it and those marching on it (`cityHolds`). Bare walls are no danger of their own
 * while the besiegers are too few to storm or an army of the player stands at the city, as
 * the city holds then until its food is gone.
 */
export function dangerOf(
  game: DeepReadonly<GameState>,
  id: CityId,
  sees?: Sight,
): { text: string; days: number } | undefined {
  const holds = cityHolds(game, id, sees);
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
  if (holds.collapse <= CITY_NOTICE_DAYS) {
    const days = holds.collapse;
    return { text: `the walls may collapse within ${days} days at this strength`, days };
  }
  return undefined;
}

export function cityDanger(
  game: DeepReadonly<GameState>,
  id: CityId,
  sees?: Sight,
): string | undefined {
  return dangerOf(game, id, sees)?.text;
}

/** The player's armies a siege line weighs against the besiegers of its city. */
export interface Relief {
  /** Soonest to meet the besiegers first: those that break the siege together, or, when too few, all that arrive in time. */
  armies: ArmyId[];
  /** Whether they weigh what the AI needs to relieve a city of its own (`reliefOf`). */
  enough: boolean;
  men: number;
  /** The men of the city's garrison that fight beside them at its walls, or 0. */
  garrison: number;
  /** The besiegers' men, with those marching on the city. */
  besiegers: number;
}

/**
 * The player's armies that march to the besieged city and meet its besiegers within `days`,
 * and break its siege, by the AI's own reckoning for relieving a city of its own
 * (`reliefOf`): soonest to meet the besiegers first, each idle or marching army that can fight, is no remnant,
 * stands at no other besieged city of the player and is not in `except`, until together, with
 * the garrison when one of them meets the besiegers at its walls, they weigh RELIEF_ODDS times
 * the besiegers and the enemy armies marching on the city (`siegeForces`) that arrive by the
 * day the relief's battle begins. An army arrives
 * when its battle with the besiegers begins (`reliefMeeting`), within ENGAGEMENT_DISTANCE of
 * them, not when it would reach the city. Undefined when the city is not the player's or not
 * besieged.
 */
export function reliefWithin(
  game: DeepReadonly<GameState>,
  world: World,
  id: CityId,
  days: number,
  except: ReadonlySet<ArmyId> = new Set(),
  sees?: Sight,
): Relief | undefined {
  const city = game.cities[id];
  const forces = siegeForces(game, id, sees);
  if (!city || !forces) return undefined;
  const atOther = (point: DeepReadonly<MapPoint>) =>
    Object.values(game.sieges).some((other) => {
      const at = game.cities[other.city];
      return (
        other.city !== id &&
        at?.owner === game.player &&
        distance(at.position, point) <= SIEGE_DISTANCE
      );
    });
  const near = Object.values(game.armies).flatMap((army) => {
    const { activity } = army;
    if (army.owner !== game.player || except.has(army.id)) return [];
    if (activity.kind !== 'idle' && activity.kind !== 'marching') return [];
    if (!canFight(game, army) || menOf(game, army) < REMNANT_MEN || atOther(activity.position))
      return [];
    return [{ army, at: activity.position }];
  });
  const meetings = new Map<ArmyId, { days: number; atWalls: boolean } | undefined>();
  const meeting = ({ army, at }: { army: DeepReadonly<Army>; at: DeepReadonly<MapPoint> }) => {
    if (!meetings.has(army.id)) {
      const path = marchPath(world, at, city.position);
      meetings.set(
        army.id,
        typeof path === 'string' ? undefined : reliefMeeting(game, army, at, path, city, forces.at),
      );
    }
    return meetings.get(army.id);
  };
  // Soonest to meet the besiegers first, so the day the relief's battle begins is that of the
  // first army that can go, whichever enemies are weighed against it.
  const soonest = (candidate: (typeof near)[number]) => meeting(candidate)?.days ?? Infinity;
  near.sort(
    (a, b) =>
      soonest(a) - soonest(b) || distance(a.at, city.position) - distance(b.at, city.position),
  );
  // A host marching on the city opposes the relief only if it arrives by the day the relief's
  // battle begins, and that day depends on which armies the relief takes, so settle it.
  const weigh = (battle: number) => {
    const besiegers = [
      ...forces.at,
      ...forces.coming.filter((c) => c.days <= battle).map((c) => c.army),
    ];
    const found = reliefOf(
      game,
      city,
      besiegers,
      near,
      (candidate) => (meeting(candidate)?.days ?? Infinity) <= days,
      meeting,
    );
    const first = Math.min(
      ...found.relief.map((candidate) => meeting(candidate)?.days ?? Infinity),
    );
    return { ...found, besiegers, first };
  };
  // Every host when no relief can go, or, should the battle day not hold, as the safe reading.
  const all = weigh(Infinity);
  const timed = weigh(all.first);
  const weighed = timed.first === all.first ? timed : all;
  const { relief, enough, garrison, besiegers } = weighed;
  const men = (armies: readonly DeepReadonly<Army>[]) =>
    armies.reduce((sum, army) => sum + menOf(game, army), 0);
  return {
    armies: relief.map(({ army }) => army.id),
    enough,
    men: men(relief.map(({ army }) => army)),
    garrison,
    besiegers: men(besiegers),
  };
}

/**
 * What a siege line of the player's city advises from its relief: the armies that can break
 * the siege, by name, or that they are too few, with what they weigh, and the choice left.
 */
export function reliefText(game: DeepReadonly<GameState>, relief: Relief): string {
  const beside = relief.garrison > 0 ? ` and the garrison's ${whole(relief.garrison)}` : '';
  const names = relief.armies.flatMap((id) => {
    const army = game.armies[id];
    return army ? [armyTitle(game, army)] : [];
  });
  if (relief.enough && names.length > 0) {
    const who = names.length <= 2 ? names.join(' and ') : `${names.length} armies`;
    return `Your ${who}, ${whole(relief.men)} men,${beside} can break it; relieve it, or seek peace in Wars.`;
  }
  const against = `too few to break ${whole(relief.besiegers)}`;
  const short =
    relief.armies.length === 0
      ? 'No army of yours can reach it in time'
      : relief.armies.length === 1
        ? `Your nearest army, ${whole(relief.men)} men,${beside} ${beside ? 'are' : 'is'} ${against}`
        : `Your ${relief.armies.length} armies in reach, ${whole(relief.men)} men,${beside} are ${against}`;
  return `${short}; raise men or seek peace in Wars.`;
}
