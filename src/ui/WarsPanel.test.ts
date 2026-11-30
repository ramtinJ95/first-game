import { render } from 'svelte/server';
import { expect, test } from 'vitest';
import { changeCityOwner } from '../sim/cities.ts';
import { buildFixture, FIXTURE, fixtureWorld } from '../sim/fixture.ts';
import { executeOrder } from '../sim/orders/orders.ts';
import { expectConsistent } from '../sim/references.ts';
import type { Day } from '../sim/state/day.ts';
import type { Actions } from './actions.ts';
import WarsPanel from './WarsPanel.svelte';

const world = fixtureWorld();
const f = FIXTURE;

/** The panel's words, one space between each, without the markup. */
function words(html: string): string {
  return html
    .replace(/<!--[^>]*-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

test('a war too young to talk of peace says so once, and each offer names one truce and why a payment lengthens it', () => {
  const state = buildFixture();
  expect(
    executeOrder(state, { kind: 'declareWar', faction: f.rome, against: f.carthage }, world),
  ).toBeUndefined();
  changeCityOwner(state, f.capua, f.carthage);
  const rome = state.factions[f.rome];
  if (!rome) throw new Error('fixture changed');
  rome.stores.gold = 20_000;
  state.day = 20 as Day;
  expectConsistent(state);

  const panel = () =>
    words(
      render(WarsPanel, {
        props: {
          game: state,
          world,
          pending: [],
          paused: true,
          told: new Set<string>(),
          actions: {} as Actions,
          close: () => {},
        },
      }).body,
    );
  const text = panel();

  expect(text.match(/will not talk of peace before/g)).toHaveLength(1);
  expect(text).toContain('Carthage will not talk of peace before Year 1, day 61.');
  const truces = [
    ...text.matchAll(/This peace starts a truce of ([\d,]+) days[^.]*\.( The [^.]*\.)?/g),
  ];
  expect(truces.map((truce) => truce[0])).toEqual([
    'This peace starts a truce of 1,095 days, until Year 4, day 21.',
    expect.stringMatching(
      /^This peace starts a truce of [\d,]+ days, until Year \d+, day \d+\. The payment adds [\d,]+ days to the 1,095 of any peace\.$/,
    ),
    'This peace starts a truce of 1,095 days, until Year 4, day 21.',
  ]);

  state.day = 61 as Day;
  expect(panel()).not.toContain('will not talk of peace');
});
