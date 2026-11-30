import type { DeepReadonly } from '../sim/deep-readonly.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { TROOPS, troopsFor } from '../sim/troops.ts';
import { canalSite } from '../ui/recruit-forecast.ts';
import type { World } from '../sim/world/world.ts';
import type { Alert } from './alerts.ts';
import { TROOP_NAMES } from './names.ts';
import { FED_NO_MORE, foodFix, menDesertIfRaised, quickestRecruiter } from './threat-news.ts';

type State = DeepReadonly<GameState>;

/** The formations of the cheapest troop the line asks the recruit card's food check about. */
const FORMATIONS = 3;

/** The key the page keeps once the line is told, so it is told once a game. */
export const FOOD_CAP_KEY = 'foodCap';

/**
 * Once a game, on the first day the recruit card's food check finds that FORMATIONS formations
 * of the cheapest troop raised now would leave the realm short of food, a line that food will
 * soon cap the army, with how many it still feeds, what would feed more men and its price. It
 * does not stop the game. A stop among the `day`'s other news that names the same fix is read
 * first, so the line leaves the fix out, and is not told at all when food already feeds no
 * more; `spent` says the line is done either way. The careful Rome of the seventeenth play-through first learned of it
 * when its raises were refused in a war, too late to build Canals. Over `npm run sim -- food-cap`
 * two formations came 19 days before the first refusal in one seed, less than Canals take to
 * build; three came 299 days before it or more.
 */
export function foodCapNewsOfDay(
  before: State,
  after: State,
  world: World,
  told: ReadonlySet<string>,
  day: readonly Alert[] = [],
): { alerts: Alert[]; spent: boolean } {
  const none = { alerts: [], spent: false };
  if (told.has(FOOD_CAP_KEY) || after.factions[after.player]?.defeatedOn !== null) return none;
  const [troop] = troopsFor(after.player).sort(
    (a, b) => TROOPS[a].recruit.gold - TROOPS[b].recruit.gold,
  );
  const city = troop && quickestRecruiter(after, troop);
  if (!troop || !city || !menDesertIfRaised(after, world, troop, city, FORMATIONS)) return none;
  const starves = [1, 2].find((n) => menDesertIfRaised(after, world, troop, city, n)) ?? FORMATIONS;
  const more = starves - 1;
  const fix = foodFix(after, true);
  // A stop of the day that names the fix is read first, so the line does not say it again.
  const named = fix !== undefined && day.some((alert) => alert.pause && alert.text.includes(fix));
  if (more === 0 && named) return { alerts: [], spent: true };
  const cap =
    more === 0
      ? `${FED_NO_MORE}.`
      : `Food will soon cap your army: it feeds only ${more === 1 ? 'one more formation' : 'two more formations'} of ${TROOP_NAMES[troop]}, and men raised past ${more === 1 ? 'it' : 'them'} would desert.`;
  const remedy = named
    ? ''
    : fix
      ? ` ${fix}${more === 0 ? '' : ' men'}.`
      : ' No city of yours can build what feeds more now.';
  const site = canalSite(after, undefined, true);
  return {
    spent: true,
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
