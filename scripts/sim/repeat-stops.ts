import { parseArgs } from 'node:util';
import { threatNewsOfDay } from '../../src/app/threat-news.ts';
import { playCautiousRome, rome, world } from '../cautious-rome.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
  },
});

/**
 * The careful Rome of `playCautiousRome` that answers every warning, played over the seeds,
 * with the days the threat news stopped the game, by the kind of line, and each war a great
 * power declared on Rome with whether a stop for that power came in the notice it declared on.
 * The answer reads every line, stopped or not, so the stop rule does not change the game played.
 */
let stops = 0;
let wars = 0;
let unstopped = 0;
const kinds = new Map<string, number>();
const first = Number(values.from);
for (let seed = first; seed < first + Number(values.seeds); seed++) {
  const told = new Set<string>();
  const lastStop = new Map<string, number>();
  let seedStops = 0;
  playCautiousRome(
    seed,
    Number(values.years),
    ({ before, after, events }) => {
      const stopped = threatNewsOfDay(before, after, world, told).filter((a) => a.pause);
      if (stopped.length > 0) seedStops++;
      for (const alert of stopped) {
        const kind = alert.text.includes('still stands near war')
          ? 'reminder'
          : alert.text.includes('has climbed')
            ? 'climb'
            : alert.kind;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        for (const power of Object.keys(after.factions))
          if (
            alert.text.includes(after.factions[power as keyof typeof after.factions]?.name ?? '?')
          )
            lastStop.set(power, before.day);
      }
      for (const event of events) {
        if (event.kind !== 'warDeclared' || event.against !== rome) continue;
        const power = before.factions[event.by];
        if (power?.kind !== 'greatPower') continue;
        wars++;
        const since = power.noticeSince;
        const stop = lastStop.get(event.by);
        if (since === null || stop === undefined || stop < since) unstopped++;
      }
    },
    { peaceful: true, answer: true },
  );
  stops += seedStops;
  console.log(`seed ${seed}: ${seedStops} stops`);
}
const games = Number(values.seeds);
console.log(
  `Summary: ${stops} stops in ${games} games, ${(stops / games).toFixed(2)} a game; by line ${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ')}; ${wars} wars on Rome, ${unstopped} without a stop in their notice.`,
);
