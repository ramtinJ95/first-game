import { describe, expect, test } from 'vitest';
import type { FactionId } from '../../src/sim/ids.ts';
import { endedBy, type Parts } from './warning-parts.ts';

const minor = () => false;
const parts = (over: Partial<Parts>): Parts => ({
  readiness: 0.85,
  pressed: false,
  own: 6000,
  free: 6000,
  pressureFree: 6000,
  front: 7000,
  all: 4000,
  hoard: 0,
  stayedHome: 0.05,
  heldBy: [],
  ...over,
});

describe('why a passed warning ended', () => {
  test("a treasury Rome spent, when the power weighed the odds, is Rome's answer through its gold", () => {
    const at = parts({ hoard: 0.1 });
    expect(endedBy(at, parts({ hoard: 0, readiness: 0.77 }), minor)).toBe("rome's spent treasury");
  });

  test('a treasury Rome spent counts for nothing against a power that pressed its field armies', () => {
    const at = parts({ pressed: true, hoard: 0.1 });
    const now = parts({ pressed: true, hoard: 0, all: 4400, readiness: 0.77 });
    expect(endedBy(at, now, minor)).toBe('rome answered');
  });

  test('the blockade garrison of a war it already fought, which only pressure holds back, ends a pressed stand', () => {
    const cirta = 'cirta' as FactionId;
    const at = parts({ pressed: true, free: 5800, pressureFree: 4000, heldBy: [cirta] });
    const now = parts({
      pressed: true,
      free: 5800,
      pressureFree: 3000,
      heldBy: [cirta],
      readiness: 0.6,
    });
    expect(endedBy(at, now, minor)).toBe('held back by a war it already fought');
  });

  test('its own losses, with what its wars hold back unchanged, are its own armies falling', () => {
    const cirta = 'cirta' as FactionId;
    const at = parts({ free: 5000, heldBy: [cirta] });
    const now = parts({ own: 4800, free: 3800, heldBy: [cirta], readiness: 0.65 });
    expect(endedBy(at, now, minor)).toBe('its own armies fell');
  });
});
