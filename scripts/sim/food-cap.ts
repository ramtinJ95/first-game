import { parseArgs } from 'node:util';
import { FOOD_CAP_KEY, foodCapNewsOfDay } from '../../src/app/food-cap.ts';
import { menDesertIfRaised, quickestRecruiter } from '../../src/app/threat-news.ts';
import { TROOPS, troopsFor } from '../../src/sim/troops.ts';
import { areAtWar } from '../../src/sim/wars.ts';
import { playCautiousRome, rome, world } from '../cautious-rome.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
  },
});

/**
 * The careful Rome of the seventeenth play-through (`fighting` in `npm run sim -- slide`): the day
 * the food-cap line is told, the first day the recruit card's food check refuses its cheapest
 * troop (men raised then would desert), and the first day a great power is at war with it.
 */
const [cheapest] = troopsFor(rome).sort((a, b) => TROOPS[a].recruit.gold - TROOPS[b].recruit.gold);
if (!cheapest) throw new Error('Rome raises no troop');
const from = Number(values.from);
for (let seed = from; seed < from + Number(values.seeds); seed++) {
  const told = new Set<string>();
  let line: number | undefined;
  let refused: number | undefined;
  let war: number | undefined;
  let text = '';
  playCautiousRome(
    seed,
    Number(values.years),
    ({ before, after }) => {
      if (line === undefined) {
        const [alert] = foodCapNewsOfDay(before, after, world, told).alerts;
        if (alert) {
          line = alert.day;
          text = alert.text;
          told.add(FOOD_CAP_KEY);
        }
      }
      const city = quickestRecruiter(after, cheapest);
      if (refused === undefined && city && menDesertIfRaised(after, world, cheapest, city))
        refused = before.day;
      const fought = Object.values(after.factions).some(
        (power) =>
          power.kind === 'greatPower' && power.id !== rome && areAtWar(after, power.id, rome),
      );
      if (war === undefined && fought) war = before.day;
    },
    { peaceful: true, answer: true, follows: true, guards: 'enough', fights: true },
  );
  console.log(
    JSON.stringify({
      seed,
      line,
      refused,
      war,
      lead: line !== undefined && refused !== undefined ? refused - line : null,
      text,
    }),
  );
}
