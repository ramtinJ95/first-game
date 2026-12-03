import { FATE_DAYS } from '../cities.ts';
import type { ArmyId, CityId, FactionId } from '../ids.ts';
import type { Order } from '../orders/orders.ts';
import type { MapPoint } from '../state/map-point.ts';
import { RALLY_DISTANCE } from '../systems/economy.ts';
import { ENGAGEMENT_DISTANCE, garrisonStrength, wallStrength } from '../systems/battles.ts';
import { BLOCKADE_ODDS, defendersAt, SALLY_SHARE, SIEGE_DISTANCE } from '../systems/sieges.ts';
import {
  armyKmPerDay,
  landPath,
  marchDays,
  MAX_MARCH_DAYS,
  meetingAlong,
  travelDaysAlong,
} from '../march.ts';
import { embarkationAt } from '../orders/embark.ts';
import { distance, locate, surfaceAt } from '../world/find-path.ts';
import { nearestSea, type World } from '../world/world.ts';
import type { Router, Step } from './routes.ts';
import {
  byLand,
  canFight,
  enemyArmies,
  formationsOf,
  homeCapital,
  meanMorale,
  positionOf,
  reserveOf,
  sorted,
  stormOdds,
  strengthNear,
  strengthOf,
  targetsOf,
  type ArmyView,
  type CityView,
  type State,
} from './situation.ts';
import {
  ATTACK_ODDS,
  CAPITAL_GUARD_KM,
  DEFENDER_KM,
  ENSLAVE_BELOW_MANPOWER,
  GARRISON_ODDS,
  MARCH_MORALE,
  PREY_KM,
  RALLY_WAIT_DAYS,
  REMNANT_MEN,
  RELIEF_KM,
  RELIEF_ODDS,
  RETREAT_ODDS,
  STORM_MAX_LOSS,
  STORM_MIN_CHANCE,
} from './thresholds.ts';

/**
 * The armies that march to lift a siege of the city by these besiegers: from the first of
 * `near`, which comes nearest first, each that `goes`, until together they weigh RELIEF_ODDS
 * times the besiegers. The city's garrison weighs with them when the battle is at its walls,
 * as it fights there (`wallsBeside`): when every one of them that `meets` the besiegers on the
 * first day any of them does meets them within SIEGE_DISTANCE of the city. An army that meets
 * them farther out on that day draws the battle away from the walls. When all of them
 * together weigh less, `enough` is false and `relief` holds them all. `garrison` is the men of
 * the garrison counted.
 */
export function reliefOf<T extends { army: ArmyView }>(
  state: State,
  city: CityView,
  besiegers: readonly ArmyView[],
  near: readonly T[],
  goes: (candidate: T) => boolean,
  meets: (candidate: T) => { days: number; atWalls: boolean } | undefined,
): { relief: T[]; enough: boolean; garrison: number } {
  const needed = RELIEF_ODDS * besiegers.reduce((sum, army) => sum + strengthOf(state, army), 0);
  const relief: T[] = [];
  let fielded = 0;
  let first: { days: number; atWalls: boolean; army: ArmyView } | undefined;
  const garrisonOf = () =>
    first?.atWalls && city.garrison >= 1
      ? { men: Math.floor(city.garrison), strength: garrisonStrength(city.garrison, first.army) }
      : { men: 0, strength: 0 };
  for (const candidate of near) {
    if (fielded + garrisonOf().strength >= needed) break;
    if (!goes(candidate)) continue;
    relief.push(candidate);
    fielded += strengthOf(state, candidate.army);
    const met = meets(candidate);
    if (!met) continue;
    if (!first || met.days < first.days) first = { ...met, army: candidate.army };
    else if (met.days === first.days && !met.atWalls) first = { ...first, atWalls: false };
  }
  const garrison = garrisonOf();
  return { relief, enough: fielded + garrison.strength >= needed, garrison: garrison.men };
}

/**
 * When the army, marching along the path from the point, meets the besiegers of the city:
 * its battle with them begins at the end of the first day it stands within
 * ENGAGEMENT_DISTANCE of one of them, which ends their siege. `atWalls` says whether that is
 * within SIEGE_DISTANCE of the city, where its garrison fights beside the army. Undefined
 * when the march never comes near them.
 */
export function reliefMeeting(
  state: State,
  army: ArmyView,
  from: MapPoint,
  path: readonly MapPoint[],
  city: CityView,
  besiegers: readonly ArmyView[],
): { days: number; atWalls: boolean } | undefined {
  const points = besiegers.flatMap((enemy) => positionOf(enemy) ?? []);
  const met = meetingAlong(
    state,
    army.owner,
    from,
    path,
    armyKmPerDay(state, army),
    points.length > 0 ? points : [city.position],
    ENGAGEMENT_DISTANCE,
  );
  return met && { days: met.days, atWalls: distance(met.at, city.position) <= SIEGE_DISTANCE };
}

/** A march already under way to this point counts as the same order. */
const SAME_POINT_KM = 1;

export interface Context {
  state: State;
  world: World;
  faction: FactionId;
  enemies: ReadonlySet<FactionId>;
  router: Router;
}

/**
 * Halts every army of the faction on a march longer than MAX_MARCH_DAYS, which only a save
 * from before the limit holds. A later order of the same day may send it on a march the
 * rules allow, and otherwise it stands where it is.
 */
export function endOverlongMarches({ state, faction }: Context): Order[] {
  return sorted(state.armies)
    .filter((army) => army.owner === faction && overlong(army))
    .map((army) => ({ kind: 'halt', faction, army: army.id }));
}

/**
 * Retreats every army of the faction whose side in its battle, with the garrisons that fight
 * beside it from their walls, has fallen below RETREAT_ODDS of the enemy's.
 */
export function retreats({ state, faction }: Context): Order[] {
  const orders: Order[] = [];
  for (const army of sorted(state.armies)) {
    if (army.owner !== faction || army.activity.kind !== 'inBattle') continue;
    const battle = state.battles[army.activity.battle];
    if (!battle) continue;
    const ours = battle.attackers.includes(army.id) ? battle.attackers : battle.defenders;
    const theirs = ours === battle.attackers ? battle.defenders : battle.attackers;
    const side = (ids: readonly ArmyId[]) => {
      const armies = ids.flatMap((id) => state.armies[id] ?? []);
      return (
        armies.reduce((sum, other) => sum + strengthOf(state, other), 0) +
        wallStrength(state, armies)
      );
    };
    if (side(ours) < RETREAT_ODDS * side(theirs)) {
      orders.push({ kind: 'retreat', faction, army: army.id });
    }
  }
  return orders;
}

/**
 * Decides the fate of each city that fell to the faction while an army of it stands
 * there: sack while gold is below the reserve, else enslave while manpower is below
 * ENSLAVE_BELOW_MANPOWER, else occupy, which needs no order.
 */
export function fates({ state, faction }: Context): Order[] {
  const record = state.factions[faction];
  if (!record) return [];
  const orders: Order[] = [];
  const ownCities = sorted(state.cities).filter((city) => city.owner === faction);
  for (const city of ownCities) {
    if (city.fellOn === null || state.day - city.fellOn > FATE_DAYS) continue;
    const present = Object.values(state.armies).some((army) => {
      const at = army.owner === faction && positionOf(army);
      return at && distance(at, city.position) <= SIEGE_DISTANCE;
    });
    if (!present) continue;
    if (record.stores.gold < reserveOf(state, faction, 'gold')) {
      orders.push({ kind: 'sack', faction, city: city.id });
    } else if (record.stores.manpower < ENSLAVE_BELOW_MANPOWER && ownCities.length > 1) {
      orders.push({ kind: 'enslave', faction, city: city.id });
    }
  }
  return orders;
}

/**
 * Storms each city the faction leads the siege of when the storm wins with at least
 * STORM_MIN_CHANCE and is expected to cost at most STORM_MAX_LOSS of the stormers. A
 * city falls to the faction that besieged it first, so a faction that came later waits.
 */
export function storms({ state, faction }: Context): Order[] {
  const stores = state.factions[faction]?.stores;
  if (!stores || stores.gold < 0 || stores.food < 0) return [];
  const orders: Order[] = [];
  for (const siege of sorted(state.sieges)) {
    const first = siege.besiegers[0];
    if (first === undefined || state.armies[first]?.owner !== faction) continue;
    const city = state.cities[siege.city];
    const stormers = siege.besiegers.flatMap((id) => {
      const army = state.armies[id];
      return army?.owner === faction ? [army] : [];
    });
    if (!city || !stormers.some((army) => canFight(state, army)) || defendersAt(state, city)) {
      continue;
    }
    const { chance, loss, men } = stormOdds(state, city, stormers);
    if (chance >= STORM_MIN_CHANCE && loss <= STORM_MAX_LOSS * men) {
      orders.push({ kind: 'storm', faction, city: city.id });
    }
  }
  return orders;
}

/** What an army or a group brings to a target: its strength in battle and its men for the blockade. */
interface Force {
  strength: number;
  men: number;
}

interface Mover extends Force {
  army: ArmyView;
  at: MapPoint;
}

const NO_FORCE: Force = { strength: 0, men: 0 };

function joined(a: Force, b: Force): Force {
  return { strength: a.strength + b.strength, men: a.men + b.men };
}

function menOfArmy(state: State, army: ArmyView): number {
  return formationsOf(state, army).reduce((sum, f) => sum + f.men, 0);
}

/**
 * Whether the enemy armies within CAPITAL_GUARD_KM of the faction's capital, outside their
 * own cities, could take it: with the men to blockade its garrison, or with any chance to
 * storm it as the storm rules count it, walls and troops included. While they could, the
 * guard holds the capital: an army that hunts an enemy army standing idle within
 * CAPITAL_GUARD_KM of the capital, or else the weakest army at the capital.
 */
export function guardOfCapital({ state, world, faction, enemies }: Context): {
  capital: CityView | undefined;
  threatened: boolean;
  guard: ArmyView | undefined;
} {
  const capital = homeCapital(state, world, faction);
  if (!capital) return { capital, threatened: false, guard: undefined };
  const near = (at: MapPoint | undefined) =>
    !!at && distance(at, capital.position) <= CAPITAL_GUARD_KM;
  const raiders = enemyArmies(state, faction, enemies).filter(
    (army) => !atOwnCity(state, army) && near(positionOf(army)),
  );
  const men = raiders.reduce((sum, army) => sum + menOfArmy(state, army), 0);
  const threatened =
    men > 0 &&
    (men >= BLOCKADE_ODDS * capital.garrison || stormOdds(state, capital, raiders).chance > 0);
  if (!threatened) return { capital, threatened, guard: undefined };
  const own = sorted(state.armies).filter((army) => army.owner === faction);
  const prey = raiders.filter((army) => army.activity.kind === 'idle');
  const [hunting] = own.filter((army) => {
    const heading = destinationOf(army);
    return (
      army.activity.kind === 'marching' &&
      near(positionOf(army)) &&
      !!heading &&
      prey.some((enemy) => {
        const at = positionOf(enemy);
        return !!at && distance(at, heading) <= ENGAGEMENT_DISTANCE;
      })
    );
  });
  const [atCapital] = own
    .filter((army) => {
      const at = positionOf(army);
      return (
        !!at &&
        army.activity.kind !== 'marching' &&
        distance(at, capital.position) <= RALLY_DISTANCE
      );
    })
    .sort((a, b) => strengthOf(state, a) - strengthOf(state, b));
  return { capital, threatened, guard: hunting ?? atCapital };
}

/**
 * Moves the faction's armies. First the guard of the capital (`guardOfCapital`) holds it, or
 * the nearest army returns to it, while the enemy armies near it could take it. A raid
 * the walls hold alone pins no army, and the guard may still hunt an enemy army within
 * CAPITAL_GUARD_KM of the capital, which guards it as well, and stays the guard on the
 * way. Then armies relieve each besieged city
 * they are strong enough to relieve, and armies leave for the muster city from each
 * siege whose besiegers are too few to hold the blockade, before the garrison's sallies
 * wear them down, unless armies marching there bring it up to the blockade in time. With
 * no way to the muster city, they step out of the siege onto the land nearby. The rest go on the offence, each target needing at least
 * GARRISON_ODDS times its garrison: an army that marches on
 * a target it is still strong enough for keeps its course, and the others take the
 * cheapest such target by road and sea. Armies too weak alone form groups that can win
 * together: a group that stands assembled marches on its target at once and keeps to its
 * route, port and sea included, and the others gather at the muster city first. The rest wait at the muster city.
 */
export function movements(context: Context, muster: CityView | undefined): Order[] {
  const { state, world, faction, enemies } = context;
  const orders: Order[] = [];
  const used = new Set<ArmyId>();
  const hostile = enemyArmies(state, faction, enemies);
  const own = sorted(state.armies).filter((army) => army.owner === faction);
  const movers: Mover[] = own.flatMap((army) => {
    const { activity } = army;
    if (activity.kind !== 'idle' && activity.kind !== 'marching') return [];
    if (!canFight(state, army)) return [];
    return [
      {
        army,
        at: activity.position,
        strength: strengthOf(state, army),
        men: menOfArmy(state, army),
      },
    ];
  });

  /** Sends the mover one step on its way to the city. A crossing lands it and marches it on to the city. */
  const send = (mover: Mover, step: Step, city?: CityView) => {
    used.add(mover.army.id);
    if (step.kind === 'embark') {
      const then = city && city.id !== step.to ? { then: city.position } : {};
      orders.push({ kind: 'embark', faction, army: mover.army.id, to: step.to, ...then });
    } else if (!marchingTo(mover.army, step.to)) {
      orders.push({ kind: 'moveArmy', faction, army: mover.army.id, to: step.to });
    }
  };
  /** Sends the mover on its way to the city by road or sea, and says whether a way exists. */
  const headFor = (mover: Mover, city: CityView): boolean => {
    const heading = destinationOf(mover.army);
    // An army marching to a port of its own to sail for the city is on the first leg of its
    // way. The road from that port is the same every day, so this costs no new search.
    const onFirstLeg =
      !!heading &&
      !!context.router.portAt(heading) &&
      context.router.routeTo(heading, city)?.step.kind === 'embark';
    if (marchingTo(mover.army, city.position) || onFirstLeg) {
      used.add(mover.army.id);
      return true;
    }
    const route = context.router.routeTo(mover.at, city);
    if (route) send(mover, route.step, city);
    else {
      const away = wayFromShore(context, mover.at, city);
      if (away) send(mover, away, city);
      return away !== undefined;
    }
    return true;
  };

  const { capital, threatened, guard: held } = guardOfCapital(context);
  const guard = held?.id;
  if (guard) used.add(guard);
  else if (capital && threatened) {
    const guards = movers
      .filter((m) => context.router.reaches(m.at, capital))
      .sort((a, b) => distance(a.at, capital.position) - distance(b.at, capital.position));
    guards.some((guard) => headFor(guard, capital));
  }

  for (const mover of movers) {
    if (mover.men >= REMNANT_MEN || used.has(mover.army.id)) continue;
    used.add(mover.army.id);
    if (!muster) continue;
    if (distance(mover.at, muster.position) > RALLY_DISTANCE) headFor(mover, muster);
    else if (mover.army.activity.kind === 'marching' && !marchingTo(mover.army, muster.position)) {
      orders.push({ kind: 'halt', faction, army: mover.army.id });
    }
  }

  for (const siege of sorted(state.sieges)) {
    const city = state.cities[siege.city];
    if (!city || city.owner !== faction) continue;
    const besiegers = siege.besiegers.flatMap((id) => state.armies[id] ?? []);
    const near = movers
      .filter(
        (m) =>
          !used.has(m.army.id) &&
          distance(m.at, city.position) <= RELIEF_KM &&
          byLand(world, m.at, city.position),
      )
      .sort((a, b) => distance(a.at, city.position) - distance(b.at, city.position));
    const { relief, enough } = reliefOf(
      state,
      city,
      besiegers,
      near,
      (mover) =>
        marchingTo(mover.army, city.position) || context.router.marches(mover.at, city.position),
      (mover) => {
        const { activity } = mover.army;
        const path =
          activity.kind === 'marching' && marchingTo(mover.army, city.position)
            ? activity.waypoints
            : landPath(world, mover.at, city.position);
        return typeof path === 'string'
          ? undefined
          : reliefMeeting(state, mover.army, mover.at, path, city, besiegers);
      },
    );
    if (!enough) continue;
    for (const mover of relief) send(mover, { kind: 'march', to: city.position });
  }

  // An enemy army that stands idle in the field, away from its own cities, is prey for an
  // idle army near it that outweighs it and every enemy army beside it ATTACK_ODDS times.
  // An army already marching on prey keeps after it.
  const prey = hostile.filter((army) => army.activity.kind === 'idle' && !atOwnCity(state, army));
  const taken = new Set<ArmyId>();
  const onTheHunt = (m: Mover) => {
    const heading = destinationOf(m.army);
    return (
      !!heading &&
      prey.some((army) => {
        const at = positionOf(army);
        return !!at && distance(at, heading) <= ENGAGEMENT_DISTANCE;
      })
    );
  };
  const hunters = movers
    .filter(
      (m) =>
        (!used.has(m.army.id) || m.army.id === guard) &&
        (m.army.activity.kind === 'idle' || onTheHunt(m)),
    )
    .filter((m) => meanMorale(state, m.army) >= MARCH_MORALE)
    .sort((a, b) => b.strength - a.strength || (a.army.id < b.army.id ? -1 : 1));
  for (const hunter of hunters) {
    let best: { army: ArmyView; at: MapPoint; km: number } | undefined;
    for (const army of prey) {
      const at = positionOf(army);
      if (!at || taken.has(army.id)) continue;
      if (
        hunter.army.id === guard &&
        capital &&
        distance(at, capital.position) > CAPITAL_GUARD_KM
      ) {
        continue;
      }
      const km = distance(hunter.at, at);
      if (km > PREY_KM || (best && km >= best.km)) continue;
      if (hunter.strength < ATTACK_ODDS * strengthNear(state, hostile, at, ENGAGEMENT_DISTANCE)) {
        continue;
      }
      if (!context.router.marches(hunter.at, at)) continue;
      best = { army, at, km };
    }
    if (!best) continue;
    taken.add(best.army.id);
    send(hunter, { kind: 'march', to: { x: best.at.x, y: best.at.y } });
  }

  for (const siege of sorted(state.sieges)) {
    const city = state.cities[siege.city];
    const besiegers = siege.besiegers.flatMap((id) => state.armies[id] ?? []);
    if (!city || !besiegers.some((army) => army.owner === faction)) continue;
    const men = besiegers.reduce((sum, army) => sum + menOfArmy(state, army), 0);
    if (men >= BLOCKADE_ODDS * city.garrison) continue;
    const reinforcements = reinforcementsInTime(state, faction, city, men, used);
    if (reinforcements) {
      for (const army of reinforcements) used.add(army.id);
      continue;
    }
    for (const army of besiegers) {
      const at = positionOf(army);
      if (army.owner !== faction || !at) continue;
      const step =
        (muster && context.router.routeTo(at, muster)?.step) ||
        stepOut(world, context.router, at, city);
      if (!step) continue;
      used.add(army.id);
      orders.push(
        step.kind === 'embark'
          ? { kind: 'embark', faction, army: army.id, to: step.to }
          : { kind: 'moveArmy', faction, army: army.id, to: step.to },
      );
    }
  }

  const targets = targetsOf(state, faction, enemies);
  const needed = new Map<CityId, Force>(
    targets.map((city) => [
      city.id,
      {
        strength: ATTACK_ODDS * strengthNear(state, hostile, city.position, DEFENDER_KM),
        men: GARRISON_ODDS * city.garrison,
      },
    ]),
  );
  const assigned = new Map<CityId, Force>();
  /** The men sent at each city and their distance from it, so a later army knows who is there before it. */
  const arrivals = new Map<CityId, { km: number; men: number }[]>();
  const assign = (city: CityId, force: Force, km = 0) => {
    assigned.set(city, joined(assigned.get(city) ?? NO_FORCE, force));
    arrivals.set(city, [...(arrivals.get(city) ?? []), { km, men: force.men }]);
  };
  for (const army of own) {
    if (army.activity.kind !== 'besieging') continue;
    const city = state.sieges[army.activity.siege]?.city;
    if (city) assign(city, { strength: strengthOf(state, army), men: menOfArmy(state, army) });
  }
  const suffices = (city: CityId, force: Force) => {
    const need = needed.get(city) ?? NO_FORCE;
    return force.strength >= need.strength && force.men >= need.men;
  };

  /**
   * Whether the men at the city by the time an army arrives after `km` of road and sea,
   * counting those besieging and those sent there that arrive no later, and `men` more,
   * hold the blockade, so it does not start a siege that sallies wear down while the rest
   * are still far off. An army sent by sea, or in a group that has not set out, has no
   * known day of arrival, so it counts for no other army.
   */
  const holdsOnArrival = (city: CityView, km: number, men: number) =>
    (arrivals.get(city.id) ?? [])
      .filter((sent) => sent.km <= km)
      .reduce((sum, sent) => sum + sent.men, men) >=
    BLOCKADE_ODDS * city.garrison;
  const sufficesWith = (city: CityView, mover: Mover) =>
    suffices(city.id, joined(assigned.get(city.id) ?? NO_FORCE, mover));
  const sendAt = (city: CityView, mover: Mover, km: number) => assign(city.id, mover, km);
  /** Whether the first of the marching armies to arrive, with those that come with it, hold the blockade. */
  const firstHolds = (city: CityView, group: readonly Mover[]) => {
    const first = Math.min(...group.map((mover) => marchKm(mover.army)));
    const soon = group
      .filter((mover) => marchKm(mover.army) <= first)
      .reduce((sum, mover) => sum + mover.men, 0);
    return holdsOnArrival(city, first, soon);
  };

  const keptTarget = (mover: Mover) => {
    const heading = destinationOf(mover.army);
    return heading && targets.find((city) => distance(city.position, heading) <= SAME_POINT_KM);
  };

  /**
   * The nearest target, from the strongest army left, that the armies left can beat
   * together, and the armies nearest that army that suffice for it.
   */
  const groupFor = (rest: readonly Mover[]) => {
    const [lead] = rest;
    if (!lead) return undefined;
    const byDistance = [...targets].sort(
      (a, b) => distance(lead.at, a.position) - distance(lead.at, b.position),
    );
    for (const city of byDistance) {
      if (!context.router.reaches(lead.at, city)) continue;
      const near = rest
        .filter((m) => context.router.reaches(m.at, city))
        .sort((a, b) => distance(a.at, lead.at) - distance(b.at, lead.at));
      const members: Mover[] = [];
      let force = assigned.get(city.id) ?? NO_FORCE;
      for (const mover of near) {
        if (suffices(city.id, force)) break;
        members.push(mover);
        force = joined(force, mover);
      }
      if (members.length > 1 && suffices(city.id, force)) return { city, members };
    }
    return undefined;
  };

  const free = movers
    .filter((m) => !used.has(m.army.id))
    .sort((a, b) => b.strength - a.strength || (a.army.id < b.army.id ? -1 : 1));
  const left: Mover[] = [];
  for (const mover of free) {
    if (mover.army.activity.kind === 'idle' && meanMorale(state, mover.army) < MARCH_MORALE)
      continue;
    if (mover.army.activity.kind === 'idle' && awaitsRecruits(state, faction, mover.at)) continue;
    const kept = keptTarget(mover);
    const ahead = marchKm(mover.army);
    if (kept && sufficesWith(kept, mover) && holdsOnArrival(kept, ahead, mover.men)) {
      sendAt(kept, mover, ahead);
      used.add(mover.army.id);
      continue;
    }
    let best: { city: CityView; cost: number; step: Step } | undefined;
    const byDistance = targets
      .map((city) => ({ city, km: distance(mover.at, city.position) }))
      .sort((a, b) => a.km - b.km);
    for (const { city, km } of byDistance) {
      // No route is shorter than the straight line, so no later city can be cheaper.
      if (best && km >= best.cost) break;
      if (!sufficesWith(city, mover)) continue;
      const route = context.router.routeTo(mover.at, city, best?.cost);
      if (route && holdsOnArrival(city, route.cost, mover.men)) {
        best = { city, cost: route.cost, step: route.step };
      }
    }
    if (best) {
      const byRoad = best.step.kind === 'march' && marchesOn(best.step.to, best.city);
      sendAt(best.city, mover, byRoad ? best.cost : Number.POSITIVE_INFINITY);
      send(mover, best.step, best.city);
    } else left.push(mover);
  }

  // Armies too weak alone that already march on one target together keep their course.
  const heading = new Map<CityId, Mover[]>();
  for (const mover of left) {
    const kept = keptTarget(mover);
    if (kept) heading.set(kept.id, [...(heading.get(kept.id) ?? []), mover]);
  }
  for (const [id, group] of heading) {
    const city = state.cities[id];
    const together = group.reduce<Force>(joined, assigned.get(id) ?? NO_FORCE);
    if (!city || !suffices(id, together)) continue;
    if (!firstHolds(city, group)) continue;
    for (const mover of group) assign(id, mover, marchKm(mover.army));
    for (const mover of group) used.add(mover.army.id);
  }

  let rest = left.filter((m) => !used.has(m.army.id));
  const meeting = muster?.position;
  while (rest.length > 1) {
    const group = groupFor(rest);
    if (!group) break;
    // A group already on its way, such as one marching to its port to embark, keeps going.
    // A route costs a path search, so it is priced only for a member that is marching.
    const onTheWay =
      firstHolds(group.city, group.members) &&
      group.members.every((m) => {
        if (!destinationOf(m.army)) return false;
        const step = context.router.routeTo(m.at, group.city)?.step;
        return step?.kind === 'march' && marchingTo(m.army, step.to);
      });
    const assembled =
      onTheWay ||
      (group.members.every((m) => m.army.activity.kind === 'idle') &&
        group.members.every((m) => distance(m.at, group.members[0]?.at ?? m.at) <= RALLY_DISTANCE));
    for (const mover of group.members) {
      const route = assembled && context.router.routeTo(mover.at, group.city);
      if (route) send(mover, route.step, group.city);
      else {
        const to = meeting ?? (group.members[0] as Mover).at;
        if (distance(mover.at, to) <= RALLY_DISTANCE) used.add(mover.army.id);
        else if (muster) {
          if (!headFor(mover, muster)) used.add(mover.army.id);
        } else if (context.router.marches(mover.at, to)) send(mover, { kind: 'march', to });
        else used.add(mover.army.id);
      }
    }
    if (assembled) {
      for (const mover of group.members) assign(group.city.id, mover, Number.POSITIVE_INFINITY);
    }
    rest = rest.filter((m) => !used.has(m.army.id));
  }

  for (const mover of rest) {
    if (!muster || distance(mover.at, muster.position) <= RALLY_DISTANCE) continue;
    if (targets.length > 0 || !context.router.routeTo(mover.at, muster)) headFor(mover, muster);
  }
  return orders;
}

/**
 * The step home for an army that no road and no port of its own takes to the city: a
 * crossing to the port nearest the city from which the city is a march, one of its owner's
 * first, from the shore of that port's sea it stands on, after the days that gather ships,
 * or else the march to the nearest shore of that sea. It costs a scan of the coast for each
 * sea and a search for each port tried, so only an army with no other way pays it.
 */
function wayFromShore(context: Context, at: MapPoint, city: CityView): Step | undefined {
  const { state, world, faction, router } = context;
  const harbour = (port: CityView) => world.harbours.get(port.id) as MapPoint;
  const landings = sorted(state.cities)
    .filter((port) => world.harbours.has(port.id))
    .sort(
      (a, b) =>
        Number(b.owner === faction) - Number(a.owner === faction) ||
        distance(a.position, city.position) - distance(b.position, city.position),
    );
  const seas = new Set<number>();
  for (const landing of landings) {
    const toward = harbour(landing);
    const sea = world.mesh.component[locate(world.mesh, toward, 'sea')] as number;
    if (seas.has(sea)) continue;
    if (landing.id !== city.id && !router.marches(toward, city.position)) continue;
    seas.add(sea);
    const start = embarkationAt(state, world, faction, at, toward);
    if (start && distance(start.from, toward) >= 1) return { kind: 'embark', to: landing.id };
    const shore = start ? undefined : nearestSea(world.mesh, at, sea);
    if (shore && router.marches(at, shore)) return { kind: 'march', to: shore };
  }
  return undefined;
}

/**
 * The faction's armies marching to the city and not given another order today, soonest
 * first, that bring the siege up to
 * the blockade before the garrison's sallies have cut down half of the men there now, or
 * undefined when they do not.
 */
function reinforcementsInTime(
  state: State,
  faction: FactionId,
  city: CityView,
  men: number,
  ordered: ReadonlySet<ArmyId>,
): ArmyView[] | undefined {
  const coming: { army: ArmyView; days: number; men: number }[] = [];
  for (const army of sorted(state.armies)) {
    const { activity } = army;
    if (army.owner !== faction || activity.kind !== 'marching' || ordered.has(army.id)) continue;
    if (!marchingTo(army, city.position)) continue;
    const days = travelDaysAlong(
      state,
      faction,
      activity.position,
      activity.waypoints,
      armyKmPerDay(state, army),
    );
    coming.push({ army, days, men: menOfArmy(state, army) });
  }
  coming.sort((a, b) => a.days - b.days || (a.army.id < b.army.id ? -1 : 1));
  const sally = Math.ceil(city.garrison * SALLY_SHARE);
  const needed: ArmyView[] = [];
  let arrived = 0;
  for (const next of coming) {
    if (next.days * sally > men / 2) return undefined;
    needed.push(next.army);
    arrived += next.men;
    if (men - next.days * sally + arrived >= BLOCKADE_ODDS * city.garrison) return needed;
  }
  return undefined;
}

/** An army standing at a city of its owner, as a minor's defenders do, threatens no capital. */
function atOwnCity(state: State, army: ArmyView): boolean {
  const at = positionOf(army);
  return (
    !!at &&
    army.activity.kind !== 'marching' &&
    Object.values(state.cities).some(
      (city) => city.owner === army.owner && distance(city.position, at) <= RALLY_DISTANCE,
    )
  );
}

/** Where the army marches, unless the march is longer than a march may be, as in an old save. */
/** How far from a city an army steps out of a siege it cannot hold and has no way home from. */
const STEP_OUT_KM = 2.5 * SIEGE_DISTANCE;

/**
 * A march to land STEP_OUT_KM from the city, as directly away from it as the land
 * allows, so a siege that has no way home at least ends before sallies destroy it.
 */
function stepOut(world: World, router: Router, at: MapPoint, city: CityView): Step | undefined {
  const dx = at.x - city.position.x;
  const dy = at.y - city.position.y;
  const length = Math.hypot(dx, dy) || 1;
  for (let turn = 0; turn < 8; turn++) {
    const angle =
      Math.atan2(dy / length, dx / length) +
      (turn % 2 === 0 ? 1 : -1) * Math.ceil(turn / 2) * (Math.PI / 4);
    const to = {
      x: Math.round((city.position.x + STEP_OUT_KM * Math.cos(angle)) * 10) / 10,
      y: Math.round((city.position.y + STEP_OUT_KM * Math.sin(angle)) * 10) / 10,
    };
    if (surfaceAt(world.mesh, to) === 'land' && router.marches(at, to))
      return { kind: 'march', to };
  }
  return undefined;
}

/** Whether a march to the point goes straight to the city, not to a port on the way. */
function marchesOn(to: MapPoint, city: CityView): boolean {
  return distance(to, city.position) <= SAME_POINT_KM;
}

/** The km of road still ahead of a marching army, or 0 for one that stands. */
function marchKm(army: ArmyView): number {
  const { activity } = army;
  if (activity.kind !== 'marching') return 0;
  let km = 0;
  let from = activity.position;
  for (const point of activity.waypoints) {
    km += distance(from, point);
    from = point;
  }
  return km;
}

function destinationOf(army: ArmyView): MapPoint | undefined {
  const { activity } = army;
  if (activity.kind !== 'marching' || overlong(army)) return undefined;
  return activity.waypoints[activity.waypoints.length - 1];
}

function overlong(army: ArmyView): boolean {
  const { activity } = army;
  return (
    activity.kind === 'marching' &&
    marchDays(activity.position, activity.waypoints) > MAX_MARCH_DAYS
  );
}

function marchingTo(army: ArmyView, point: MapPoint): boolean {
  const last = destinationOf(army);
  return !!last && distance(last, point) <= SAME_POINT_KM;
}

/** Whether recruits muster within RALLY_WAIT_DAYS at a city of the faction where the army stands. */
function awaitsRecruits(state: State, faction: FactionId, at: MapPoint): boolean {
  return Object.values(state.cities).some(
    (city) =>
      city.owner === faction &&
      distance(city.position, at) <= RALLY_DISTANCE &&
      city.recruits.some((recruit) => recruit.readyOn - state.day <= RALLY_WAIT_DAYS),
  );
}
