import { buildRefusal } from '../sim/buildings/build.ts';
import { hasBuilt } from '../sim/buildings/buildings.ts';
import type { DeepReadonly } from '../sim/deep-readonly.ts';
import type { CityId } from '../sim/ids.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { TROOPS, troopsFor } from '../sim/troops.ts';
import { canalSite } from '../ui/recruit-forecast.ts';
import type { World } from '../sim/world/world.ts';
import type { Alert } from './alerts.ts';
import { dateText, TROOP_NAMES } from './names.ts';
import { FED_NO_MORE, fixAt, menDesertIfRaised, quickestRecruiter } from './threat-news.ts';

type State = DeepReadonly<GameState>;

/** The formations of the cheapest troop the line asks the recruit card's food check about. */
const FORMATIONS = 3;

/** The key the page keeps once the line is told, so it is told once a game. */
export const FOOD_CAP_KEY = 'foodCap';

/** The key, with the day, city and building, of a fix the treasury could not pay for the day the line named it. */
const UNPAID = 'foodCap-unpaid:';

/** The key the page keeps once the line is told again, or its fix is built or ordered first. */
const AGAIN = 'foodCap-again';

const FOOD_KINDS = ['canals', 'reservoirs'] as const;
type FoodKind = (typeof FOOD_KINDS)[number];
const isFoodKind = (kind: string): kind is FoodKind =>
  (FOOD_KINDS as readonly string[]).includes(kind);

/**
 * Once a game, on the first day the recruit card's food check finds that FORMATIONS formations
 * of the cheapest troop raised now would leave the realm short of food, a line that food will
 * soon cap the army, with how many it still feeds, what would feed more men and its price. It
 * does not stop the game. When another line of the `day`'s news names the same fix, the line
 * leaves the fix out, and is not told at all when food already feeds no
 * more; `spent` says the line is done either way. The careful Rome of the seventeenth play-through first learned of it
 * when its raises were refused in a war, too late to build Canals. Over `npm run sim -- food-cap`
 * two formations came 19 days before the first refusal in one seed, less than Canals take to
 * build; three came 299 days before it or more. A fix the treasury could not pay for that day is
 * named once more, again without a stop, on the first day it could, unless it is built or ordered
 * by then: the eighteenth play-through could not pay for the Canals the line named and had to
 * remember them. `told` holds the keys the page keeps.
 */
export function foodCapNewsOfDay(
  before: State,
  after: State,
  world: World,
  told: ReadonlySet<string>,
  day: readonly Alert[] = [],
): { alerts: Alert[]; told: string[] } {
  const none = { alerts: [], told: [] };
  if (after.factions[after.player]?.defeatedOn !== null) return none;
  if (told.has(FOOD_CAP_KEY)) return paidNewsOfDay(before, after, told);
  const [troop] = troopsFor(after.player).sort(
    (a, b) => TROOPS[a].recruit.gold - TROOPS[b].recruit.gold,
  );
  const city = troop && quickestRecruiter(after, troop);
  if (!troop || !city || !menDesertIfRaised(after, world, troop, city, FORMATIONS)) return none;
  const starves = [1, 2].find((n) => menDesertIfRaised(after, world, troop, city, n)) ?? FORMATIONS;
  const more = starves - 1;
  const site = canalSite(after, undefined, true);
  const fix = site && fixAt(after, site.city.name, site.kind);
  const keys = [
    FOOD_CAP_KEY,
    ...(site && buildRefusal(after, site.city, site.kind) !== undefined
      ? [`${UNPAID}${before.day}:${site.city.id}:${site.kind}`]
      : []),
  ];
  // A line of the day that names the fix, a stop or one whose stop the Game menu turned off, is read beside this one.
  const named = fix !== undefined && day.some((alert) => alert.text.includes(fix));
  if (more === 0 && named) return { alerts: [], told: keys };
  const cap =
    more === 0
      ? `${FED_NO_MORE}.`
      : `Food will soon cap your army: it feeds only ${more === 1 ? 'one more formation' : 'two more formations'} of ${TROOP_NAMES[troop]}, and men raised past ${more === 1 ? 'it' : 'them'} would desert.`;
  const remedy = named
    ? ''
    : fix
      ? ` ${fix}${more === 0 ? '' : ' men'}.`
      : ' No city of yours can build what feeds more now.';
  return {
    told: keys,
    alerts: [
      {
        kind: 'foodCap',
        day: before.day,
        tone: 'bad',
        text: `${cap}${remedy}`,
        ...(site
          ? {
              focus: {
                at: site.city.position,
                select: { kind: 'province', province: site.city.province },
              },
            }
          : {}),
      },
    ],
  };
}

/**
 * The line told again on the first day the treasury could pay for the fix it named and could
 * not, unless that fix is built or ordered, or its city lost, first. It does not stop the game.
 */
function paidNewsOfDay(
  before: State,
  after: State,
  told: ReadonlySet<string>,
): { alerts: Alert[]; told: string[] } {
  const none = { alerts: [], told: [] };
  const key = [...told].find((k) => k.startsWith(UNPAID));
  if (!key || told.has(AGAIN)) return none;
  const [on = '', id = '', kind = ''] = key.slice(UNPAID.length).split(':');
  const city = Object.hasOwn(after.cities, id) ? after.cities[id as CityId] : undefined;
  if (!isFoodKind(kind) || !city || city.owner !== after.player)
    return { alerts: [], told: [AGAIN] };
  if (hasBuilt(city, kind) || city.construction?.building === kind)
    return { alerts: [], told: [AGAIN] };
  if (buildRefusal(after, city, kind) !== undefined) return none;
  return {
    told: [AGAIN],
    alerts: [
      {
        kind: 'foodCap',
        day: before.day,
        tone: 'bad',
        text: `You can now pay for what feeds more men, as told on ${dateText(Number(on))}: ${fixAt(after, city.name, kind)} men.`,
        focus: { at: city.position, select: { kind: 'province', province: city.province } },
      },
    ],
  };
}
