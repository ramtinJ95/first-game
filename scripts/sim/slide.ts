import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { THREAT_SPARE_RISE, threatNewsOfDay } from '../../src/app/threat-news.ts';
import { warReadiness } from '../../src/sim/ai/war.ts';
import { dateText } from '../../src/app/names.ts';
import type { FactionId } from '../../src/sim/ids.ts';
import type { GameState } from '../../src/sim/state/game-state.ts';
import { dailyBalances, limitsOf, menOf, UPKEEP_PER_MAN } from '../../src/sim/systems/economy.ts';
import { TROOPS } from '../../src/sim/troops.ts';
import { recruitForecast } from '../../src/ui/recruit-forecast.ts';
import { GREAT_WORKS, SECOND_LEVELS } from '../../src/sim/buildings/buildings.ts';
import { homeCapital } from '../../src/sim/ai/situation.ts';
import { panelBuilds, playCautiousRome, rome, warnedPowers, world } from '../cautious-rome.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seeds: { type: 'string', default: '20' },
    from: { type: 'string', default: '1' },
    years: { type: 'string', default: '10' },
    players: { type: 'string', default: 'cautious,ignoring,answering' },
    json: { type: 'boolean', default: false },
    summarize: { type: 'boolean', default: false },
    'old-stops': { type: 'boolean', default: false },
    label: { type: 'string', default: 'the game as it is' },
  },
});

/**
 * The repository's test players: `cautious` is `playCautiousRome` as trade-judge plays it,
 * `ignoring` declares no war and does nothing about a warning, and `answering` declares no
 * war and answers each warning as it advises (`follows`): guards at the city it names until the
 * power no longer stands on notice there, and the cheapest troop it can afford only when its food
 * can feed it, the line does not say the men in training will come, and the line is no warning
 * that ran the game on. `answering-every` is the answering Rome before it followed the advice:
 * the troop on every line, fed or not. `raising` is the answering Rome before it hired guards:
 * the troop alone. Each of these builds
 * by the AI's rule. The `panel-` Romes build as the city panel suggests (`panelBuilds`), the
 * `first-` Romes by the AI's rule but first levels only, so their gold sits at its limit as the
 * game before city projects left it, and the `hoarding-` Romes build nothing, as the thirteenth
 * play-through's tester did, each ignoring or answering as above, and answering every line as
 * `answering-every` does. `fighting` answers as `answering` does and fights back once at war
 * (`fights` in `playCautiousRome`): its armies are no longer held at the warned city, so the AI's
 * moves meet an enemy army in the field and relieve a besieged city, and it offers peace in a war
 * it is losing. `prepared` fights as `fighting` does and prepares at each warning as the
 * eighteenth play-through's tester did (`prepares` in `playCautiousRome`): the dearest troops food
 * and gold allow down to 2,000 gold, and what the food lines name.
 */
const FIRST_ONLY = { forbid: [...Object.values(SECOND_LEVELS), ...GREAT_WORKS] };
const NOTHING = { builds: () => [] };
const climbs = !values['old-stops'];
const PLAYERS = {
  cautious: {},
  ignoring: { peaceful: true },
  answering: { peaceful: true, answer: true, follows: true, guards: 'enough' },
  'answering-every': { peaceful: true, answer: true, guards: 'enough' },
  raising: { peaceful: true, answer: true },
  'panel-ignoring': { peaceful: true, builds: panelBuilds },
  'panel-answering': {
    peaceful: true,
    answer: true,
    follows: true,
    guards: 'enough',
    builds: panelBuilds,
  },
  'panel-answering-every': { peaceful: true, answer: true, guards: 'enough', builds: panelBuilds },
  fighting: { peaceful: true, answer: true, follows: true, guards: 'enough', fights: true },
  prepared: {
    peaceful: true,
    answer: true,
    follows: true,
    guards: 'enough',
    fights: true,
    prepares: true,
  },
  'first-ignoring': { peaceful: true, ...FIRST_ONLY },
  'first-answering': {
    peaceful: true,
    answer: true,
    follows: true,
    guards: 'enough',
    ...FIRST_ONLY,
  },
  'first-answering-every': { peaceful: true, answer: true, guards: 'enough', ...FIRST_ONLY },
  'first-raising': { peaceful: true, answer: true, ...FIRST_ONLY },
  'hoarding-ignoring': { peaceful: true, ...NOTHING },
  'hoarding-answering': {
    peaceful: true,
    answer: true,
    follows: true,
    guards: 'enough',
    ...NOTHING,
  },
  'hoarding-answering-every': { peaceful: true, answer: true, guards: 'enough', ...NOTHING },
} as const;
type Player = keyof typeof PLAYERS;

/** The troop the warnings name when nothing else is affordable: the cheapest in gold. */
const CHEAPEST = 'skirmishers';
const { men: CHEAPEST_MEN, gold: CHEAPEST_GOLD } = TROOPS[CHEAPEST].recruit;
/** The first day after the early and middle game the play-throughs call fun: Year 6, day 1. */
const MIDDLE_ENDS = 5 * 365 + 1;
const STORES = ['manpower', 'food', 'gold'] as const;
type Store = (typeof STORES)[number];

/** Rome on the last day of one year of the game. */
interface Year {
  foodDay: number;
  food: number;
  foodLimit: number;
  manpower: number;
  manpowerLimit: number;
  gold: number;
  goldLimit: number;
  goldCapDays: number;
  /** Days of the year with the food store below zero, when cities shrink and men desert. */
  hungryDays: number;
  /** Men of Rome's armies who deserted in the year, for want of food or gold. */
  deserted?: number;
  men: number;
  /** Men under arms of the great power that fields the most, Rome aside. */
  rivalMen: number;
  people: number;
  cities: number;
  canals: number;
  barracks: number;
  /** Days of the year on which the cheapest troop could not be raised for want of each store. */
  shortDays: Record<Store, number>;
  /** Warnings of the year, and those that came with too little manpower for the cheapest troop. */
  warnings?: number;
  warnedShort?: number;
}

interface Game {
  player: Player;
  seed: number;
  fellOn: number | null;
  years: Year[];
  /** The first day the cheapest troop could not be raised for want of each store. */
  firstShort: Record<Store, number | null>;
  citiesLost: number;
  wars: number;
  /** The days each war on Rome by a great power was declared and each of Rome's cities fell. */
  warDays: number[];
  lossDays: number[];
  warnings: number;
  stops: number;
  /** Wars on Rome declared THREAT_SPARE_RISE points or more above the share Rome was last stopped for. */
  warsAboveStop: number;
  /**
   * The same two counts by the rule before a climb stopped the game, told beside the game as it
   * is played: the game itself is the same only for a Rome that does nothing about a warning.
   */
  stopsOld: number;
  warsAboveStopOld: number;
  /** The longest run of days a great power at peace with Rome stood at HELD_SHARE or more of what it needs and did not declare. */
  heldDays: number;
  /** The cities lost: Rome's capital, the city the last warning or declaration named, and any other. */
  lostAt: { capital: number; front: number; elsewhere: number };
  /** The wars on Rome by a great power in which Rome lost no city to it, or that ended in a peace the enemy paid for. */
  warsHeld: number;
  /** Warnings whose power's stand on notice ended within PASSED_DAYS of them with no war on Rome. */
  passed: number;
}

/** The share the eighteenth play-through's Macedon stood at, held off for two years. */
const HELD_SHARE = 0.85;
/** A warning passed when its power's stand ended this soon after it, with no war. */
const PASSED_DAYS = 30;

function romeNow(state: GameState) {
  const cities = Object.values(state.cities).filter((c) => c.owner === rome);
  const men = new Map<FactionId, number>();
  for (const army of Object.values(state.armies))
    men.set(army.owner, (men.get(army.owner) ?? 0) + menOf(state, army));
  const rivals = Object.values(state.factions).filter(
    (f) => f.kind === 'greatPower' && f.id !== rome && f.defeatedOn === null,
  );
  return {
    cities: cities.length,
    canals: cities.filter((c) => c.buildings.includes('canals')).length,
    barracks: cities.filter((c) => c.buildings.includes('barracks')).length,
    men: men.get(rome as FactionId) ?? 0,
    rivalMen: Math.max(0, ...rivals.map((f) => men.get(f.id) ?? 0)),
    people: cities.reduce((sum, c) => sum + c.population, 0),
    stores: state.factions[rome]?.stores ?? { gold: 0, food: 0, manpower: 0 },
    limits: limitsOf(state).get(rome as FactionId) ?? { gold: 0, food: 0, manpower: 0 },
    balance: dailyBalances(state).get(rome as FactionId) ?? { gold: 0, food: 0, manpower: 0 },
  };
}

/** Whether the recruit card, asked about the cheapest troop today, says each store falls short. */
function shortOf(state: GameState, foodAfterRaise: number): Record<Store, boolean> {
  const stores = state.factions[rome]?.stores;
  if (!stores || state.factions[rome]?.defeatedOn !== null)
    return { manpower: true, food: true, gold: true };
  return {
    manpower: stores.manpower < CHEAPEST_MEN,
    gold: stores.gold < CHEAPEST_GOLD,
    // A balance that still grows after every recruit's upkeep never runs short, so the card need not be asked.
    food:
      foodAfterRaise < 0 && recruitForecast(state, [], world, CHEAPEST).short.food !== undefined,
  };
}

const emptyYear = (): Year => ({
  foodDay: 0,
  food: 0,
  foodLimit: 0,
  manpower: 0,
  manpowerLimit: 0,
  gold: 0,
  goldLimit: 0,
  goldCapDays: 0,
  hungryDays: 0,
  men: 0,
  rivalMen: 0,
  people: 0,
  canals: 0,
  barracks: 0,
  cities: 0,
  shortDays: { manpower: 0, food: 0, gold: 0 },
});

function play(player: Player, seed: number, years: number): Game {
  const game: Game = {
    player,
    seed,
    fellOn: null,
    years: Array.from({ length: years }, emptyYear),
    firstShort: { manpower: null, food: null, gold: null },
    citiesLost: 0,
    wars: 0,
    warDays: [],
    lossDays: [],
    warnings: 0,
    stops: 0,
    warsAboveStop: 0,
    stopsOld: 0,
    warsAboveStopOld: 0,
    heldDays: 0,
    lostAt: { capital: 0, front: 0, elsewhere: 0 },
    warsHeld: 0,
    passed: 0,
  };
  /** The days of each great power's warnings since its stand on notice began. */
  const warnedOn = new Map<FactionId, number[]>();
  /** Each great power at war with Rome, and whether it has taken a city of Rome's in that war. */
  const wars = new Map<FactionId, boolean>();
  const heldSince = new Map<FactionId, number>();
  const toldOld = new Set<string>();
  const told = new Set<string>();
  const end = playCautiousRome(
    seed,
    years,
    ({ before, after, events, front }) => {
      const day = before.day;
      const year = game.years[Math.floor((day - 1) / 365)];
      if (!year) return;
      // A war counts above its stop when declared at THREAT_SPARE_RISE points or more over the share Rome was last stopped for.
      const above = (keys: ReadonlySet<string>, by: FactionId) => {
        const stop = [...keys].find((key) => key.startsWith(`threat-stop:${by}:`));
        const readiness = warReadiness(before, world, by, rome)?.readiness;
        if (!stop || readiness === undefined) return 0;
        const share = Number(stop.split(':')[3]);
        return Math.round(Math.min(1, readiness) * 100) - share >= THREAT_SPARE_RISE ? 1 : 0;
      };
      for (const event of events)
        if (event.kind === 'warDeclared' && event.against === rome) {
          game.warsAboveStop += above(told, event.by);
          game.warsAboveStopOld += above(toldOld, event.by);
        }
      for (const alert of threatNewsOfDay(before, after, world, toldOld, undefined, true, false))
        if (alert.kind === 'warThreat' && alert.pause) game.stopsOld++;
      const news = threatNewsOfDay(before, after, world, told, undefined, true, climbs);
      // A day stops the game once, whether its warning, its line ten days ahead, or both stop it.
      if (news.some((alert) => alert.pause)) game.stops++;
      for (const alert of news) {
        if (alert.kind !== 'warThreat') continue;
        const powers = warnedPowers(alert.text);
        const named = powers.length;
        for (const name of powers) {
          const by = Object.values(after.factions).find((f) => f.name === name)?.id;
          if (by) warnedOn.set(by, [...(warnedOn.get(by) ?? []), day]);
        }
        game.warnings += named;
        year.warnings = (year.warnings ?? 0) + named;
        if ((after.factions[rome]?.stores.manpower ?? 0) < CHEAPEST_MEN)
          year.warnedShort = (year.warnedShort ?? 0) + named;
      }
      for (const event of events)
        if (
          event.kind === 'warDeclared' &&
          event.against === rome &&
          after.factions[event.by]?.kind === 'greatPower'
        ) {
          game.wars++;
          game.warDays.push(day);
        }
      for (const event of events)
        if (
          event.kind === 'warDeclared' &&
          event.against === rome &&
          after.factions[event.by]?.kind === 'greatPower'
        )
          wars.set(event.by, false);
      const capital = homeCapital(before, world, rome);
      for (const city of Object.values(before.cities))
        if (city.owner === rome && after.cities[city.id]?.owner !== rome) {
          game.citiesLost++;
          game.lossDays.push(day);
          game.lostAt[
            city.id === capital?.id ? 'capital' : city.id === front ? 'front' : 'elsewhere'
          ]++;
          const taker = after.cities[city.id]?.owner;
          if (taker && wars.has(taker)) wars.set(taker, true);
        }
      for (const event of events) {
        if (event.kind !== 'peaceMade' || !event.between.includes(rome)) continue;
        const enemy = event.between.find((f) => f !== rome);
        const took = enemy && wars.get(enemy);
        if (!enemy || took === undefined) continue;
        const paid = event.terms.kind === 'payment' && event.terms.payer === enemy;
        if (!took || paid) game.warsHeld++;
        wars.delete(enemy);
      }
      for (const power of Object.values(after.factions)) {
        if (power.kind !== 'greatPower' || power.id === rome) continue;
        const declared = events.some(
          (e) => e.kind === 'warDeclared' && e.by === power.id && e.against === rome,
        );
        if (declared) warnedOn.delete(power.id);
        else if (power.noticeSince === null && warnedOn.has(power.id)) {
          game.passed += (warnedOn.get(power.id) ?? []).filter(
            (d) => day - d <= PASSED_DAYS,
          ).length;
          warnedOn.delete(power.id);
        }
        const high = (warReadiness(after, world, power.id, rome)?.readiness ?? 0) >= HELD_SHARE;
        const since = heldSince.get(power.id);
        if (since !== undefined && (!high || declared)) {
          game.heldDays = Math.max(game.heldDays, day - since);
          heldSince.delete(power.id);
        }
        if (high && !declared && !heldSince.has(power.id)) heldSince.set(power.id, day);
      }
      const now = romeNow(after);
      // The economy caps gold before the people grow, so the day's cap is the limit of the morning's people.
      const cap = limitsOf(before).get(rome as FactionId)?.gold ?? Infinity;
      if (now.stores.gold >= cap - 1) year.goldCapDays++;
      if (now.stores.food < 0) year.hungryDays++;
      for (const event of events)
        if (event.kind === 'armyDeserted' && event.owner === rome)
          year.deserted = (year.deserted ?? 0) + event.men;
      const training = Object.values(after.cities)
        .filter((c) => c.owner === rome)
        .flatMap((c) => c.recruits)
        .reduce((sum, r) => sum + TROOPS[r.troop].recruit.men, CHEAPEST_MEN);
      const short = shortOf(after, now.balance.food - training * UPKEEP_PER_MAN.food);
      for (const store of STORES)
        if (short[store]) {
          year.shortDays[store]++;
          game.firstShort[store] ??= after.day;
        }
      if ((after.day - 1) % 365 === 0)
        Object.assign(year, {
          foodDay: now.balance.food,
          food: now.stores.food,
          foodLimit: now.limits.food,
          manpower: now.stores.manpower,
          manpowerLimit: now.limits.manpower,
          gold: now.stores.gold,
          goldLimit: now.limits.gold,
          men: now.men,
          rivalMen: now.rivalMen,
          canals: now.canals,
          barracks: now.barracks,
          people: now.people,
          cities: now.cities,
        });
    },
    { ...PLAYERS[player], climbs },
  );
  // A war still fought at the end is held while Rome has lost no city in it and still stands.
  if (end.factions[rome]?.defeatedOn === null)
    game.warsHeld += [...wars.values()].filter((took) => !took).length;
  for (const since of heldSince.values()) game.heldDays = Math.max(game.heldDays, end.day - since);
  game.fellOn = end.factions[rome]?.defeatedOn ?? null;
  return game;
}

const yearDay = (day: number | null) => (day === null ? 'never' : dateText(day));
const at = (sorted: readonly number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
const spread = (all: readonly number[], digits = 0) => {
  const sorted = [...all].sort((a, b) => a - b);
  const f = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: digits });
  return `${f(at(sorted, 0.5))} (${f(at(sorted, 0.1))}–${f(at(sorted, 0.9))})`;
};
const median = (all: readonly number[]) =>
  at(
    [...all].sort((a, b) => a - b),
    0.5,
  );

function print(games: readonly Game[]) {
  console.log(
    `${values.label}: medians over seeds, with the 10th to 90th percentile in brackets. A fallen Rome counts as 0 cities, 0 men and empty stores. "Short" counts the days the cheapest troop (${CHEAPEST}, ${CHEAPEST_MEN} men, ${CHEAPEST_GOLD} gold) could not be raised: manpower below ${CHEAPEST_MEN}, gold below ${CHEAPEST_GOLD}, or the recruit card warning of a food shortfall.`,
  );
  for (const player of Object.keys(PLAYERS) as Player[]) {
    const mine = games.filter((g) => g.player === player);
    if (mine.length === 0) continue;
    console.log(`\n### ${player}, ${mine.length} seeds\n`);
    console.log(
      '| year | cities | people | men under arms | largest rival’s men | canals / barracks | food a day | food stored / limit | days food below 0 | manpower / limit | gold / limit | days gold at limit | days short of manpower | of food | of gold | warnings, with too few men for the cheapest troop |',
    );
    console.log(
      '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    const years = Math.max(...mine.map((g) => g.years.length));
    for (let y = 0; y < years; y++) {
      const rows = mine.map((g) => g.years[y] ?? emptyYear());
      const of = (f: (r: Year) => number, digits = 0) => spread(rows.map(f), digits);
      console.log(
        `| ${y + 1} | ${of((r) => r.cities)} | ${of((r) => r.people)} | ${of((r) => r.men)} | ${of((r) => r.rivalMen)} | ${of((r) => r.canals)} / ${of((r) => r.barracks)} | ${of((r) => r.foodDay, 1)} | ${of((r) => r.food)} / ${of((r) => r.foodLimit)} | ${of((r) => r.hungryDays)} | ${of((r) => r.manpower)} / ${of((r) => r.manpowerLimit)} | ${of((r) => r.gold)} / ${of((r) => r.goldLimit)} | ${of((r) => r.goldCapDays)} | ${of((r) => r.shortDays.manpower)} | ${of((r) => r.shortDays.food)} | ${of((r) => r.shortDays.gold)} | ${rows.reduce((n, r) => n + (r.warnings ?? 0), 0)}, ${rows.reduce((n, r) => n + (r.warnedShort ?? 0), 0)} |`,
      );
    }
    const firsts = STORES.map((store) => {
      const days = mine.map((g) => g.firstShort[store] ?? Infinity);
      const never = days.filter((d) => !Number.isFinite(d)).length;
      return `${store} ${yearDay(Number.isFinite(median(days)) ? median(days) : null)} (never in ${never})`;
    });
    console.log(`\nFirst day short of the cheapest troop, median: ${firsts.join(', ')}.`);
    const sum = (f: (g: Game) => number) => mine.reduce((total, g) => total + f(g), 0);
    const early = (days: readonly number[] | undefined) =>
      (days ?? []).filter((d) => d < MIDDLE_ENDS).length;
    const late = (days: readonly number[] | undefined) =>
      (days ?? []).filter((d) => d >= MIDDLE_ENDS).length;
    console.log(
      `By period: wars on Rome in years 1–5 ${sum((g) => early(g.warDays))}, in years 6–10 ${sum((g) => late(g.warDays))}; cities lost in years 1–5 ${sum((g) => early(g.lossDays))}, in years 6–10 ${sum((g) => late(g.lossDays))}.`,
    );
    console.log(
      `Summary: | ${values.label} | ${player} | cities lost ${sum((g) => g.citiesLost)} (median ${median(mine.map((g) => g.citiesLost))}) | falls ${mine.filter((g) => g.fellOn !== null).length} | games with a war ${mine.filter((g) => g.wars > 0).length} | wars on Rome ${sum((g) => g.wars)}, held ${sum((g) => g.warsHeld ?? 0)} | lost at the capital ${sum((g) => g.lostAt?.capital ?? 0)}, at the named front ${sum((g) => g.lostAt?.front ?? 0)}, elsewhere ${sum((g) => g.lostAt?.elsewhere ?? 0)} | first war on Rome by year ${spread(mine.map((g) => (g.warDays[0] === undefined ? g.years.length + 1 : Math.floor((g.warDays[0] - 1) / 365) + 1)))} (${Math.max(0, ...mine.map((g) => g.years.length)) + 1} is none), in years 2–4 in ${mine.filter((g) => g.warDays[0] !== undefined && g.warDays[0] > 365 && g.warDays[0] <= 4 * 365).length} | warnings a game ${(sum((g) => g.warnings) / mine.length).toFixed(1)}, passed within ${PASSED_DAYS} days with no war ${(sum((g) => g.passed ?? 0) / mine.length).toFixed(1)} | stops a game ${(sum((g) => g.stops) / mine.length).toFixed(1)} | wars above the last stop ${sum((g) => g.warsAboveStop ?? 0)} | by the rule before, beside it: stops a game ${(sum((g) => g.stopsOld ?? 0) / mine.length).toFixed(1)}, wars above the last stop ${sum((g) => g.warsAboveStopOld ?? 0)} | longest held at ${HELD_SHARE * 100}% or more without a war ${Math.max(0, ...mine.map((g) => g.heldDays ?? 0))} days (median ${median(mine.map((g) => g.heldDays ?? 0))}) | cities at end ${spread(mine.map((g) => g.years.at(-1)?.cities ?? 0))} | men at end ${spread(mine.map((g) => g.years.at(-1)?.men ?? 0))} | gold at end ${spread(mine.map((g) => g.years.at(-1)?.gold ?? 0))} |`,
    );
  }
}

if (values.summarize) {
  print(
    positionals
      .flatMap((file) => readFileSync(file, 'utf8').trim().split('\n'))
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Game)
      .sort((a, b) => a.seed - b.seed),
  );
} else {
  const players = values.players.split(',') as Player[];
  for (const player of players)
    if (!Object.hasOwn(PLAYERS, player))
      throw new Error(`--players takes ${Object.keys(PLAYERS).join(', ')}`);
  const first = Number(values.from);
  const games: Game[] = [];
  for (const player of players)
    for (let seed = first; seed < first + Number(values.seeds); seed++) {
      const game = play(player, seed, Number(values.years));
      games.push(game);
      if (values.json) console.log(JSON.stringify(game));
    }
  if (!values.json) print(games);
}
