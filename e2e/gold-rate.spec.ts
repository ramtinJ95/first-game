import { expect, test } from '@playwright/test';
import { tradingRome } from './trade-game.ts';
import { dailyBalances } from '../src/sim/systems/economy.ts';
import { armyOf, dropSave, openGame, pause, playDays, rome } from './support.ts';

test("the top bar's gold rate is what the treasury gains a day, with trade's lumps told apart", async ({
  page,
}) => {
  const state = tradingRome();
  const delivered = (s: typeof state) =>
    Object.values(s.tradeRoutes).reduce((sum, route) => sum + route.deliveries, 0);
  const next = playDays(state, 1);
  expect(delivered(next)).toBe(delivered(state));
  const gained = (next.factions[rome]?.stores.gold ?? 0) - (state.factions[rome]?.stores.gold ?? 0);

  await openGame(page);
  await pause(page);
  await dropSave(page, state);
  await expect(page.getByTestId('time-controls-day')).toHaveAttribute(
    'data-day',
    String(state.day),
  );
  const gold = page.getByTestId('top-bar').getByTestId('store-gold');
  const shown = Number(
    ((await gold.getByTestId('store-gold-change').textContent()) ?? '')
      .replace(/[^\d.−-]/g, '')
      .replace('−', '-'),
  );
  expect(shown).toBeCloseTo(gained, 1);
  await expect(gold).toHaveAttribute(
    'title',
    /Trade adds about \d+\.\d gold a day on top, paid in lumps as each caravan or ship arrives\./,
  );
});

test('a treasury that falls between deliveries but gains with them is not said to run out', async ({
  page,
}) => {
  const state = tradingRome();
  const spearmen = state.formations[armyOf(state, rome).formations[0] ?? ('' as never)];
  if (!spearmen) throw new Error('no spearmen');
  const rates = () => ({
    daily: dailyBalances(state, false).get(rome)?.gold ?? 0,
    traded: dailyBalances(state).get(rome)?.gold ?? 0,
  });
  while (rates().daily >= 0) spearmen.men += 100;
  expect(rates().traded).toBeGreaterThan(0);

  await openGame(page);
  await pause(page);
  await dropSave(page, state);
  await expect(page.getByTestId('time-controls-day')).toHaveAttribute(
    'data-day',
    String(state.day),
  );
  const gold = page.getByTestId('top-bar').getByTestId('store-gold');
  await expect(gold.getByTestId('store-gold-change')).toHaveText(/^−\d+\.\d\/day$/);
  await expect(gold.getByTestId('store-gold-note')).toHaveCount(0);
});
