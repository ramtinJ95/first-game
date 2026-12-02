import { describe, expect, it } from 'vitest';
import { changeCityOwner } from '../src/sim/cities.ts';
import { allocateId, type CityId, type FactionId } from '../src/sim/ids.ts';
import { nameNewArmy } from '../src/sim/army-names.ts';
import type { GameState } from '../src/sim/state/game-state.ts';
import { newGame } from '../src/sim/new-game.ts';
import { executeOrder, type Order } from '../src/sim/orders/orders.ts';
import type { Day } from '../src/sim/state/day.ts';
import { newWar, warKey } from '../src/sim/state/war.ts';
import { expectConsistent } from '../src/sim/references.ts';
import { limitsOf } from '../src/sim/systems/economy.ts';
import { tick } from '../src/sim/tick.ts';
import { map, playCautiousRome, rome, warnedPowers, world } from './cautious-rome.ts';
import { alertsOfDay } from '../src/app/alerts.ts';

const MACEDON = 'macedon' as FactionId;

const carthage = 'carthage' as FactionId;
const WEST = [
  'caralis',
  'cirta',
  'iol-caesarea',
  'cidamus',
  'tarraco',
  'carthago-nova',
] as CityId[];

/**
 * A new game on day 100 with a Carthage of 5,300 men on notice since day 94, so its warning
 * comes on the first day played, and Rome's stores full, so its own AI recruits as well.
 */
function warnedTomorrow() {
  const state = newGame(map, { seed: 1, player: 'rome' });
  state.day = 100 as Day;
  for (const id of WEST) changeCityOwner(state, id, carthage);
  for (const faction of Object.values(state.factions))
    if (faction.kind === 'minor')
      state.truces[warKey(carthage, faction.id)] = {
        since: state.day,
        endsOn: (state.day + 365) as Day,
      };
  const army = Object.values(state.armies).find((a) => a.owner === carthage);
  const spearmen = army && state.formations[army.formations[0] as never];
  const romans = state.factions[rome];
  const punic = state.factions[carthage];
  if (!spearmen || !romans || !punic) throw new Error('no Carthage or Rome');
  spearmen.men = 5300;
  punic.noticeSince = 94 as Day;
  romans.stores = { ...(limitsOf(state).get(rome) ?? romans.stores) };
  return state;
}

function played(answer: boolean, follows = false, start = warnedTomorrow()) {
  const seen: { day: number; accepted: readonly Order[]; answered: readonly Order[] }[] = [];
  playCautiousRome(
    1,
    3 / 365,
    ({ before, accepted, answered }) => seen.push({ day: before.day, accepted, answered }),
    { peaceful: true, answer, follows, guards: answer ? 'enough' : 'never', start },
  );
  return seen;
}

/**
 * `warnedTomorrow` with Rome's 4,000 men eating more than its land grows and 50 food in store,
 * beside a Carthage of 9,000, which still warns.
 */
function hungryWarnedTomorrow() {
  const state = warnedTomorrow();
  const army = Object.values(state.armies).find((a) => a.owner === rome);
  const spearmen = army && state.formations[army.formations[0] as never];
  const romans = state.factions[rome];
  if (!spearmen || !romans) throw new Error('no Rome');
  spearmen.men = 4000;
  romans.stores.food = 50;
  const punic = Object.values(state.armies).find((a) => a.owner === carthage);
  const theirs = punic && state.formations[punic.formations[0] as never];
  if (!theirs) throw new Error('no Carthage');
  theirs.men = 9000;
  return state;
}

const kinds = (orders: readonly Order[]) =>
  orders.map((o) => o.kind).filter((k) => k !== 'moveArmy');

describe("the harness's word on which orders answered a warning", () => {
  it('marks the troop given the day after a warning, and not what the AI orders for Rome', () => {
    const answering = played(true);
    expect(answering.map((d) => [d.day, kinds(d.answered)])).toEqual([
      [100, []],
      [101, ['recruit']],
      [102, []],
    ]);
    const ignoring = played(false);
    expect(ignoring.flatMap((d) => d.accepted).some((o) => o.kind === 'recruit')).toBe(true);
    expect(ignoring.every((d) => d.answered.length === 0)).toBe(true);
  });
});

describe('a Rome that follows the advice', () => {
  it('raises no troop its food cannot feed, where a Rome that answers every line does', () => {
    const recruits = (seen: ReturnType<typeof played>) =>
      seen.flatMap((d) => kinds(d.answered)).filter((k) => k === 'recruit').length;
    const every = played(true, false, hungryWarnedTomorrow());
    const follows = played(true, true, hungryWarnedTomorrow());
    expect(recruits(every)).toBe(1);
    expect(recruits(follows)).toBe(0);
    expect(follows.flatMap((d) => kinds(d.answered))).toContain('hireGuards');
  });
});

describe('a Rome that follows the advice, with men of two troops in training', () => {
  it('raises no more when the warning says the men in training will come', () => {
    const start = warnedTomorrow();
    const roma = start.cities['roma' as CityId];
    const capua = start.cities['capua' as CityId];
    if (!roma || !capua) throw new Error('no Roma or Capua');
    roma.recruits.push({ troop: 'skirmishers', readyOn: 105 as Day });
    capua.recruits.push({ troop: 'archers', readyOn: 108 as Day });
    const recruits = (seen: ReturnType<typeof played>) =>
      seen.flatMap((d) => kinds(d.answered)).filter((k) => k === 'recruit').length;
    expect(recruits(played(true, false, structuredClone(start)))).toBe(1);
    expect(recruits(played(true, true, structuredClone(start)))).toBe(0);
  });
});

describe('the powers a warning names', () => {
  it('reads one power from a first warning, a reminder, a climb and a climb told with guards', () => {
    for (const text of [
      'Carthage could soon declare war on you: it has 82% of the strength it needs.',
      'Carthage still stands near war, as warned on Year 9, day 141: 82% near Ariminum.',
      'Carthage has climbed to 95% near Roma, from 87% at its last stop on Year 1, day 70.',
      'The 1,000 guards at Roma no longer count. Carthage has climbed to 95% near Roma, from 87% at its last stop on Year 1, day 70.',
    ])
      expect(warnedPowers(text)).toEqual(['Carthage']);
  });

  it('reads every power of a line that folds a day of warnings', () => {
    expect(
      warnedPowers(
        'Carthage, Egypt and Macedon could soon declare war on you, with 82%, 90% and 81%.',
      ),
    ).toEqual(['Carthage', 'Egypt', 'Macedon']);
  });
});

describe('a Rome that fights back', () => {
  /** Rome on day 200, with 10,000 gold, in a war Carthage declared on day 100 and in which it took Capua: Rome is losing it. */
  function losingWar() {
    const state = newGame(map, { seed: 1, player: 'rome' });
    state.day = 200 as Day;
    expect(
      executeOrder(state, { kind: 'declareWar', faction: carthage, against: rome }, world),
    ).toBeUndefined();
    const war = state.wars[warKey(carthage, rome)];
    if (!war) throw new Error('no war');
    war.since = 100 as Day;
    changeCityOwner(state, 'capua' as CityId, carthage);
    expectConsistent(state);
    const romans = state.factions[rome];
    if (!romans) throw new Error('no Rome');
    romans.stores.gold = 10_000;
    return state;
  }

  const offers = (fights: boolean) => {
    const made: Order[] = [];
    playCautiousRome(
      1,
      1 / 365,
      ({ accepted }) => made.push(...accepted.filter((o) => o.kind === 'offerPeace')),
      { peaceful: true, answer: true, follows: true, guards: 'enough', fights, start: losingWar() },
    );
    return made;
  };

  it('offers peace in a war it is losing, with no city, where the answering Rome offers none', () => {
    const [offer, ...more] = offers(true);
    expect(more).toEqual([]);
    expect(offer).toMatchObject({ kind: 'offerPeace', faction: rome, to: carthage });
    if (offer?.kind !== 'offerPeace') throw new Error('no offer');
    expect(offer.terms.kind === 'payment' ? offer.terms.cities : []).toEqual([]);
    expect(offers(false)).toEqual([]);
  });

  it('keeps the gold it offered until the enemy answers, so the peace is made', () => {
    const made: string[] = [];
    let spent = 0;
    playCautiousRome(
      1,
      5 / 365,
      ({ before, accepted, events }) => {
        for (const e of events)
          if (e.kind === 'peaceMade' || e.kind === 'peaceRefused')
            made.push(`${before.day} ${e.kind}`);
        if (before.day <= 201)
          spent += accepted.filter((o) =>
            ['build', 'recruit', 'study', 'hireGuards'].includes(o.kind),
          ).length;
      },
      {
        peaceful: true,
        answer: true,
        follows: true,
        guards: 'enough',
        fights: true,
        start: losingWar(),
      },
    );
    expect(made).toEqual(['201 peaceMade']);
    expect(spent).toBe(0);
  });

  it('never promises the same gold to two enemies', () => {
    const start = losingWar();
    const macedon = 'macedon' as FactionId;
    expect(
      // Rome declares, since no great power declares on a realm another fights.
      executeOrder(start, { kind: 'declareWar', faction: rome, against: macedon }, world),
    ).toBeUndefined();
    const war = start.wars[warKey(macedon, rome)];
    if (!war) throw new Error('no war');
    war.since = 100 as Day;
    changeCityOwner(start, 'ariminum' as CityId, macedon);
    const romans = start.factions[rome];
    if (!romans) throw new Error('no Rome');
    romans.stores.gold = 3000;
    expectConsistent(start);
    const offered: number[] = [];
    const refused: string[] = [];
    playCautiousRome(
      1,
      4 / 365,
      ({ accepted, events }) => {
        for (const o of accepted)
          if (o.kind === 'offerPeace' && o.terms.kind === 'payment') offered.push(o.terms.gold);
        for (const e of events) if (e.kind === 'peaceRefused' && e.by !== rome) refused.push(e.by);
      },
      { peaceful: true, answer: true, follows: true, guards: 'enough', fights: true, start },
    );
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3000);
    expect(refused).toEqual([]);
  });

  /** The state with 800 Carthaginian spearmen idle halfway between Roma and Capua, prey for Rome's 4,000 once at war. */
  function withPrey(state: GameState): GameState {
    const roma = state.cities['roma' as CityId];
    const capua = state.cities['capua' as CityId];
    if (!roma || !capua) throw new Error('no Roma or Capua');
    const id = allocateId(state, 'army');
    const formation = allocateId(state, 'formation');
    state.armies[id] = {
      id,
      owner: carthage,
      name: nameNewArmy(state, carthage),
      formations: [formation],
      stance: 'holdTheLine',
      generalSkill: 3,
      activity: {
        kind: 'idle',
        position: {
          x: (roma.position.x + capua.position.x) / 2,
          y: (roma.position.y + capua.position.y) / 2,
        },
      },
    };
    state.formations[formation] = {
      id: formation,
      army: id,
      troop: 'spearmen',
      men: 800,
      morale: 1,
    };
    return state;
  }

  it('at war, lets its own AI move its armies against an army in the field, where the answering Rome holds them at the warned city', () => {
    const start = withPrey(warnedTomorrow());
    const punic = Object.values(start.armies)
      .filter((a) => a.owner === carthage)
      .at(-1);
    const prey = punic?.activity.kind === 'idle' ? punic.activity.position : undefined;
    if (!prey) throw new Error('no prey');
    const moves = (fights: boolean) => {
      let count = 0;
      playCautiousRome(
        1,
        20 / 365,
        ({ before, accepted, answered }) => {
          if (before.day <= 101) return;
          // A march on the prey: to a point within 30 km of where it stands.
          count += accepted.filter(
            (o) =>
              !answered.includes(o) &&
              o.kind === 'moveArmy' &&
              Math.hypot(o.to.x - prey.x, o.to.y - prey.y) <= 30,
          ).length;
        },
        {
          peaceful: true,
          answer: true,
          follows: true,
          guards: 'enough',
          fights,
          start: structuredClone(start),
          orders: (orders, state) =>
            state.day === 101
              ? [{ kind: 'declareWar', faction: carthage, against: rome }, ...orders]
              : orders,
        },
      );
      return count;
    };
    expect(moves(false)).toBe(0);
    expect(moves(true)).toBeGreaterThan(0);
  });
});

describe('the prepared Rome relieves a besieged city as its siege line advises', () => {
  /** Rome's own AI relieves a city by the same reckoning; without its moves, only the line's relief marches. */
  const OWN_MOVES: Order['kind'][] = ['moveArmy', 'halt', 'embark'];

  /**
   * Carthage at war with Rome (unless `war` is false), its host of `men` spearmen at Capua,
   * which it besieges on the first day played, and Rome's army of `romans` spearmen, by
   * default enough to break that siege.
   */
  function capuaBesiegedTomorrow(
    men: number,
    walls: number,
    {
      state = newGame(map, { seed: 1, player: 'rome' }),
      war = true,
      romans = 2 * men,
    }: { state?: GameState; war?: boolean; romans?: number } = {},
  ) {
    if (war) state.wars[warKey(rome, carthage)] = newWar(rome, carthage, state.day);
    const capua = state.cities['capua' as CityId];
    const army = Object.values(state.armies).find((a) => a.owner === carthage);
    const spearmen = army && state.formations[army.formations[0] as never];
    const legion = Object.values(state.armies).find((a) => a.owner === rome);
    const hastati = legion && state.formations[legion.formations[0] as never];
    if (!capua || !army || !spearmen || !hastati) throw new Error('no Capua, Carthage or Rome');
    hastati.men = romans;
    spearmen.men = men;
    spearmen.morale = 1;
    army.activity = { kind: 'idle', position: { ...capua.position } };
    capua.walls = walls;
    return state;
  }

  function marchesOnCapua(start: GameState): boolean {
    const capua = start.cities['capua' as CityId];
    let sent = false;
    const end = playCautiousRome(
      1,
      3 / 365,
      ({ accepted }) => {
        sent ||= accepted.some(
          (o) =>
            o.kind === 'moveArmy' &&
            capua !== undefined &&
            Math.hypot(o.to.x - capua.position.x, o.to.y - capua.position.y) < 1,
        );
      },
      {
        peaceful: true,
        answer: true,
        follows: true,
        guards: 'enough',
        fights: true,
        prepares: true,
        start,
        drops: OWN_MOVES,
      },
    );
    expectConsistent(end);
    return sent;
  }

  it('marches when its army can reach the city within the days the line says it holds, and not when it cannot', () => {
    expect(marchesOnCapua(capuaBesiegedTomorrow(6500, 200))).toBe(true);
    expect(marchesOnCapua(capuaBesiegedTomorrow(6500, 60))).toBe(false);
  });

  /**
   * Capua besieged on day 100 by 6,500 men in a war since `since`, of which Carthage talks of
   * peace from day 60 on, with Rome's stores full and its army of `romans` spearmen.
   */
  function warOnCapua(romans: number, since = 30) {
    const state = newGame(map, { seed: 1, player: 'rome' });
    state.day = 100 as Day;
    const started = capuaBesiegedTomorrow(6500, 200, { state, romans });
    started.wars[warKey(rome, carthage)] = newWar(rome, carthage, since as Day);
    const stores = started.factions[rome];
    if (!stores) throw new Error('no Rome');
    stores.stores = { ...(limitsOf(started).get(rome) ?? stores.stores) };
    return started;
  }

  /** The orders of Rome's the rules took over three days that it gave itself, without Rome's own AI's moves, recruits and offers. */
  function heeded(start: GameState, days = 3) {
    const capua = at(start, 'capua');
    const given: string[] = [];
    const end = playCautiousRome(
      1,
      days / 365,
      ({ before, answered, accepted }) => {
        for (const o of [
          ...answered,
          ...accepted.filter((o) => o.kind === 'offerPeace' || o.kind === 'moveArmy'),
        ])
          given.push(
            `${before.day} ${o.kind}${
              o.kind === 'moveArmy' && Math.hypot(o.to.x - capua.x, o.to.y - capua.y) < 1
                ? ' capua'
                : o.kind === 'recruit'
                  ? ` ${o.city}`
                  : o.kind === 'offerPeace'
                    ? ` ${o.to}`
                    : ''
            }`,
          );
      },
      {
        peaceful: true,
        answer: true,
        follows: true,
        guards: 'never',
        fights: true,
        prepares: true,
        start,
        drops: [...OWN_MOVES, 'recruit', 'offerPeace'],
      },
    );
    expectConsistent(end);
    return [...new Set(given)];
  }

  it('seeks peace, or raises men while Carthage will not talk, and sends no army, when the line says its nearest army is too few', () => {
    expect(heeded(warOnCapua(1200))).toEqual(['101 offerPeace carthage']);
    // The siege line comes on day 100 and the danger line on day 101, and each has Rome raise men.
    expect(heeded(warOnCapua(1200, 90))).toEqual(['101 recruit roma', '102 recruit roma']);
    expect(heeded(warOnCapua(13_000))).toEqual(['101 moveArmy capua']);
  });

  it('seeks peace with each power besieging the city, not only the first, while the line says its army is too few', () => {
    const start = warOnCapua(1200, 90);
    start.wars[warKey(rome, MACEDON)] = newWar(rome, MACEDON, 30 as Day);
    const capua = at(start, 'capua');
    const second = start.armies[carthaginians(start, 3000, capua)];
    if (!second) throw new Error('no second host');
    second.owner = MACEDON;
    // Carthage, at war since day 90, will not talk yet; Macedon, which joined the siege, will.
    expect(heeded(start)).toContain('101 offerPeace macedon');
  });

  it('counts no army whose march to the city is longer than a march may take', () => {
    const state = warOnCapua(9000);
    const capua = state.cities['capua' as CityId];
    const legion = Object.values(state.armies).find((a) => a.owner === rome);
    const spearmen = Object.values(state.armies).find((a) => a.owner === carthage);
    const far = state.cities['artaxata' as CityId];
    if (!capua || !legion || !far || !spearmen) throw new Error('no Capua, Artaxata or armies');
    const host = state.formations[spearmen.formations[0] as never];
    if (!host) throw new Error('no host');
    host.men = 2000;
    capua.foodDays = 400;
    legion.activity = { kind: 'idle', position: { ...far.position } };
    const next = tick(state, [], world);
    expectConsistent(next.state);
    const line = alertsOfDay(state, next.state, next.events, undefined, undefined, world).find(
      (a) => a.kind === 'siegeBegan',
    )?.text;
    expect(line).toContain('No army of yours can reach it in time');
  });

  /** A field 120 km south-east of Capua, farther than THREAT_KM. */
  const OFF_CAPUA = { x: 2720, y: 2540 };

  const at = (state: GameState, city: string) => {
    const found = state.cities[city as CityId];
    if (!found) throw new Error(`no ${city}`);
    return found.position;
  };

  /** A new army of `men` Carthaginian spearmen standing at the point. */
  function carthaginians(state: GameState, men: number, point: { x: number; y: number }) {
    const id = allocateId(state, 'army');
    const formation = allocateId(state, 'formation');
    state.armies[id] = {
      id,
      owner: carthage,
      name: nameNewArmy(state, carthage),
      formations: [formation],
      stance: 'holdTheLine',
      generalSkill: 3,
      activity: { kind: 'idle', position: { ...point } },
    };
    state.formations[formation] = { id: formation, army: id, troop: 'spearmen', men, morale: 1 };
    return id;
  }

  function order(state: GameState, given: Order) {
    expect(executeOrder(state, given, world)).toBeUndefined();
  }

  /**
   * Plays the prepared Rome for `days`, with Carthage giving only the orders `given` gives,
   * and tells each march Rome's army set out on as its day and the city it was bound for.
   */
  function play(start: GameState, days: number, given: (state: GameState) => Order[] = () => []) {
    const romans = Object.values(start.armies).find((a) => a.owner === rome)?.id;
    const marches: string[] = [];
    const end = playCautiousRome(
      1,
      days / 365,
      ({ before, accepted }) => {
        for (const o of accepted) {
          if (o.kind !== 'moveArmy' || o.army !== romans) continue;
          const city = Object.values(before.cities).find(
            (c) => Math.hypot(o.to.x - c.position.x, o.to.y - c.position.y) < 1,
          );
          marches.push(`${before.day} ${city?.id ?? 'field'}`);
        }
      },
      {
        peaceful: true,
        answer: true,
        follows: true,
        guards: 'enough',
        fights: true,
        prepares: true,
        start,
        drops: OWN_MOVES,
        orders: (orders, state) => [
          ...given(state),
          ...orders.filter((o) => o.faction !== carthage),
        ],
      },
    );
    expectConsistent(end);
    const army = romans && end.armies[romans];
    return { marches, end, army };
  }

  /** Capua besieged as in the test above, with 3,000 Carthaginians 100 km north of Roma, marching on it or standing. */
  function sightedOnLand(marching: boolean) {
    const state = capuaBesiegedTomorrow(6500, 200);
    const roma = at(state, 'roma');
    const army = carthaginians(state, 3000, { x: roma.x, y: roma.y - 100 });
    if (marching) order(state, { kind: 'moveArmy', faction: carthage, army, to: { ...roma } });
    return state;
  }

  it('holds its army at home while an enemy army it sighted marches on Roma', () => {
    expect(play(sightedOnLand(true), 3).marches).toEqual([]);
    expect(play(sightedOnLand(false), 3).marches).toEqual(['2 capua']);
  });

  /** Capua besieged on day 24 of a new game, as a fleet of 3,000 Carthaginians sailing from Carthago for Roma comes within sight of it, or with no fleet. */
  function sightedAtSea(fleet: boolean) {
    let state = newGame(map, { seed: 1, player: 'rome' });
    if (fleet) {
      const army = carthaginians(state, 3000, at(state, 'carthago'));
      order(state, { kind: 'embark', faction: carthage, army, to: 'roma' as CityId });
    }
    // The 29-day crossing comes within the 150 km Roma sees on the 24th day.
    for (let day = 0; day < 23; day++) state = tick(state, [], world).state;
    return capuaBesiegedTomorrow(6500, 200, { state });
  }

  it('holds its army at home while an enemy fleet it sighted sails for Roma', () => {
    expect(play(sightedAtSea(true), 4).marches).toEqual([]);
    expect(play(sightedAtSea(false), 4).marches).toEqual(['25 capua']);
  });

  /**
   * Carthage at war with Rome, 3,000 of its men seen marching to stand 35 km north of Roma, out
   * of reach of battle with Rome's army there, and its host of 6,500 marching on Capua, whose siege begins on day 5.
   */
  function standsNearRoma() {
    const state = capuaBesiegedTomorrow(6500, 200);
    const roma = at(state, 'roma');
    const near = carthaginians(state, 3000, { x: roma.x, y: roma.y - 80 });
    order(state, {
      kind: 'moveArmy',
      faction: carthage,
      army: near,
      to: { x: roma.x, y: roma.y - 35 },
    });
    const host = Object.values(state.armies).find((a) => a.owner === carthage);
    if (!host) throw new Error('no Carthage');
    host.activity = { kind: 'idle', position: { ...OFF_CAPUA } };
    order(state, {
      kind: 'moveArmy',
      faction: carthage,
      army: host.id,
      to: { ...at(state, 'capua') },
    });
    return { state, near, roma };
  }

  it('sends no relief on a later siege line while the sighted army stands near Roma, and sends it once that army has gone', () => {
    const staying = standsNearRoma();
    expect(play(staying.state, 9).marches).toEqual([]);
    const leaving = standsNearRoma();
    const away = { x: leaving.roma.x, y: leaving.roma.y - 120 };
    const { marches } = play(leaving.state, 9, (state) =>
      state.day === 3
        ? [{ kind: 'moveArmy', faction: carthage, army: leaving.near, to: away }]
        : [],
    );
    expect(marches).toEqual(['6 capua']);
  });

  /** Capua besieged from day 2, once Carthage declares war on day 1 with the line that it can also sail, so Rome keeps its one army at Roma. */
  const declaredOnCapua = () => capuaBesiegedTomorrow(6500, 200, { war: false });
  const declares = (state: GameState): Order[] =>
    state.day === 1 ? [{ kind: 'declareWar', faction: carthage, against: rome }] : [];

  it('marches its relief on to the city, though the army is one it keeps at Roma', () => {
    const { marches, army } = play(declaredOnCapua(), 7, declares);
    expect(marches).toEqual(['2 capua']);
    expect(army?.activity.kind).toBe('inBattle');
    const position = army?.activity.kind === 'inBattle' ? army.activity.position : undefined;
    const capua = at(declaredOnCapua(), 'capua');
    expect(position && Math.hypot(position.x - capua.x, position.y - capua.y)).toBeLessThan(40);
  });

  it('sends the relief home once the besiegers have marched off, and leaves it home once it is beaten', () => {
    const start = declaredOnCapua();
    const host = Object.values(start.armies).find((a) => a.owner === carthage);
    if (!host) throw new Error('no Carthage');
    const lifted = play(start, 12, (state): Order[] => [
      ...declares(state),
      ...(state.day === 4
        ? [{ kind: 'moveArmy', faction: carthage, army: host.id, to: OFF_CAPUA } as const]
        : []),
    ]);
    expect(lifted.marches).toEqual(['2 capua', '6 roma']);
    // A second host that comes once Rome's relief has set out, which the line did not weigh.
    const reinforced = declaredOnCapua();
    const second = carthaginians(reinforced, 10_000, OFF_CAPUA);
    const capua = at(reinforced, 'capua');
    const beaten = play(reinforced, 20, (state): Order[] => [
      ...declares(state),
      ...(state.day === 2
        ? [{ kind: 'moveArmy', faction: carthage, army: second, to: capua } as const]
        : []),
    ]);
    expect(beaten.marches).toEqual(['2 capua']);
    expect(beaten.army?.activity).toEqual({ kind: 'idle', position: at(beaten.end, 'roma') });
    const capuaNow = at(beaten.end, 'capua');
    expect(
      Object.values(beaten.end.armies).some(
        (army) =>
          army.owner === carthage &&
          army.activity.kind !== 'embarked' &&
          Math.hypot(army.activity.position.x - capuaNow.x, army.activity.position.y - capuaNow.y) <
            40,
      ),
    ).toBe(true);
  });
});
