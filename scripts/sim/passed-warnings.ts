import { parseArgs } from 'node:util';
import { threatNewsOfDay } from '../../src/app/threat-news.ts';
import { canFight, strengthNear, strengthOf } from '../../src/sim/ai/situation.ts';
import { warReadiness } from '../../src/sim/ai/war.ts';
import { NOTICE_SHARE, WAR_FRONT_KM } from '../../src/sim/ai/thresholds.ts';
import { weighedGarrison } from '../../src/sim/guards.ts';
import type { FactionId } from '../../src/sim/ids.ts';
import { truceBetween } from '../../src/sim/peace/truce.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import { powersFighting } from '../../src/sim/wars.ts';
import { playCautiousRome, rome, warnedPowers, world } from '../cautious-rome.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
    trace: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});

/** A warning passed when its power's stand ended this soon after it, with no war on Rome. */
const PASSED_DAYS = 30;

/**
 * Why each warning of the prepared Rome of `npm run sim -- slide` passed: the stand it warned of
 * ended within PASSED_DAYS with no war on Rome. A stand that ends with the power still reckoned
 * is split into its parts from the day of the warning to the day it ended, each part measured
 * the same way on both days, by the path the power weighed at the warning: the power's own
 * strength, the field armies of the enemies its wars hold back, Rome's defence (its field armies
 * near the front and the city's garrison and guards, or all Rome's armies when the power pressed
 * them) and the odds it needs (the share Rome's full treasury and its staying home take off).
 * The part that lowered the odds most is the cause. Rome's answer is the defence that rose, or
 * the treasury it spent. A stand that ends with the power no longer reckoned at all ended because
 * none of its armies stood ready to march, Rome was fought by another great power, or a truce
 * began.
 */
interface Parts {
  readiness: number;
  own: number;
  held: number;
  /** Rome's defence at the front, and all Rome's armies, which the pressure path weighs. */
  front: number;
  all: number;
  heldBy: readonly FactionId[];
  hoard: number;
  stayedHome: number;
  pressed: boolean;
}

function partsOf(state: GameState, power: FactionId): Parts | undefined {
  const r = warReadiness(state, world, power, rome);
  const city = r && state.cities[r.front];
  if (!r || !city) return undefined;
  const armies = Object.values(state.armies);
  const strengthOfFaction = (f: FactionId) =>
    armies.filter((a) => a.owner === f).reduce((s, a) => s + strengthOf(state, a), 0);
  const romans = armies.filter((a) => a.owner === rome);
  return {
    readiness: r.readiness,
    own: strengthOfFaction(power),
    held: r.heldBy.reduce((s, e) => s + strengthOfFaction(e), 0),
    front:
      strengthNear(state, romans, city.position, WAR_FRONT_KM) + weighedGarrison(city, state.day),
    all: strengthOfFaction(rome),
    heldBy: r.heldBy,
    hoard: r.hoard,
    stayedHome: r.stayedHome,
    pressed: r.pressed,
  };
}

/** By how much each part, changed alone from `at` to `now` in that order, multiplied the odds. */
function factorsOf(at: Parts, now: Parts) {
  const free = (own: number, held: number) => Math.max(1, own - held);
  const defence = (p: Parts) => Math.max(1, at.pressed ? p.all : p.front);
  const needs = (p: Parts) => (1 - p.hoard) * (1 - p.stayedHome);
  return {
    own: free(now.own, at.held) / free(at.own, at.held),
    held: free(now.own, now.held) / free(now.own, at.held),
    defence: defence(at) / defence(now),
    needs: needs(at) / needs(now),
  };
}

type Cause =
  | 'rome answered'
  | 'held back by a new war on a minor'
  | 'held back by a new war on a great power'
  | 'held back by a war it already fought'
  | 'its own armies fell'
  | "rome's spent treasury"
  | 'odds it needs rose'
  | 'armies not ready (sieges, battle, sea)'
  | 'Rome fought by another power'
  | 'truce'
  | 'other';

interface Passed {
  seed: number;
  power: FactionId;
  warned: number;
  ended: number;
  cause: Cause;
  answers: number;
  warsDeclared: string[];
  detail: string;
}

function play(seed: number): Passed[] {
  const out: Passed[] = [];
  const told = new Set<string>();
  const open = new Map<
    FactionId,
    {
      warnings: number[];
      at?: Parts;
      answers: number;
      wars: { against: FactionId; kind: string }[];
    }
  >();
  playCautiousRome(
    seed,
    Number(values.years),
    ({ before, after, events, answered }) => {
      const day = before.day;
      for (const stand of open.values()) stand.answers += answered.length;
      for (const e of events)
        if (e.kind === 'warDeclared') {
          const stand = open.get(e.by);
          if (stand && e.against !== rome)
            stand.wars.push({ against: e.against, kind: after.factions[e.against]?.kind ?? '?' });
        }
      for (const alert of threatNewsOfDay(before, after, world, told, undefined, true, true)) {
        if (alert.kind !== 'warThreat') continue;
        for (const name of warnedPowers(alert.text)) {
          const by = Object.values(after.factions).find((f) => f.name === name)?.id;
          if (!by) continue;
          const stand = open.get(by) ?? { warnings: [], answers: 0, wars: [] };
          stand.warnings.push(day);
          stand.at = partsOf(after, by) ?? stand.at;
          open.set(by, stand);
        }
      }
      for (const power of Object.values(after.factions)) {
        if (power.kind !== 'greatPower' || power.id === rome) continue;
        const stand = open.get(power.id);
        if (!stand) continue;
        const declared = events.some(
          (e) => e.kind === 'warDeclared' && e.by === power.id && e.against === rome,
        );
        if (declared) {
          open.delete(power.id);
          continue;
        }
        if (power.noticeSince !== null) continue;
        open.delete(power.id);
        const recent = stand.warnings.filter((d) => day - d <= PASSED_DAYS);
        if (recent.length === 0) continue;
        const cause = causeOf(after, power.id, stand.at, stand.wars);
        const now = partsOf(after, power.id);
        const f = (p: Parts | undefined) =>
          p
            ? `ready ${p.readiness.toFixed(2)} own ${Math.round(p.own)} held ${Math.round(p.held)} front ${Math.round(p.front)} all ${Math.round(p.all)} hoard ${p.hoard.toFixed(2)} home ${p.stayedHome.toFixed(3)}${p.pressed ? ' pressed' : ''} by ${p.heldBy.join('+') || '-'}`
            : 'not reckoned';
        const armies = Object.values(after.armies)
          .filter((a) => a.owner === power.id)
          .map((a) => a.activity.kind)
          .join(',');
        const detail = `at warning: ${f(stand.at)}; at end: ${f(now)}; armies ${armies}`;
        for (const warned of recent)
          out.push({
            seed,
            power: power.id,
            warned,
            ended: day,
            cause,
            answers: stand.answers,
            warsDeclared: stand.wars.map((w) => `${w.against} (${w.kind})`),
            detail,
          });
      }
    },
    {
      peaceful: true,
      answer: true,
      follows: true,
      guards: 'enough',
      fights: true,
      prepares: true,
    },
  );
  return out;
}

function causeOf(
  state: GameState,
  power: FactionId,
  at: Parts | undefined,
  wars: readonly { against: FactionId; kind: string }[],
): Cause {
  if (powersFighting(state, rome, power).length > 0) return 'Rome fought by another power';
  if (truceBetween(state, power, rome)) return 'truce';
  const now = partsOf(state, power);
  if (!now) {
    const ready = Object.values(state.armies).some(
      (a) =>
        a.owner === power &&
        (a.activity.kind === 'idle' || a.activity.kind === 'marching') &&
        canFight(state, a),
    );
    return ready ? 'other' : 'armies not ready (sieges, battle, sea)';
  }
  if (!at || now.readiness >= NOTICE_SHARE) return 'other';
  const factors = factorsOf(at, now);
  const [worst] = Object.entries(factors).sort((x, y) => x[1] - y[1]);
  if (worst?.[0] === 'defence') return 'rome answered';
  if (worst?.[0] === 'needs')
    return now.hoard < at.hoard ? "rome's spent treasury" : 'odds it needs rose';
  if (worst?.[0] === 'own') return 'its own armies fell';
  const newly = now.heldBy.filter((e) => !at.heldBy.includes(e));
  if (newly.length > 0)
    return wars.some((w) => newly.includes(w.against) && w.kind === 'greatPower')
      ? 'held back by a new war on a great power'
      : 'held back by a new war on a minor';
  return 'held back by a war it already fought';
}

const from = Number(values.from);
const all: Passed[] = [];
for (let seed = from; seed < from + Number(values.seeds); seed++) {
  const passed = play(seed);
  all.push(...passed);
  if (values.json) for (const p of passed) console.log(JSON.stringify(p));
  if (String(seed) === values.trace)
    for (const p of passed)
      console.log(
        `  seed ${seed} ${p.power} warned ${p.warned}, ended ${p.ended}: ${p.cause}; Rome's answers ${p.answers}; wars it declared meanwhile ${p.warsDeclared.join(', ') || 'none'}\n    ${p.detail}`,
      );
}
if (!values.json) {
  const counts = new Map<string, number>();
  for (const p of all) counts.set(p.cause, (counts.get(p.cause) ?? 0) + 1);
  console.log(`Passed warnings over ${values.seeds} seeds: ${all.length}`);
  for (const [cause, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${cause}: ${n}`);
}
