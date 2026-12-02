import { describe, expect, test } from 'vitest';
import { buildFixture, FIXTURE, fixtureWorld, growRome } from '../fixture.ts';
import type { ArmyId, CityId, FactionId, FormationId } from '../ids.ts';
import { changeCityOwner } from '../cities.ts';
import { landPath, marchDays, marchPath, MAX_MARCH_DAYS, startMarch } from '../march.ts';
import { newGame } from '../new-game.ts';
import { executeOrder, type Order } from '../orders/orders.ts';
import { expectConsistent } from '../references.ts';
import type { Day } from '../state/day.ts';
import type { GameState } from '../state/game-state.ts';
import type { MapPoint } from '../state/map-point.ts';
import {
  ADMIN_CITIES,
  dailyBalances,
  goldPerManOf,
  menOf,
  UPKEEP_PER_MAN,
} from '../systems/economy.ts';
import { removeRecord } from '../records.ts';
import { tick } from '../tick.ts';
import { TROOPS } from '../troops.ts';
import { decideAll, decideOrders } from './decide.ts';
import { createRouter } from './routes.ts';
import { MARCH_MORALE, MIN_BALANCE_SHARE, MINOR_DEFICIT_DAYS, RESERVE_DAYS } from './thresholds.ts';

const world = fixtureWorld();
const f = FIXTURE;

const ROMA = { x: 2511.3, y: 2335.8 };
const CAPUA = { x: 2638.8, y: 2448.3 };
/** Inland, between Capua and Roma, more than a siege distance from either. */
const BETWEEN = { x: 2575, y: 2392 };

function declare(state: GameState, faction: FactionId, against: FactionId) {
  expect(executeOrder(state, { kind: 'declareWar', faction, against }, world)).toBeUndefined();
}

function army(state: GameState, id: string) {
  const found = state.armies[id as never];
  if (!found) throw new Error(`no army ${id}`);
  return found;
}

function city(state: GameState, id: CityId) {
  const found = state.cities[id];
  if (!found) throw new Error(`no city ${id}`);
  return found;
}

function place(state: GameState, id: string, position: MapPoint) {
  army(state, id).activity = { kind: 'idle', position };
}

function setMen(state: GameState, id: FormationId, men: number) {
  const formation = state.formations[id];
  if (!formation) throw new Error(`no formation ${id}`);
  formation.men = men;
}

/** The faction's orders today, which the next tick must accept, leaving a consistent state. */
function decide(state: GameState, faction: FactionId): Order[] {
  const orders = decideOrders(state, world, faction);
  const result = tick(state, orders, world);
  expect(result.rejected).toEqual([]);
  expectConsistent(result.state);
  return orders;
}

function kinds(orders: readonly Order[]) {
  return orders.map((order) => order.kind);
}

function only<K extends Order['kind']>(orders: readonly Order[], kind: K) {
  return orders.filter((order) => order.kind === kind);
}

/** Rome can pay for more men: its cities earn far more than its army costs. */
function richRome(): GameState {
  const state = buildFixture();
  city(state, f.roma).population = 200_000;
  const rome = state.factions[f.rome];
  if (rome) rome.stores.food = 5000;
  return state;
}

describe('the decision function', () => {
  test('reads a frozen state without changing it and gives the same orders twice', () => {
    const state = buildFixture();
    setMen(state, f.hastati, 2000);
    declare(state, f.carthage, f.rome);
    declare(state, f.rome, f.syracusaeFaction);
    place(state, f.punicArmy, { x: CAPUA.x + 3, y: CAPUA.y });
    const besieged = tick(state, [], world).state;
    const before = JSON.stringify(besieged);
    const frozen = deepFreeze(JSON.parse(before) as GameState);
    const first = decideAll(frozen, world, []);
    expect(first.length).toBeGreaterThan(0);
    expect(JSON.stringify(frozen)).toBe(before);
    expect(decideAll(frozen, world, [])).toEqual(first);
  });

  test("leaves out the player's faction and every defeated faction", () => {
    const state = richRome();
    city(state, f.carthago).population = 200_000;
    const carthage = state.factions[f.carthage];
    if (!carthage) throw new Error('no Carthage');
    carthage.stores.gold = 20_000;
    expect(decideAll(state, world).every((order) => order.faction !== f.rome)).toBe(true);
    expect(decideAll(state, world).some((order) => order.faction === f.carthage)).toBe(true);
    carthage.defeatedOn = 1 as Day;
    expect(decideAll(state, world)).toEqual([]);
  });
});

describe('a great power', () => {
  describe('budget', () => {
    test('raises a troop when the balance after its upkeep stays positive and gold covers the reserve', () => {
      expect(only(decide(richRome(), f.rome), 'recruit')).toEqual([
        { kind: 'recruit', faction: f.rome, city: f.roma, troop: 'triarii' },
      ]);
    });

    test('raises nothing when the new upkeep would turn the daily balance negative', () => {
      const state = buildFixture();
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores = { gold: 100_000, food: 100_000, manpower: 100_000 };
      expect(only(decide(state, f.rome), 'recruit')).toEqual([]);
    });

    test('a realm past ADMIN_CITIES raises more men than its gold income would pay at the full upkeep', () => {
      const realm = (men: number) => {
        const state = buildFixture();
        growRome(state, 2 * ADMIN_CITIES);
        for (const city of Object.values(state.cities)) city.population = 40_000;
        const rome = state.factions[f.rome];
        if (!rome) throw new Error('no Rome');
        rome.stores = { gold: 1e9, food: 1e9, manpower: 1e9 };
        setMen(state, f.hastati, men);
        return state;
      };
      const raises = (men: number) =>
        only(decideOrders(realm(men), world, f.rome), 'recruit').length > 0;
      let kept = 0;
      let refused = 1_000_000;
      while (refused - kept > 100) {
        const men = Math.floor((kept + refused) / 2);
        if (raises(men)) kept = men;
        else refused = men;
      }
      const income = dailyBalances(realm(0)).get(f.rome)?.gold ?? 0;
      expect(kept).toBeGreaterThan(((1 - MIN_BALANCE_SHARE) * income) / UPKEEP_PER_MAN.gold);
    });

    test('a realm past ADMIN_CITIES keeps back the reserve its men are paid, not the full upkeep', () => {
      const realm = (gold: number) => {
        const state = buildFixture();
        growRome(state, 2 * ADMIN_CITIES);
        for (const city of Object.values(state.cities)) city.population = 40_000;
        const rome = state.factions[f.rome];
        if (!rome) throw new Error('no Rome');
        rome.stores = { gold, food: 1e9, manpower: 1e9 };
        return state;
      };
      const [order] = only(decideOrders(realm(1e9), world, f.rome), 'recruit');
      if (order?.kind !== 'recruit') throw new Error('no recruit');
      const troop = TROOPS[order.troop].recruit;
      const state = realm(0);
      const men = menOf(state, army(state, f.romanArmy)) + troop.men;
      const reserve = RESERVE_DAYS * men * goldPerManOf(state, f.rome);
      expect(reserve).toBeLessThan(RESERVE_DAYS * men * UPKEEP_PER_MAN.gold - 2);
      expect(only(decideOrders(realm(troop.gold + reserve + 1), world, f.rome), 'recruit')).toEqual(
        [order],
      );
      expect(only(decideOrders(realm(troop.gold + reserve - 1), world, f.rome), 'recruit')).toEqual(
        [],
      );
    });

    test("the player's realm is given no army by the AI, however large it grows", () => {
      const state = richRome();
      growRome(state, 2 * ADMIN_CITIES);
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores = { gold: 1e9, food: 1e9, manpower: 1e9 };
      expect(only(decideOrders(state, world, f.rome), 'recruit')).not.toEqual([]);
      expect(decideAll(state, world).filter((order) => order.faction === f.rome)).toEqual([]);
    });

    test('raises nothing when paying would take gold below the reserve', () => {
      const state = richRome();
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores.gold = 3000;
      expect(only(decide(state, f.rome), 'recruit')).toEqual([]);
    });
  });

  test('raises a mix of troops, and while no target is in its power they muster into the army waiting at the city', () => {
    let state = richRome();
    const rome = state.factions[f.rome];
    if (!rome) throw new Error('no Rome');
    rome.stores = { gold: 200_000, food: 200_000, manpower: 20_000 };
    declare(state, f.carthage, f.rome);
    setMen(state, f.citizenSpears, 50_000);
    const raised = new Set<string>();
    for (let day = 0; day < 60; day++) {
      const orders = decideOrders(state, world, f.rome);
      for (const order of orders) if (order.kind === 'recruit') raised.add(order.troop);
      const result = tick(state, orders, world);
      expect(result.rejected).toEqual([]);
      state = result.state;
    }
    expectConsistent(state);
    expect(raised.size).toBeGreaterThanOrEqual(4);
    const romanArmies = Object.values(state.armies).filter((a) => a.owner === f.rome);
    expect(romanArmies).toHaveLength(1);
    expect(romanArmies[0]?.formations.length).toBeGreaterThan(4);
  });

  describe('war', () => {
    test('declares war on the neighbour it is strong enough to beat', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 1500);
      expect(decide(state, f.rome)).toEqual([
        { kind: 'declareWar', faction: f.rome, against: f.syracusaeFaction },
      ]);
    });

    test('does not open a second front while its war with a strong enemy takes its strength', () => {
      const state = buildFixture();
      declare(state, f.carthage, f.rome);
      place(state, f.punicArmy, { x: 2229.9, y: 2865.1 });
      expect(kinds(decide(state, f.rome))).not.toContain('declareWar');
    });

    test('presses a rival great power that keeps to its homeland once its armies outweigh it twice', () => {
      const pressed = (punicMen: number) => {
        const state = buildFixture();
        setMen(state, f.hastati, 2000);
        setMen(state, f.citizenSpears, punicMen);
        declare(state, f.rome, f.syracusaeFaction);
        return only(decide(state, f.rome), 'declareWar');
      };
      expect(pressed(500)).toEqual([{ kind: 'declareWar', faction: f.rome, against: f.carthage }]);
      expect(pressed(1500)).toEqual([]);
    });

    test('does not count armies committed to an existing front again for pressure on a rival', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 2000);
      setMen(state, f.citizenSpears, 800);
      const minorArmy = addSecondRomanArmy(state);
      const minor = army(state, minorArmy);
      minor.owner = f.syracusaeFaction;
      declare(state, f.rome, f.syracusaeFaction);
      expect(only(decide(state, f.rome), 'declareWar')).toEqual([]);
      expectConsistent(state);
    });

    test.each(['absent', 'broken'])(
      'keeps a blockade force on an existing front whose field army is %s',
      (field) => {
        const state = buildFixture();
        setMen(state, f.hastati, 2000);
        setMen(state, f.citizenSpears, 800);
        declare(state, f.rome, f.syracusaeFaction);
        if (field === 'broken') {
          const minor = army(state, addSecondRomanArmy(state));
          minor.owner = f.syracusaeFaction;
          for (const id of minor.formations) {
            const formation = state.formations[id];
            if (!formation) throw new Error('no minor formation');
            formation.morale = 0;
          }
        }
        const undefended = structuredClone(state);
        city(undefended, f.syracusae).garrison = 0;
        expect(only(decide(state, f.rome), 'declareWar')).toEqual([]);
        expect(only(decide(undefended, f.rome), 'declareWar')).toEqual([
          { kind: 'declareWar', faction: f.rome, against: f.carthage },
        ]);
        expectConsistent(state);
        expectConsistent(undefended);
      },
    );

    test('declares nothing against a neighbour stronger than the threshold allows', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 200);
      setMen(state, f.equites, 50);
      expect(only(decide(state, f.rome), 'declareWar')).toEqual([]);
    });
  });

  describe('offence', () => {
    test('marches on an enemy city it can reach by land', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 2000);
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: CAPUA,
      });
    });

    test('sends two armies at Roma that neither beats a target alone at it as one army', () => {
      const state = buildFixture();
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      city(state, f.carthago).owner = f.syracusaeFaction;
      place(state, f.punicArmy, CAPUA);
      setMen(state, f.citizenSpears, 2000);
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores.gold = 0;
      const second = addSecondRomanArmy(state);
      const orders = decide(state, f.rome);
      expect(orders).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: CAPUA,
      });
      expect(orders).toContainEqual({
        kind: 'joinArmy',
        faction: f.rome,
        army: second,
        into: f.romanArmy,
      });
      const after = tick(state, orders, world);
      expect(after.rejected).toEqual([]);
      expect(after.state.armies[second as never]).toBeUndefined();
      expect(army(after.state, f.romanArmy).activity.kind).toBe('marching');
      expectConsistent(after.state);
    });

    test('keeps the march of an army whose join a join of another stance before it makes impossible', () => {
      const state = buildFixture();
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      city(state, f.capua).garrison = 4300;
      city(state, f.carthago).owner = f.syracusaeFaction;
      place(state, f.punicArmy, city(state, f.carthago).position);
      setMen(state, f.hastati, 1700);
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores.gold = 0;
      for (const [n, stance] of [
        [2, 'skirmishAndWithdraw'],
        [3, 'holdTheLine'],
      ] as const) {
        const id = `army-roman-${n}` as never;
        const spears = `formation-roman-${n}` as FormationId;
        state.formations[spears] = {
          id: spears,
          army: id,
          troop: 'spearmen',
          men: 2000,
          morale: 1,
        };
        state.armies[id] = { ...army(state, f.romanArmy), id, stance, formations: [spears] };
      }
      const orders = decide(state, f.rome);
      expect(orders.filter((order) => order.kind === 'joinArmy')).toHaveLength(1);
      const after = tick(state, orders, world);
      expect(after.rejected).toEqual([]);
      const romans = Object.values(after.state.armies).filter((a) => a.owner === f.rome);
      expect(romans.map((a) => a.activity.kind)).toEqual(['marching', 'marching']);
      expectConsistent(after.state);
    });

    test('takes two armies that win only together, as one army, from inland to their port, across the sea, and on to the target', () => {
      let state = buildFixture();
      declare(state, f.rome, f.syracusaeFaction);
      setMen(state, f.citizenSpears, 50_000);
      const rome = state.factions[f.rome];
      if (!rome) throw new Error('no Rome');
      rome.stores.gold = 0;
      const second = addSecondRomanArmy(state);
      place(state, f.romanArmy, CAPUA);
      place(state, second, CAPUA);
      const defenders = 'army-syracusan' as never;
      const spears = 'formation-syracusan' as FormationId;
      state.formations[spears] = {
        id: spears,
        army: defenders,
        troop: 'spearmen',
        men: 1800,
        morale: 1,
      };
      state.armies[defenders] = {
        id: defenders,
        owner: f.syracusaeFaction,
        name: 'Test Army',
        formations: [spears],
        stance: 'holdTheLine',
        generalSkill: 0,
        activity: { kind: 'idle', position: city(state, f.syracusae).position },
      };

      const romans: string[] = [f.romanArmy];
      const formations = [
        ...army(state, f.romanArmy).formations,
        ...army(state, second).formations,
      ];
      const embarked = new Set<string>();
      const reachedSyracusae = new Set<string>();
      for (let day = 0; day < 90 && reachedSyracusae.size < 2; day++) {
        const orders = decideOrders(state, world, f.rome);
        expect(orders).not.toContainEqual(expect.objectContaining({ kind: 'moveArmy', to: CAPUA }));
        const result = tick(state, orders, world);
        expect(result.rejected).toEqual([]);
        state = result.state;
        for (const id of romans) {
          const roman = state.armies[id as never];
          if (roman?.activity.kind === 'embarked') embarked.add(id);
          const at = roman && roman.activity.kind !== 'embarked' && roman.activity.position;
          if (at && Math.hypot(at.x - 2661.2, at.y - 2911.3) <= 25) reachedSyracusae.add(id);
        }
      }
      expectConsistent(state);
      expect([...embarked].sort()).toEqual([...romans].sort());
      expect([...reachedSyracusae].sort()).toEqual([...romans].sort());
      expect(state.armies[second as never]).toBeUndefined();
      expect([...army(state, f.romanArmy).formations].sort()).toEqual(formations.sort());
    });

    test('embarks at its port for an enemy city across the sea', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 2000);
      declare(state, f.rome, f.syracusaeFaction);
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'embark',
        faction: f.rome,
        army: f.romanArmy,
        to: f.syracusae,
      });
    });

    test('marches only on a city whose garrison it can blockade with men to spare', () => {
      const state = buildFixture();
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      expect(only(decide(state, f.rome), 'moveArmy')).not.toContainEqual(
        expect.objectContaining({ to: CAPUA }),
      );
      city(state, f.capua).garrison = 1000;
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: CAPUA,
      });
    });

    test('counts men, not strength, against the garrison it must blockade', () => {
      const state = buildFixture();
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      const hastati = state.formations[f.hastati];
      if (!hastati) throw new Error('no hastati');
      hastati.troop = 'heavyCavalry';
      setMen(state, f.hastati, 1400);
      setMen(state, f.equites, 200);
      expect(only(decide(state, f.rome), 'moveArmy')).not.toContainEqual(
        expect.objectContaining({ to: CAPUA }),
      );
    });

    test('leaves for its muster city a siege whose garrison outnumbers its besiegers, before the sallies wear them down', () => {
      const start = buildFixture();
      changeCityOwner(start, f.capua, f.carthage);
      setMen(start, f.hastati, 1200);
      declare(start, f.rome, f.carthage);
      place(start, f.romanArmy, { x: CAPUA.x - 3, y: CAPUA.y });
      const state = tick(start, [], world).state;
      expect(army(state, f.romanArmy).activity.kind).toBe('besieging');
      city(state, f.capua).garrison = 5000;
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: ROMA,
      });
    });

    test('turns back to guard its capital, from an enemy with the men to blockade it, an army marching to a port that is not on the way', () => {
      const state = newGame(world.map, { seed: 1, player: 'carthage' });
      city(state, f.roma).garrison = 100;
      const romans = Object.values(state.armies).find((a) => a.owner === f.rome);
      const punic = Object.values(state.armies).find((a) => a.owner === f.carthage);
      if (!romans || !punic) throw new Error('no armies');
      declare(state, f.carthage, f.rome);
      const roma = city(state, f.roma).position;
      const from = { x: roma.x + 35, y: roma.y };
      expect(
        startMarch(world, romans, from, city(state, 'ariminum' as CityId).position),
      ).toBeUndefined();
      punic.activity = { kind: 'idle', position: { x: roma.x - 10, y: roma.y } };
      expect(decideOrders(state, world, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: romans.id,
        to: roma,
      });
    });

    test('never sails for a landing whose march on to the target is longer than MAX_MARCH_DAYS', () => {
      const state = newGame(world.map, { seed: 1, player: 'carthage' });
      const router = createRouter(state, world, f.rome);
      const target = city(state, 'alexandria-arachosion' as CityId);
      const step = router.routeTo(city(state, f.roma).position, target)?.step;
      if (step?.kind !== 'embark') return expect(step).toBeUndefined();
      const harbour = world.harbours.get(step.to);
      expect(harbour && marchPath(world, harbour, target.position)).toBeInstanceOf(Array);
    });

    test('takes an army off a march longer than MAX_MARCH_DAYS that a save from before the limit holds', () => {
      const state = buildFixture();
      const path = landPath(world, ROMA, city(state, f.carthago).position);
      if (typeof path === 'string') throw new Error(path);
      expect(marchDays(ROMA, path)).toBeGreaterThan(MAX_MARCH_DAYS);
      army(state, f.romanArmy).activity = { kind: 'marching', position: ROMA, waypoints: path };
      const orders = decideOrders(state, world, f.rome);
      expect(orders).toContainEqual({ kind: 'halt', faction: f.rome, army: f.romanArmy });
      const after = tick(state, orders, world);
      expect(after.rejected).toEqual([]);
      const activity = army(after.state, f.romanArmy).activity;
      if (activity.kind === 'marching') {
        expect(marchDays(activity.position, activity.waypoints)).toBeLessThanOrEqual(
          MAX_MARCH_DAYS,
        );
      }
      expectConsistent(after.state);
    });

    test('takes a minor at peace off a march longer than MAX_MARCH_DAYS', () => {
      const state = buildFixture();
      const syracusae = city(state, f.syracusae).owner;
      army(state, f.punicArmy).owner = syracusae;
      const path = landPath(world, ROMA, city(state, f.carthago).position);
      if (typeof path === 'string') throw new Error(path);
      army(state, f.punicArmy).activity = { kind: 'marching', position: ROMA, waypoints: path };
      expect(decideOrders(state, world, syracusae)).toEqual([
        { kind: 'halt', faction: syracusae, army: f.punicArmy },
      ]);
    });

    test('never sets out on a march longer than MAX_MARCH_DAYS, such as round the sea from a failed siege overseas', () => {
      // Carthage's army besieges Capua, so Rome musters at Roma, 287 days from Carthago by land.
      const state = besieging(f.carthago, 1200);
      for (const order of decide(state, f.rome)) {
        if (order.kind !== 'moveArmy') continue;
        const from = army(state, order.army).activity;
        const at = from.kind === 'embarked' ? undefined : from.position;
        expect(at && marchPath(world, at, order.to)).toBeInstanceOf(Array);
      }
    });

    test('storms a city when the storm is near certain and cheap, and besieges a strong one', () => {
      const weak = besieging(f.syracusae);
      city(weak, f.syracusae).walls = 0;
      city(weak, f.syracusae).garrison = 300;
      expect(decide(weak, f.rome)).toContainEqual({
        kind: 'storm',
        faction: f.rome,
        city: f.syracusae,
      });
      const strong = besieging(f.carthago);
      expect(kinds(decide(strong, f.rome))).not.toContain('storm');
    });

    test('sacks a city it took while short of gold, enslaves it while short of men, else occupies it', () => {
      const fate = (gold: number, manpower: number) => {
        const state = buildFixture();
        const syracusae = city(state, f.syracusae);
        syracusae.owner = f.rome;
        syracusae.fellOn = state.day;
        place(state, f.romanArmy, syracusae.position);
        const rome = state.factions[f.rome];
        if (!rome) throw new Error('no Rome');
        rome.stores = { gold, food: 5000, manpower };
        return decide(state, f.rome).filter((o) => o.kind === 'sack' || o.kind === 'enslave');
      };
      expect(kinds(fate(100, 5000))).toEqual(['sack']);
      expect(kinds(fate(5000, 200))).toEqual(['enslave']);
      expect(fate(5000, 5000)).toEqual([]);
    });
  });

  describe('defence', () => {
    test('marches to relieve its besieged city when it is the stronger', () => {
      const state = capuaBesieged(500);
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: CAPUA,
      });
    });

    test('leaves a siege by a stronger army alone', () => {
      const state = capuaBesieged(6000);
      expect(only(decide(state, f.rome), 'moveArmy')).not.toContainEqual(
        expect.objectContaining({ to: CAPUA }),
      );
    });

    test('retreats from a battle it is losing and fights one it is winning', () => {
      const battle = (punicMen: number) => {
        const state = buildFixture();
        declare(state, f.carthage, f.rome);
        place(state, f.romanArmy, BETWEEN);
        place(state, f.punicArmy, { x: BETWEEN.x + 5, y: BETWEEN.y });
        setMen(state, f.citizenSpears, punicMen);
        const fighting = tick(state, [], world).state;
        expect(army(fighting, f.romanArmy).activity.kind).toBe('inBattle');
        return kinds(decide(fighting, f.rome));
      };
      expect(battle(3000)).toContain('retreat');
      expect(battle(1000)).not.toContain('retreat');
    });

    test('holds a battle at its own walls that it would retreat from in the field, counting the garrison beside it', () => {
      const battle = (at: { x: number; y: number }) => {
        const state = buildFixture();
        declare(state, f.carthage, f.rome);
        place(state, f.romanArmy, at);
        place(state, f.punicArmy, { x: at.x + 5, y: at.y });
        setMen(state, f.hastati, 800);
        setMen(state, f.equites, 1);
        setMen(state, f.citizenSpears, 3000);
        const fighting = tick(state, [], world).state;
        expect(army(fighting, f.romanArmy).activity.kind).toBe('inBattle');
        return kinds(decide(fighting, f.rome));
      };
      expect(battle(BETWEEN)).toContain('retreat');
      expect(battle(ROMA)).not.toContain('retreat');
    });

    test('keeps an army at the capital while an enemy army marches near it', () => {
      const state = buildFixture();
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      place(state, f.punicArmy, BETWEEN);
      army(state, f.punicArmy).activity = {
        kind: 'marching',
        position: { x: ROMA.x + 60, y: ROMA.y },
        waypoints: [ROMA],
      };
      expect(kinds(decide(state, f.rome))).not.toContain('moveArmy');
    });

    test('sends an army home to the capital when an enemy army with the men to blockade it comes near it', () => {
      const state = buildFixture();
      city(state, f.roma).garrison = 100;
      declare(state, f.rome, f.carthage);
      place(state, f.romanArmy, BETWEEN);
      army(state, f.punicArmy).activity = {
        kind: 'marching',
        position: { x: ROMA.x - 40, y: ROMA.y + 20 },
        waypoints: [ROMA],
      };
      expect(decide(state, f.rome)).toContainEqual({
        kind: 'moveArmy',
        faction: f.rome,
        army: f.romanArmy,
        to: ROMA,
      });
    });
  });

  describe('each order once', () => {
    test('gives no new order to an army already marching to its target', () => {
      const state = buildFixture();
      setMen(state, f.hastati, 2000);
      declare(state, f.rome, f.carthage);
      city(state, f.capua).owner = f.carthage;
      const marching = tick(state, decideOrders(state, world, f.rome), world).state;
      expect(army(marching, f.romanArmy).activity.kind).toBe('marching');
      expect(decide(marching, f.rome)).toEqual([]);
    });

    test('gives no order to an army that besieges, and decides again once the siege ends', () => {
      const state = besieging(f.carthago);
      expect(decide(state, f.rome)).toEqual([]);
      const captured = besieging(f.carthago);
      const carthago = city(captured, f.carthago);
      carthago.owner = f.rome;
      for (const siege of Object.values(captured.sieges)) removeRecord(captured.sieges, siege.id);
      place(captured, f.romanArmy, carthago.position);
      city(captured, f.capua).owner = f.carthage;
      expect(decide(captured, f.rome)).toContainEqual(
        expect.objectContaining({ army: f.romanArmy }),
      );
    });
  });
});

describe('a minor', () => {
  function syracusaeAtWar(): GameState {
    const state = buildFixture();
    declare(state, f.rome, f.syracusaeFaction);
    const minor = state.factions[f.syracusaeFaction];
    if (!minor) throw new Error('no Syracusae');
    const balance = dailyBalances(state).get(f.syracusaeFaction);
    if (!balance) throw new Error('no balance for Syracusae');
    const deficit = (store: 'gold' | 'food') => 500 * UPKEEP_PER_MAN[store] - balance[store];
    minor.stores = {
      gold: 900 + deficit('gold') * MINOR_DEFICIT_DAYS,
      food: deficit('food') * MINOR_DEFICIT_DAYS,
      manpower: 500,
    };
    return state;
  }

  test('gives no orders at peace and never declares war', () => {
    const state = buildFixture();
    const minor = state.factions[f.syracusaeFaction];
    if (!minor) throw new Error('no Syracusae');
    minor.stores = { gold: 100_000, food: 100_000, manpower: 100_000 };
    expect(decide(state, f.syracusaeFaction)).toEqual([]);
  });

  test('at war, raises its cheapest troop when gold covers the cost and gold and food a year of the deficit', () => {
    const state = syracusaeAtWar();
    expect(decide(state, f.syracusaeFaction)).toEqual([
      { kind: 'recruit', faction: f.syracusaeFaction, city: f.syracusae, troop: 'skirmishers' },
    ]);
    const minor = state.factions[f.syracusaeFaction];
    if (!minor) throw new Error('no Syracusae');
    minor.stores.gold -= 1;
    expect(decide(state, f.syracusaeFaction)).toEqual([]);
    minor.stores.gold += 1;
    minor.stores.food -= 1;
    expect(decide(state, f.syracusaeFaction)).toEqual([]);
  });

  test('at war, brings an army that stands away back to its city once it has rested', () => {
    const state = syracusaeAtWar();
    const minor = state.factions[f.syracusaeFaction];
    if (minor) minor.stores.gold = 0;
    const id = 'army-syracusan' as never;
    state.armies[id] = {
      id,
      owner: f.syracusaeFaction,
      name: 'Test Army',
      formations: [f.citizenSpears],
      stance: 'holdTheLine',
      generalSkill: 0,
      activity: { kind: 'idle', position: { x: 2600, y: 2900 } },
    };
    const punic = army(state, f.punicArmy);
    punic.formations = [];
    const spears = state.formations[f.citizenSpears];
    if (spears) spears.army = id;
    removeRecord(state.armies, f.punicArmy);
    const homeward = {
      kind: 'moveArmy',
      faction: f.syracusaeFaction,
      army: id,
      to: { x: 2661.2, y: 2911.3 },
    } as const;
    expect(decide(state, f.syracusaeFaction)).toEqual([homeward]);

    if (spears) spears.morale = MARCH_MORALE - 0.05;
    expect(decide(state, f.syracusaeFaction)).toEqual([]);
    if (spears) spears.morale = MARCH_MORALE;
    expect(decide(state, f.syracusaeFaction)).toEqual([homeward]);
  });
});

/** A second Roman army as strong as the first, standing beside it. */
function addSecondRomanArmy(state: GameState): string {
  const second = 'army-roman-2' as never;
  const spears = 'formation-second-spears' as FormationId;
  state.formations[spears] = { id: spears, army: second, troop: 'spearmen', men: 1200, morale: 1 };
  const horse = 'formation-second-horse' as FormationId;
  state.formations[horse] = { id: horse, army: second, troop: 'lightCavalry', men: 300, morale: 1 };
  state.armies[second] = { ...army(state, f.romanArmy), id: second, formations: [spears, horse] };
  return second;
}

/**
 * Rome's army, its spearmen this many, besieges the city, which Carthage or Syracusae
 * holds, and Rome is at war with its owner.
 */
function besieging(target: CityId, spearmen = 4000): GameState {
  const state = buildFixture();
  setMen(state, f.hastati, spearmen);
  const owner = city(state, target).owner;
  declare(state, f.rome, owner);
  place(state, f.romanArmy, city(state, target).position);
  if (owner === f.carthage) place(state, f.punicArmy, CAPUA);
  const besieged = tick(state, [], world).state;
  expect(army(besieged, f.romanArmy).activity.kind).toBe('besieging');
  return besieged;
}

/** Carthage's army of this many men besieges Capua while Rome's army stands at Roma. */
function capuaBesieged(men: number): GameState {
  const state = buildFixture();
  declare(state, f.carthage, f.rome);
  setMen(state, f.citizenSpears, men);
  place(state, f.punicArmy, { x: CAPUA.x + 3, y: CAPUA.y });
  const besieged = tick(state, [], world).state;
  expect(army(besieged, f.punicArmy).activity.kind).toBe('besieging');
  return besieged;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

describe('a way home from overseas', () => {
  test('an army beaten overseas on a shore with no port of its owner sails home and marches on to its city', () => {
    let state = buildFixture();
    armyOf(state, f.romanArmy).activity = { kind: 'idle', position: { x: 2225, y: 2960 } };
    const orders = decideOrders(state, world, f.rome);
    expect(orders).toContainEqual(
      expect.objectContaining({ kind: 'embark', army: f.romanArmy, to: f.roma }),
    );
    for (let day = 0; day < 120; day++) {
      const army = armyOf(state, f.romanArmy);
      if (army.activity.kind === 'idle' && day > 0) break;
      state = tick(state, day === 0 ? orders : [], world).state as GameState;
    }
    expect(armyOf(state, f.romanArmy).activity).toEqual({ kind: 'idle', position: ROMA });
    expectConsistent(state);
  });

  test('a stranded army whose owner holds no port lands at a port of another and marches on to its own city', () => {
    const state = buildFixture();
    changeCityOwner(state, f.roma, f.syracusaeFaction);
    armyOf(state, f.romanArmy).activity = {
      kind: 'idle',
      position: { ...(world.harbours.get(f.syracusae) as MapPoint) },
    };
    const capua = state.cities[f.capua]?.position;
    expect(decideOrders(state, world, f.rome)).toContainEqual(
      expect.objectContaining({ kind: 'embark', army: f.romanArmy, to: f.roma, then: capua }),
    );
  });
});

function armyOf(state: GameState, id: ArmyId) {
  const army = state.armies[id];
  if (!army) throw new Error(`no army ${id}`);
  return army;
}
