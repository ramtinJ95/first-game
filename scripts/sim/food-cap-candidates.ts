import { parseArgs } from 'node:util';
import { menDesertIfRaised, quickestRecruiter } from '../../src/app/threat-news.ts';
import { dailyBalances } from '../../src/sim/systems/economy.ts';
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
 * The careful Rome of `npm run sim -- food-cap`, each seed: the first day the recruit card's food
 * check refuses three, two and one formations of the cheapest troop raised at once, the first day
 * the realm's food balance falls, and the first day a great power is at war with it, to choose
 * how early the food-cap line comes.
 */
const [cheapest] = troopsFor(rome).sort((a, b) => TROOPS[a].recruit.gold - TROOPS[b].recruit.gold);
if (!cheapest) throw new Error('Rome raises no troop');
const from = Number(values.from);
for (let seed = from; seed < from + Number(values.seeds); seed++) {
  const first: Record<string, number | undefined> = {};
  const mark = (key: string, day: number) => {
    if (first[key] === undefined) first[key] = day;
  };
  playCautiousRome(
    seed,
    Number(values.years),
    ({ before, after }) => {
      const city = quickestRecruiter(after, cheapest);
      const fought = Object.values(after.factions).some(
        (p) => p.kind === 'greatPower' && p.id !== rome && areAtWar(after, p.id, rome),
      );
      if (fought) mark('war', before.day);
      if ((dailyBalances(after).get(rome)?.food ?? 0) < 0) mark('negative', before.day);
      if (!city) return;
      for (const n of [3, 2, 1]) {
        if (first[`k${n}`] !== undefined) continue;
        if (!menDesertIfRaised(after, world, cheapest, city, n)) break;
        mark(`k${n}`, before.day);
      }
    },
    { peaceful: true, answer: true, follows: true, guards: 'enough', fights: true },
  );
  console.log(JSON.stringify({ seed, ...first }));
}
