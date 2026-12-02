import type { Alert } from '../src/app/alerts.ts';
import { pageData } from '../src/app/page.ts';
import { THREAT_BAND } from '../src/app/threat-news.ts';
import { warReadiness } from '../src/sim/ai/war.ts';
import { GUARD_BAND, GUARD_DAYS, GUARD_DETER_DAYS } from '../src/sim/guards.ts';
import type { CityId, FormationId } from '../src/sim/ids.ts';
import { saveGame } from '../src/sim/save.ts';
import type { Day } from '../src/sim/state/day.ts';
import { buildWorld } from '../src/sim/world/world.ts';
import { armyOf, carthage, carthageNearsWar, map, menBeforeEvenOdds, rome } from './support.ts';

/**
 * `carthageNearsWar` with the Carthaginians of 5,600 at odds of 1.2 (`menBeforeEvenOdds`) on day 100, on notice since day 60 and warned on
 * day 70, a warning a stop of day 50 spared, made at its share today or, with `stoppedAt`, that
 * many points or more below it and a band of THREAT_BAND lower, so its notice has not stopped the
 * game yet and a climb stops it, and Roma
 * holding `bands` bands which Carthage counts until day `lapse`, 101 unless given: saved with
 * what the page was told. At that strength Carthage stands near 95% once the bands stop counting, so it does
 * not declare in the days the scenario plays.
 */
export function carthageClimbs(
  stoppedAt: number,
  bands: number,
  chronicle: readonly Alert[] = [],
  lapse = 101,
): string {
  const state = carthageNearsWar();
  state.day = 100 as Day;
  const punic = state.factions[carthage];
  const roma = state.cities['roma' as CityId];
  if (!punic || !roma) throw new Error('no Carthage or Roma');
  punic.noticeSince = 60 as Day;
  const spearmen = state.formations[armyOf(state, carthage).formations[0] as FormationId];
  if (!spearmen) throw new Error('no Carthaginian army');
  spearmen.men = menBeforeEvenOdds(5600);
  roma.guards = Array.from({ length: bands }, () => ({
    until: (lapse - GUARD_DETER_DAYS + GUARD_DAYS) as Day,
  }));
  roma.garrison += bands * GUARD_BAND;
  const after = structuredClone(state);
  const bare = after.cities['roma' as CityId];
  if (!bare) throw new Error('no Roma');
  bare.guards = [];
  bare.garrison -= bands * GUARD_BAND;
  const share = Math.round(
    Math.min(1, warReadiness(after, buildWorld(map), carthage, rome)?.readiness ?? 0) * 100,
  );
  return saveGame(
    state,
    pageData({
      chronicle,
      camera: undefined,
      selection: undefined,
      panel: undefined,
      occupied: new Map(),
      told: new Set([
        'threat:carthage:70',
        `threat-stop:carthage:50:${stoppedAt === 0 ? share : Math.min(share - stoppedAt, Math.floor(share / THREAT_BAND) * THREAT_BAND - 1)}:roma`,
      ]),
      weakSieges: new Map(),
    }),
  );
}
