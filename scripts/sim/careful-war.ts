import { parseArgs } from 'node:util';
import { warReadiness } from '../../src/sim/ai/war.ts';
import { enemiesOf, strengthNear, strengthOf } from '../../src/sim/ai/situation.ts';
import { NOTICE_SHARE } from '../../src/sim/ai/thresholds.ts';
import type { FactionId } from '../../src/sim/ids.ts';
import { deterrentUntil, GUARD_BAND, weighedGarrison } from '../../src/sim/guards.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import {
  RIVAL_ODDS,
  RIVAL_PRESSURE_ODDS,
  WAR_DISTANCE_KM,
  WAR_FRONT_KM,
} from '../../src/sim/ai/thresholds.ts';
import { BLOCKADE_ODDS } from '../../src/sim/systems/sieges.ts';
import { distance } from '../../src/sim/world/find-path.ts';
import { playCautiousRome, rome, world } from '../cautious-rome.ts';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
    every: { type: 'string', default: '5' },
    /** Reckon the odds as main did before RIVAL_ODDS capped them: distance raises the odds against a rival too. */
    'rival-distance': { type: 'boolean', default: false },
    trace: { type: 'string' },
    /** Play the prepared Rome of `npm run sim -- slide` instead, which fights back and prepares at each warning. */
    prepared: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
});

/**
 * What holds each great power's war reckoning against the careful Rome (the `answering` Rome of
 * `npm run sim -- slide`). On every sampled day at peace with Rome, the power's readiness is
 * split into its parts: its own strength, the share its wars hold back, Rome's field armies near
 * the front, Rome's garrison and guards, and the odds it needs (with distance and trade). Each
 * counterfactual says what the readiness would be with one part gone, so the part that most
 * often stands between the power and NOTICE_SHARE is the cause.
 */
interface Sample {
  day: number;
  power: FactionId;
  readiness: number;
  pressed: boolean;
  /** The odds path: free strength over Rome's weighed front over the odds needed with distance (trade left out). */
  odds: number;
  /** The pressure path: uncommitted strength over all Rome's armies, over RIVAL_PRESSURE_ODDS, 0 when it may not press. */
  pressure: number;
  oddsNoWars: number;
  oddsNoField: number;
  oddsNoGuards: number;
  /** The odds path under the other rule for distance against a rival: with it when the run reckons without it, and without it when `--rival-distance`. */
  oddsOtherRule: number;
  pressureNoWars: number;
  own: number;
  held: number;
  heldPressure: number;
  romeAll: number;
  field: number;
  garrison: number;
  guards: number;
  needs: number;
  km: number;
  heldBy: readonly FactionId[];
}

function sample(state: GameState): Sample[] {
  const out: Sample[] = [];
  const armies = Object.values(state.armies);
  const strengthOfFaction = (f: FactionId) =>
    armies.filter((a) => a.owner === f).reduce((s, a) => s + strengthOf(state, a), 0);
  const cities = Object.values(state.cities);
  for (const power of Object.values(state.factions)) {
    if (power.kind !== 'greatPower' || power.id === rome || power.defeatedOn !== null) continue;
    if (enemiesOf(state, power.id).has(rome)) continue;
    const r = warReadiness(state, world, power.id, rome);
    if (!r) continue;
    const city = state.cities[r.front];
    if (!city) continue;
    const enemies = enemiesOf(state, power.id);
    const own = strengthOfFaction(power.id);
    const held = r.heldBy.reduce((s, e) => s + strengthOfFaction(e), 0);
    const nearestOf = (f: FactionId) =>
      Math.min(
        ...cities
          .filter((c) => c.owner === f)
          .map((c) => (c.owner === f ? distance(c.position, city.position) : Infinity)),
      );
    const heldPressure = r.heldBy.reduce((s, e) => {
      const theirs = cities.filter((c) => c.owner === e);
      const nearest = theirs.sort((a, b) => nearestTo(a, power.id) - nearestTo(b, power.id))[0];
      return s + Math.max(strengthOfFaction(e), (nearest?.garrison ?? 0) * BLOCKADE_ODDS);
    }, 0);
    function nearestTo(c: (typeof cities)[number], f: FactionId) {
      return Math.min(
        ...cities.filter((o) => o.owner === f).map((o) => distance(o.position, c.position)),
      );
    }
    const km = nearestOf(power.id);
    const free = Math.max(0, own - held);
    const field = strengthNear(
      state,
      armies.filter((a) => a.owner === rome),
      city.position,
      WAR_FRONT_KM,
    );
    const romeAll = strengthOfFaction(rome);
    const garrison = weighedGarrison(city, state.day);
    const guards =
      city.guards.filter((band) => deterrentUntil(band) > state.day).length * GUARD_BAND;
    const stayed = r.stayedHome;
    const rival = RIVAL_ODDS * (1 - r.hoard) * (1 - stayed);
    const far = enemies.size === 0 ? 1 : 1 + km / WAR_DISTANCE_KM;
    const needs = values['rival-distance'] ? rival * far : rival;
    const otherNeeds = values['rival-distance'] ? rival : rival * far;
    const oddsOf = (f: number, w: number) => Math.max(0, f) / Math.max(1, w) / needs;
    const homeland = cities.filter((c) => c.owner === rome).length <= HOMELAND;
    const atWarWithPower = [...enemies].some((e) => state.factions[e]?.kind === 'greatPower');
    const pressOf = (f: number, may: boolean) =>
      may ? Math.max(0, f) / Math.max(1, romeAll) / (1 - stayed) / RIVAL_PRESSURE_ODDS : 0;
    out.push({
      day: state.day,
      power: power.id,
      readiness: r.readiness,
      pressed: r.pressed,
      odds: oddsOf(free, field + garrison),
      pressure: pressOf(own - heldPressure, homeland && !atWarWithPower),
      oddsNoWars: oddsOf(own, field + garrison),
      oddsNoField: oddsOf(free, garrison),
      oddsNoGuards: oddsOf(free, field + garrison - guards),
      oddsOtherRule: (oddsOf(free, field + garrison) * needs) / otherNeeds,
      pressureNoWars: pressOf(own, homeland),
      own,
      held,
      heldPressure,
      romeAll,
      field,
      garrison,
      guards,
      needs,
      km,
      heldBy: r.heldBy,
    });
  }
  return out;
}

const HOMELAND = world.map.provinces.filter((p) => (p.owner as string) === rome).length;

const from = Number(values.from);
const seeds = Number(values.seeds);
const years = Number(values.years);
const every = Number(values.every);
const [traceSeed, tracePower] = (values.trace ?? '').split(':');
const r0 = (n: number) => Math.round(n);
const r2 = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : '-');

for (let seed = from; seed < from + seeds; seed++) {
  const samples: Sample[] = [];
  const episodes: {
    power: FactionId;
    start: number;
    days: number;
    cause: string;
    guards: number;
    recruits: number;
    drop: number;
  }[] = [];
  const wars: { day: number; by: FactionId }[] = [];
  const open = new Map<
    FactionId,
    { start: number; guards: number; recruits: number; first: Sample }
  >();
  const end = playCautiousRome(
    seed,
    years,
    ({ before, after, events, answered }) => {
      for (const e of events)
        if (e.kind === 'warDeclared' && e.against === rome) wars.push({ day: after.day, by: e.by });
      for (const episode of open.values()) {
        episode.guards += answered.filter((o) => o.kind === 'hireGuards').length;
        episode.recruits += answered.filter((o) => o.kind === 'recruit').length;
      }
      for (const power of Object.values(after.factions)) {
        if (power.kind !== 'greatPower' || power.id === rome) continue;
        const was = before.factions[power.id]?.noticeSince ?? null;
        const now = power.noticeSince;
        if (was === null && now !== null) {
          const first = sample(after).find((x) => x.power === power.id);
          if (first) open.set(power.id, { start: now, guards: 0, recruits: 0, first });
        }
        const episode = open.get(power.id);
        if (was === null || now !== null || !episode) continue;
        open.delete(power.id);
        const declared = events.some(
          (e) => e.kind === 'warDeclared' && e.by === power.id && e.against === rome,
        );
        const last = declared ? undefined : sample(before).find((x) => x.power === power.id);
        const ended = declared ? undefined : sample(after).find((x) => x.power === power.id);
        const { first } = episode;
        // Each factor is how much one part changed the readiness from the notice's first day to the day it ended.
        // A notice that stood by rival pressure is split by the parts of the pressure: free strength over all Rome's armies.
        const factors = !ended
          ? undefined
          : first.pressed
            ? {
                free:
                  Math.max(1, ended.own - ended.heldPressure) /
                  Math.max(1, first.own - first.heldPressure),
                field: Math.max(1, first.romeAll) / Math.max(1, ended.romeAll),
              }
            : {
                free: Math.max(1, ended.own - ended.held) / Math.max(1, first.own - first.held),
                field:
                  Math.max(1, first.field + first.garrison) /
                  Math.max(1, ended.field + first.garrison),
                guards:
                  Math.max(1, ended.field + first.garrison) /
                  Math.max(1, ended.field + ended.garrison),
                needs: first.needs / ended.needs,
              };
        const cause = declared
          ? 'war'
          : !factors
            ? 'gone'
            : Object.entries(factors).reduce((x, y) => (y[1] < x[1] ? y : x))[0];
        episodes.push({
          power: power.id,
          start: episode.start,
          days: after.day - episode.start,
          cause,
          guards: episode.guards,
          recruits: episode.recruits,
          drop: last && ended ? ended.readiness / last.readiness : 1,
        });
      }
      if (after.day % every === 0) samples.push(...sample(after));
    },
    {
      peaceful: true,
      answer: true,
      follows: true,
      guards: 'enough',
      ...(values.prepared ? { fights: true, prepares: true } : {}),
    },
  );
  const byPower = new Map<FactionId, Sample[]>();
  for (const s of samples) byPower.set(s.power, [...(byPower.get(s.power) ?? []), s]);
  const powers = [...byPower.keys()].sort().map((power) => {
    const list = byPower.get(power) ?? [];
    const best = list.reduce((x, y) => (y.readiness > x.readiness ? y : x));
    const count = (pick: (s: Sample) => number) =>
      list.filter((s) => pick(s) >= NOTICE_SHARE).length;
    const mean = (pick: (s: Sample) => number) =>
      list.reduce((sum, x) => sum + pick(x), 0) / list.length;
    return {
      power,
      sampled: list.length,
      peak: best.readiness,
      peakDay: best.day,
      atNotice: count((s) => s.readiness),
      pressedShare: list.filter((s) => s.pressed).length / list.length,
      odds: mean((s) => s.odds),
      pressure: mean((s) => s.pressure),
      oddsNoWars: count((s) => s.oddsNoWars),
      oddsNoField: count((s) => s.oddsNoField),
      oddsNoGuards: count((s) => s.oddsNoGuards),
      oddsOtherRule: count((s) => Math.max(s.oddsOtherRule, s.pressure)),
      pressureNoWars: count((s) => s.pressureNoWars),
      heldShare: mean((s) => s.held / Math.max(1, s.own)),
      fieldShare: mean((s) => s.field / Math.max(1, s.field + s.garrison)),
      needs: mean((s) => s.needs),
      km: mean((s) => s.km),
    };
  });
  const romeCities = Object.values(end.cities).filter((c) => c.owner === rome).length;
  const line = {
    seed,
    wars,
    romeCities,
    fell: end.factions[rome]?.defeatedOn ?? null,
    powers,
    episodes,
  };
  if (values.json) console.log(JSON.stringify(line));
  else {
    console.log(
      `seed ${seed}: wars on Rome ${wars.map((w) => `${w.by}@${w.day}`).join(' ') || 'none'}, Rome ${romeCities} cities`,
    );
    const warned = episodes.filter((e) => e.days >= 7);
    const by = (cause: string) => warned.filter((e) => e.cause === cause).length;
    console.log(
      `  notices ${episodes.length}, of which warned ${warned.length}: ended by war ${by('war')}, by Rome's guards ${by('guards')}, by Rome's field armies ${by('field')}, by the power's free strength ${by('free')}, by the odds it needs ${by('needs')}, other ${by('gone')}; ${warned.map((e) => `${e.power}@${e.start}+${e.days}:${e.cause}`).join(' ')}`,
    );
    for (const p of powers)
      console.log(
        `  ${p.power.padEnd(9)} peak ${r2(p.peak)} on ${p.peakDay}; at notice ${p.atNotice}/${p.sampled} (pressed ${r2(p.pressedShare)}); mean odds ${r2(p.odds)} pressure ${r2(p.pressure)}; at notice with no wars held ${p.oddsNoWars} (pressure ${p.pressureNoWars}), no Roman field ${p.oddsNoField}, no guards ${p.oddsNoGuards}, under the other distance rule ${p.oddsOtherRule}; held ${r2(p.heldShare)}, field share ${r2(p.fieldShare)}, needs ${r2(p.needs)}, ${r0(p.km)} km`,
      );
  }
  if (String(seed) === traceSeed)
    for (const s of samples.filter((x) => x.power === tracePower && x.day % 90 === 0))
      console.log(
        `    ${s.day} ready ${r2(s.readiness)} odds ${r2(s.odds)} pressure ${r2(s.pressure)} own ${r0(s.own)} held ${r0(s.held)}/${r0(s.heldPressure)} by ${s.heldBy.join(',') || '-'} Rome ${r0(s.romeAll)} field ${r0(s.field)} garrison ${r0(s.garrison)} guards ${r0(s.guards)} needs ${r2(s.needs)} ${r0(s.km)} km`,
      );
}
