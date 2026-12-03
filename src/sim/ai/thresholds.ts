import type { SharedTroop } from '../troops.ts';

/**
 * Every number the faction AI decides by. `npm run sim:ai` plays the new game under
 * them, and `sim:battles`, `sim:economy`, and `sim:sieges` gave the starting values.
 */

/** A power keeps gold and food for this many days of its upkeep, counting recruits in training. */
export const RESERVE_DAYS = 60;
/** A recruit is raised only while the daily balance after its upkeep stays at least this share of the income. */
export const MIN_BALANCE_SHARE = 0.1;
/** The share of its men a power wants in each troop. It raises the troop furthest below its share. */
export const TROOP_MIX: Readonly<Record<SharedTroop, number>> = {
  spearmen: 0.35,
  swordsmen: 0.2,
  archers: 0.15,
  skirmishers: 0.05,
  lightCavalry: 0.1,
  heavyCavalry: 0.15,
};
/** The share of a shared troop's place in the mix that a power gives to its own troop that stands in for it. */
export const SIGNATURE_SHARE = 0.5;

/** A power declares war when its free strength is this many times the neighbour's, before distance. */
export const WAR_ODDS = 2;
/**
 * The most odds a power needs against a rival great power, so that rivals press each
 * other, and a player who stays at home, while minor cities are still left.
 */
export const RIVAL_ODDS = 1;
/**
 * A power at war with no great power declares on a great-power neighbour that has kept
 * to its homeland once its own armies outweigh that neighbour's this many times.
 */
export const RIVAL_PRESSURE_ODDS = 2;
/** A great power that stands at this share of the strength it needs to declare war on the player is on notice, */
export const NOTICE_SHARE = 0.8;
/**
 * and declares on the player only after it has stood there this many days in a row, so the
 * warning the player is given comes at least this long before the war: long enough to
 * raise men, who train in 10 to 30 days, or to bring an army home.
 */
export const NOTICE_DAYS = 30;
/**
 * From the first day of the year MUSTER_FROM_YEAR to the last of MUSTER_UNTIL_YEAR, a great power
 * that stands at this share or more of the strength it needs to declare war on the player starts
 * no war on a minor, so its armies stay free for the player. Proposed after the nineteenth
 * play-through, when a prepared Rome met only warnings in years 1 to 6: each warning was answered
 * and the power turned back to the minors, and its armies left with it. With the prepared Rome of
 * `npm run sim -- slide`, seeds 1 to 20, the first war on Rome came in years 2 to 4 in 11 games
 * against 1, and at 0.5 in 10. A power on notice that kept its armies from day 1 brought the first
 * war in year 1, before Rome's gold could answer a warning, and one that kept them to year 10
 * nearly four wars a game.
 */
export const MUSTER_SHARE = 0.6;
export const MUSTER_FROM_YEAR = 2;
export const MUSTER_UNTIL_YEAR = 4;
/**
 * A great power that holds at least this share of all cities, and more than any other,
 * leads. Its neighbours declare war on it with no more than COALITION_ODDS, so the
 * others turn on a power that runs away.
 */
export const LEADER_SHARE = 0.2;
export const COALITION_ODDS = 0.8;
/**
 * Against a rival great power whose treasury is at its limit, a power past ADMIN_CITIES
 * needs this share less of its odds, times the share of its cities past ADMIN_CITIES,
 * and in proportion for a treasury part full: a realm of 16 cities needs three eighths
 * less against a full treasury. Past that number of cities a realm's gold arms no more
 * men than a smaller rival's, so a rich rival is weighed by what a peace would make it
 * pay. With the cautious Rome of `npm run sim -- threat -- --peaceful`, seeds 1 to 20
 * over ten years, a great power declared war on Rome in 13 seeds at 0.75, every first
 * war in years 6 to 10, and in 18 at 1, where Rome ended four seeds on one or two cities.
 */
export const HOARD_ODDS_SHARE = 0.75;
/**
 * Against a rival great power that holds no more cities than the map gave it, a power needs
 * this share less of its odds for each year since the game began, to at most STAY_HOME_CAP,
 * whether it weighs the rival's city or presses its field armies. A rival that holds a city
 * more than its homeland ends it; one that loses it again is weighed so again in full that day,
 * as a realm back at its start that has not grown. Agreed after the fourteenth play-through,
 * in which a Rome that built and stayed home met no war in ten years: with the measuring Romes
 * of `npm run sim -- slide`, seeds 1 to 40, a Rome that ignores warnings lost 86 cities against
 * 20, and one that answers them 7 against 0, with the world's targets as before.
 */
export const STAY_HOME_PER_YEAR = 0.015;
export const STAY_HOME_CAP = 0.15;
/** The odds a power at peace with everyone needs, whatever the distance, so that a long peace can end. */
export const PEACE_WAR_ODDS = 1.6;
/**
 * Against a minor, the odds a power needs are multiplied by its cities over the cities the
 * map gave it, raised to this power. With peace in the game, a median of 26 of the 60
 * minors stood at year 5 at 0.5 and 36 at 1.
 */
export const SATED_EXPONENT = 0.75;
/** Against a minor, the odds a power at war needs grow by their own size for each this many km between the nearest cities. */
export const WAR_DISTANCE_KM = 800;
/** A neighbour is a faction with a city this close, in a straight line, to a city of the power. */
export const WAR_REACH_KM = 700;
/**
 * A neighbour's armies on land this close to its city nearest the power count in the
 * reckoning of a war, so a neighbour whose armies are far away or at sea invites one.
 */
export const WAR_FRONT_KM = 1500;

/** An army sets out for a city when its side is this many times the enemy armies near the city. */
export const ATTACK_ODDS = 1.2;
/**
 * An army sets out for a city only while its side has this many times the city's
 * garrison in men, so that it holds the blockade with men to spare. It keeps a siege
 * while the besiegers number BLOCKADE_ODDS times the garrison.
 */
export const GARRISON_ODDS = 1.3;
/** Enemy armies this close to a city defend it. */
export const DEFENDER_KM = 100;
/** A km at sea counts as this many km of road when the AI chooses a target. */
export const SEA_KM_FACTOR = 1.5;
/** An army storms when the storm takes the city with at least this chance. */
export const STORM_MIN_CHANCE = 0.9;
/** and when it is expected to cost no more than this share of the stormers. */
export const STORM_MAX_LOSS = 0.2;
/** An idle army whose mean morale is below this rests before it marches. */
export const MARCH_MORALE = 0.7;
/**
 * An idle army attacks an enemy army that stands idle in the field, away from its own
 * cities, within this many km, when it outweighs it and every enemy army beside it
 * ATTACK_ODDS times.
 */
export const PREY_KM = 300;
/**
 * An army of fewer men than this is a remnant: it takes no part in an attack, a relief,
 * or a group, and goes to the muster city, where recruits join it.
 */
export const REMNANT_MEN = 200;
/** An idle army waits at a city for recruits that muster there within this many days. */
export const RALLY_WAIT_DAYS = 10;

/** An army retreats when its side's strength in a battle falls below this share of the enemy's. */
export const RETREAT_ODDS = 0.4;
/** Armies march to lift a siege of their city when together they are this many times the besiegers. */
export const RELIEF_ODDS = 1.3;
/** Armies further than this from a besieged city do not march to relieve it. */
export const RELIEF_KM = 500;
/** With an enemy army this close to the capital, an army stays at the capital or returns to it. */
export const CAPITAL_GUARD_KM = 150;

/**
 * A power sacks a city it takes while its gold is below its reserve. Otherwise it
 * enslaves one while its manpower is below this, and occupies the rest.
 */
export const ENSLAVE_BELOW_MANPOWER = 2000;

/** A minor at war raises its cheapest troop when its gold covers the cost, and its gold and food this many days of the new deficit. */
export const MINOR_DEFICIT_DAYS = 365;

/**
 * Peace. A faction's wish for peace adds these, in the points of `warStanding` and
 * `termsPoints`, and it accepts terms when the wish and the terms' worth to it reach 0.
 */
/** A faction does not talk of peace in a war younger than this many days. */
export const MIN_WAR_DAYS = 60;
/** The wish grows by one point for every this many days of war, up to MAX_WEARINESS. */
export const WEARY_DAYS = 15;
export const MAX_WEARINESS = 30;
/** The wish grows by this for each other war the faction fights against a great power. */
export const OTHER_WAR_POINTS = 15;
/** The wish grows by this while the faction is short of gold or food. */
export const SHORTAGE_POINTS = 20;
/** A faction does not end a war for nothing: the wish starts this far below 0. */
export const PEACE_RESOLVE = 15;
/** A token clash is not a defeat: losses must exceed this share of survivors plus losses. */
export const SMALL_LOSS_SHARE = 0.1;
/** An even war can end as things stand once weariness has matched the fixed resolve. */
export const EVEN_WAR_DAYS = PEACE_RESOLVE * WEARY_DAYS;
/** After an offer in a war, an AI offers again in it only after this many days. */
export const OFFER_GAP_DAYS = 90;
/**
 * A winner opens no further above the least it would take than this many points, nor
 * more than halfway to the most the loser would give, so the first price is close to
 * the one a counter-offer finds.
 */
export const OPENING_MARGIN = 5;
/** Gold in the terms the AI writes is a multiple of this. */
export const GOLD_STEP = 50;
