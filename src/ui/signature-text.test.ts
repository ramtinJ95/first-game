import { describe, expect, it } from 'vitest';
import { TROOP_NAMES } from '../app/names.ts';
import type { Stance } from '../sim/state/army.ts';
import {
  SHARED_TROOPS,
  TROOPS,
  type Troop,
  type TroopCategory,
  type TroopStats,
} from '../sim/troops.ts';
import { ownTroopText } from './signature-text.ts';

const CATEGORY_WORDS: Record<string, TroopCategory> = {
  infantry: 'infantry',
  'missile troops': 'missile',
  cavalry: 'cavalry',
};

const CATEGORIES: readonly TroopCategory[] = ['infantry', 'missile', 'cavalry'];

type Reading = { more: boolean; of: (t: TroopStats, s?: Stance) => number[] };

/**
 * What each phrase a line may use measures, one number for each category it holds against, and
 * whether it says the own troop has more of it. A blow or a loss with no category named holds
 * against every category, with its bonus or guard.
 */
function measured(phrase: string): Reading {
  const inStance = (t: TroopStats, s?: Stance) => (s ? (t.stance[s] ?? 1) : 1);
  const blows = (t: TroopStats, s: Stance | undefined, at: readonly TroopCategory[]) =>
    at.map((c) => t.attack * inStance(t, s) * (t.bonus[c] ?? 1));
  const losses = (t: TroopStats, s: Stance | undefined, to: readonly TroopCategory[]) =>
    to.map((c) => t.defence * inStance(t, s) * (t.guard[c] ?? 1));
  const plain: Record<string, Reading> = {
    'hits harder': { more: true, of: (t, s) => blows(t, s, CATEGORIES) },
    'hits softer': { more: false, of: (t, s) => blows(t, s, CATEGORIES) },
    'loses fewer men': { more: true, of: (t, s) => losses(t, s, CATEGORIES) },
    'loses more men': { more: false, of: (t, s) => losses(t, s, CATEGORIES) },
    'holds its nerve longer': { more: true, of: (t) => [t.discipline] },
    'breaks sooner': { more: false, of: (t) => [t.discipline] },
    'marches faster': { more: true, of: (t) => [t.pace] },
  };
  const known = plain[phrase];
  if (known) return known;
  const hits = /^hits (.+) (harder|softer)$/.exec(phrase);
  const hitsAt = hits?.[1] && CATEGORY_WORDS[hits[1]];
  if (hits && hitsAt) return { more: hits[2] === 'harder', of: (t, s) => blows(t, s, [hitsAt]) };
  const loses = /^loses (fewer|more) men to (.+)$/.exec(phrase);
  const losesTo = loses?.[2] && CATEGORY_WORDS[loses[2]];
  if (loses && losesTo)
    return { more: loses[1] === 'fewer', of: (t, s) => losses(t, s, [losesTo]) };
  throw new Error(`no reading for "${phrase}"`);
}

const ALL = Object.values(TROOPS);
const most = (of: (t: TroopStats) => number) => Math.max(...ALL.map(of));

/** What each lead may say of a troop, against the troop it stands in for and every troop. */
const LEADS: Record<string, (t: TroopStats, like: TroopStats) => boolean> = {
  'Best holding the line': (t) =>
    (t.stance.holdTheLine ?? 1) > 1 &&
    Object.values(t.stance).every((m) => m <= (t.stance.holdTheLine ?? 1)),
  'Hardest to break': (t) => t.discipline === most((x) => x.discipline),
  'Crushes infantry': (t) =>
    t.attack * (t.bonus.infantry ?? 1) === most((x) => x.attack * (x.bonus.infantry ?? 1)),
  'Fast horse': (t, like) => t.category === 'cavalry' && t.pace > like.pace,
  'A wall against horse': (t, like) => (t.guard.cavalry ?? 1) > (like.guard.cavalry ?? 1),
  'Shock horse': (t, like) => t.category === 'cavalry' && t.attack > like.attack,
  'Hard to rush': (t, like) => (t.guard.infantry ?? 1) > (like.guard.infantry ?? 1),
  'Hunts archers': (t) =>
    t.attack * (t.bonus.missile ?? 1) === most((x) => x.attack * (x.bonus.missile ?? 1)),
  'Armoured horse': (t) => t.defence === most((x) => x.defence),
  'Harries infantry': (t, like) =>
    t.attack * (t.bonus.infantry ?? 1) > like.attack * (like.bonus.infantry ?? 1) &&
    (t.guard.infantry ?? 1) > (like.guard.infantry ?? 1),
};

const LINE =
  /^(?<lead>[^:]+): (?<better>.+) than (?<like>[a-z ]+?)(?:, but (?<worse>.+))?\. Costs (?<gold>more|less)(?<men> for fewer men| for more men)?\.$/;

const claims = (words: string | undefined) => (words ? words.split(/, | and /) : []);

const own = (Object.keys(TROOPS) as Troop[]).filter((troop) => TROOPS[troop].signature);

describe('ownTroopText', () => {
  it.each(own)(
    'says only what the numbers of %s show against the troop it stands in for',
    (troop) => {
      const stats = TROOPS[troop];
      const like = stats.signature?.resembles;
      if (!like) throw new Error('not an own troop');
      const shared = TROOPS[like];
      const line = ownTroopText(troop) ?? '';
      const parts = LINE.exec(line)?.groups;
      if (!parts) throw new Error(`"${line}" does not read as an own troop's line`);
      expect(parts.like).toBe(TROOP_NAMES[like].toLowerCase());
      const lead = LEADS[parts.lead ?? ''];
      if (!lead) throw new Error(`no reading for the lead "${parts.lead}"`);
      expect(lead(stats, shared), `"${parts.lead}" of ${troop}`).toBe(true);
      const stance: Stance | undefined = parts.lead?.includes('holding the line')
        ? 'holdTheLine'
        : undefined;
      for (const [said, better] of [
        ...claims(parts.better).map((c) => [c, true] as const),
        ...claims(parts.worse).map((c) => [c, false] as const),
      ]) {
        const { more, of } = measured(said);
        expect(more === better, `"${said}" in "${line}" sits on the wrong side of "but"`).toBe(
          true,
        );
        const [mine, theirs] = [of(stats, stance), of(shared, stance)];
        expect(
          mine.every((m, i) => (more ? m > (theirs[i] ?? m) : m < (theirs[i] ?? m))),
          `"${said}": ${mine.join(', ')} against ${theirs.join(', ')}`,
        ).toBe(true);
      }
      const gold = stats.recruit.gold - shared.recruit.gold;
      expect(parts.gold === 'more' ? gold > 0 : gold < 0, `costs ${parts.gold}: ${gold}`).toBe(
        true,
      );
      const men = stats.recruit.men - shared.recruit.men;
      expect(parts.men ?? '').toBe(men < 0 ? ' for fewer men' : men > 0 ? ' for more men' : '');
    },
  );

  it('says the Legionaries are best holding the line', () => {
    expect(ownTroopText('legionaries')).toBe(
      'Best holding the line: hits harder and loses fewer men than swordsmen. Costs more.',
    );
  });

  it('says nothing for a shared troop', () => {
    for (const troop of SHARED_TROOPS) expect(ownTroopText(troop)).toBeUndefined();
  });
});
