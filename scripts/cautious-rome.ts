import { BUILD_PAYBACK_YEARS, buildingWorth } from '../src/sim/ai/build.ts';
import { reserveOf, sorted, strengthOf } from '../src/sim/ai/situation.ts';
import { ATTACK_ODDS, GARRISON_ODDS } from '../src/sim/ai/thresholds.ts';
import { factionName } from '../src/app/names.ts';
import { buildRefusal } from '../src/sim/buildings/build.ts';
import { BUILDING_KINDS, BUILDINGS, type BuildingKind } from '../src/sim/buildings/buildings.ts';
import { readFileSync } from 'node:fs';
import { decideAll } from '../src/sim/ai/decide.ts';
import type { ArmyId, CityId, FactionId, TradeRouteId } from '../src/sim/ids.ts';
import { parseMap } from '../src/sim/map.ts';
import { newGame } from '../src/sim/new-game.ts';
import { executeOrder, type Order } from '../src/sim/orders/orders.ts';
import type { DayEvent } from '../src/sim/events.ts';
import type { GameState } from '../src/sim/state/game-state.ts';
import { adminShareOf, menOf } from '../src/sim/systems/economy.ts';
import { tick } from '../src/sim/tick.ts';
import * as routes from '../src/sim/trade/routes.ts';
import { areAtWar } from '../src/sim/wars.ts';
import { distance } from '../src/sim/world/find-path.ts';
import { buildWorld, type World } from '../src/sim/world/world.ts';
import { declarationNews, menDesertIfRaised, threatNewsOfDay } from '../src/app/threat-news.ts';
import { foodCapNewsOfDay } from '../src/app/food-cap.ts';
import { canalSite } from '../src/ui/recruit-forecast.ts';
import { GUARD_GOLD, guardRefusal, hireGuards } from '../src/sim/guards.ts';
import { warReadiness } from '../src/sim/ai/war.ts';
import { THREAT_WARN } from '../src/app/threat-news.ts';
import { alertsOfDay, sightingsOfDay, THREAT_KM, type Alert } from '../src/app/alerts.ts';
import { sightOf } from '../src/sim/sight.ts';
import { SIEGE_DISTANCE } from '../src/sim/systems/sieges.ts';
import { cityHolds, dangerOf, holdingDays, reliefWithin } from '../src/app/city-danger.ts';

/** The `warned` guards play hires until no great power stands at this share of what it needs. */
const THREAT_CLEAR = 0.6;
import { WAR_REACH_KM } from '../src/sim/ai/thresholds.ts';
import { limitsOf } from '../src/sim/systems/economy.ts';
import { homeCapital } from '../src/sim/ai/situation.ts';
import { NOTICE_DAYS, NOTICE_SHARE } from '../src/sim/ai/thresholds.ts';
import { TROOPS, troopsFor, type Troop } from '../src/sim/troops.ts';
import { peaceAnswer, peaceWish, warDamage } from '../src/sim/ai/peace.ts';
import { GOLD_STEP, OFFER_GAP_DAYS } from '../src/sim/ai/thresholds.ts';
import { standingOffer } from '../src/sim/peace/offer.ts';
import { warStanding } from '../src/sim/peace/standing.ts';
import { AS_THINGS_STAND, GOLD_PER_POINT } from '../src/sim/peace/terms.ts';
import type { PeaceTerms } from '../src/sim/state/peace.ts';
import { warKey } from '../src/sim/state/war.ts';

export const map = parseMap(
  JSON.parse(readFileSync(new URL('../data/map/map.json', import.meta.url), 'utf8')),
);
export const world: World = buildWorld(map);
export const rome = 'rome' as FactionId;
const MODES = ['land', 'sea'] as const;
const IMPROVE_PAYBACK_DAYS = 3 * 365;
const TRADE_FLOOR = 600;
const GUARD_CHECK_DAYS = 45;
/** The gold the `prepares` Rome keeps when it raises troops in answer to a warning. */
const PREPARED_FLOOR = 2000;
/** How far over the least the AI's landing needs the `prepares` Rome keeps at its capital, as the power still grows. */
const KEEP_MARGIN = 1.2;

/** A city to hire at tomorrow: until no great power stands at THREAT_CLEAR there, or until it is full. */
interface Threat {
  city: CityId;
  until: 'calm' | 'full' | 'three' | 'enough';
}

/**
 * How the cautious Rome hires guards. `monthly` is #80's measure: a band a month at the
 * last warned city or the capital while gold after it stays at half its limit. `every` is
 * the seventh play-through's way: at each 45-day check, a band at every city a warning has
 * named that has room, while the gold after it stays at a quarter of its limit; the tester's
 * gold never ran low. `warned` reads the threat: the day after a warning names a city, and at
 * each check where a great power stands at THREAT_WARN, it hires at that power's front until no
 * great power stands at THREAT_CLEAR there, keeping the same quarter of its limit; the day after a great power declares, it fills
 * each of Rome's cities in that power's reach, nearest first. `war` is the seventh
 * play-through's Ariminum: three bands at Rome's city nearest a great power the day after
 * it declares, and none at peace. `enough` answers a warning as it advises: the day after it
 * names a city, it hires there until no great power stands at NOTICE_SHARE of what it needs
 * there, with all the gold it has, since war is what it buys off.
 */
export type GuardPlay = 'never' | 'monthly' | 'every' | 'warned' | 'war' | 'enough';

export interface CautiousDay {
  before: GameState;
  after: GameState;
  events: readonly DayEvent[];
  /** Rome's orders the rules took today, its trade and the AI's spending for it alike. */
  accepted: readonly Order[];
  /** Of those, the orders it gave in answer to a warning or a war: the troop and the guards. */
  answered: readonly Order[];
  /** The city of Rome's the last warning or declaration named, if any. */
  front: CityId | undefined;
}

/**
 * The cautious Rome of `scripts/sim/trade-judge.ts --heed --improve`: every faction plays
 * the AI, Rome included, except Rome's trade, which accepts every invitation the AI would,
 * opens its best route by return per gold monthly, improves the route that repays soonest
 * with no route to open, skips a partner at war or a besieged end, and declares no war on
 * a partner whose routes have not repaid. With `peaceful`, Rome declares no war at all,
 * as the tester's cautious Rome did. `guards` picks how it hires guards (`GuardPlay`). Unlike trade-judge, a war Rome holds back does not
 * also hold back its trade that month. Plays until the years are out or Rome falls.
 */
export function playCautiousRome(
  seed: number,
  years: number,
  onDay: (day: CautiousDay) => void,
  {
    peaceful = false,
    guards = 'never',
    answer = false,
    follows = false,
    climbs = true,
    fights = false,
    prepares = false,
    builds,
    drops = [],
    forbid = [],
    start,
    orders: rule = (orders) => orders,
  }: {
    peaceful?: boolean;
    guards?: GuardPlay;
    answer?: boolean;
    /**
     * Whether the answer follows the advice it is given: no answer to a line that advises
     * nothing, as a warning that ran the game on; no troop when the line says the men in training
     * will come, or names a band of guards; and no troop that the realm's food cannot feed, as
     * the recruit card reckons it, so the guards alone answer. False answers every line with
     * the cheapest troop it can afford, as the answering Romes did before.
     */
    follows?: boolean;
    /** Whether a power that climbs THREAT_SPARE_RISE points above its last stop stops the game again (`threatNewsOfDay`); false plays the rule before it. */
    climbs?: boolean;
    /**
     * Whether Rome fights back once at war: the answer to a warning no longer holds its
     * armies at the city it named, so the AI's own war moves stand, which meet an enemy army
     * idle in the field at ATTACK_ODDS and relieve a besieged city at RELIEF_ODDS; and in a
     * war it is losing (`warDamage`), it offers peace on the least the enemy would take
     * (`peaceWhenLosing`). False holds its armies through a war as before.
     */
    fights?: boolean;
    /**
     * Whether Rome prepares as the eighteenth play-through's tester did: at each warning it raises
     * the dearest troop its food and gold allow, as many as they allow down to PREPARED_FLOOR gold, beside
     * the guards and the march to the named city, and on the day a line names what feeds more
     * men (the food-cap line, or a warning whose troop would desert) it builds it when it can.
     * When a line says a power can also sail, it keeps at its capital, through the notice and the
     * war, the armies nearest it until the power's armies, landed together, could not take it
     * (`keptAtCapital`), and sends the rest to the city the line names. It relieves its other
     * cities as their siege lines advise (`reliefFor`).
     */
    prepares?: boolean;
    /** Rome's building orders for the day, in place of the AI's. */
    builds?: (state: GameState) => Order[];
    /** Kinds of Rome's AI orders it does not give, such as `recruit` for a ruler who raises men only to answer a warning. */
    drops?: readonly Order['kind'][];
    /** Buildings Rome's AI does not order, such as every second level and great work for a ruler who builds first levels only. */
    forbid?: readonly BuildingKind[];
    /** The game to play from, in place of a new game of the seed. */
    start?: GameState;
    /** Rewrites the day's orders before the tick, to try another rule for Rome. */
    orders?: (orders: Order[], state: GameState) => Order[];
  } = {},
): GameState {
  const told = new Set<string>();
  let answering: { city: CityId; until: number; raise: boolean } | undefined;
  let warnedAt: CityId | undefined;
  /** The city of Rome's the last warning or declaration named. */
  let front: CityId | undefined;
  const named = new Set<CityId>();
  let threatened: Threat[] = [];
  let feed: Order | undefined;
  /** The powers a line said can also sail, and the day Rome's heed of it ends unless they are at war with it. */
  const sailing = new Map<FactionId, number>();
  /** The armies the `prepares` Rome sends to relieve a besieged city, and the city, until its siege ends. */
  const relief = new Map<ArmyId, CityId>();
  /** What the `prepares` Rome does for a besieged city its armies are too few to relieve (`reliefFor`). */
  const heed: Heed = { raise: undefined, peace: new Set() };
  /** The enemy armies a sighting named on their way to Rome's capital. */
  const onCapital = new Set<ArmyId>();
  let state: GameState = start ?? newGame(map, { seed, player: 'rome' });
  const ledger = new Map<TradeRouteId, { paid: number; received: number; deliveries: number }>();
  for (let day = 0; day < years * 365; day++) {
    const ai = decideAll(state, world, []);
    const owing = (faction: FactionId) =>
      [...ledger].some(([id, entry]) => {
        const route = state.tradeRoutes[id];
        const other = route?.owner === rome ? route.partner : route?.owner;
        return other === faction && entry.received < entry.paid;
      });
    const held = (o: Order) =>
      o.faction === rome && o.kind === 'declareWar' && (peaceful || owing(o.against));
    const orders: Order[] = ai.filter(
      (o) =>
        !held(o) &&
        !(o.faction === rome && ((builds && o.kind === 'build') || drops.includes(o.kind))) &&
        !(o.faction === rome && o.kind === 'build' && forbid.includes(o.building)) &&
        (o.faction !== rome ||
          !['openTrade', 'acceptTrade', 'closeTrade', 'improveTrade'].includes(o.kind)),
    );
    const trade = tradeOrders(
      state,
      ai.filter((o) => o.faction === rome && !held(o)),
    );
    if (answering && state.day >= answering.until) answering = undefined;
    const enemies = fights ? enemiesOf(state) : [];
    const fighting = enemies.length > 0;
    // The heed lasts the notice's days, and on while the power stays at war or on notice.
    for (const [power, until] of sailing)
      if (
        state.day >= until &&
        !areAtWar(state, power, rome) &&
        (warReadiness(state, world, power, rome)?.readiness ?? 0) < NOTICE_SHARE
      )
        sailing.delete(power);
    for (const [army, city] of relief) {
      const kind = state.armies[army]?.activity.kind;
      const away = kind !== 'idle' && kind !== 'marching' && kind !== 'inBattle';
      if (away || state.cities[city]?.owner !== rome || !stillBesieged(state, city))
        relief.delete(army);
    }
    for (const city of heed.peace)
      if (state.cities[city]?.owner !== rome || !stillBesieged(state, city))
        heed.peace.delete(city);
    const relievers = new Set(relief.keys());
    const kept = keptAtCapital(state, [...sailing.keys()]);
    const answers = [
      ...(answering
        ? answerOrders(state, answering.city, answering.raise, follows, prepares, kept)
        : []
      ).filter((order) => !fighting || !MOVES.has(order.kind)),
      // A siege line that says the relief is too few has Rome raise men as a warning's answer does.
      ...(heed.raise && !answering?.raise
        ? answerOrders(state, heed.raise, true, follows, prepares, kept).filter(
            (order) => order.kind === 'recruit',
          )
        : []),
      // While the answer holds every army at the warned city, it sends the kept ones home itself.
      ...(fighting || !answering ? keepOrders(state, kept) : []),
    ];
    if (answering) answering.raise = false;
    heed.raise = undefined;
    // The reader plans its hires on the day as the answer and the trade before them leave it.
    const earlier = [...answers, ...trade];
    const hires =
      guards === 'monthly' && trade.length === 0
        ? guardOrders(state, warnedAt)
        : guards === 'every' && state.day % GUARD_CHECK_DAYS === 0
          ? hiresAt(state, [...named].reverse(), guardFloor(state))
          : guards === 'war' || guards === 'enough'
            ? readerHires(state, threatened, earlier)
            : guards === 'warned'
              ? readerHires(
                  state,
                  [...threatened, ...(state.day % GUARD_CHECK_DAYS === 0 ? nearWar(state) : [])],
                  earlier,
                )
              : [];
    threatened = [];
    orders.unshift(...trade, ...hires, ...(builds?.(state) ?? []), ...(feed ? [feed] : []));
    feed = undefined;
    // Every army of Rome is held at the warned city, and every army kept at the capital there, so no order of the AI moves one away.
    for (let i = orders.length - 1; i >= 0; i--) {
      const order = orders[i];
      if (!order || order.faction !== rome || !MOVES.has(order.kind)) continue;
      if ((answering && !fighting) || ('army' in order && kept.has(order.army)))
        orders.splice(i, 1);
    }
    // A relieving army marches on whatever the answer or Rome's own AI would have it do.
    for (let i = orders.length - 1; i >= 0; i--) {
      const order = orders[i];
      if (order?.faction === rome && 'army' in order && relievers.has(order.army))
        if (order.kind === 'moveArmy' || order.kind === 'halt' || order.kind === 'embark')
          orders.splice(i, 1);
    }
    orders.unshift(
      ...answers.filter((order) => !('army' in order && relievers.has(order.army))),
      ...[...relief].flatMap(([id, city]) => {
        const army = state.armies[id];
        const at = state.cities[city];
        const order = army && at && moveTo(army, at.position);
        return order ? [order] : [];
      }),
    );
    const seeking = new Set([...heed.peace].flatMap((city) => besiegersOf(state, city)));
    const offer = enemies
      .map((enemy) => peaceWhenLosing(state, enemy, seeking.has(enemy)))
      .find((o) => o);
    if (offer) {
      // One offer a war a day: Rome's own, in place of any the AI would make for it.
      const ai = orders.findIndex(
        (o) => o.faction === rome && o.kind === 'offerPeace' && o.to === offer.to,
      );
      if (ai >= 0) orders.splice(ai, 1);
      orders.unshift(offer);
    }
    // Gold offered for peace stays in the treasury until the enemy answers, or the offer fails for want of it.
    if (fights && (pledged(offer) > 0 || enemies.some((enemy) => pledgedTo(state, enemy) > 0)))
      for (let i = orders.length - 1; i >= 0; i--) {
        const order = orders[i];
        if (order && order.faction === rome && SPENDS.has(order.kind)) orders.splice(i, 1);
      }
    const before = new Set(Object.keys(state.tradeRoutes));
    const played = rule(orders, state);
    const { state: next, rejected, events } = tick(state, played, world);
    const accepted = played.filter(
      (o) => o.faction === rome && !rejected.some((r) => r.order === o),
    );
    for (const order of accepted) {
      if (order.kind === 'acceptTrade' && next.tradeRoutes[order.route]?.status === 'running')
        ledger.set(order.route, { paid: 0, received: 0, deliveries: 0 });
      const entry = order.kind === 'improveTrade' ? ledger.get(order.route) : undefined;
      const route = order.kind === 'improveTrade' ? state.tradeRoutes[order.route] : undefined;
      const cost = route && routes.improvementCost(route);
      if (entry && cost) entry.paid += cost;
    }
    for (const route of Object.values(next.tradeRoutes)) {
      if (before.has(route.id) || route.owner !== rome || route.status !== 'running') continue;
      if (accepted.some((o) => o.kind === 'openTrade'))
        ledger.set(route.id, { paid: route.cost, received: 0, deliveries: 0 });
    }
    for (const route of Object.values(next.tradeRoutes))
      if (
        route.status === 'running' &&
        (route.owner === rome || route.partner === rome) &&
        !ledger.has(route.id)
      )
        ledger.set(route.id, { paid: 0, received: 0, deliveries: route.deliveries });
    for (const [id, entry] of ledger) {
      const route = next.tradeRoutes[id];
      if (route && route.deliveries > entry.deliveries) {
        const ends = Number(route.owner === rome) + Number(route.partner === rome);
        entry.received +=
          (route.deliveries - entry.deliveries) *
          routes.routeRate(route) *
          route.days *
          adminShareOf(next, rome) *
          ends;
        entry.deliveries = route.deliveries;
      }
      if (!route || (route.owner !== rome && route.partner !== rome)) ledger.delete(id);
    }
    const news = threatNewsOfDay(state, next, world, told, undefined, true, climbs);
    if (prepares) {
      const line = foodCapNewsOfDay(state, next, world, told, news);
      for (const key of line.told) told.add(key);
      const fix = canalSite(next, undefined);
      if (
        fix &&
        [...line.alerts, ...news].some((alert) => alert.text.includes(BUILDINGS[fix.kind].name))
      )
        feed = { kind: 'build', faction: rome, city: fix.city.id, building: fix.kind };
    }
    for (const alert of news) {
      if (prepares)
        for (const power of Object.values(next.factions))
          if (alert.text.includes(`${factionName(next, power.id)} can also sail: `))
            sailing.set(power.id, next.day + NOTICE_DAYS);
      // The end of a war that held a power back advises nothing; a climb it brings stops the game itself.
      if (alert.kind === 'heldWarEnded') continue;
      // A warning that ran the game on names nothing new to do.
      if (follows && alert.kind === 'warThreat' && !alert.pause) continue;
      const at = alert.focus?.at;
      warnedAt = Object.values(next.cities).find(
        (city) => at && city.owner === rome && city.position.x === at.x && city.position.y === at.y,
      )?.id;
      if (answer)
        answering = {
          city: warnedAt ?? homeCapital(next, world, rome)?.id ?? ('roma' as CityId),
          until: next.day + NOTICE_DAYS,
          raise:
            !follows ||
            prepares ||
            (alert.kind === 'warThreat' && !/ in training muster (on|by) /.test(alert.text)),
        };
      front = warnedAt ?? front;
      if (warnedAt) {
        named.delete(warnedAt);
        named.add(warnedAt);
        if (guards === 'warned') threatened.push({ city: warnedAt, until: 'calm' });
        if (guards === 'enough') threatened.push({ city: warnedAt, until: 'enough' });
      }
    }
    if (prepares) reliefFor(state, next, events, told, relief, onCapital, heed);
    for (const event of events) {
      if (event.kind !== 'warDeclared' || event.against !== rome) continue;
      if (next.factions[event.by]?.kind !== 'greatPower') continue;
      const declared = declarationNews(state, next, world, event.by);
      if (prepares && declared.text.includes(' can also sail: '))
        sailing.set(event.by, next.day + NOTICE_DAYS);
      const at = declared.at;
      front =
        Object.values(next.cities).find(
          (city) =>
            at && city.owner === rome && city.position.x === at.x && city.position.y === at.y,
        )?.id ?? front;
      const reach = inReach(next, event.by);
      if (guards === 'war' && reach[0]) threatened.push({ city: reach[0], until: 'three' });
      if (guards === 'warned') for (const city of reach) threatened.push({ city, until: 'full' });
    }
    const given = new Set<Order>([...answers, ...hires]);
    onDay({
      before: state,
      after: next,
      events,
      accepted,
      answered: accepted.filter((order) => given.has(order)),
      front,
    });
    state = next;
    if (state.factions[rome]?.defeatedOn !== null) break;
  }
  return state;
}

/**
 * The building that pays back soonest in the city, within BUILD_PAYBACK_YEARS, among those
 * it could start with `gold`: what the panel puts first and the news names.
 */
export function suggested(
  state: GameState,
  city: GameState['cities'][CityId] | undefined,
  gold: number,
) {
  let best: { kind: BuildingKind; payback: number } | undefined;
  if (!city || city.construction) return undefined;
  for (const kind of BUILDING_KINDS) {
    if (BUILDINGS[kind].gold > gold || buildRefusal(state, city, kind)) continue;
    const worth = buildingWorth(state, city, kind);
    const payback = worth > 0 ? BUILDINGS[kind].gold / worth / 365 : Infinity;
    if (payback <= BUILD_PAYBACK_YEARS && (!best || payback < best.payback))
      best = { kind, payback };
  }
  return best;
}

/**
 * The player who builds as the panel suggests: in each of Rome's cities with nothing at
 * work, the building that repays soonest, while the gold after it stays above the AI's
 * reserve for Rome's men.
 */
export function panelBuilds(state: GameState): Order[] {
  let gold = (state.factions[rome]?.stores.gold ?? 0) - reserveOf(state, rome, 'gold');
  const orders: Order[] = [];
  for (const city of sorted(state.cities)) {
    if (city.owner !== rome) continue;
    const best = suggested(state, state.cities[city.id], gold);
    if (!best) continue;
    gold -= BUILDINGS[best.kind].gold;
    orders.push({ kind: 'build', faction: rome, city: city.id, building: best.kind });
  }
  return orders;
}

/** The powers a warning names: one, or several in a line that folds one day's warnings. */
export function warnedPowers(text: string): string[] {
  const told = text.replace(/^The [\d,]+ guards at .+? no longer count\. /, '');
  return (told.split(/ could soon| still stands near war| has climbed to/)[0] ?? '').split(
    /, | and /,
  );
}

/** The orders that move an army, which an answering Rome gives only its own way. */
const MOVES = new Set<Order['kind']>(['moveArmy', 'halt', 'embark', 'retreat']);

/** The orders that take gold from the treasury. */
const SPENDS = new Set<Order['kind']>([
  'build',
  'hireGuards',
  'improveTrade',
  'openTrade',
  'acceptTrade',
  'recruit',
  'study',
]);

/** The gold Rome pays in the offer, 0 for none. */
const pledged = (offer: Order | undefined) =>
  offer?.kind === 'offerPeace' && offer.terms.kind === 'payment' && offer.terms.payer === rome
    ? offer.terms.gold
    : 0;

/** The gold Rome's offer of peace to the enemy that waits for its answer pays, 0 for none. */
function pledgedTo(state: GameState, enemy: FactionId): number {
  const offer = standingOffer(state, rome, enemy);
  return offer?.from === rome && offer.terms.kind === 'payment' && offer.terms.payer === rome
    ? offer.terms.gold
    : 0;
}

/** The factions at war with Rome, by id. */
function enemiesOf(state: GameState): FactionId[] {
  return Object.keys(state.factions)
    .sort()
    .filter((id) => id !== rome && areAtWar(state, id as FactionId, rome)) as FactionId[];
}

/**
 * Rome's offer of peace in a war it is losing by `warDamage`, as the AI reckons a loss, or,
 * with `sought`, in any war, as a siege line that says its relief is too few advises: peace
 * as things stand when the enemy would take it, else the least gold it would take, in steps of
 * GOLD_STEP, up to what Rome has not already offered another enemy, and never a city. None while an offer waits, within
 * OFFER_GAP_DAYS of the last, or before the enemy talks of peace.
 */
function peaceWhenLosing(
  state: GameState,
  enemy: FactionId,
  sought = false,
): Extract<Order, { kind: 'offerPeace' }> | undefined {
  const war = state.wars[warKey(rome, enemy)];
  if (!war || standingOffer(state, rome, enemy)) return undefined;
  if (war.offeredOn !== null && state.day - war.offeredOn < OFFER_GAP_DAYS) return undefined;
  const standing = warStanding(state, rome, enemy);
  if (!standing || !(sought || warDamage(state, standing).losing)) return undefined;
  const wish = peaceWish(state, enemy, rome);
  if (!wish || wish.talksFrom !== undefined) return undefined;
  // Gold already promised to another enemy is not Rome's to offer again.
  const promised = enemiesOf(state)
    .filter((other) => other !== enemy)
    .reduce((sum, other) => sum + pledgedTo(state, other), 0);
  const purse =
    Math.floor(Math.max(0, (state.factions[rome]?.stores.gold ?? 0) - promised) / GOLD_STEP) *
    GOLD_STEP;
  const least = Math.max(0, Math.ceil((-wish.wish * GOLD_PER_POINT) / GOLD_STEP) * GOLD_STEP);
  // The enemy's wish already prices every reason; the steps above it only meet its rounding.
  for (let gold = least; gold <= Math.min(purse, least + 10 * GOLD_STEP); gold += GOLD_STEP) {
    const terms: PeaceTerms =
      gold === 0 ? AS_THINGS_STAND : { kind: 'payment', payer: rome, gold, cities: [] };
    if (peaceAnswer(state, enemy, rome, terms)?.accepts)
      return { kind: 'offerPeace', faction: rome, to: enemy, terms };
  }
  return undefined;
}

/**
 * A Rome that answers a warning as it advises: on the day it comes, it raises the cheapest
 * troop it can afford at its capital, and for the notice's days it holds every army of its
 * own that is not in a battle or a siege at the city the warning names.
 */
function answerOrders(
  state: GameState,
  city: CityId,
  raise: boolean,
  fed = false,
  prepares = false,
  kept: ReadonlySet<ArmyId> = new Set(),
): Order[] {
  const orders: Order[] = [];
  const at = state.cities[city];
  if (!at || at.owner !== rome) return orders;
  const stores = state.factions[rome]?.stores;
  const capital = homeCapital(state, world, rome);
  if (raise && stores && capital && prepares) {
    const affords = (troop: Troop, n: number) =>
      stores.gold - n * TROOPS[troop].recruit.gold >= PREPARED_FLOOR &&
      n * TROOPS[troop].recruit.men <= stores.manpower &&
      !menDesertIfRaised(state, world, troop, capital.id, n);
    const troop = troopsFor(rome)
      .sort((a, b) => TROOPS[b].recruit.gold - TROOPS[a].recruit.gold)
      .find((t) => affords(t, 1));
    for (let n = 1; troop && affords(troop, n); n++)
      orders.push({ kind: 'recruit', faction: rome, city: capital.id, troop });
  } else if (raise && stores && capital) {
    const troop = troopsFor(rome)
      .sort((a, b) => TROOPS[a].recruit.gold - TROOPS[b].recruit.gold)
      .find(
        (t) => TROOPS[t].recruit.gold <= stores.gold && TROOPS[t].recruit.men <= stores.manpower,
      );
    if (troop && !(fed && menDesertIfRaised(state, world, troop, capital.id)))
      orders.push({ kind: 'recruit', faction: rome, city: capital.id, troop });
  }
  for (const army of Object.values(state.armies)) {
    if (army.owner !== rome) continue;
    const to = kept.has(army.id) && capital ? capital : at;
    const order = moveTo(army, to.position);
    if (order) orders.push(order);
  }
  return orders;
}

/** What the `prepares` Rome does for a city its siege line says no relief can save. */
interface Heed {
  /** Tomorrow it raises men as a warning's answer does, for this city. */
  raise: CityId | undefined;
  /** Each besieged city whose besiegers it seeks peace with, until the siege ends. */
  peace: Set<CityId>;
}

/**
 * The `prepares` Rome follows the lines of a siege of its city other than its capital: the
 * siege-began line ("Carthage besieges Arretium: it holds about 9 days against these men.")
 * and the line that tells the siege again once its outlook changes ("Arretium now holds about
 * 19 days against these men and the 2,410 marching to join them, not 59."), which hold the
 * city's days, and the danger line ("Arretium is in danger: a storm can take the city within
 * 4 days at this strength."), each of which goes on with the reckoning of `reliefWithin` in
 * `src/app/city-danger.ts`. On the day one comes, when the line says its armies "can break
 * it; relieve it", it sends the armies the line weighed, nearest first, that are not already relieving
 * another city, if they are still enough without those, unless a sighting ("… is marching on
 * Roma", "… is sailing for Roma") named an enemy army that is still bound for or standing
 * near the capital. They march there until the siege ends and no enemy army stands near the
 * city, or they are beaten, and then an army kept at the capital goes home as before; a new
 * line of the city may send them again. When the line says instead that its armies are too
 * few ("Your nearest army, 3,000 men, is too few to break 6,500; raise men or seek peace in
 * Wars."), it does both things the line names: the next day it raises men as it answers a
 * warning (`answerOrders`), and until the siege ends it offers each besieger at war with it
 * the least peace that besieger would take (`peaceWhenLosing`), whose gold, once offered,
 * holds back the spending of the men.
 */
function reliefFor(
  before: GameState,
  after: GameState,
  events: readonly DayEvent[],
  told: Set<string>,
  relief: Map<ArmyId, CityId>,
  onCapital: Set<ArmyId>,
  heed: Heed,
): void {
  const capital = homeCapital(after, world, rome);
  if (!capital || enemiesOf(after).length === 0) return;
  const near = (point: { x: number; y: number } | undefined) =>
    point !== undefined && distance(point, capital.position) <= THREAT_KM;
  const saw = sightOf(before, world, rome);
  const sees = sightOf(after, world, rome);
  const sightings = sightingsOfDay(before, after, saw, sees, world, told);
  const toCapital = new RegExp(`(marching on|sailing for|to march on) ${capital.name}\\b`);
  for (const line of sightings) {
    if (!toCapital.test(line.text)) continue;
    const owner = Object.values(after.factions).find((f) =>
      line.text.includes(factionName(after, f.id)),
    )?.id;
    for (const army of Object.values(after.armies))
      if (army.owner === owner && near(boundFor(after, army))) onCapital.add(army.id);
  }
  for (const id of onCapital) {
    const army = after.armies[id];
    const at = army && (army.activity.kind === 'embarked' ? undefined : army.activity.position);
    if (!army || !areAtWar(after, army.owner, rome) || !(near(boundFor(after, army)) || near(at)))
      onCapital.delete(id);
  }
  const lines: Alert[] = Object.values(after.sieges).some(
    (siege) => after.cities[siege.city]?.owner === rome,
  )
    ? alertsOfDay(before, after, events, undefined, told, world, sees, saw)
    : [];
  for (const line of lines) {
    if (line.kind !== 'siegeBegan' && line.kind !== 'cityInDanger' && line.kind !== 'siegeOutlook')
      continue;
    const city = Object.values(after.cities).find(
      (c) =>
        c.owner === rome &&
        c.id !== capital.id &&
        c.position.x === line.focus?.at.x &&
        c.position.y === line.focus.at.y,
    );
    if (!city || [...relief.values()].includes(city.id)) continue;
    if (/raise men or seek peace/.test(line.text)) {
      heed.raise = city.id;
      heed.peace.add(city.id);
      continue;
    }
    if (onCapital.size > 0 || !/can break it; relieve it/.test(line.text)) continue;
    const holds = cityHolds(after, city.id, sees);
    const days =
      line.kind === 'cityInDanger'
        ? dangerOf(after, city.id, sees)?.days
        : holds && holdingDays(holds);
    if (days === undefined) continue;
    const help = reliefWithin(after, world, city.id, days, new Set(relief.keys()), sees);
    if (help?.enough) for (const army of help.armies) relief.set(army, city.id);
  }
}

/** The powers at war with Rome whose armies besiege its city today. */
function besiegersOf(state: GameState, id: CityId): FactionId[] {
  const siege = Object.values(state.sieges).find((s) => s.city === id);
  return (siege?.besiegers ?? []).flatMap((army) => {
    const owner = state.armies[army]?.owner;
    return owner && areAtWar(state, owner, rome) ? [owner] : [];
  });
}

/**
 * Whether the siege of Rome's city goes on: it is besieged, or an enemy army stands within
 * THREAT_KM of it outside a city, as besiegers do that a relief has drawn into battle.
 */
function stillBesieged(state: GameState, id: CityId): boolean {
  const city = state.cities[id];
  if (!city) return false;
  if (Object.values(state.sieges).some((siege) => siege.city === id)) return true;
  return Object.values(state.armies).some(
    (army) =>
      army.activity.kind !== 'embarked' &&
      areAtWar(state, army.owner, rome) &&
      distance(army.activity.position, city.position) <= THREAT_KM &&
      !Object.values(state.cities).some(
        (c) =>
          c.owner === army.owner &&
          army.activity.kind !== 'embarked' &&
          distance(c.position, army.activity.position) <= SIEGE_DISTANCE,
      ),
  );
}

/** Where an enemy army is bound: the end of its march, or of the march it makes once its convoy lands, or else of its voyage. */
function boundFor(state: GameState, army: GameState['armies'][ArmyId]) {
  if (army.activity.kind === 'marching') return army.activity.waypoints.at(-1);
  if (army.activity.kind === 'embarked') {
    const convoy = state.convoys[army.activity.convoy];
    return army.activity.march?.at(-1) ?? convoy?.waypoints.at(-1);
  }
  return undefined;
}

/** The order that sends an idle or marching army of Rome's to a place, unless it stands there or is bound there. */
function moveTo(
  army: GameState['armies'][ArmyId],
  to: { x: number; y: number },
): Order | undefined {
  const { activity } = army;
  if (activity.kind !== 'idle' && activity.kind !== 'marching') return undefined;
  const here = activity.kind === 'idle' ? activity.position : undefined;
  if (here && distance(here, to) <= 5) return undefined;
  const bound = activity.kind === 'marching' ? activity.waypoints.at(-1) : undefined;
  if (bound && distance(bound, to) <= 5) return undefined;
  return { kind: 'moveArmy', faction: rome, army: army.id, to: { ...to } };
}

/** The orders that bring the armies kept at the capital back to it. */
function keepOrders(state: GameState, kept: ReadonlySet<ArmyId>): Order[] {
  const capital = homeCapital(state, world, rome);
  if (!capital) return [];
  return [...kept].flatMap((id) => {
    const army = state.armies[id];
    const order = army && moveTo(army, capital.position);
    return order ? [order] : [];
  });
}

/**
 * The armies of Rome the `prepares` Rome keeps at its capital against the powers a line said
 * can also sail. The AI sets out for a city only with GARRISON_ODDS times its garrison in men and
 * ATTACK_ODDS times the strength of the armies at it, so against a power whose armies together
 * could meet the garrison, Rome keeps, nearest the capital first, armies of KEEP_MARGIN times the
 * strength those armies, landed as one, would have to outweigh. None against a power whose
 * armies the garrison alone outnumbers.
 */
function keptAtCapital(state: GameState, powers: readonly FactionId[]): Set<ArmyId> {
  const kept = new Set<ArmyId>();
  const capital = homeCapital(state, world, rome);
  if (!capital || powers.length === 0) return kept;
  let needed = 0;
  for (const power of powers) {
    const armies = Object.values(state.armies).filter((army) => army.owner === power);
    const men = armies.reduce((sum, army) => sum + menOf(state, army), 0);
    if (men < GARRISON_ODDS * capital.garrison) continue;
    const strength = armies.reduce((sum, army) => sum + strengthOf(state, army), 0);
    needed = Math.max(needed, (KEEP_MARGIN * strength) / ATTACK_ODDS);
  }
  const place = (army: GameState['armies'][ArmyId]) =>
    army.activity.kind === 'idle' || army.activity.kind === 'marching'
      ? distance(army.activity.position, capital.position)
      : Infinity;
  const ours = sorted(state.armies)
    .filter((army) => army.owner === rome && Number.isFinite(place(army)))
    .sort((a, b) => place(a) - place(b));
  let held = 0;
  for (const army of ours) {
    if (held >= needed) break;
    kept.add(army.id);
    held += strengthOf(state, army);
  }
  return kept;
}

/**
 * On its monthly turn with no trade to buy, Rome hires a band of guards for a year while
 * its gold after the band is at least half its limit: at the city the last warning of a
 * coming war named, else at its capital.
 */
function guardOrders(state: GameState, warnedAt: CityId | undefined): Order[] {
  if (state.day % 30 !== 0) return [];
  const gold = state.factions[rome]?.stores.gold ?? 0;
  const limit = limitsOf(state).get(rome)?.gold ?? Infinity;
  if (gold - GUARD_GOLD < limit / 2) return [];
  const capital = homeCapital(state, world, rome);
  for (const id of [warnedAt, capital?.id]) {
    const city = id && state.cities[id];
    if (city && !guardRefusal(state, city, rome))
      return [{ kind: 'hireGuards', faction: rome, city: city.id }];
  }
  return [];
}

/** One band at each city named, in order, while the rules take it and the gold after it stays at the floor. */
function hiresAt(state: GameState, cities: readonly CityId[], floor: number): Order[] {
  if (cities.length === 0) return [];
  const hired = structuredClone(state);
  const orders: Order[] = [];
  for (const id of cities) {
    const order: Order = { kind: 'hireGuards', faction: rome, city: id };
    const city = hired.cities[id];
    const stores = hired.factions[rome]?.stores;
    if (!city || !stores || stores.gold - GUARD_GOLD < floor || hireGuards(hired, order)) continue;
    orders.push(order);
  }
  return orders;
}

/** The gold Rome keeps back from guards at peace, so its army is still paid for: a quarter of its limit. */
function guardFloor(state: GameState): number {
  return (limitsOf(state).get(rome)?.gold ?? 0) / 4;
}

/** The reader's hires, each band weighed on a copy of the day as the warning would weigh it. */
function readerHires(
  state: GameState,
  threats: readonly Threat[],
  earlier: readonly Order[] = [],
): Order[] {
  if (threats.length === 0) return [];
  const hired = structuredClone(state);
  for (const order of earlier) executeOrder(hired, order, world);
  const orders: Order[] = [];
  const powers = Object.values(hired.factions).filter(
    (f) => f.kind === 'greatPower' && f.id !== rome && f.defeatedOn === null,
  );
  // A power that weighs only field armies is not held back by guards, as its warning says.
  const calm = (id: CityId, below: number, passPressed: boolean) =>
    powers.every((p) => {
      const threat = warReadiness(hired, world, p.id, rome);
      return (
        !threat ||
        threat.front !== id ||
        threat.readiness < below ||
        (passPressed && threat.pressed)
      );
    });
  const floor = guardFloor(state);
  for (const { city: id, until } of threats) {
    for (;;) {
      const city = hired.cities[id];
      const stores = hired.factions[rome]?.stores;
      if (!city || !stores || guardRefusal(hired, city, rome)) break;
      if (until === 'calm' && stores.gold - GUARD_GOLD < floor) break;
      if (until === 'calm' && calm(id, THREAT_CLEAR, false)) break;
      if (until === 'enough' && calm(id, NOTICE_SHARE, true)) break;
      if (
        until === 'three' &&
        orders.filter((o) => o.kind === 'hireGuards' && o.city === id).length >= 3
      )
        break;
      const order: Order = { kind: 'hireGuards', faction: rome, city: id };
      // The rules' own handler, so a band that takes the place of one no longer counted is weighed as the rules weigh it.
      if (hireGuards(hired, order)) break;
      orders.push(order);
    }
  }
  return orders;
}

/** Rome's cities within WAR_REACH_KM of a city of the power, nearest first. */
function inReach(state: GameState, power: FactionId): CityId[] {
  const theirs = Object.values(state.cities).filter((c) => c.owner === power);
  return Object.values(state.cities)
    .filter((c) => c.owner === rome)
    .map((c) => ({
      id: c.id,
      km: Math.min(...theirs.map((t) => distance(c.position, t.position))),
    }))
    .filter((c) => c.km <= WAR_REACH_KM)
    .sort((a, b) => a.km - b.km)
    .map((c) => c.id);
}

/** The cities where a great power at peace with Rome stands at THREAT_WARN of what it needs, as the panel's standing line shows. */
function nearWar(state: GameState): Threat[] {
  const found: Threat[] = [];
  for (const power of Object.values(state.factions)) {
    if (power.kind !== 'greatPower' || power.id === rome || power.defeatedOn !== null) continue;
    const threat = warReadiness(state, world, power.id, rome);
    if (threat && threat.readiness >= THREAT_WARN)
      found.push({ city: threat.front, until: 'calm' });
  }
  return found;
}

function tradeOrders(state: GameState, ai: readonly Order[]): Order[] {
  const invitation = Object.values(state.tradeRoutes).find(
    (r) => r.status === 'offered' && r.partner === rome,
  );
  if (invitation) {
    const from = state.cities[invitation.from];
    const to = state.cities[invitation.to];
    const accept =
      ai.some((o) => o.kind === 'acceptTrade') && !(from && to && risky(state, from.id, to.id));
    return [{ kind: accept ? 'acceptTrade' : 'closeTrade', faction: rome, route: invitation.id }];
  }
  if (state.day % 30 !== 0 || ai.some((o) => o.kind === 'declareWar')) return [];
  const budget = (state.factions[rome]?.stores.gold ?? 0) - TRADE_FLOOR;
  const best = quotes(state).filter((q) => q.cost <= budget)[0];
  if (best) return [best.order];
  return improvement(state, budget);
}

function improvement(state: GameState, budget: number): Order[] {
  const share = adminShareOf(state, rome);
  let pick: { order: Order; days: number } | undefined;
  for (const route of Object.values(state.tradeRoutes)) {
    const cost = routes.improvementCost(route);
    if (route.status !== 'running' || cost === undefined || cost > budget) continue;
    if (route.owner !== rome && route.partner !== rome) continue;
    if (route.improvedBy.length >= 2) continue;
    const ends = Number(route.owner === rome) + Number(route.partner === rome);
    const days = cost / (route.daily * 0.25 * ends * share);
    if (days <= IMPROVE_PAYBACK_DAYS && (!pick || days < pick.days))
      pick = { order: { kind: 'improveTrade', faction: rome, route: route.id }, days };
  }
  return pick ? [pick.order] : [];
}

function quotes(state: GameState) {
  const found: { order: Order; cost: number; income: number }[] = [];
  for (const from of Object.values(state.cities)) {
    if (from.owner !== rome) continue;
    for (const to of Object.values(state.cities)) {
      if (to.id === from.id || distance(from.position, to.position) > routes.TRADE_RANGE.sea)
        continue;
      if (risky(state, from.id, to.id)) continue;
      for (const mode of MODES) {
        if (routes.tradeProblem(state, world, rome, from.id, to.id, mode, false)) continue;
        const f = routes.tradeForecast(state, world, from, to, mode);
        if (!f) continue;
        const income = f.fromDaily + (to.owner === rome ? f.toDaily : 0);
        found.push({
          order: { kind: 'openTrade', faction: rome, from: from.id, to: to.id, mode },
          cost: f.cost,
          income,
        });
      }
    }
  }
  return found.sort((a, b) => b.income / b.cost - a.income / a.cost || b.income - a.income);
}

function risky(state: GameState, from: CityId, to: CityId): boolean {
  const partner = state.cities[to];
  if (!partner) return true;
  const atWar = Object.values(state.factions).some(
    (f) => f.id !== partner.owner && areAtWar(state, partner.owner, f.id),
  );
  const besieged = Object.values(state.sieges).some((s) => s.city === from || s.city === to);
  return atWar || besieged;
}
