<script lang="ts">
  import { reasonText, whole } from '../app/names.ts';
  import { termsText, type PeaceAnswer } from '../sim/ai/peace.ts';
  import { GOLD_PER_POINT } from '../sim/peace/terms.ts';
  import { peaceForecast } from '../sim/peace/forecast.ts';
  import type { DeepReadonly } from '../sim/deep-readonly.ts';
  import type { CityId, FactionId } from '../sim/ids.ts';
  import type { Order } from '../sim/orders/orders.ts';
  import type { GameState } from '../sim/state/game-state.ts';
  import type { PeaceTerms } from '../sim/state/peace.ts';
  import type { Actions } from './actions.ts';
  import { unansweredOffer } from '../app/modals.ts';
  import {
    standingThreats,
    THREAT_WARN,
    weighedNotes,
    type TrainingMuster,
  } from '../app/threat-news.ts';
  import { trainingThreats } from './recruit-threats.ts';
  import { afterWaiting } from './buildings-text.ts';
  import type { World } from '../sim/world/world.ts';
  import {
    newestOfferToPlayer,
    PEACE_TEXT,
    peaceVerdict,
    truceText,
    waitsToTalk,
    warRoomOf,
    promisedAnswer,
    promisedFor,
    type WarRow,
  } from './war-room.ts';

  let {
    game,
    world,
    pending,
    paused,
    told,
    actions,
    close,
  }: {
    game: DeepReadonly<GameState>;
    world: World;
    pending: readonly Order[];
    paused: boolean;
    told: ReadonlySet<string>;
    actions: Actions;
    close: () => void;
  } = $props();

  type Payer = 'nobody' | 'us' | 'them';

  const room = $derived(warRoomOf(game, pending, world));
  const waitingDay = $derived(afterWaiting(game, pending, world));
  /**
   * What the men in training do to each field-army threat, reckoned while the game is paused, in
   * a task of its own: it plays the days to the last muster through the rules, as a recruit card does.
   */
  let training = $state<ReadonlyMap<FactionId, TrainingMuster> | undefined>(undefined);
  $effect(() => {
    training = undefined;
    if (!paused) return;
    const at = waitingDay;
    const timer = setTimeout(() => (training = trainingThreats(at, world)), 0);
    return () => clearTimeout(timer);
  });
  const threats = $derived(standingThreats(game, world, waitingDay, training, told));
  const near = $derived(threats.filter((threat) => (threat.readiness ?? 0) >= THREAT_WARN));
  const others = $derived(threats.filter((threat) => (threat.readiness ?? 0) < THREAT_WARN));
  // A warning points the player here, so the powers near war and what counts against them open
  // the panel, and the other powers wait below the wars, so a war and its offers stay in view.
  const nearNotes = $derived(weighedNotes(game, near));
  const otherNotes = $derived(
    weighedNotes(game, others).filter((note) => !nearNotes.includes(note)),
  );
  let open = $state<FactionId | undefined>(undefined);
  let payer = $state<Payer>('nobody');
  let gold = $state(0);
  let cities = $state<CityId[]>([]);

  /** The enemy whose offer waits for the player's answer. */
  const waiting = $derived(unansweredOffer(game, pending));
  const shown = $derived(room.wars.find((war) => war.enemy === (open ?? waiting)) ?? room.wars[0]);
  /** The day of the latest offer to the player that the panel has shown. */
  let shownUpTo = -1;
  // A new offer shows its own war, whichever war the player had open, and the panel stays
  // on it once answered, so the answer and a counter show there.
  $effect(() => {
    const latest = newestOfferToPlayer(game, shownUpTo);
    if (!latest) return;
    shownUpTo = latest.madeOn;
    if (room.wars.some((war) => war.enemy === latest.from)) open = latest.from;
  });

  function payerOf(war: WarRow, who: Payer): FactionId | undefined {
    return who === 'us' ? game.player : who === 'them' ? war.enemy : undefined;
  }

  function written(war: WarRow): PeaceTerms {
    const by = payerOf(war, payer);
    if (!by) return { kind: 'asThingsStand' };
    return { kind: 'payment', payer: by, gold: Math.max(0, Math.round(gold || 0)), cities };
  }

  const draft = $derived(shown && written(shown));
  const draftAnswer = $derived(
    shown && draft
      ? promisedAnswer(game, promisedFor(game, pending, world, shown.enemy), shown.enemy, draft)
      : undefined,
  );
  const payerCities = $derived.by(() => {
    const by = shown && payerOf(shown, payer);
    return by ? Object.values(game.cities).filter((city) => city.owner === by) : [];
  });

  function choose(war: WarRow) {
    open = war.enemy;
    payer = 'nobody';
    gold = 0;
    cities = [];
  }

  function offer(war: WarRow, terms: PeaceTerms) {
    actions.issue({
      kind: 'offerPeace',
      faction: game.player,
      to: war.enemy,
      terms,
      forecast: peaceForecast(game, war.enemy, game.player, terms),
    });
  }

  function answer(war: WarRow, accept: boolean) {
    const terms = war.theirOffer?.terms;
    if (!terms) return;
    actions.issue(
      accept
        ? { kind: 'acceptPeace', faction: game.player, from: war.enemy, terms }
        : { kind: 'refusePeace', faction: game.player, from: war.enemy },
    );
  }

  function points(value: number): string {
    return value > 0 ? `+${value}` : `${value}`;
  }
</script>

{#snippet reckoning(answer: PeaceAnswer)}
  <ul class="factors">
    {#each [...answer.wish.factors, answer.terms] as factor (factor.kind)}
      <li class={factor.points > 0 ? 'good' : factor.points < 0 ? 'bad' : ''}>
        {factor.text} <span class="points">{points(factor.points)}</span>
      </li>
    {/each}
  </ul>
{/snippet}

<section class="panel wars" data-testid="wars-panel" aria-label="Wars and peace">
  <div class="head">
    <h2>Wars and peace</h2>
    <button type="button" class="close" aria-label="Close" onclick={close}>×</button>
  </div>
  {#if waiting && shown?.enemy === waiting}
    <p class="muted" data-testid="peace-paused">
      {paused
        ? 'The game is paused for your answer. It runs again only when you resume it.'
        : `The game runs while ${shown.name}'s offer waits for your answer.`}
    </p>
  {/if}

  {#snippet atPeace(heading: string, rows: typeof threats, notes: readonly string[])}
    <h3>{heading}</h3>
    <ul class="facts" data-testid="threats">
      {#each rows as threat (threat.power)}
        <li data-testid="threat-row" class:bad={(threat.readiness ?? 0) >= THREAT_WARN}>
          {threat.text}
        </li>
      {/each}
    </ul>
    {#each notes as note (note)}
      <p class="note" data-testid="threat-note">{note}</p>
    {/each}
  {/snippet}
  {#if near.length > 0}
    {@render atPeace('At peace', near, nearNotes)}
  {/if}

  {#if room.wars.length === 0}
    <div data-testid="wars-at-peace">
      <p>You are at war with no one.</p>
      <p>{PEACE_TEXT.start}</p>
      <p>{PEACE_TEXT.end}</p>
    </div>
  {:else}
    <div class="tabs">
      {#each room.wars as war (war.enemy)}
        <button
          type="button"
          data-testid="war-tab"
          aria-pressed={war.enemy === shown?.enemy}
          onclick={() => choose(war)}>{war.name}</button
        >
      {/each}
    </div>
  {/if}

  {#if shown}
    {@const war = shown}
    <div class="war" data-testid="war-row" data-enemy={war.enemy}>
      <p class={war.standing.score > 0 ? 'good' : war.standing.score < 0 ? 'bad' : ''}>
        <strong>At war with {war.name}.</strong>
        <span data-testid="war-summary">{war.summary}</span>
      </p>
      <ul class="facts">
        {#each war.facts as fact (fact)}<li>{fact}</li>{/each}
      </ul>
      {#if war.volatile}
        <p class="muted" data-testid="peace-forecast-warning">
          A battle or siege in this war is under way. This forecast may change with it before {war.name}
          answers.
        </p>
      {/if}

      {#if war.theirOffer}
        <div class="offer" data-testid="their-offer">
          <p><strong>{war.theirOffer.text}</strong></p>
          {#if war.theirOffer.funds}
            <p data-testid="peace-funds">{war.theirOffer.funds}</p>
          {/if}
          {#if war.theirOffer.change}
            <p data-testid="peace-price-rise">{war.theirOffer.change}</p>
          {/if}
          <p data-testid="peace-truce">{war.theirOffer.truce}</p>
          {#if war.theirOffer.problem}
            <p class="bad">
              These terms cannot be met: {reasonText(game, war.theirOffer.problem)}.
            </p>
          {/if}
          {#if war.theirOffer.answered}
            <p data-testid="peace-answered">{war.theirOffer.answered}</p>
          {:else if !war.ourOffer}
            {#if war.theirOffer.counter}
              {@const counter = war.theirOffer.counter}
              <div class="counter" data-testid="peace-counter">
                <p>{counter.text}</p>
                <button
                  type="button"
                  data-testid="send-counter"
                  onclick={() => offer(war, counter.terms)}
                >
                  Send offer — {counter.terms.kind === 'payment'
                    ? termsText(game, counter.terms, game.player)
                    : 'peace as things stand'}
                </button>
              </div>
            {/if}
            <p class="muted">{war.theirOffer.refusing}</p>
            <div class="row">
              <button
                type="button"
                data-testid="accept-peace"
                disabled={war.theirOffer.problem !== undefined}
                onclick={() => answer(war, true)}>Accept peace</button
              >
              <button
                type="button"
                class="danger"
                data-testid="refuse-peace"
                onclick={() => answer(war, false)}>Refuse</button
              >
            </div>
          {/if}
        </div>
      {/if}

      {#if war.ourOffer}
        <p class="muted" data-testid="our-offer">{war.ourOffer}</p>
      {/if}

      <h3>Offer peace</h3>
      {#if war.talks}<p class="bad" data-testid="peace-talks">{war.talks}</p>{/if}
      <ul class="choices">
        {#each war.choices as choice (choice.label)}
          <li data-testid="peace-choice">
            <button
              type="button"
              disabled={choice.answer.problem !== undefined || war.ourOffer !== undefined}
              onclick={() => offer(war, choice.terms)}
            >
              Send offer — {choice.label}{choice.terms.kind === 'payment'
                ? `: ${termsText(game, choice.terms, game.player)}`
                : ''}
            </button>
            {#if !waitsToTalk(choice.answer)}<span class={choice.answer.accepts ? 'good' : 'bad'}
                >{peaceVerdict(game, choice.answer)}</span
              >{/if}
            <span class="muted" data-testid="peace-choice-truce">{choice.truce}</span>
          </li>
        {/each}
      </ul>

      <fieldset class="terms">
        <legend>Your terms</legend>
        <label><input type="radio" bind:group={payer} value="nobody" /> Nothing changes hands</label
        >
        <label><input type="radio" bind:group={payer} value="us" /> You pay {war.name}</label>
        <label><input type="radio" bind:group={payer} value="them" /> {war.name} pays you</label>
        {#if payer !== 'nobody'}
          <label class="gold"
            >Gold <input
              type="number"
              min="0"
              step="50"
              data-testid="peace-gold"
              bind:value={gold}
            /></label
          >
          {#if payerCities.length > 1}
            <div class="cities">
              {#each payerCities as city (city.id)}
                <label
                  ><input
                    type="checkbox"
                    value={city.id}
                    bind:group={cities}
                    data-testid="peace-city"
                  />
                  {city.name}</label
                >
              {/each}
            </div>
          {/if}
        {/if}
      </fieldset>

      {#if draftAnswer && draft}
        {#if !waitsToTalk(draftAnswer)}
          <p class={draftAnswer.accepts ? 'good' : 'bad'} data-testid="peace-verdict">
            {peaceVerdict(game, draftAnswer)}
          </p>
        {/if}
        {@render reckoning(draftAnswer)}
        {#if war.ourOffer === undefined}
          <p data-testid="peace-draft-truce">{truceText(game, war.enemy, draft, game.day + 1)}</p>
        {/if}
        <div class="row">
          <button
            type="button"
            data-testid="offer-peace"
            disabled={draftAnswer.problem !== undefined || war.ourOffer !== undefined}
            onclick={() => offer(war, draft)}>Send these terms</button
          >
        </div>
        <p class="muted">
          {war.name} answers with the next day by this same reckoning. A refused offer costs nothing.
        </p>
      {/if}
    </div>
  {/if}

  {#if others.length > 0}
    {@render atPeace(near.length > 0 ? 'Also at peace' : 'At peace', others, otherNotes)}
  {/if}
  {#if room.truces.length > 0}
    <h3>Truces</h3>
    <ul class="facts" data-testid="truces">
      {#each room.truces as truce (truce.enemy)}
        <li data-testid="truce-row">{truce.text}</li>
      {/each}
    </ul>
  {/if}
  {#if room.wars.length > 0}
    <p class="muted small">A point of the reckoning is {whole(GOLD_PER_POINT)} gold.</p>
  {/if}
</section>

<style>
  .wars {
    width: 360px;
    max-width: 100%;
    min-height: 0;
    max-height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .head {
    justify-content: space-between;
  }

  .close {
    padding: 0 8px;
  }

  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 6px 0;
  }

  .facts,
  .factors,
  .choices {
    margin: 2px 0;
    padding-left: 1.1em;
  }

  .choices {
    padding-left: 0;
    list-style: none;
  }

  .choices li {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    margin-bottom: 4px;
  }

  .choices button {
    text-align: left;
  }

  .points {
    font-variant-numeric: tabular-nums;
  }

  .offer {
    margin: 6px 0;
    padding: 6px 8px;
    border: 1px solid var(--rule);
    border-radius: 3px;
  }

  .counter {
    margin: 4px 0;
    padding: 4px 6px;
    border-left: 3px solid var(--good);
  }

  .counter button {
    text-align: left;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 4px 0;
  }

  .terms {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 6px 0;
    padding: 4px 8px 6px;
    border: 1px solid rgb(122 75 42 / 40%);
    border-radius: 3px;
  }

  .gold input {
    width: 7em;
  }

  .cities {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
  }

  .small {
    font-size: 12px;
  }

  .note {
    margin: 2px 0;
  }
</style>
