import { describe, expect, it } from 'vitest';
import { buildFixture, FIXTURE, fixtureWorld } from '../sim/fixture.ts';
import { expectConsistent } from '../sim/references.ts';
import type { Day } from '../sim/state/day.ts';
import { newWar, warKey } from '../sim/state/war.ts';
import { tick } from '../sim/tick.ts';
import { alertsOfDay, type Alert } from './alerts.ts';
import { ALL_PAUSES, readPauses, stopsOfDay, withNews, writePauses } from './pauses.ts';

const world = fixtureWorld();
const f = FIXTURE;

function battleDay(withPlayer: boolean) {
  const state = buildFixture();
  const a = withPlayer ? f.rome : f.syracusaeFaction;
  state.wars[warKey(a, f.carthage)] = newWar(a, f.carthage, state.day);
  const punic = state.armies[f.punicArmy];
  const roman = state.armies[f.romanArmy];
  if (!punic || !roman || roman.activity.kind !== 'idle') throw new Error('fixture changed');
  punic.activity = {
    kind: 'idle',
    position: { x: roman.activity.position.x - 5, y: roman.activity.position.y },
  };
  if (!withPlayer) roman.owner = f.syracusaeFaction;
  const { state: next, events } = tick(state, [], world);
  expectConsistent(next);
  return alertsOfDay(state, next, events);
}

const sighting = (once: string, day = 3): Alert => ({
  kind: 'enemySighted',
  day: day as Day,
  tone: 'bad',
  text: 'An enemy marches on Roma',
  pause: { kind: 'sighted', once },
});

describe('stopsOfDay', () => {
  it('stops the game on the day a battle of the player begins, and says so on its alert', () => {
    const news = battleDay(true);
    const { news: marked, stop } = stopsOfDay(news, ALL_PAUSES, new Set());
    expect(stop).toBe(true);
    expect(marked.filter((a) => a.paused).map((a) => a.kind)).toEqual(['battleBegan']);
    expect(stopsOfDay(news, { ...ALL_PAUSES, battle: false }, new Set()).stop).toBe(false);
  });

  it('does not stop for a battle of others', () => {
    expect(stopsOfDay(battleDay(false), ALL_PAUSES, new Set()).stop).toBe(false);
  });

  it('stops for the first enemy seen in a war, and not for the next ones of that war', () => {
    const first = stopsOfDay([sighting('war-1')], ALL_PAUSES, new Set());
    expect(first.stop).toBe(true);
    const second = stopsOfDay([sighting('war-1', 4)], ALL_PAUSES, first.told);
    expect(second.stop).toBe(false);
    expect(stopsOfDay([sighting('war-2', 4)], ALL_PAUSES, first.told).stop).toBe(true);
    const off = stopsOfDay([sighting('war-3')], { ...ALL_PAUSES, sighted: false }, new Set());
    expect(off.stop).toBe(false);
    expect(stopsOfDay([sighting('war-3', 4)], ALL_PAUSES, off.told).stop).toBe(false);
  });

  it('keeps the settings across games, each on until turned off', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    } as Storage;
    expect(readPauses(storage)).toEqual(ALL_PAUSES);
    writePauses(storage, { ...ALL_PAUSES, weakSiege: false });
    expect(readPauses(storage)).toEqual({ ...ALL_PAUSES, weakSiege: false });
    store.set('pauses', 'not json');
    expect(readPauses(storage)).toEqual(ALL_PAUSES);
  });

  it('stops for a finished advance by default, keeps it off once turned off, and turns it on for settings saved before it', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    } as Storage;
    expect(readPauses(storage).advance).toBe(true);
    writePauses(storage, { ...ALL_PAUSES, advance: false });
    expect(readPauses(storage).advance).toBe(false);
    store.set('pauses', JSON.stringify({ battle: false }));
    expect(readPauses(storage)).toEqual({ ...ALL_PAUSES, battle: false, advance: true });
    const finished: Alert = {
      kind: 'advanceFinished',
      day: 3 as Day,
      tone: 'good',
      text: 'Standard coin is studied',
      pause: { kind: 'advance' },
    };
    expect(stopsOfDay([finished], ALL_PAUSES, new Set()).stop).toBe(true);
    expect(stopsOfDay([finished], { ...ALL_PAUSES, advance: false }, new Set()).stop).toBe(false);
  });
});

describe('withNews', () => {
  const line = (text: string, day = 3): Alert => ({
    kind: 'tradeClosed',
    day: day as Day,
    tone: 'bad',
    text,
  });
  const declared: Alert = {
    ...line('Carthage declared war on you.'),
    kind: 'warDeclared',
    pause: { kind: 'declared' },
  };
  const yesterday = [line('Yesterday’s news.', 2)];

  it('puts the line that stopped the game first among the day’s lines, the rest newest first', () => {
    const day = stopsOfDay(
      [line('A road opened.'), declared, line('Trade routes closed.')],
      ALL_PAUSES,
      new Set(),
    );
    expect(withNews(yesterday, day.news).map((alert) => alert.text)).toEqual([
      'Carthage declared war on you.',
      'Trade routes closed.',
      'A road opened.',
      'Yesterday’s news.',
    ]);
  });

  it('keeps the stop first when a line of the same day comes a frame later', () => {
    const day = stopsOfDay([declared], ALL_PAUSES, new Set());
    const later = withNews(withNews(yesterday, day.news), [line('An answer of the same day.')]);
    expect(later.map((alert) => alert.text)).toEqual([
      'Carthage declared war on you.',
      'An answer of the same day.',
      'Yesterday’s news.',
    ]);
  });

  it('keeps the stop first when an older day’s answer comes between it and a later line', () => {
    const day = stopsOfDay([declared], ALL_PAUSES, new Set());
    const behind = withNews(withNews(yesterday, day.news), [line('A late answer.', 2)]);
    const later = withNews(behind, [line('An answer of the same day.')]);
    expect(later.map((alert) => alert.text)).toEqual([
      'Carthage declared war on you.',
      'An answer of the same day.',
      'A late answer.',
      'Yesterday’s news.',
    ]);
  });
});
