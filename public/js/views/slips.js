import {pickLabel, pickPrice, pickProbability, slipsSummary} from '/pickstats.js';
import {shapeLines, shapeReturn, ticketOptions} from '/ticket.js';
import {$, esc} from '../dom.js';

const STATUS = {won: 'Won', lost: 'Lost', pending: 'Open', void: 'Void'};
const SHAPES_KEY = 'jk-slip-shapes'; // slip label -> {shape, stake}, this browser only
const LOCAL_KEY = 'jk-local-slips'; // slip label -> {stake, shape, legs: [{label, odds, p, result}]}
const DEFAULT_STAKE = 5;

const readJson = (key, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: the data lives in the page only
  }
};
const loadShapes = () => readJson(SHAPES_KEY, {});
const saveShapes = (shapes) => writeJson(SHAPES_KEY, shapes);

/** Slips made of typed legs (matches the app does not list), kept in this browser. */
export const loadLocalSlips = () => readJson(LOCAL_KEY, {});
export const saveLocalSlips = (slips) => writeJson(LOCAL_KEY, slips);

/** Adds typed legs to a local slip (a new one, or more legs on an existing label). */
export function addLocalSlip(label, legs, stake) {
  const slips = loadLocalSlips();
  const current = slips[label] ?? {legs: []};
  const known = new Set(current.legs.map((l) => l.label));
  slips[label] = {
    ...current,
    stake: Number(stake) > 0 ? Number(stake) : (current.stake ?? DEFAULT_STAKE),
    legs: [
      ...current.legs,
      ...legs
        .filter((l) => !known.has(l.label))
        .map((l) => ({
          label: l.label,
          odds: l.odds,
          p: l.p,
          kickoff: l.kickoff ?? null,
          result: null,
        })),
    ],
  };
  saveLocalSlips(slips);
  return slips[label];
}

/** Local slips as pick-shaped records, so the summary and the cards treat them like picks. */
const localPicks = (local) =>
  Object.entries(local).flatMap(([label, slip]) =>
    (slip.legs ?? []).map((l, i) => ({
      id: `local:${label}:${i}`,
      market: 'manual',
      label: l.label,
      price: l.odds,
      probability: l.p,
      slip: label,
      outcome: 0,
      result: l.result ?? null,
      local: true,
      index: i,
      forecast: {kickoff: l.kickoff ?? null},
    })),
  );

const money = (x) => (x > 0 ? '+' : '') + x.toFixed(2);

const resultButtons = (p) =>
  `<span class="manual-result">${['correct', 'incorrect', 'void']
    .map(
      (r) =>
        `<button type="button" data-manual-result="${esc(p.slip)}:${p.index}:${r}" aria-pressed="${p.result === r}" aria-label="${r === 'correct' ? 'won' : r === 'incorrect' ? 'lost' : 'void'}">${r === 'correct' ? '✓' : r === 'incorrect' ? '✗' : 'void'}</button>`,
    )
    .join('')}</span>`;

const legHtml = (p) => {
  const f = p.forecast ?? {};
  const chance = pickProbability(p);
  const price = pickPrice(p);
  const mark =
    p.result === 'correct'
      ? '<i class="chip w" role="img" aria-label="won">✓</i>'
      : p.result === 'incorrect'
        ? '<i class="chip l" role="img" aria-label="lost">✗</i>'
        : p.result === 'void'
          ? '<span class="tag">void</span>'
          : '<span class="tag">open</span>';
  const who = p.local ? '' : `${esc(f.home)} v ${esc(f.away)}: `;
  return `<li class="slip-card-leg">${mark}<span class="slip-card-what">${who}<strong>${esc(pickLabel(p))}</strong><small class="muted">${Number.isFinite(chance) ? chance + '%' : 'no estimate'}${price ? ' · at ' + price.toFixed(2) : ''}${p.score ? ' · ' + esc(p.score) : ''}${p.local ? ' · typed in' : ''}</small>${p.local ? resultButtons(p) : ''}</span></li>`;
};

/** The slip's legs in chance order, as the ticket module wants them, results included. */
const ticketLegs = (slip) =>
  [...slip.legs]
    .filter((p) => Number.isFinite(pickProbability(p)))
    .sort((a, b) => pickProbability(b) - pickProbability(a))
    .map((p) => ({
      label: pickLabel(p),
      p: pickProbability(p),
      odds: pickPrice(p),
      result: p.result ?? null,
    }));

/** The shape and stake chosen for a slip: the stored choice, else what a local slip was saved with. */
const choiceFor = (label, shapes, local) =>
  shapes[label] ??
  (local[label] ? {shape: local[label].shape, stake: local[label].stake} : undefined);

/** The "bought as" controls and, once settled, the money, for one slip. */
function boughtHtml(slip, chosen) {
  const legs = ticketLegs(slip);
  if (!legs.length) return '';
  const stake = Number(chosen?.stake) > 0 ? Number(chosen.stake) : DEFAULT_STAKE;
  const options = ticketOptions(legs, {stake}) ?? [];
  const select = `<label>Bought as<select data-slip-shape="${esc(slip.label)}"><option value="">— choose —</option>${options
    .map(
      (o) =>
        `<option value="${esc(o.id)}" ${chosen?.shape === o.id ? 'selected' : ''}>${esc(o.title)}${o.recommended ? ' (recommended)' : ''}</option>`,
    )
    .join(
      '',
    )}</select></label><label>Stake<input data-slip-stake="${esc(slip.label)}" inputmode="decimal" value="${esc(chosen?.stake ? String(chosen.stake) : '')}" placeholder="${DEFAULT_STAKE}" autocomplete="off" /></label>`;
  let result = '';
  const bought = chosen?.shape ? shapeLines(chosen.shape, legs) : null;
  if (bought) {
    const r = shapeReturn(legs, bought, {stake});
    const title = options.find((o) => o.id === chosen.shape)?.title ?? chosen.shape;
    const rec = options.find((o) => o.recommended);
    const recReturn =
      rec && rec.id !== chosen.shape ? shapeReturn(legs, shapeLines(rec.id, legs), {stake}) : null;
    result = `<p class="slip-money">${esc(title)}: stake ${stake.toFixed(2)}${
      r.pending
        ? ` · ${r.linesWon ? `returned ${r.returned.toFixed(2)} so far, ` : ''}still open`
        : ` → returned ${r.returned.toFixed(2)} (${money(r.profit)})`
    }${r.fairPriced ? ' <small class="muted">some legs at fair odds</small>' : ''}</p>${
      recReturn && !recReturn.pending
        ? `<p class="muted">Recommended shape (${esc(rec.title)}) would have returned ${recReturn.returned.toFixed(2)} (${money(recReturn.profit)}).</p>`
        : ''
    }`;
  }
  return `<div class="slip-bought">${select}</div>${result}`;
}

/** Staked, returned and net over the settled slips with a shape, and had the recommendation been bought each time. */
function moneySummary(slips, shapes, local) {
  const t = {staked: 0, returned: 0, recommended: 0, n: 0};
  for (const slip of slips) {
    const chosen = choiceFor(slip.label, shapes, local);
    if (!chosen?.shape) continue;
    const legs = ticketLegs(slip);
    const lines = shapeLines(chosen.shape, legs);
    if (!lines) continue;
    const stake = Number(chosen.stake) > 0 ? Number(chosen.stake) : DEFAULT_STAKE;
    const r = shapeReturn(legs, lines, {stake});
    if (!r || r.pending) continue;
    const rec = (ticketOptions(legs, {stake}) ?? []).find((o) => o.recommended);
    const rr = rec ? shapeReturn(legs, shapeLines(rec.id, legs), {stake}) : null;
    t.n++;
    t.staked += stake;
    t.returned += r.returned;
    t.recommended += rr && !rr.pending ? rr.returned : r.returned;
  }
  if (!t.n) return '';
  return ` Money on ${t.n} settled slip${t.n === 1 ? '' : 's'}: staked ${t.staked.toFixed(2)}, returned ${t.returned.toFixed(2)} (${money(t.returned - t.staked)}); the recommended shape every time would have returned ${t.recommended.toFixed(2)} (${money(t.recommended - t.staked)}).`;
}

/** The picks placed together, slip by slip, with how each one went and what it returned. */
export function slipsBlock(picks, {shapes = loadShapes(), local = loadLocalSlips()} = {}) {
  const s = slipsSummary([...picks, ...localPicks(local)]);
  if (!s.slips.length) return '';
  const cards = s.slips
    .map(
      (slip) =>
        `<article class="slip-card slip-${slip.status}"><div class="match-top"><strong>${esc(slip.label)}</strong><span class="tag">${STATUS[slip.status]}</span></div><ul class="slip-card-legs">${slip.legs.map(legHtml).join('')}</ul><p class="muted">${slip.n} leg${slip.n === 1 ? '' : 's'}${slip.price ? ` · price ${slip.price.toFixed(2)}` : ''}${slip.probability ? ` · chance at placement ${slip.probability}% (fair ${slip.fairOdds.toFixed(2)})` : ''}${slip.status === 'lost' ? ` · lost on ${slip.lostLegs.map((p) => esc(pickLabel(p))).join(', ')}` : ''}</p>${boughtHtml(slip, choiceFor(slip.label, shapes, local))}</article>`,
    )
    .join('');
  return `<h3>Slips</h3><p class="muted">${s.won} won · ${s.lost} lost · ${s.pending} open · legs ${s.legsCorrect} of ${s.legsSettled} settled legs won.${esc(moneySummary(s.slips, shapes, local))}</p><div class="slip-cards">${cards}</div>`;
}

let wired = false;
let lastPicks = [];

export function renderSlips(picks) {
  lastPicks = picks;
  const box = $('#slips');
  if (!box) return;
  box.innerHTML = slipsBlock(picks);
  box.classList.toggle('hidden', !box.innerHTML);
  if (wired) return;
  wired = true;
  const updateChoice = (label, patch) => {
    const shapes = loadShapes();
    shapes[label] = {...(shapes[label] ?? {}), ...patch};
    saveShapes(shapes);
    renderSlips(lastPicks);
  };
  box.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.slipShape !== undefined) updateChoice(t.dataset.slipShape, {shape: t.value});
    else if (t.dataset.slipStake !== undefined)
      updateChoice(t.dataset.slipStake, {stake: Number(String(t.value).replace(',', '.')) || 0});
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-manual-result]');
    if (!b) return;
    const parts = b.dataset.manualResult.split(':');
    const result = parts.pop();
    const index = Number(parts.pop());
    const label = parts.join(':');
    const local = loadLocalSlips();
    const leg = local[label]?.legs?.[index];
    if (!leg) return;
    leg.result = leg.result === result ? null : result; // a second tap undoes it
    saveLocalSlips(local);
    renderSlips(lastPicks);
  });
}

/** Exposed for the tests only. */
export const slipsBlockForTest = slipsBlock;
