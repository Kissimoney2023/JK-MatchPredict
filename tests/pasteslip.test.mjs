import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSlipText} from '../server/ticket.mjs';
import {pickKind, pickLabel, pickProbability, slipsSummary} from '../server/pickstats.mjs';

const SPORTTIP = `Kombiwette (4)
Real Oviedo                1.65
Endergebnis
Real Oviedo : UD Las Palmas
LaLiga 2, Fussball
Mo. 02.11.2026 16:15
Over                       1.25
1. Halbzeit - Over/Under 0,5
Sassuolo : Fiorentina
Serie A, Fussball
Mo. 02.11.2026 18:30
Deportivo De A Coruna      2.10
Endergebnis
Deportivo De A Coruna :
Osasuna
LaLiga, Fussball
Mo. 02.11.2026 21:00
Benfica                    1.09
Endergebnis
Benfica : Alverca
Liga Portugal, Fussball
Mo. 02.11.2026 21:45
Gesamtquote                12.75
Gesamteinsatz          CHF 5.00
Max. Gewinn            CHF 63.75`;

test('a pasted Sporttip slip becomes legs with pick, market, match and price', () => {
  const legs = parseSlipText(SPORTTIP);
  assert.equal(legs.length, 4);
  assert.deepEqual(
    legs.map((l) => [l.pick, l.odds, l.market, l.match]),
    [
      ['Real Oviedo', 1.65, 'Endergebnis', 'Real Oviedo : UD Las Palmas'],
      ['Over', 1.25, '1. Halbzeit - Over/Under 0,5', 'Sassuolo : Fiorentina'],
      ['Deportivo De A Coruna', 2.1, 'Endergebnis', 'Deportivo De A Coruna : Osasuna'],
      ['Benfica', 1.09, 'Endergebnis', 'Benfica : Alverca'],
    ],
  );
  assert.equal(legs[0].label, 'Real Oviedo · Real Oviedo : UD Las Palmas');
  assert.equal(legs[1].label, 'Over (1. Halbzeit - Over/Under 0,5) · Sassuolo : Fiorentina');
  assert.equal(legs[0].p, 57.7, 'the chance comes from the price with the margin removed');
  assert.equal(legs[0].kickoff, '2026-11-02T16:15');
  assert.ok(legs.every((l) => l.manual));
  // Plain "name price" lines work too; totals and noise are ignored.
  const plain = parseSlipText('Reims win 1.57\nCombo total 12.75\nPSV 2,00\n\nnothing here');
  assert.deepEqual(
    plain.map((l) => [l.label, l.odds]),
    [
      ['Reims win', 1.57],
      ['Combo total', 12.75],
      ['PSV', 2],
    ],
  );
  assert.deepEqual(parseSlipText(''), []);
  assert.deepEqual(
    parseSlipText('Gesamtquote 12.75\nGesamteinsatz CHF 5.00'),
    [],
    'slip totals are not legs',
  );
});

test('typed legs saved as a slip behave like picks in the slips record and settle by hand', () => {
  const leg = (label, odds, p, result = null) => ({
    id: 'm-' + label,
    market: 'manual',
    label,
    price: odds,
    probability: p,
    slip: 'Mon 2 Nov',
    outcome: 0,
    result,
  });
  const a = leg('Real Oviedo · Real Oviedo : UD Las Palmas', 1.65, 57.7, 'incorrect');
  const b = leg('Benfica · Benfica : Alverca', 1.09, 87.4, 'correct');
  assert.equal(pickLabel(a), 'Real Oviedo · Real Oviedo : UD Las Palmas');
  assert.equal(pickProbability(a), 57.7);
  assert.equal(pickKind(a), 'Typed in');
  const s = slipsSummary([a, b]);
  assert.equal(s.slips[0].status, 'lost');
  assert.equal(s.slips[0].price, Math.round(1.65 * 1.09 * 100) / 100);
  assert.equal(s.legsCorrect, 1);
});

test('the slip calculator pastes a slip and saves typed legs; the slips block settles them by hand', async () => {
  const {slipHtml} = await import('../public/js/views/slip.js');
  const html = slipHtml([], '', {
    manual: [
      {label: 'Real Oviedo · Real Oviedo : UD Las Palmas', odds: 1.65, p: 57.7, manual: true},
      {label: 'Benfica · Benfica : Alverca', odds: 1.09, p: 87.4, manual: true},
    ],
  });
  assert.match(html, /id="slip-paste"/);
  assert.match(html, /data-paste-slip/);
  assert.match(html, /data-save-manual-slip/);
  assert.match(html, /id="manual-slip-label"/);
  assert.doesNotMatch(slipHtml([], ''), /data-save-manual-slip/, 'nothing to save without legs');
  const {slipsBlockForTest} = await import('../public/js/views/slips.js');
  const local = {
    'Mon 2 Nov': {
      stake: 5,
      shape: 'accumulator',
      legs: [
        {label: 'Real Oviedo · Real Oviedo : UD Las Palmas', odds: 1.65, p: 57.7, result: null},
        {label: 'Benfica · Benfica : Alverca', odds: 1.09, p: 87.4, result: 'correct'},
      ],
    },
  };
  const block = slipsBlockForTest([], {shapes: {}, local});
  assert.match(block, /Mon 2 Nov/);
  assert.match(block, /Open/);
  assert.match(block, /data-manual-result="Mon 2 Nov:0:correct"/);
  assert.match(block, /data-manual-result="Mon 2 Nov:0:incorrect"/);
  assert.match(block, /data-manual-result="Mon 2 Nov:0:void"/);
  assert.match(block, /still open/);
  local['Mon 2 Nov'].legs[0].result = 'correct';
  const settled = slipsBlockForTest([], {shapes: {}, local});
  assert.match(settled, /Won/);
  assert.match(settled, /returned 8\.99/); // 5 × 1.65 × 1.09
});
