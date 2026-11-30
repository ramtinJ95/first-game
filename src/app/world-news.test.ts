import { describe, expect, it } from 'vitest';
import { defeatFaction } from '../sim/defeat.ts';
import { buildFixture, FIXTURE, fixtureWorld } from '../sim/fixture.ts';
import type { CityId, FactionId } from '../sim/ids.ts';
import type { Day } from '../sim/state/day.ts';
import type { GameState } from '../sim/state/game-state.ts';
import { newWar, warKey } from '../sim/state/war.ts';
import { alertsOfDay, cornerAlerts, type Alert } from './alerts.ts';
import { pageData, parsePage } from './page.ts';
import { leaderNews, leadingPower, worldNewsOfDay } from './world-news.ts';

const f = FIXTURE;
const world = fixtureWorld();

/** The world news of a day on which `change` happened to a copy of the fixture. */
function newsOf(change: (state: GameState) => void, setup?: (state: GameState) => void) {
  const before = buildFixture();
  setup?.(before);
  const after = structuredClone(before);
  after.day = (before.day + 1) as Day;
  change(after);
  return worldNewsOfDay(before, after, [], world).map((alert) => [
    alert.kind,
    alert.world,
    alert.text,
  ]);
}

function owner(state: GameState, city: CityId, faction: FactionId) {
  const record = state.cities[city];
  if (!record) throw new Error('fixture changed');
  record.owner = faction;
}

describe('worldNewsOfDay', () => {
  it('tells every power of a war between two other great powers, and of their peace', () => {
    const before = buildFixture();
    before.player = f.syracusaeFaction;
    const after = structuredClone(before);
    after.wars[warKey(f.rome, f.carthage)] = newWar(f.carthage, f.rome, after.day);
    const war = worldNewsOfDay(
      before,
      after,
      [{ kind: 'warDeclared', by: f.carthage, against: f.rome }],
      world,
    );
    expect(war.map((a) => [a.kind, a.world, a.tone, a.text])).toEqual([
      ['powersAtWar', 'corner', 'neutral', 'Carthage declared war on Rome'],
    ]);
    const peace = [
      {
        kind: 'peaceMade',
        between: [f.carthage, f.rome],
        terms: { kind: 'asThingsStand' },
      } as const,
    ];
    const told = [
      ...alertsOfDay(after, before, peace),
      ...worldNewsOfDay(after, before, peace, world),
    ].filter((alert) => /made peace/.test(alert.text));
    expect(told.map((a) => [a.kind, a.world, a.text])).toEqual([
      ['peaceMade', 'corner', 'Carthage and Rome made peace as things stand'],
    ]);
  });

  it("does not tell the player's own wars, which alertsOfDay tells", () => {
    const before = buildFixture();
    const after = structuredClone(before);
    after.wars[warKey(f.rome, f.carthage)] = newWar(f.carthage, f.rome, after.day);
    expect(
      worldNewsOfDay(
        before,
        after,
        [{ kind: 'warDeclared', by: f.carthage, against: f.rome }],
        world,
      ),
    ).toEqual([]);
  });

  it('tells of a great capital that falls to another power, out of sight or not', () => {
    expect(newsOf((state) => owner(state, f.carthago, f.syracusaeFaction))).toContainEqual([
      'capitalFell',
      'corner',
      'Carthago, the capital of Carthage, fell to Syracusae',
    ]);
    const held = (state: GameState) => owner(state, f.carthago, f.syracusaeFaction);
    expect(newsOf((state) => owner(state, f.carthago, f.carthage), held)).toContainEqual([
      'capitalFell',
      'corner',
      'Carthage took back its capital Carthago from Syracusae',
    ]);
    const numidia = 'numidia' as FactionId;
    const rising = (state: GameState) => {
      const minor = state.factions[f.syracusaeFaction];
      if (!minor) throw new Error('fixture changed');
      state.factions[numidia] = { ...structuredClone(minor), id: numidia, name: 'Numidia' };
    };
    expect(
      newsOf(
        (state) => {
          rising(state);
          owner(state, f.carthago, numidia);
        },
        (state) => {
          rising(state);
          held(state);
        },
      ),
    ).toContainEqual([
      'capitalFell',
      'corner',
      'Carthago, the capital of Carthage, fell from Syracusae to Numidia',
    ]);
  });

  it("tells in the chronicle only of a city near the player's land that changes hands, and not of one far away", () => {
    expect(
      newsOf(
        (state) => owner(state, f.capua, f.syracusaeFaction),
        (state) => owner(state, f.capua, f.carthage),
      ),
    ).toEqual([['cityNearFell', 'chronicle', 'Capua fell to Syracusae, 170 km from your land']]);
    expect(newsOf((state) => owner(state, f.syracusae, f.carthage))).toEqual([]);
  });

  it('tells a city handed over by a peace as ceded, and one taken from its receiver that day as fallen', () => {
    const before = buildFixture();
    owner(before, f.capua, f.carthage);
    const numidia = 'numidia' as FactionId;
    const minor = before.factions[f.syracusaeFaction];
    if (!minor) throw new Error('fixture changed');
    before.factions[numidia] = { ...structuredClone(minor), id: numidia, name: 'Numidia' };
    const after = structuredClone(before);
    after.day = (before.day + 1) as Day;
    owner(after, f.capua, f.syracusaeFaction);
    owner(after, f.carthago, numidia);
    const terms = {
      kind: 'payment',
      payer: f.carthage,
      gold: 0,
      cities: [f.capua, f.carthago],
    } as const;
    const news = worldNewsOfDay(
      before,
      after,
      [{ kind: 'peaceMade', between: [f.carthage, f.syracusaeFaction], terms }],
      world,
    ).map((alert) => alert.text);
    expect(news).toContain('Capua was ceded to Syracusae, 170 km from your land');
    expect(news).toContain('Carthago, the capital of Carthage, fell from Syracusae to Numidia');
  });

  it('names the side a ceded capital fell from when it is taken the same day', () => {
    const before = buildFixture();
    const minor = before.factions[f.syracusaeFaction];
    if (!minor) throw new Error('fixture changed');
    const numidia = 'numidia' as FactionId;
    const mauri = 'mauri' as FactionId;
    before.factions[numidia] = { ...structuredClone(minor), id: numidia, name: 'Numidia' };
    before.factions[mauri] = { ...structuredClone(minor), id: mauri, name: 'Mauri' };
    owner(before, f.carthago, f.syracusaeFaction);
    const after = structuredClone(before);
    after.day = (before.day + 1) as Day;
    owner(after, f.carthago, mauri);
    const terms = {
      kind: 'payment',
      payer: f.syracusaeFaction,
      gold: 0,
      cities: [f.carthago],
    } as const;
    const news = worldNewsOfDay(
      before,
      after,
      [{ kind: 'peaceMade', between: [numidia, f.syracusaeFaction], terms }],
      world,
    ).map((alert) => alert.text);
    expect(news).toContain('Carthago, the capital of Carthage, fell from Numidia to Mauri');
  });

  it('tells when another great power is destroyed, and once', () => {
    const before = buildFixture();
    const after = structuredClone(before);
    owner(after, f.carthago, f.rome);
    defeatFaction(after, f.carthage);
    const news = worldNewsOfDay(before, after, [], world);
    expect(news.filter((a) => a.kind === 'powerFell').map((a) => a.text)).toEqual([
      'Carthage has fallen: it holds no city',
    ]);
    expect(worldNewsOfDay(after, structuredClone(after), [], world)).toEqual([]);
  });
});

describe('leaderNews', () => {
  /** The leader lines told over days on which Capua passes to each owner in turn. */
  function toldAsCapuaPasses(owners: readonly FactionId[]): string[] {
    let state = buildFixture();
    let told = leadingPower(state);
    const lines: string[] = [];
    for (const next of owners) {
      const after = structuredClone(state);
      after.day = (state.day + 1) as Day;
      owner(after, f.capua, next);
      const news = leaderNews(state, after, told);
      told = news.told;
      lines.push(...news.alerts.map((alert) => `${alert.kind} ${alert.world}: ${alert.text}`));
      state = after;
    }
    return lines;
  }

  it('tells when a new great power leads, by the rule the others join against it by', () => {
    expect(toldAsCapuaPasses([f.carthage])).toEqual([
      'newLeader corner: Carthage is now the leading power, with 2 cities: the other powers need less to declare war on it',
    ]);
  });

  it('tells a lead that comes back to the same power through a tie only once', () => {
    const tie = f.syracusaeFaction;
    expect(toldAsCapuaPasses([f.carthage, tie, f.carthage, tie, f.carthage])).toEqual([
      'newLeader corner: Carthage is now the leading power, with 2 cities: the other powers need less to declare war on it',
    ]);
  });

  it('does not tell the same lead again after a save and a load during a tie', () => {
    const before = buildFixture();
    const leads = structuredClone(before);
    owner(leads, f.capua, f.carthage);
    const told = leaderNews(before, leads, leadingPower(before)).told;
    const tie = structuredClone(leads);
    owner(tie, f.capua, f.syracusaeFaction);
    expect(leadingPower(tie)).toBeUndefined();
    const saved = parsePage(
      pageData({
        leaderTold: leaderNews(leads, tie, told).told,
        chronicle: [],
        camera: undefined,
        selection: undefined,
        panel: undefined,
        occupied: new Map(),
        told: new Set(),
        weakSieges: new Map(),
      }),
    );
    if (!saved.ok) throw new Error(saved.error);
    const again = structuredClone(tie);
    owner(again, f.capua, f.carthage);
    expect(leaderNews(tie, again, saved.page?.leaderTold).alerts).toEqual([]);
  });

  it("tells every real change of the lead, the player's own included", () => {
    const tie = f.syracusaeFaction;
    expect(toldAsCapuaPasses([f.carthage, tie, f.rome, f.carthage])).toEqual([
      'newLeader corner: Carthage is now the leading power, with 2 cities: the other powers need less to declare war on it',
      'newLeader corner: You are now the leading power, with 2 cities: the other powers need less to declare war on you',
      'newLeader corner: Carthage is now the leading power, with 2 cities: the other powers need less to declare war on it',
    ]);
  });
});

describe('cornerAlerts', () => {
  it('leaves the world news kept for the chronicle out of the corner', () => {
    const alert = (text: string, world?: Alert['world']): Alert => ({
      kind: 'cityNearFell',
      day: 1 as Day,
      text,
      tone: 'neutral',
      ...(world && { world }),
    });
    const chronicle = [
      alert('a', 'chronicle'),
      alert('b', 'corner'),
      alert('c'),
      alert('d', 'chronicle'),
      alert('e'),
    ];
    expect(cornerAlerts(chronicle, 2).map((a) => a.text)).toEqual(['b', 'c']);
  });
});
