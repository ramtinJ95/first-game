import { describe, expect, it } from 'vitest';
import { ALL_PAUSES, stopsOfDay } from './pauses.ts';
import { changeCityOwner, FATE_DAYS } from '../sim/cities.ts';
import { defeatFaction } from '../sim/defeat.ts';
import { expectConsistent } from '../sim/references.ts';
import { buildFixture, FIXTURE, fixtureWorld } from '../sim/fixture.ts';
import type { Order } from '../sim/orders/orders.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { warKey, newWar } from '../sim/state/war.ts';
import { startMarch } from '../sim/march.ts';
import { tick } from '../sim/tick.ts';
import { advanceDay } from '../sim/systems/advance-day.ts';
import type { Day } from '../sim/state/day.ts';
import type { ArmyId, ConvoyId, FormationId, SiegeId } from '../sim/ids.ts';
import { sightOf } from '../sim/sight.ts';
import {
  alertsOfDay,
  groupAlerts,
  sightingsOfDay,
  weakSiegeNews,
  type Alert,
  type WeakSiege,
} from './alerts.ts';
import { alertsInSight } from './sighted.ts';
import { desertionNews, type Desertion } from './desertion.ts';

const world = fixtureWorld();
const f = FIXTURE;

/** Plays days until `done` holds or the days run out, and gathers every day's alerts. */
function play(state: GameState, orders: Order[], done: (state: GameState) => boolean, days = 60) {
  const alerts: Alert[] = [];
  let current = state;
  let desertion: Desertion | undefined;
  for (let i = 0; i < days; i++) {
    const { state: next, events } = tick(current, i === 0 ? orders : [], world);
    alerts.push(...alertsOfDay(current, next, events));
    const shortage = desertionNews(current, next, events, desertion);
    desertion = shortage.watched;
    alerts.push(...shortage.alerts);
    current = next;
    if (done(current)) break;
  }
  return { state: current, alerts };
}

function atWar(state: GameState, a = f.rome, b = f.carthage) {
  state.wars[warKey(a, b)] = newWar(a, b, state.day);
}

/** Puts Carthage's army 5 km west of Rome's, at war, with the given strength on each side. */
function facingOff(romanMen: number, punicMen: number) {
  const state = buildFixture();
  atWar(state);
  const punic = state.armies[f.punicArmy];
  const roman = state.armies[f.romanArmy];
  if (!punic || !roman || roman.activity.kind !== 'idle') throw new Error('fixture changed');
  const at = roman.activity.position;
  punic.activity = { kind: 'idle', position: { x: at.x - 5, y: at.y } };
  for (const id of roman.formations) {
    const formation = state.formations[id];
    if (formation) formation.men = Math.round(romanMen / roman.formations.length);
  }
  const spears = state.formations[f.citizenSpears];
  if (spears) spears.men = punicMen;
  // The armies alone decide these battles: Roma's garrison would fight beside its army.
  const roma = state.cities[f.roma];
  if (roma) roma.garrison = 0;
  return state;
}

const ofKind = (alerts: Alert[], kind: Alert['kind']) => alerts.filter((a) => a.kind === kind);

describe('alertsOfDay', () => {
  it.each([f.syracusae, f.roma])(
    'names a city-state battle side as people and only calls its own city theirs (%s)',
    (id) => {
      const before = buildFixture();
      atWar(before, f.rome, f.syracusaeFaction);
      const city = before.cities[id];
      const roman = before.armies[f.romanArmy];
      const enemy = before.armies[f.punicArmy];
      if (!city || !roman || !enemy) throw new Error('fixture changed');
      enemy.owner = f.syracusaeFaction;
      enemy.activity = { kind: 'idle', position: city.position };
      roman.activity = { kind: 'idle', position: { x: city.position.x + 12, y: city.position.y } };
      for (const fid of roman.formations) {
        const formation = before.formations[fid];
        if (!formation) throw new Error('fixture changed');
        formation.men = 50;
        formation.morale = 0.001;
      }
      const result = tick(before, [], world);
      const text = alertsOfDay(before, result.state, result.events).find(
        (alert) => alert.kind === 'battleEnded',
      )?.text;
      expect(text).toMatch(
        new RegExp(
          `^The men of Syracusae held the field ${id === f.syracusae ? 'at their city' : 'at Roma'} after 1 day\\.`,
        ),
      );
      expect(text).toContain('the men of Syracusae lost');
      expectConsistent(before);
      expectConsistent(result.state);
    },
  );
  it('tells of a battle that began against the player, and selects it', () => {
    const { state, alerts } = play(facingOff(1500, 1500), [], () => true);
    const [battle] = Object.values(state.battles);
    expect(battle).toBeDefined();
    expect(ofKind(alerts, 'battleBegan')).toEqual([
      {
        kind: 'battleBegan',
        day: 1,
        tone: 'neutral',
        text: 'Battle at Roma against Carthage',
        focus: { at: battle?.position, select: { kind: 'battle', battle: battle?.id } },
        pause: { kind: 'battle' },
      },
    ]);
  });

  it('tells that the player held the field when the enemy broke', () => {
    const { state, alerts } = play(
      facingOff(1500, 900),
      [],
      (s) => Object.keys(s.battles).length === 0,
    );
    expect(Object.keys(state.battles)).toEqual([]);
    const ended = ofKind(alerts, 'battleEnded');
    expect(ended.map((a) => a.tone)).toEqual(['good']);
    expect(ended[0]?.text).toMatch(
      /^You held the field at Roma after \d+ days?\. You lost \d+ men, Carthage lost \d+\.$/,
    );
    expect(ended[0]?.focus?.select).toEqual({ kind: 'army', army: f.romanArmy });
  });

  it('tells which enemy held the field when the player broke', () => {
    const { alerts } = play(facingOff(900, 1500), [], (s) => Object.keys(s.battles).length === 0);
    const ended = ofKind(alerts, 'battleEnded');
    expect(ended.map((a) => a.tone)).toEqual(['bad']);
    expect(ended[0]?.text).toMatch(
      /^Carthage held the field at Roma after \d+ days?\. You lost \d+ men, Carthage lost \d+\.$/,
    );
    expect(ofKind(alerts, 'armyRetreated').map((a) => a.text)).toEqual([
      expect.stringMatching(
        /^First Legion broke at Roma, losing \d+ men to the pursuit, and falls back /,
      ),
    ]);
  });

  it('tells once that an army arrived at the end of its march, and not when it halts', () => {
    const roman = buildFixture().armies[f.romanArmy];
    if (roman?.activity.kind !== 'idle') throw new Error('fixture changed');
    const to = { x: roman.activity.position.x + 60, y: roman.activity.position.y + 40 };
    const move: Order = { kind: 'moveArmy', faction: f.rome, army: f.romanArmy, to };
    const arrived = play(buildFixture(), [move], () => false, 8);
    expect(arrived.state.armies[f.romanArmy]?.activity.kind).toBe('idle');
    const alerts = ofKind(arrived.alerts, 'armyArrived');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text).toMatch(/^First Legion arrived near /);
    expect(alerts[0]?.focus?.select).toEqual({ kind: 'army', army: f.romanArmy });

    const marching = tick(buildFixture(), [move], world).state;
    const halted = tick(
      marching,
      [{ kind: 'halt', faction: f.rome, army: f.romanArmy }],
      world,
    ).state;
    expect(halted.armies[f.romanArmy]?.activity.kind).toBe('idle');
    expect(alertsOfDay(marching, halted, [])).toEqual([]);
  });

  it('tells of a battle that began and ended inside one day, and of the army it destroyed', () => {
    const { state, alerts } = play(facingOff(1500, 40), [], () => true);
    expect(state.armies[f.punicArmy]).toBeUndefined();
    expect(Object.keys(state.battles)).toEqual([]);
    expect(alerts.map((a) => [a.kind, a.text])).toEqual([
      ['battleBegan', 'Battle at Roma against Carthage'],
      [
        'armyDestroyed',
        expect.stringMatching(/^Carthage's Host of Hanno was destroyed in battle (at|near) Roma$/),
      ],
      [
        'battleEnded',
        expect.stringMatching(
          /^You held the field at Roma after 1 day\. You lost \d+ men, Carthage lost 40\.$/,
        ),
      ],
    ]);
    expect(alerts[0]?.focus).toEqual({ at: expect.any(Object) });
  });

  it("tells of the player's own army destroyed in a battle of one day", () => {
    const { alerts } = play(facingOff(40, 1500), [], () => true);
    expect(ofKind(alerts, 'armyDestroyed').map((a) => [a.text, a.tone])).toEqual([
      ['First Legion was destroyed in battle at Roma', 'bad'],
    ]);
  });

  it('tells that a beaten army with no safe city of its own falls back into the field', () => {
    const state = facingOff(900, 1500);
    for (const city of Object.values(state.cities)) city.owner = f.carthage;
    const { alerts } = play(state, [], (s) => Object.keys(s.battles).length === 0);
    expect(ofKind(alerts, 'armyRetreated').map((a) => a.text)).toEqual([
      expect.stringMatching(/, and falls back into the field (near|in the field)/),
    ]);
  });

  it('tells the end of a battle between others that the player saw, though its centre lies out of sight', () => {
    const state = buildFixture();
    atWar(state, f.carthage, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const punic = state.armies[f.punicArmy];
    if (!roman || !punic) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { x: 2069.9, y: 2895.1 } };
    punic.activity = { kind: 'idle', position: { x: 2164.9, y: 2895.1 } };
    const greek = 'army-greek' as ArmyId;
    const spears = 'formation-greek' as FormationId;
    state.formations[spears] = { id: spears, army: greek, troop: 'spearmen', men: 900, morale: 1 };
    state.armies[greek] = {
      id: greek,
      owner: f.syracusaeFaction,
      name: 'Test Army',
      formations: [spears],
      stance: 'holdTheLine',
      generalSkill: 3,
      activity: { kind: 'idle', position: { x: 2184.9, y: 2895.1 } },
    };
    let current = state;
    const told: Alert[] = [];
    for (let day = 0; day < 30 && told.length === 0; day++) {
      const { state: next, events } = tick(current, [], world);
      const seen = alertsInSight(
        alertsOfDay(current, next, events),
        sightOf(current, world, f.rome),
        sightOf(next, world, f.rome),
      );
      told.push(...ofKind(seen, 'battleEnded'));
      current = next;
    }
    const [battle] = told;
    expect(battle?.text).toMatch(
      /^Carthage beat the men of Syracusae .+ after \d+ days?\. Carthage lost \d+, the men of Syracusae lost \d+\.$/,
    );
    expect(
      battle && sightOf(current, world, f.rome).sees(battle.focus?.at ?? roman.activity.position),
    ).toBe(false);
  });

  it('tells when a power declares war on the player, which stops the game, and when the player declares one', () => {
    const declared = play(
      buildFixture(),
      [{ kind: 'declareWar', faction: f.carthage, against: f.rome }],
      () => true,
    );
    expect(declared.alerts).toEqual([
      {
        kind: 'warDeclared',
        day: 1,
        tone: 'bad',
        text: 'Carthage declared war on you',
        pause: { kind: 'declared' },
      },
    ]);
    const declaring = play(
      buildFixture(),
      [{ kind: 'declareWar', faction: f.rome, against: f.syracusaeFaction }],
      () => true,
    );
    expect(declaring.alerts.map((a) => a.text)).toEqual(['You declared war on Syracusae']);
  });

  it('tells of a battle between others that ended with neither side on the field, with both losses', () => {
    const state = buildFixture();
    const alerts = alertsOfDay(state, state, [
      {
        kind: 'battleEnded',
        battle: 'battle-1' as never,
        position: { x: 2229.9, y: 2865.1 },
        startedOn: 1 as Day,
        days: 4,
        winner: 'none',
        standing: [],
        attackers: { factions: [f.carthage], lost: 700 },
        defenders: { factions: [f.syracusaeFaction], lost: 650 },
      },
    ]);
    expect(alerts.map((a) => a.text)).toEqual([
      'The battle at Carthago ended with neither side holding the field after 4 days. Carthage lost 700, the men of Syracusae lost 650.',
    ]);
  });

  it("tells when men first desert another faction's army in sight, and not out of sight", () => {
    const deserting = (romanAt: { x: number; y: number }) => {
      const state = buildFixture();
      const stores = state.factions[f.carthage]?.stores;
      const spears = state.formations[f.citizenSpears];
      const roman = state.armies[f.romanArmy];
      if (!stores || !spears || !roman) throw new Error('fixture changed');
      stores.gold = 0;
      spears.men = 50_000;
      roman.activity = { kind: 'idle', position: romanAt };
      const told: Alert[] = [];
      let current = state;
      for (let day = 0; day < 3; day++) {
        const { state: next, events } = tick(current, [], world);
        told.push(
          ...alertsInSight(
            ofKind(alertsOfDay(current, next, events), 'armyDeserted'),
            sightOf(current, world, f.rome),
            sightOf(next, world, f.rome),
          ),
        );
        current = next;
      }
      return told.map((a) => [a.day, a.tone, a.text]);
    };
    expect(deserting({ x: 2164.9, y: 2895.1 })).toEqual([
      [
        1,
        'neutral',
        expect.stringMatching(/^\d+ men deserted Carthage's Host of Hanno at Carthago$/),
      ],
    ]);
    const roma = buildFixture().cities[f.roma]?.position;
    if (!roma) throw new Error('fixture changed');
    expect(deserting(roma)).toEqual([]);
  });

  it('tells when men first desert an army of the player, and not each day after', () => {
    const state = buildFixture();
    const stores = state.factions[f.rome]?.stores;
    const hastati = state.formations[f.hastati];
    if (!stores || !hastati) throw new Error('fixture changed');
    stores.gold = 0;
    hastati.men = 50_000;
    const { alerts } = play(state, [], () => false, 5);
    const deserted = ofKind(alerts, 'desertionBegan');
    expect(deserted.map((a) => a.day)).toEqual([1]);
    expect(deserted[0]?.text).toMatch(/^Desertion has begun: [\d,]+ men lost\. Short of gold/);
    expect(ofKind(alerts, 'armyDeserted')).toEqual([]);
  });

  it('tells of an arrival from a march shorter than a day, which is never seen marching', () => {
    const roman = buildFixture().armies[f.romanArmy];
    if (roman?.activity.kind !== 'idle') throw new Error('fixture changed');
    const to = { x: roman.activity.position.x + 8, y: roman.activity.position.y + 4 };
    const before = buildFixture();
    const after = tick(
      before,
      [{ kind: 'moveArmy', faction: f.rome, army: f.romanArmy, to }],
      world,
    ).state;
    expect(after.armies[f.romanArmy]?.activity.kind).toBe('idle');
    expect(ofKind(alertsOfDay(before, after, []), 'armyArrived')).toHaveLength(1);
  });

  /** The First Legion idle at Roma and a Second Legion idle `km` east of it. */
  function secondLegionNearRoma(km: number) {
    const state = buildFixture();
    const roma = state.cities[f.roma];
    const first = state.armies[f.romanArmy];
    if (!roma || !first) throw new Error('fixture changed');
    first.activity = { kind: 'idle', position: { ...roma.position } };
    const id = 'army-roman-2' as ArmyId;
    const formation = 'formation-roman-2' as FormationId;
    state.formations[formation] = {
      id: formation,
      army: id,
      troop: 'archers',
      men: 300,
      morale: 1,
    };
    const army = {
      id,
      owner: f.rome,
      formations: [formation],
      stance: 'holdTheLine' as const,
      name: 'Second Legion',
      generalSkill: 0,
      activity: {
        kind: 'idle' as const,
        position: { x: roma.position.x + km, y: roma.position.y },
      },
    };
    state.armies[id] = army;
    return { state, roma, army: state.armies[id] ?? army };
  }

  it('tells an army turned back to Roma that it arrived at Roma, where another army stands', () => {
    const { state, roma, army } = secondLegionNearRoma(30);
    const capua = state.cities[f.capua];
    if (!capua) throw new Error('fixture changed');
    const from = { x: roma.position.x + 30, y: roma.position.y };
    expect(startMarch(world, army, from, capua.position)).toBeUndefined();
    const back: Order = { kind: 'moveArmy', faction: f.rome, army: army.id, to: roma.position };
    const { state: after, alerts } = play(
      state,
      [back],
      (s) => s.armies[army.id]?.activity.kind === 'idle',
    );
    expect(Object.keys(after.armies)).toContain(army.id);
    const arrivals = ofKind(alerts, 'armyArrived');
    expect(arrivals.map((a) => a.text)).toEqual(['Second Legion arrived at Roma']);
    expect(arrivals[0]?.focus?.at).toEqual(roma.position);
  });

  it('tells an army that marched into Roma in one day, where another army stands, that it arrived', () => {
    const { state, roma, army } = secondLegionNearRoma(20);
    const into: Order = { kind: 'moveArmy', faction: f.rome, army: army.id, to: roma.position };
    const { state: after, events } = tick(state, [into], world);
    expect(after.armies[army.id]?.activity.kind).toBe('idle');
    const arrivals = ofKind(alertsOfDay(state, after, events), 'armyArrived');
    expect(arrivals.map((a) => a.text)).toEqual(['Second Legion arrived at Roma']);
  });

  it('tells a march redirected into Roma, which it reaches the same day, that it arrived', () => {
    const { state, roma, army } = secondLegionNearRoma(15);
    const capua = state.cities[f.capua];
    if (!capua) throw new Error('fixture changed');
    const from = { x: roma.position.x + 15, y: roma.position.y };
    expect(startMarch(world, army, from, capua.position)).toBeUndefined();
    expect(army.activity.kind).toBe('marching');
    const back: Order = { kind: 'moveArmy', faction: f.rome, army: army.id, to: roma.position };
    const { state: after, events } = tick(state, [back], world);
    expect(after.armies[army.id]?.activity.kind).toBe('idle');
    const arrivals = ofKind(alertsOfDay(state, after, events), 'armyArrived');
    expect(arrivals.map((a) => a.text)).toEqual(['Second Legion arrived at Roma']);
    expectConsistent(after);
  });

  it('tells that a raised formation mustered, at its city', () => {
    const recruit: Order = { kind: 'recruit', faction: f.rome, city: f.roma, troop: 'skirmishers' };
    const { alerts } = play(buildFixture(), [recruit], () => false, 12);
    const mustered = ofKind(alerts, 'formationMustered');
    expect(mustered.map((a) => [a.text, a.day])).toEqual([['Skirmishers mustered at Roma', 11]]);
    expect(mustered[0]?.focus?.select).toEqual({ kind: 'army', army: f.romanArmy });
  });

  it('tells of six formations that muster at one city on one day in one line with a count', () => {
    const recruit: Order = { kind: 'recruit', faction: f.rome, city: f.roma, troop: 'spearmen' };
    const state = buildFixture();
    const stores = state.factions[f.rome]?.stores;
    if (stores) Object.assign(stores, { gold: 20_000, manpower: 10_000 });
    const { alerts } = play(state, Array(6).fill(recruit), () => false, 30);
    const lines = groupAlerts(ofKind(alerts, 'formationMustered'));
    expect(lines.map((a) => [a.text, a.count])).toEqual([['Spearmen mustered at Roma', 6]]);
  });

  it('keeps alerts of one kind at different places on separate lines', () => {
    const at = (x: number) => ({ at: { x, y: 0 } });
    const alert = {
      kind: 'armyArrived',
      day: 3 as Day,
      tone: 'neutral',
      text: 'Your army arrived',
    } as const;
    const lines = groupAlerts([
      { ...alert, focus: at(1) },
      { ...alert, focus: at(2) },
      { ...alert, focus: at(1) },
    ]);
    expect(lines.map((a) => [a.focus?.at.x, a.count])).toEqual([
      [1, 2],
      [2, undefined],
    ]);
  });

  it("tells when the player's besieged city musters its recruits early, in place of each muster", () => {
    const state = buildFixture();
    atWar(state);
    const roma = state.cities[f.roma];
    const roman = state.armies[f.romanArmy];
    const punic = state.armies[f.punicArmy];
    const capua = state.cities[f.capua];
    if (!roma || !roman || !punic || !capua) throw new Error('fixture changed');
    roma.recruits = [
      { troop: 'spearmen', readyOn: 40 as Day },
      { troop: 'spearmen', readyOn: 40 as Day },
      { troop: 'archers', readyOn: 45 as Day },
    ];
    roman.activity = { kind: 'idle', position: { ...capua.position } };
    punic.activity = { kind: 'idle', position: { x: roma.position.x + 5, y: roma.position.y } };
    const { alerts } = play(state, [], (s) => Object.keys(s.sieges).length > 0);
    expect(ofKind(alerts, 'musteredEarly').map((a) => [a.text, a.tone, a.focus?.select])).toEqual([
      [
        'Besieged Roma mustered its recruits early: 2 Spearmen and Archers. It cannot fall or be stormed while they stand',
        'good',
        { kind: 'province', province: f.latium },
      ],
    ]);
    expect(ofKind(alerts, 'formationMustered')).toEqual([]);
  });

  it('still tells of a recruit that was due anyway on the day its besieged city musters early', () => {
    const state = buildFixture();
    atWar(state);
    const roma = state.cities[f.roma];
    const roman = state.armies[f.romanArmy];
    const punic = state.armies[f.punicArmy];
    const capua = state.cities[f.capua];
    if (!roma || !roman || !punic || !capua) throw new Error('fixture changed');
    roma.recruits = [
      { troop: 'spearmen', readyOn: 40 as Day },
      { troop: 'archers', readyOn: state.day },
    ];
    roman.activity = { kind: 'idle', position: { ...capua.position } };
    punic.activity = { kind: 'idle', position: { x: roma.position.x + 5, y: roma.position.y } };
    const { alerts } = play(state, [], (s) => Object.keys(s.sieges).length > 0);
    expect(ofKind(alerts, 'musteredEarly').map((a) => a.text)).toEqual([
      'Besieged Roma mustered its recruits early: Spearmen. It cannot fall or be stormed while they stand',
    ]);
    expect(ofKind(alerts, 'formationMustered').map((a) => a.text)).toEqual([
      'Archers mustered at Roma',
    ]);
  });

  it('tells when a city the player besieges musters its recruits, and not of a siege of others', () => {
    const besieged = (owner: typeof f.rome) => {
      const state = buildFixture();
      atWar(state, owner, f.syracusaeFaction);
      const army = state.armies[owner === f.rome ? f.romanArmy : f.punicArmy];
      const syracusae = state.cities[f.syracusae];
      if (!army || !syracusae) throw new Error('fixture changed');
      syracusae.recruits = [{ troop: 'spearmen', readyOn: 40 as Day }];
      army.activity = { kind: 'idle', position: { ...syracusae.position } };
      return play(state, [], (s) => Object.keys(s.sieges).length > 0).alerts;
    };
    expect(ofKind(besieged(f.rome), 'musteredEarly').map((a) => [a.text, a.tone])).toEqual([
      [
        'Syracusae mustered its recruits against your siege: Spearmen. It cannot fall or be stormed while they stand',
        'bad',
      ],
    ]);
    expect(ofKind(besieged(f.carthage), 'musteredEarly')).toEqual([]);
  });

  it("tells of a city the player gains or loses, and of no other faction's", () => {
    const before = buildFixture();
    const after = buildFixture();
    after.day = 2 as Day;
    const capua = after.cities[f.capua];
    const syracusae = after.cities[f.syracusae];
    if (!capua || !syracusae) throw new Error('fixture changed');
    capua.owner = f.carthage;
    syracusae.owner = f.carthage;
    expect(alertsOfDay(before, after, [])).toEqual([
      {
        kind: 'cityChangedOwner',
        day: 1,
        tone: 'bad',
        text: 'Capua fell to Carthage',
        pause: { kind: 'ownCity' },
        focus: { at: capua.position, select: { kind: 'province', province: f.campania } },
      },
    ]);
    expect(alertsOfDay(after, before, []).map((a) => [a.text, a.tone])).toEqual([
      ['Capua fell to Rome', 'good'],
    ]);
  });

  it('tells of a siege the player began', () => {
    const state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    const { alerts } = play(state, [], () => true);
    expect(ofKind(alerts, 'siegeBegan').map((a) => [a.text, a.focus?.select])).toEqual([
      ['First Legion besieges Syracusae', { kind: 'province', province: f.sicilia }],
    ]);
  });

  it("dates a city's fall on the day the rules record it, the day the defeat screen names", () => {
    const state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    syracusae.garrison = 0;
    const { state: next, events } = tick(state, [], world);
    const fell = next.cities[f.syracusae]?.fellOn;
    expect(fell).toBe(state.day);
    expect(ofKind(alertsOfDay(state, next, events), 'cityChangedOwner').map((a) => a.day)).toEqual([
      fell,
    ]);
  });

  it('tells when an evacuation leaves its city and when its people settle at the other', () => {
    const { alerts, state } = play(
      buildFixture(),
      [{ kind: 'evacuate', faction: f.rome, city: f.roma, to: f.capua, share: 0.1 }],
      (s) => Object.keys(s.refugeeColumns).length === 0,
      60,
    );
    expect(Object.keys(state.refugeeColumns)).toEqual([]);
    expect(
      alerts
        .filter((a) => a.kind === 'columnLeft' || a.kind === 'columnArrived')
        .map((a) => [a.kind, a.tone, a.text]),
    ).toEqual([
      ['columnLeft', 'neutral', '4,000 people left Roma for Capua'],
      ['columnArrived', 'good', '4,000 people from Roma settled in Capua'],
    ]);
  });

  it('tells when a store of the player runs out, and not while it stays out', () => {
    const before = buildFixture();
    const after = buildFixture();
    const stores = after.factions[f.rome]?.stores;
    if (!stores) throw new Error('fixture changed');
    stores.gold = -4;
    stores.manpower = 0;
    expect(alertsOfDay(before, after, []).map((a) => [a.kind, a.text, a.focus])).toEqual([
      ['storeRanOut', 'Gold ran out: your formations desert each day', undefined],
      ['storeRanOut', 'Manpower ran out: no troops can be raised', undefined],
    ]);
    expect(alertsOfDay(after, after, [])).toEqual([]);
  });

  it('raises no store alert on the day the player is defeated', () => {
    const before = buildFixture();
    const after = buildFixture();
    defeatFaction(after, f.rome);
    expect(ofKind(alertsOfDay(before, after, []), 'storeRanOut')).toEqual([]);
  });

  it("tells when a building of the player's is finished, and not of another faction's", () => {
    const state = buildFixture();
    const roma = state.cities[f.roma];
    const carthago = state.cities[f.carthago];
    if (!roma || !carthago) throw new Error('fixture changed');
    roma.construction = { building: 'forum', daysLeft: 1 };
    carthago.construction = { building: 'temple', daysLeft: 1 };
    const { state: next, events } = tick(state, [], world);
    const told = alertsInSight(
      alertsOfDay(state, next, events),
      sightOf(state, world, f.rome),
      sightOf(next, world, f.rome),
    );
    expect(ofKind(told, 'buildingFinished').map((a) => [a.text, a.tone, a.focus?.select])).toEqual([
      ['Forum finished at Roma', 'good', { kind: 'province', province: f.latium }],
    ]);
  });

  it('tells the sacker what the sack destroyed, and the old owner what was at work when its city fell', () => {
    const sacked = buildFixture();
    const roman = sacked.armies[f.romanArmy];
    const syracusae = sacked.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    syracusae.buildings = ['forum', 'towers'];
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    changeCityOwner(sacked, f.syracusae, f.rome);
    syracusae.fellOn = sacked.day;
    const sack = play(sacked, [{ kind: 'sack', faction: f.rome, city: f.syracusae }], () => true);
    expect(ofKind(sack.alerts, 'buildingsLost').map((a) => [a.text, a.tone])).toEqual([
      ['Sack of Syracusae destroyed its Forum and Towers', 'neutral'],
    ]);

    const besieged = buildFixture();
    atWar(besieged);
    const punic = besieged.armies[f.punicArmy];
    const capua = besieged.cities[f.capua];
    if (!punic || !capua) throw new Error('fixture changed');
    capua.construction = { building: 'barracks', daysLeft: 10 };
    capua.garrison = 0;
    punic.activity = { kind: 'idle', position: { ...capua.position } };
    const fall = play(besieged, [], (s) => s.cities[f.capua]?.owner === f.carthage);
    expect(ofKind(fall.alerts, 'buildingsLost').map((a) => [a.text, a.tone])).toEqual([
      ['Capua fell with its Barracks unfinished', 'bad'],
    ]);
  });

  it('tells once that a captured city is occupied when its days to choose a fate pass, and not after a sack or a choice to occupy', () => {
    const fallen = () => {
      const state = buildFixture();
      const roman = state.armies[f.romanArmy];
      const syracusae = state.cities[f.syracusae];
      if (!roman || !syracusae) throw new Error('fixture changed');
      roman.activity = { kind: 'idle', position: { ...syracusae.position } };
      changeCityOwner(state, f.syracusae, f.rome);
      syracusae.fellOn = state.day;
      return state;
    };
    const occupiedOn = new Map([[f.syracusae, fallen().day]]);
    const chosen = fallen();
    const told: Alert[] = [];
    let at = chosen;
    for (let i = 0; i < FATE_DAYS + 5; i++) {
      const { state: next, events } = tick(at, [], world);
      told.push(...alertsOfDay(at, next, events, occupiedOn));
      at = next;
    }
    expect(ofKind(told, 'fateLapsed')).toEqual([]);
    const left = play(fallen(), [], () => false, FATE_DAYS + 5);
    expect(ofKind(left.alerts, 'fateLapsed').map((a) => [a.day, a.text])).toEqual([
      [FATE_DAYS + 1, 'No fate was chosen for Syracusae: you occupy it as it stands'],
    ]);
    const sacked = play(
      fallen(),
      [{ kind: 'sack', faction: f.rome, city: f.syracusae }],
      () => false,
      FATE_DAYS + 5,
    );
    expect(ofKind(sacked.alerts, 'fateLapsed')).toEqual([]);
  });
});

describe('sightingsOfDay', () => {
  /** Carthage's army or fleet out of Rome's sight one day, and 130 km from Roma the next, with Roma held by `garrison`. */
  function sighted(how: 'march' | 'sail', to: 'roma' | 'carthago', war = true, garrison = 1000) {
    const before = buildFixture();
    if (war) atWar(before);
    const held = before.cities[f.roma];
    if (held) held.garrison = garrison;
    const roma = before.cities[f.roma]?.position;
    const carthago = before.cities[f.carthago]?.position;
    const punic = before.armies[f.punicArmy];
    if (!roma || !carthago || !punic) throw new Error('fixture changed');
    const after = structuredClone(before);
    after.day = (before.day + 1) as Day;
    const near = { x: roma.x, y: roma.y + 130 };
    const end = to === 'roma' ? roma : carthago;
    const away = (state: GameState) => {
      const army = state.armies[f.punicArmy];
      if (army) army.activity = { kind: 'marching', position: { ...carthago }, waypoints: [end] };
    };
    away(before);
    if (how === 'march') {
      const army = after.armies[f.punicArmy];
      if (army) army.activity = { kind: 'marching', position: near, waypoints: [end] };
    } else {
      const convoy = 'convoy-1' as ConvoyId;
      after.convoys[convoy] = {
        id: convoy,
        owner: f.carthage,
        position: near,
        armies: [f.punicArmy],
        waypoints: [end],
      };
      const army = after.armies[f.punicArmy];
      if (army) army.activity = { kind: 'embarked', convoy };
    }
    return sightingsOfDay(
      before,
      after,
      sightOf(before, world, f.rome),
      sightOf(after, world, f.rome),
      world,
    );
  }

  it('tells once of an enemy army or fleet that comes into sight on its way to the player, with its men and target', () => {
    expect(sighted('march', 'roma').map((a) => [a.kind, a.tone, a.text, a.day])).toEqual([
      ['enemySighted', 'bad', "Carthage's Host of Hanno with 1,500 men is marching on Roma", 1],
    ]);
    expect(sighted('sail', 'roma').map((a) => [a.text, a.focus?.select])).toEqual([
      [
        "A fleet of Carthage with Carthage's Host of Hanno, 1,500 men, is sailing for Roma",
        { kind: 'army', army: f.punicArmy },
      ],
    ]);
  });

  /** Carthage's fleets of these men, out of Rome's sight one day and near Roma the next, sailing for these places. */
  function fleets(men: readonly number[], to: (i: number) => 'roma' | 'capua', seesEnd = true) {
    const before = buildFixture();
    atWar(before);
    const held = before.cities[f.roma];
    if (held) held.garrison = 1000;
    const roma = before.cities[f.roma]?.position;
    const punic = before.armies[f.punicArmy];
    const spears = before.formations[f.citizenSpears];
    if (!roma || !punic || !spears) throw new Error('fixture changed');
    const after = structuredClone(before);
    after.day = (before.day + 1) as Day;
    men.forEach((n, i) => {
      const end = after.cities[to(i) === 'roma' ? f.roma : f.capua]?.position;
      if (!end) throw new Error('fixture changed');
      const army = `army-fleet-${i}` as ArmyId;
      const formation = `formation-fleet-${i}` as FormationId;
      const convoy = `convoy-${i}` as ConvoyId;
      after.formations[formation] = { ...structuredClone(spears), id: formation, army, men: n };
      after.armies[army] = {
        ...structuredClone(punic),
        id: army,
        formations: [formation],
        activity: { kind: 'embarked', convoy },
      };
      after.convoys[convoy] = {
        id: convoy,
        owner: f.carthage,
        position: { x: roma.x + i, y: roma.y + 130 },
        armies: [army],
        waypoints: [end],
      };
    });
    const sees = sightOf(after, world, f.rome);
    return sightingsOfDay(
      before,
      after,
      sightOf(before, world, f.rome),
      seesEnd ? sees : { ...sees, sees: () => false },
      world,
    );
  }

  it("tells of an enemy's fleets seen on one day sailing for one city as one line with all their men", () => {
    expect(
      fleets([400, 302, 396, 382, 649], () => 'roma').map((a) => [a.kind, a.text, a.focus?.select]),
    ).toEqual([
      [
        'enemySighted',
        '5 fleets of Carthage with 2,129 men are sailing for Roma',
        { kind: 'army', army: 'army-fleet-0' },
      ],
    ]);
  });

  it('keeps apart the fleets of one day that sail for different places, though the player sees neither', () => {
    const alerts = fleets([400, 302, 396], (i) => (i === 0 ? 'capua' : 'roma'), false);
    expect(alerts.map((a) => a.text)).toEqual([
      "A fleet of Carthage with Carthage's Host of Hanno, 400 men, is sailing for your land",
      '2 fleets of Carthage with 698 men are sailing for your land',
    ]);
  });

  it('stops the game for a march on a city only when its men could cut the food: at least its garrison', () => {
    const [enough] = sighted('march', 'roma', true, 1500);
    expect(enough?.pause).toEqual({ kind: 'sighted', once: expect.any(String) });
    const [few] = sighted('march', 'roma', true, 1501);
    expect(few?.text).toBe(
      "Carthage's Host of Hanno with 1,500 men is marching on Roma, too few to starve its garrison of 1,501",
    );
    expect(few?.pause).toBeUndefined();
    expect(stopsOfDay(few ? [few] : [], ALL_PAUSES, new Set()).told.size).toBe(0);
  });

  it("says a march too few alone joins the men besieging the city, as round eighteen's 800 men on a besieged Roma ran on without a word", () => {
    const before = buildFixture();
    atWar(before);
    const roma = before.cities[f.roma];
    const carthago = before.cities[f.carthago];
    if (!roma || !carthago) throw new Error('fixture changed');
    roma.garrison = 2000;
    const siege = 'siege-roma' as SiegeId;
    const camp = 'army-camp' as ArmyId;
    const campSpears = 'formation-camp' as FormationId;
    before.armies[camp] = {
      id: camp,
      owner: f.carthage,
      name: 'Host of Mago',
      formations: [campSpears],
      stance: 'holdTheLine',
      generalSkill: 3,
      activity: { kind: 'besieging', position: { ...roma.position }, siege },
    };
    before.formations[campSpears] = {
      id: campSpears,
      army: camp,
      troop: 'spearmen',
      men: 1000,
      morale: 1,
    };
    before.sieges[siege] = { id: siege, city: f.roma, besiegers: [camp], startedOn: 0 as Day };
    const punic = before.armies[f.punicArmy];
    if (punic)
      punic.activity = {
        kind: 'marching',
        position: { ...carthago.position },
        waypoints: [roma.position],
      };
    const after = structuredClone(before);
    after.day = (before.day + 1) as Day;
    const marching = after.armies[f.punicArmy];
    if (marching)
      marching.activity = {
        kind: 'marching',
        position: { x: roma.position.x, y: roma.position.y + 130 },
        waypoints: [roma.position],
      };
    expectConsistent(after);
    const [line] = sightingsOfDay(
      before,
      after,
      sightOf(before, world, f.rome),
      sightOf(after, world, f.rome),
      world,
    );
    expect(line?.text).toBe(
      "Carthage's Host of Hanno with 1,500 men is marching on Roma, too few alone to starve its garrison of 2,000, but it joins the 1,000 men besieging it",
    );
    expect(line?.pause).toEqual({ kind: 'sighted', once: expect.any(String) });
  });

  it('says nothing of an enemy heading elsewhere, or of a power at peace', () => {
    expect(sighted('march', 'carthago')).toEqual([]);
    expect(sighted('sail', 'carthago')).toEqual([]);
    expect(sighted('march', 'roma', false)).toEqual([]);
  });
});

describe('weakSiegeNews', () => {
  it('tells on the first day that a siege of the player is too weak, and once when its besiegers have lost a third of their men', () => {
    let state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    for (const id of roman.formations) {
      const formation = state.formations[id];
      if (formation) formation.men = 300;
    }
    let watched = new Map<SiegeId, WeakSiege>();
    const told: Alert[] = [];
    for (let i = 0; i < 12; i++) {
      const next = tick(state, [], world).state;
      const news = weakSiegeNews(state, next, watched);
      told.push(...news.alerts);
      watched = news.watched;
      state = next;
    }
    expect(told.map((a) => [a.kind, a.day, a.text])).toEqual([
      [
        'siegeTooWeak',
        1,
        'Your siege of Syracusae is too weak to starve it: 540 men against a garrison of 1,200, whose sallies kill besiegers each day',
      ],
      [
        'siegeBled',
        expect.any(Number),
        expect.stringMatching(
          /^Your besiegers at Syracusae have lost a third of their men in a siege too weak to starve it: \d+ lost, \d+ left$/,
        ),
      ],
    ]);
  });

  it('counts an army that leaves the siege as no loss to the sallies', () => {
    const state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    for (const id of roman.formations) {
      const formation = state.formations[id];
      if (formation) formation.men = 300;
    }
    const first = tick(state, [], world).state;
    const siege = Object.values(first.sieges)[0];
    const army = first.armies[f.romanArmy];
    if (!siege || !army) throw new Error('no siege began');
    // A second Roman army of the same men stands in the siege, and the next day marches off.
    const both = structuredClone(first);
    const second = {
      ...structuredClone(army),
      id: 'army-2' as ArmyId,
      formations: [] as FormationId[],
    };
    for (const id of army.formations) {
      const formation = both.formations[id];
      if (!formation) continue;
      const copy = { ...formation, id: `${id}-2` as FormationId, army: second.id };
      both.formations[copy.id] = copy;
      second.formations.push(copy.id);
    }
    both.armies[second.id] = second;
    both.sieges[siege.id] = { ...siege, besiegers: [army.id, second.id] };
    const told = weakSiegeNews(first, both, new Map());
    expect(ofKind(told.alerts, 'siegeTooWeak')).toHaveLength(1);
    const after = structuredClone(both);
    after.sieges[siege.id] = { ...siege, besiegers: [army.id] };
    const gone = after.armies[second.id];
    if (gone) gone.activity = { kind: 'idle', position: { x: 0, y: 0 } };
    expect(weakSiegeNews(both, after, told.watched).alerts).toEqual([]);
  });

  it('does not blame the sallies for the dead of a failed storm', () => {
    const state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    for (const id of roman.formations) {
      const formation = state.formations[id];
      if (formation) formation.men = 550;
    }
    // Without walls a failed storm kills about half the garrison's number, which leaves men.
    Object.assign(syracusae, { walls: 0, garrison: 1190 });
    const first = tick(state, [], world).state;
    const told = weakSiegeNews(state, first, new Map());
    const stormed = tick(
      first,
      [{ kind: 'storm', faction: f.rome, city: f.syracusae }],
      world,
    ).state;
    expect(stormed.cities[f.syracusae]?.owner).toBe(f.syracusaeFaction);
    const news = weakSiegeNews(first, stormed, told.watched).alerts;
    expect(news.map((a) => a.kind)).toEqual(['siegeBled']);
    expect(news[0]?.text).not.toMatch(/[Ss]all/);
  });

  it('says nothing of a siege strong enough to cut the food', () => {
    const state = buildFixture();
    atWar(state, f.rome, f.syracusaeFaction);
    const roman = state.armies[f.romanArmy];
    const syracusae = state.cities[f.syracusae];
    if (!roman || !syracusae) throw new Error('fixture changed');
    roman.activity = { kind: 'idle', position: { ...syracusae.position } };
    const next = tick(state, [], world).state;
    expect(Object.keys(next.sieges)).toHaveLength(1);
    expect(weakSiegeNews(state, next, new Map()).alerts).toEqual([]);
  });
});

describe('peace', () => {
  it('keeps a refusal reason and forecast change in the alert and a lost offer in the news', () => {
    const state = buildFixture();
    atWar(state);
    const alerts = alertsOfDay(state, state, [
      {
        kind: 'peaceRefused',
        by: f.carthage,
        from: f.rome,
        terms: { kind: 'asThingsStand' },
        reason:
          'Carthage would refuse. It wants 2,100 gold. The forecast changed: battle losses changed at Ariminum.',
      },
      {
        kind: 'peaceOfferEnded',
        from: f.rome,
        to: f.carthage,
        reason: 'The offer expired after 30 days without an answer; the war goes on.',
      },
    ]);
    expect(alerts).toContainEqual(
      expect.objectContaining({
        kind: 'peaceRefused',
        text: 'Carthage refused your offer of peace. It wants 2,100 gold. The forecast changed: battle losses changed at Ariminum.',
      }),
    );
    expect(alerts).toContainEqual(
      expect.objectContaining({
        kind: 'peaceOfferEnded',
        text: 'Peace offer with Carthage ended. The offer expired after 30 days without an answer; the war goes on.',
      }),
    );
  });
  const asThingsStand = { kind: 'asThingsStand' } as const;
  function day(state: GameState, orders: Order[]) {
    const { state: next, events, rejected } = tick(state, orders, world);
    expect(rejected).toEqual([]);
    return {
      next,
      texts: alertsOfDay(state, next, events).map(({ kind, text, tone }) => ({ kind, text, tone })),
    };
  }

  it('tells of an offer to the player, a refusal, and a peace with its truce', () => {
    const state = buildFixture();
    atWar(state);
    const offered = day(state, [
      {
        kind: 'offerPeace',
        faction: f.carthage,
        to: f.rome,
        terms: { kind: 'payment', payer: f.carthage, gold: 500, cities: [] },
      },
    ]);
    expect(offered.texts).toEqual([
      {
        kind: 'peaceOffered',
        tone: 'neutral',
        text: 'Carthage offers peace: Carthage gives you 500 gold',
      },
    ]);
    const refused = day(offered.next, [{ kind: 'refusePeace', faction: f.rome, from: f.carthage }]);
    expect(refused.texts).toEqual([
      {
        kind: 'peaceRefused',
        tone: 'neutral',
        text: 'You refused peace with Carthage, and the war goes on',
      },
    ]);
    const sent = day(refused.next, [
      { kind: 'offerPeace', faction: f.rome, to: f.carthage, terms: asThingsStand },
    ]);
    expect(sent.texts).toEqual([
      { kind: 'peaceOffered', tone: 'neutral', text: 'You offered Carthage peace as things stand' },
    ]);
    const made = day(sent.next, [
      { kind: 'acceptPeace', faction: f.carthage, from: f.rome, terms: asThingsStand },
    ]);
    expect(made.texts).toEqual([
      {
        kind: 'peaceMade',
        tone: 'good',
        text: `Peace with Carthage as things stand. The truce lasts three years, until Year 4, day 4`,
      },
    ]);
  });

  it('tells what the player holds against an incoming price and why it rose', () => {
    const state = buildFixture();
    atWar(state);
    const treasury = state.factions[f.rome];
    if (!treasury) throw new Error('fixture');
    treasury.stores.gold = 8940;
    const offer = (gold: number): Order => ({
      kind: 'offerPeace',
      faction: f.carthage,
      to: f.rome,
      terms: { kind: 'payment', payer: f.rome, gold, cities: [] },
    });
    const first = tick(state, [offer(4500)], world, [advanceDay]);
    expect(alertsOfDay(state, first.state, first.events)).toContainEqual(
      expect.objectContaining({
        kind: 'peaceOffered',
        text: 'Carthage offers peace: you give 4,500 gold. You hold 8,940 gold. You can pay the 4,500 gold asked.',
      }),
    );
    const refused = tick(
      first.state,
      [{ kind: 'refusePeace', faction: f.rome, from: f.carthage }],
      world,
      [advanceDay],
    );
    changeCityOwner(refused.state, f.capua, f.carthage);
    const next = tick(refused.state, [offer(5100)], world, [advanceDay]);
    const news = alertsOfDay(refused.state, next.state, next.events).find(
      (alert) => alert.kind === 'peaceOffered',
    );
    expect(news?.text).toContain('You hold 8,940 gold. You can pay the 5,100 gold asked.');
    expect(news?.text).toContain(
      'The price rose: last time you give 4,500 gold; now you give 5,100 gold.',
    );
    expect(news?.text).toContain('it took Capua');
  });

  it('already uses calendar dates even for a late-game truce deadline', () => {
    const state = buildFixture();
    state.day = 3549 as Day;
    atWar(state);
    const sent = tick(
      state,
      [{ kind: 'offerPeace', faction: f.rome, to: f.carthage, terms: asThingsStand }],
      world,
      [advanceDay],
    );
    const made = tick(
      sent.state,
      [{ kind: 'acceptPeace', faction: f.carthage, from: f.rome, terms: asThingsStand }],
      world,
      [advanceDay],
    );
    const news = alertsOfDay(sent.state, made.state, made.events).find(
      (alert) => alert.kind === 'peaceMade',
    );
    expect(news?.text).toBe(
      'Peace with Carthage as things stand. The truce lasts three years, until Year 13, day 265',
    );
  });

  it("tells when the enemy refuses the player's offer", () => {
    const state = buildFixture();
    atWar(state);
    const sent = day(state, [
      { kind: 'offerPeace', faction: f.rome, to: f.carthage, terms: asThingsStand },
    ]);
    const refused = day(sent.next, [{ kind: 'refusePeace', faction: f.carthage, from: f.rome }]);
    expect(refused.texts).toEqual([
      {
        kind: 'peaceRefused',
        tone: 'bad',
        text: 'Carthage refused your offer of peace. Carthage will not talk of peace before Year 1, day 61.',
      },
    ]);
  });
});

describe('a march that ends in a crossing', () => {
  it('tells the player why the army stands idle when it cannot sail where its march ended', () => {
    const state = buildFixture();
    const army = state.armies[f.romanArmy];
    if (!army) throw new Error('no Roman army');
    army.activity = { kind: 'idle', position: { x: 2600, y: 2400 } };
    const roma = state.cities[f.roma];
    if (!roma) throw new Error('no Roma');
    const order: Order = {
      kind: 'embark',
      faction: f.rome,
      army: f.romanArmy,
      to: f.syracusae,
      from: roma.position,
    };
    const marching = structuredClone(tick(state, [order], world).state);
    changeCityOwner(marching, f.roma, f.carthage);
    const idle = (current: GameState) => current.armies[f.romanArmy]?.activity.kind === 'idle';
    const { state: after, alerts } = play(marching, [], idle);
    expect(idle(after)).toBe(true);
    expect(ofKind(alerts, 'sailingRefused')).toMatchObject([
      {
        tone: 'bad',
        text: 'First Legion did not sail for Syracusae at Roma. It stands at no port of Rome and on no shore of the sea to Syracusae, and waits for orders.',
      },
    ]);
  });
});
