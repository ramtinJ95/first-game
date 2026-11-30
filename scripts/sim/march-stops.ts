import { parseArgs } from 'node:util';
import { sightingsOfDay } from '../../src/app/alerts.ts';
import { ALL_PAUSES, stopsOfDay } from '../../src/app/pauses.ts';
import { menOf } from '../../src/sim/systems/economy.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import { sightOf } from '../../src/sim/sight.ts';
import { BLOCKADE_ODDS } from '../../src/sim/systems/sieges.ts';
import { playCautiousRome, rome, world } from '../cautious-rome.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
  },
});

/**
 * Whether a stopped sighting's men, with those besieging the city it names, were fewer than
 * BLOCKADE_ODDS times the city's garrison, read from its words so the count runs on main too.
 */
function tooFew(state: GameState, text: string): boolean {
  const men = Number(/(?:with |, )([\d,]+) men/.exec(text)?.[1]?.replaceAll(',', '') ?? NaN);
  const name = /(?:marching on|sailing for) (.+?)(?:,|$)/.exec(text)?.[1];
  const city = Object.values(state.cities).find((c) => c.name === name && c.owner === rome);
  if (!city || Number.isNaN(men)) return false;
  const besieging = Object.values(state.sieges)
    .filter((siege) => siege.city === city.id)
    .flatMap((siege) => siege.besiegers)
    .reduce((sum, id) => {
      const army = state.armies[id];
      return sum + (army ? menOf(state, army) : 0);
    }, 0);
  return men + besieging < BLOCKADE_ODDS * city.garrison;
}

/**
 * The careful Rome of the seventeenth play-through (`fighting` in `npm run sim -- slide`): how
 * many days an enemy march or sailing on its land stopped the game, how many of those stops were
 * for a force too few to cut the food of the city it named, and how many such lines it was told,
 * each seed. Every stop is resumed at once, as an idle reader would.
 */
let stops = 0;
let small = 0;
let lines = 0;
const from = Number(values.from);
for (let seed = from; seed < from + Number(values.seeds); seed++) {
  let told = new Set<string>();
  let seedStops = 0;
  let seedSmall = 0;
  let seedLines = 0;
  playCautiousRome(
    seed,
    Number(values.years),
    ({ before, after }) => {
      const news = sightingsOfDay(
        before,
        after,
        sightOf(before, world, rome),
        sightOf(after, world, rome),
        world,
        told,
      );
      const day = stopsOfDay(news, ALL_PAUSES, told);
      told = day.told;
      seedLines += news.length;
      seedSmall += day.news.filter((a) => a.paused && tooFew(after, a.text)).length;
      if (day.stop) seedStops++;
    },
    { peaceful: true, answer: true, follows: true, guards: 'enough', fights: true },
  );
  stops += seedStops;
  small += seedSmall;
  lines += seedLines;
  console.log(JSON.stringify({ seed, stops: seedStops, small: seedSmall, lines: seedLines }));
}
console.log(JSON.stringify({ stops, small, lines }));
