import { parseArgs } from 'node:util';
import { threatNewsOfDay } from '../../src/app/threat-news.ts';
import { canFight } from '../../src/sim/ai/situation.ts';
import { NOTICE_SHARE } from '../../src/sim/ai/thresholds.ts';
import type { FactionId } from '../../src/sim/ids.ts';
import { truceBetween } from '../../src/sim/peace/truce.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import { powersFighting } from '../../src/sim/wars.ts';
import { playCautiousRome, rome, warnedPowers, world } from '../cautious-rome.ts';
import { endedBy, partsOf, type EndedBy, type Parts } from './warning-parts.ts';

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
 * is split into the parts of the path the power weighed at the warning, the same way on both
 * days (`endedBy` in `warning-parts.ts`), and the part that lowered the odds most is the cause. Rome's answer is the defence that rose, or
 * the treasury it spent. A stand that ends with the power no longer reckoned at all ended because
 * none of its armies stood ready to march, Rome was fought by another great power, or a truce
 * began.
 */
type Cause =
  | EndedBy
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
          stand.at = partsOf(after, world, by, rome) ?? stand.at;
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
        const cause = causeOf(after, power.id, stand.at);
        const now = partsOf(after, world, power.id, rome);
        const f = (p: Parts | undefined) =>
          p
            ? `ready ${p.readiness.toFixed(2)} own ${Math.round(p.own)} free ${Math.round(p.free)} pressure-free ${Math.round(p.pressureFree)} front ${Math.round(p.front)} all ${Math.round(p.all)} hoard ${p.hoard.toFixed(2)} home ${p.stayedHome.toFixed(3)}${p.pressed ? ' pressed' : ''} by ${p.heldBy.join('+') || '-'}`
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

function causeOf(state: GameState, power: FactionId, at: Parts | undefined): Cause {
  if (powersFighting(state, rome, power).length > 0) return 'Rome fought by another power';
  if (truceBetween(state, power, rome)) return 'truce';
  const now = partsOf(state, world, power, rome);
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
  return endedBy(at, now, (e) => state.factions[e]?.kind === 'greatPower');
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
