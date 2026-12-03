import { alertsOfDay, sightingsOfDay } from '../src/app/alerts.ts';
import { decideAll } from '../src/sim/ai/decide.ts';
import { nameNewArmy } from '../src/sim/army-names.ts';
import { changeCityOwner } from '../src/sim/cities.ts';
import { allocateId, type ArmyId, type CityId } from '../src/sim/ids.ts';
import type { Order } from '../src/sim/orders/orders.ts';
import { sightOf } from '../src/sim/sight.ts';
import { startMarch } from '../src/sim/march.ts';
import type { Army } from '../src/sim/state/army.ts';
import type { GameState } from '../src/sim/state/game-state.ts';
import type { MapPoint } from '../src/sim/state/map-point.ts';
import { tick } from '../src/sim/tick.ts';
import { buildWorld } from '../src/sim/world/world.ts';
import {
  armyOf,
  carthage,
  cityPoint,
  declareWar,
  map,
  rome,
  startGame,
  withFormations,
} from './support.ts';

const world = buildWorld(map);

export const ARRETIUM = 'arretium' as CityId;

/** A field 95 km east of Arretium, four days' march from it. */
const EAST_OF_ARRETIUM = { x: cityPoint('arretium').x + 90, y: cityPoint('arretium').y + 30 };

/**
 * A field 2.5 km out of Roma on the road to Arretium, from where the First Legion's march to
 * Arretium meets the besiegers within SIEGE_DISTANCE of its walls, where the garrison fights
 * beside it. From Roma itself the march meets them 11 km out, beyond the walls.
 */
export const OUT_OF_ROMA = { x: 2511, y: 2333.3 };

/** A new army of Carthage's of `men` spearmen standing at the point. */
export function punicHost(state: GameState, men: number, at: MapPoint): Army {
  const id = allocateId(state, 'army');
  const army: Army = {
    ...armyOf(state, carthage),
    id,
    name: nameNewArmy(state, carthage),
    formations: [],
    activity: { kind: 'idle', position: { ...at } },
  };
  state.armies[id] = army;
  return withFormations(state, army, [['spearmen', men]]);
}

/** Sets the army marching from where it stands to Arretium. */
export function marchOnArretium(army: Army) {
  const { activity } = army;
  if (activity.kind !== 'idle') throw new Error(`${army.name} is not idle`);
  const refused = startMarch(world, army, activity.position, cityPoint('arretium'));
  if (refused) throw new Error(refused);
}

/**
 * The tester's case of the siege of Arretium: Carthage at war with Rome, its Host of Hanno of
 * `hanno` men at Arretium, which it besieges on the first day played, its second host of
 * `second` men marching to join it from four days away (unless `joins` is false, when it
 * stands there, or `second` is 0), and Rome's First Legion of `legion` men, 400 of them light
 * horse, at Roma, eight days' march from Arretium and seven from its besiegers.
 */
export function arretiumBesiegedTomorrow({
  legion = 5400,
  joins = true,
  hanno = 2000,
  second = 2410,
}: { legion?: number; joins?: boolean; hanno?: number; second?: number } = {}): GameState {
  const state = startGame();
  declareWar(state, rome, carthage);
  const host = withFormations(state, armyOf(state, carthage), [['spearmen', hanno]]);
  host.activity = { kind: 'idle', position: cityPoint('arretium') };
  if (second > 0) {
    const next = punicHost(state, second, EAST_OF_ARRETIUM);
    if (joins) marchOnArretium(next);
  }
  withFormations(state, armyOf(state, rome), [
    ['spearmen', legion - 400],
    ['lightCavalry', 400],
  ]);
  return state;
}

/** A game and the news keys its page keeps, for a save whose next day tells a line again. */
export interface Told {
  state: GameState;
  told: string[];
}

/**
 * Plays the days as the page does, every power but the player by its AI, but none ordering the
 * army `held`, with the news the page keeps, until `until` says a day's line is the one.
 */
function played(
  start: GameState,
  days: number,
  { held, until }: { held?: ArmyId; until?: (kinds: readonly string[]) => boolean } = {},
  told = new Set<string>(),
): Told {
  let state = start;
  for (let i = 0; i < days; i++) {
    const orders = decideAll(state, world).filter((o: Order) => !('army' in o) || o.army !== held);
    const next = tick(state, orders, world);
    const sees = sightOf(next.state, world, rome);
    const lines = [
      ...alertsOfDay(state, next.state, next.events, undefined, told, world, sees),
      ...sightingsOfDay(state, next.state, sightOf(state, world, rome), sees, world, told),
    ];
    state = next.state;
    if (until?.(lines.map((line) => line.kind))) break;
  }
  return { state, told: [...told] };
}

/**
 * Arretium besieged by the Host of Hanno alone for four days, as in `arretiumBesiegedTomorrow`,
 * its second host of 2,410 standing four days away and now setting out on it: the next day's
 * line tells the siege again, with the days the host cuts, and no stop.
 */
export function arretiumOutlookTomorrow(): Told {
  const start = arretiumBesiegedTomorrow({ joins: false });
  const second = Object.values(start.armies).find(
    (army) =>
      army.owner === carthage &&
      army.id !== armyOf(start, carthage).id &&
      army.activity.kind === 'idle',
  );
  if (!second) throw new Error('no second host');
  const { state, told } = played(start, 4, { held: second.id });
  const host = state.armies[second.id];
  if (!host) throw new Error('no second host');
  marchOnArretium(host);
  return { state, told };
}

/**
 * Arretium besieged as in `arretiumBesiegedTomorrow` with a First Legion of 7,000 that can break
 * the siege, on the day of its danger line, after which the legion has lost all but 1,000 men:
 * the next day's line tells the siege again, and stops the game, as the city holds under a week.
 */
export function arretiumReliefLostTomorrow(): Told {
  const { state, told } = played(arretiumBesiegedTomorrow({ legion: 7000 }), 40, {
    until: (kinds) => kinds.includes('cityInDanger'),
  });
  withFormations(state, armyOf(state, rome), [['spearmen', 1000]]);
  return { state, told };
}

/**
 * Carthage at war with Rome and its host of `men` marching on Capua from 70 km east of Roma,
 * told yesterday. With `away`, Carthage holds Ariminum, so a host as small as 400 gathers
 * there the next day and turns away; without it, the host turns on Arretium tonight.
 */
export function hostTurnsTomorrow(away: boolean): Told {
  const start = startGame();
  declareWar(start, rome, carthage);
  if (away) changeCityOwner(start, 'ariminum' as CityId, carthage);
  const roma = cityPoint('roma');
  const from = { x: roma.x + 60, y: roma.y + 40 };
  const host = punicHost(start, away ? 400 : 3000, from);
  const refused = startMarch(world, host, from, cityPoint('capua'));
  if (refused) throw new Error(refused);
  const { state, told } = played(start, 1, { held: host.id });
  const turned = state.armies[host.id];
  if (!turned || turned.activity.kind !== 'marching')
    throw new Error(`the host is not marching: ${JSON.stringify(turned?.activity)}`);
  if (!away) {
    turned.activity = { kind: 'idle', position: turned.activity.position };
    marchOnArretium(turned);
  }
  return { state, told };
}

/**
 * Carthage at war with Rome, whose host of 1,500 sailed from Carthago 69 days ago for
 * Ariminum, to march on Arretium once it lands: the next day its fleet comes into sight.
 */
export function fleetForArretiumTomorrow(): GameState {
  let state = startGame();
  declareWar(state, rome, carthage);
  const host = punicHost(state, 1500, cityPoint('carthago'));
  const sail: Order = {
    kind: 'embark',
    faction: carthage,
    army: host.id,
    to: 'ariminum' as CityId,
    then: cityPoint('arretium'),
  };
  for (let i = 0; i < 70; i++) state = tick(state, i === 0 ? [sail] : [], world).state;
  return state;
}

/**
 * Arretium besieged tomorrow by 4,410 Carthaginians at once, and the First Legion of 5,400 at
 * `at`, by default `OUT_OF_ROMA`, from where it meets them at the walls, beside the garrison.
 */
export function arretiumGarrisonReliefTomorrow(at: MapPoint = OUT_OF_ROMA): GameState {
  const state = arretiumBesiegedTomorrow({ hanno: 4410, second: 0 });
  armyOf(state, rome).activity = { kind: 'idle', position: { ...at } };
  return state;
}
