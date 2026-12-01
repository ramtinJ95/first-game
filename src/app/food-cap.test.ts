import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FactionId } from '../sim/ids.ts';
import { parseMap } from '../sim/map.ts';
import { newGame } from '../sim/new-game.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { buildWorld } from '../sim/world/world.ts';
import { FOOD_CAP_KEY, foodCapNewsOfDay } from './food-cap.ts';
import { ALL_PAUSES, stopsOfDay } from './pauses.ts';
import type { Alert } from './alerts.ts';
import type { Day } from '../sim/state/day.ts';

const map = parseMap(
  JSON.parse(readFileSync(new URL('../../data/map/map.json', import.meta.url), 'utf8')),
);
const world = buildWorld(map);
const rome = 'rome' as FactionId;

/** A new game of Rome whose first army holds `men` men. */
function romeWith(men: number): GameState {
  const state = newGame(map, { seed: 1, player: 'rome' });
  const army = Object.values(state.armies).find((a) => a.owner === rome);
  const formation = army && state.formations[army.formations[0] as never];
  if (!formation) throw new Error('no Roman formation');
  formation.men = men;
  return state;
}

const told = (
  state: GameState,
  keys: ReadonlySet<string> = new Set(),
  day: readonly Alert[] = [],
) => foodCapNewsOfDay(state, state, world, keys, day).alerts;

/** A stop of the day that names the fix, as a hungry declaration of war does. */
const declaration = (text: string): Alert => ({
  kind: 'warDeclared',
  day: 0 as Day,
  tone: 'bad',
  text,
  pause: { kind: 'declared' },
});

describe('the line that food will cap the army', () => {
  it('says nothing while food feeds three more formations of the cheapest troop', () => {
    expect(told(romeWith(1300))).toEqual([]);
  });

  it('tells once, without stopping the game, when food feeds two more formations and not three, with what feeds more and its price', () => {
    const news = told(romeWith(1500));
    expect(news.map((alert) => [alert.kind, alert.tone, alert.text])).toEqual([
      [
        'foodCap',
        'bad',
        expect.stringMatching(
          /^Food will soon cap your army: it feeds only two more formations of Skirmishers, and men raised past them would desert\. (Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more men\.$/,
        ),
      ],
    ]);
    expect(stopsOfDay(news, ALL_PAUSES, new Set()).stop).toBe(false);
    expect(told(romeWith(1500), new Set([FOOD_CAP_KEY]))).toEqual([]);
  });

  it('says how many it still feeds when the first day it tells is later', () => {
    expect(told(romeWith(2000))[0]?.text).toMatch(
      /^Food will soon cap your army: it feeds only one more formation of Skirmishers, and men raised past it would desert\./,
    );
  });

  it('says food feeds no more when even one formation would desert', () => {
    expect(told(romeWith(2500))[0]?.text).toMatch(
      /^Men raised now would desert: food feeds no more\. (Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more\.$/,
    );
  });

  it('does not name the fix again when another line of the same day names it, and is not told when nothing else is left', () => {
    const soon = romeWith(1500);
    const fix = /(?:Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more/.exec(
      told(soon)[0]?.text ?? '',
    )?.[0];
    if (!fix) throw new Error('the line names no fix');
    const stop = declaration(
      `Carthage declared war on you. Men raised now would desert: food feeds no more. ${fix}.`,
    );
    expect(told(soon, new Set(), [stop]).map((alert) => alert.text)).toEqual([
      'Food will soon cap your army: it feeds only two more formations of Skirmishers, and men raised past them would desert.',
    ]);
    const capped = foodCapNewsOfDay(romeWith(2500), romeWith(2500), world, new Set(), [stop]);
    expect(capped).toEqual({ alerts: [], told: expect.arrayContaining([FOOD_CAP_KEY]) });
    expect(
      foodCapNewsOfDay(romeWith(2500), romeWith(2500), world, new Set(), [
        { kind: stop.kind, day: stop.day, tone: stop.tone, text: stop.text },
      ]),
      'a declaration whose stop is turned off still names the fix that day',
    ).toEqual({ alerts: [], told: expect.arrayContaining([FOOD_CAP_KEY]) });
  });
});

describe('the line in a realm in debt or with Marching rations', () => {
  it('still asks about three formations when the treasury is below nothing', () => {
    const state = romeWith(1500);
    const stores = state.factions[rome]?.stores;
    if (!stores) throw new Error('no Roman stores');
    stores.gold = -1;
    expect(told(state)).toHaveLength(1);
  });

  it('counts the men a food building feeds at what each man eats', () => {
    const state = romeWith(2000);
    state.factions[rome]?.advances.push('marchingRations');
    expect(told(state)[0]?.text).toMatch(/feed 925 more men\.$/);
  });
});

describe('the line again once the treasury could pay for the fix it named', () => {
  /** Rome near its food cap on `day` with `gold` in its treasury. */
  function capped(day: number, gold: number): GameState {
    const state = romeWith(1500);
    state.day = day as Day;
    const stores = state.factions[rome]?.stores;
    if (!stores) throw new Error('no Roman stores');
    stores.gold = gold;
    return state;
  }

  /** The days played in order, each with the keys the page keeps, and the lines each told. */
  function play(...days: GameState[]): string[][] {
    const keys = new Set<string>();
    return days.map((state) => {
      const news = foodCapNewsOfDay(state, state, world, keys);
      for (const key of news.told) keys.add(key);
      expect(stopsOfDay(news.alerts, ALL_PAUSES, new Set()).stop).toBe(false);
      return news.alerts.map((alert) => alert.text);
    });
  }

  it('tells it once more, without a stop, on the first day the gold suffices', () => {
    const [first, poor, paid, later] = play(
      capped(40, 1945),
      capped(41, 1945),
      capped(42, 9000),
      capped(43, 9000),
    );
    expect(first).toEqual([expect.stringMatching(/^Food will soon cap your army/)]);
    expect(poor).toEqual([]);
    expect(paid).toEqual([
      expect.stringMatching(
        /^You can now pay for what feeds more men, as told on Year 1, day 40: (Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more men\.$/,
      ),
    ]);
    expect(later).toEqual([]);
  });

  it('says nothing more when the fix is ordered before the gold suffices, or the treasury paid for it the first day', () => {
    const ordered = capped(42, 9000);
    for (const city of Object.values(ordered.cities))
      if (city.owner === rome) city.construction = { building: 'canals', daysLeft: 45 };
    expect(play(capped(40, 1945), ordered).flat()).toHaveLength(1);
    expect(play(capped(40, 9000), capped(41, 9000), capped(42, 20_000)).flat()).toHaveLength(1);
  });
});
