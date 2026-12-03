import { expect, test } from '@playwright/test';
import { tradingRome } from './trade-game.ts';
import { dropSave, openGame, pause, playDays, rome } from './support.ts';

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
