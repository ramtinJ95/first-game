import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FactionId } from '../sim/ids.ts';
import { parseMap } from '../sim/map.ts';
import { newGame } from '../sim/new-game.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { buildWorld } from '../sim/world/world.ts';
import { FOOD_CAP_KEY, foodCapNewsOfDay } from './food-cap.ts';
import { ALL_PAUSES, stopsOfDay } from './pauses.ts';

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

const told = (state: GameState, keys: ReadonlySet<string> = new Set()) =>
  foodCapNewsOfDay(state, state, world, keys);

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
          /^Food will soon cap your army: it feeds two more formations of Skirmishers, not three, and men raised past them would desert\. (Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more men\.$/,
        ),
      ],
    ]);
    expect(stopsOfDay(news, ALL_PAUSES, new Set()).stop).toBe(false);
    expect(told(romeWith(1500), new Set([FOOD_CAP_KEY]))).toEqual([]);
  });

  it('says how many it still feeds when the first day it tells is later', () => {
    expect(told(romeWith(2000))[0]?.text).toMatch(
      /^Food will soon cap your army: it feeds one more formation of Skirmishers, not two, and men raised past it would desert\./,
    );
  });

  it('says food caps the army now when even one formation would desert', () => {
    expect(told(romeWith(2500))[0]?.text).toMatch(
      /^Food caps your army: Skirmishers raised now would desert\. (Canals|Reservoirs) at \w+, [\d,]+ gold, feed [\d,]+ more men\.$/,
    );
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
