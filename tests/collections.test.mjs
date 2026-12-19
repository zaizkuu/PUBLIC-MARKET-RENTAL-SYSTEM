import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionRows, collectionTotals, collectionsBySection, monthsEnding, monthlyIncome, defaultSignatories, cleanSignatories } from '../src/collections.ts';

const pay = (period, paidOn, amount, discount = 0) => ({ period, paidOn, amount, discount });
const tenants = [
  { id: 'T1', name: 'Ana Cruz', stallId: 'DS-10', section: 'Dry Goods', rentPayments: { '2026-11': pay('2026-11', '2026-11-04', 950, 50), '2026-12': pay('2026-12', '2026-12-09', 1000) } },
  { id: 'T2', name: 'Ben Uy', stallId: 'DS-2', section: 'Dry Goods', rentPayments: { '2026-12': pay('2026-12', '2026-12-09', 1500) } },
  { id: 'T3', name: 'Cora Lim', stallId: 'FS-1', section: 'Fish', rentPayments: { '2026-12': pay('2026-12', '2026-12-01', 800) } },
];
const ended = [
  { id: 'T9', name: 'Dan Go', stallId: 'FS-4', section: 'Fish', rentPayments: { '2026-12': pay('2026-12', '2026-12-03', 700), '2026-10': pay('2026-10', '', 700) } },
];

test('the report lists every payment received in the range, ended tenancies included, in date order', () => {
  const rows = collectionRows(tenants, ended, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(rows.map((r) => [r.paidOn, r.stallId]), [
    ['2026-12-01', 'FS-1'], ['2026-12-03', 'FS-4'], ['2026-12-09', 'DS-2'], ['2026-12-09', 'DS-10'],
  ]);
  assert.equal(rows[1].ended, true);
  const totals = collectionTotals(rows);
  assert.equal(totals.collected, 4000);
  assert.equal(totals.count, 4);
});

test('rent shown is what was collected plus the discount', () => {
  const [row] = collectionRows(tenants, [], { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(row.rent, 1000);
  assert.equal(row.amount, 950);
  assert.equal(collectionTotals([row]).discount, 50);
});

test('a section filter and a payment with no date (filed under its month) work', () => {
  const fish = collectionRows(tenants, ended, { from: '2026-10-01', to: '2026-10-31', section: 'Fish' });
  assert.deepEqual(fish.map((r) => r.tenantId), ['T9']);
  const bySection = collectionsBySection(collectionRows(tenants, ended, { from: '2026-12-01', to: '2026-12-31' }));
  assert.deepEqual(bySection.map((s) => [s.section, s.collected]), [['Dry Goods', 2500], ['Fish', 1500]]);
});

test('monthly income puts rent in the month paid and paid utility bills in their month', () => {
  const months = monthsEnding('2026-12', 3);
  assert.deepEqual(months, ['2026-10', '2026-11', '2026-12']);
  const bills = [
    { type: 'Electricity', period: '2026-12', amount: 300, status: 'Paid' },
    { type: 'Water', period: '2026-12', amount: 120.5, status: 'Paid' },
    { type: 'Water', period: '2026-12', amount: 99, status: 'Unpaid' },
  ];
  const income = monthlyIncome(tenants, ended, bills, months);
  assert.deepEqual(income.map((m) => m.total), [700, 950, 4420.5]);
  assert.equal(income[2].rent, 4000);
});

test('monthsEnding crosses a year boundary', () => {
  assert.deepEqual(monthsEnding('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02']);
});

test('signatories default to the officer printing and never repeat the same person', () => {
  const me = { name: 'Engr. Luz M. Maderazo', position: 'Market Supervisor III' };
  const s = defaultSignatories(me, me);
  assert.deepEqual(s.map((x) => x.role), ['Prepared by', 'Certified correct', 'Approved by']);
  assert.equal(s[0].name, me.name);
  assert.equal(s[1].name, '');
  assert.deepEqual(cleanSignatories([{ name: 'X', position: 7 }], s)[0], { role: 'Prepared by', name: 'X', position: me.position });
  assert.equal(cleanSignatories('junk', s), s);
});
