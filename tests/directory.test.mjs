import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECTORY_ROWS, SECTION_LIST, VACANT, NO_NAME, buildDirectory,
  parseStallId, renumberForSection, nextStallNumber, rateForStallId, stallIdFor, compareStallIds, compareStallNumbers,
} from '../src/market/directory.ts';

/* Counted by hand from the masterlist of 11 November 2026 (stalls 1–211).
   KS #179 says NO STALL, so 210 rows load. The guard station (95) is counted
   with Fruits & Vegetables, where it stands. */
const MASTERLIST_SUMMARY = {
  'Kakanin': { stalls: 18, vacant: 6 },
  'Dried Fish/Eggs': { stalls: 10, vacant: 5 },
  'Fruits & Vegetables': { stalls: 65, vacant: 5 },
  'Meat': { stalls: 48, vacant: 5 },
  'Fish': { stalls: 63, vacant: 9 },
  'Temporary': { stalls: 6, vacant: 0 },
};

/* The directory covers the ground floor; the 2nd floor has its own list. */
const GROUND_FLOOR = SECTION_LIST.filter((s) => (s.floor ?? 1) === 1);

test('the transcription matches the masterlist, section by section', () => {
  assert.equal(DIRECTORY_ROWS.length, 210, 'Stalls 1–211 less the NO STALL row');
  for (const section of GROUND_FLOOR) {
    const rows = DIRECTORY_ROWS.filter(([, , code]) => code === section.code);
    assert.equal(rows.length, MASTERLIST_SUMMARY[section.name].stalls, `${section.name} stalls`);
    assert.equal(rows.filter(([, vendor]) => vendor === VACANT).length, MASTERLIST_SUMMARY[section.name].vacant, `${section.name} vacancies`);
  }
  assert.deepEqual(GROUND_FLOOR.map((s) => s.name), Object.keys(MASTERLIST_SUMMARY));
  assert.ok(!DIRECTORY_ROWS.some(([n]) => n === 179), 'KS #179 says NO STALL');
  assert.ok(!DIRECTORY_ROWS.some(([, vendor]) => vendor === NO_NAME));
  for (const [n, , , checks] of DIRECTORY_ROWS) assert.match(checks, /^L?B?$/, `row ${n} checks`);
});

test('every stall number appears once and every section code is distinct', () => {
  const numbers = DIRECTORY_ROWS.map(([n]) => n);
  assert.equal(new Set(numbers).size, numbers.length);
  assert.equal(new Set(SECTION_LIST.map((s) => s.code)).size, SECTION_LIST.length);
});

test('stall IDs carry the section code and the number exactly as printed', () => {
  const { stalls, tenancies } = buildDirectory();
  assert.equal(stalls[0].id, 'KS-1');
  assert.equal(stalls[0].section, 'Kakanin');
  assert.equal(stalls.find((s) => s.id === 'DS-5')?.tenant, 'OPERIO, JENEFER');
  assert.equal(stalls.find((s) => s.id === 'MS-15')?.section, 'Meat');
  assert.equal(stalls.find((s) => s.id === 'MS-28')?.section, 'Meat');
  assert.equal(stalls.find((s) => s.id === 'FV-7')?.section, 'Fruits & Vegetables');
  assert.equal(stalls.find((s) => s.id === 'FS-96')?.tenant, 'AVILA, DAISY');
  assert.equal(stalls.find((s) => s.id === 'KS-177')?.tenant, 'ESLABAN, JULIEFE');
  assert.equal(stalls.find((s) => s.id === 'DS-205')?.tenant, 'DADIZON, JOY');
  for (const stall of stalls) {
    const code = SECTION_LIST.find((s) => s.name === stall.section).code;
    assert.ok(stall.id.startsWith(`${code}-`), `${stall.id} is in ${stall.section}`);
  }
  // Vacant stalls are open; the guard post and the temporary vendors are held but rent to no tenant.
  assert.equal(stalls.find((s) => s.id === 'KS-74')?.status, 'Available');
  assert.equal(stalls.find((s) => s.id === 'KS-74')?.tenant, VACANT);
  assert.equal(stalls.find((s) => s.id === 'FV-95')?.status, 'Occupied');
  assert.ok(!tenancies.some((t) => t.stallId === 'FV-95'));
  assert.equal(stalls.find((s) => s.id === 'TS-207')?.tenant, 'Lumpia (temporary)');
  assert.ok(!tenancies.some((t) => t.stallId.startsWith('TS-')));
  const open = DIRECTORY_ROWS.filter(([, v]) => v === VACANT).length;
  assert.equal(tenancies.length, 210 - open - 1 - 6);
  // Each tenant record is numbered by its stall's number in the directory.
  assert.equal(tenancies.find((t) => t.stallId === 'DS-5')?.number, 5);
  // Section 43 rates: meat is 1,500, the rest 1,000; temporary vendors wait for a rate.
  assert.equal(tenancies.find((t) => t.stallId === 'MS-29')?.rent, 1500);
  assert.equal(tenancies.find((t) => t.stallId === 'KS-1')?.rent, 1000);
  assert.equal(rateForStallId('TS-206'), 0);
});

test('the W/LCA and BP columns tick LCA and BP on each stall', () => {
  const { stalls } = buildDirectory();
  const at = (id) => stalls.find((s) => s.id === id);
  assert.deepEqual([at('KS-1').lca, at('KS-1').permit], [true, 'With BP']);
  assert.deepEqual([at('FV-7').lca, at('FV-7').permit], [false, 'With BP']);
  assert.deepEqual([at('FV-10').lca, at('FV-10').permit], [false, 'No BP']);
  assert.deepEqual([at('MS-31').lca, at('MS-31').permit], [true, 'No BP']);
  // A dated W/LCA counts as signed, and keeps its date in the note.
  assert.equal(at('FV-9').lca, true);
  assert.match(at('FV-9').note, /6\.27\.22/);
  // A vacant stall has nobody to hold either, whatever is pencilled beside it.
  assert.deepEqual([at('FV-65').lca, at('FV-65').permit], [false, 'Not Recorded']);
  assert.equal(stalls.filter((s) => s.lca).length, 67);
  assert.equal(stalls.filter((s) => s.permit === 'With BP').length, 162);
});

test('names written in by hand are flagged, not guessed', () => {
  const { stalls } = buildDirectory();
  const at = (id) => stalls.find((s) => s.id === id);
  assert.equal(at('MS-17').tenant, 'TABOADA, LORENA');
  assert.match(at('MS-17').note, /LIPAYON, MARY JOY/);
  for (const id of ['MS-43', 'KS-74', 'KS-75', 'FS-122', 'FS-123', 'KS-173', 'KS-174', 'KS-176']) {
    assert.equal(at(id).status, 'Available', `${id} loads as vacant`);
    assert.match(at(id).note, /handwritten/i, `${id} says what was written in`);
  }
});

test('typed stall IDs are read against the chosen section', () => {
  assert.deepEqual(parseStallId('74', 'Kakanin'), { id: 'KS-74' });
  assert.deepEqual(parseStallId('ks-074', 'Kakanin'), { id: 'KS-74' });
  assert.deepEqual(parseStallId(' KS 213 ', 'Kakanin'), { id: 'KS-213' });
  assert.match(parseStallId('FS-12', 'Kakanin').error, /start with KS-/);
  assert.match(parseStallId('stall twelve', 'Kakanin').error, /stall number/);
  assert.equal(renumberForSection('KS-74', 'Fish'), 'FS-74');
  assert.equal(nextStallNumber(['KS-1', 'DS-212', 'STL-007']), 213);
  assert.equal(stallIdFor('fv', 5), 'FV-5');
  assert.equal(rateForStallId('MS-50'), 1500);
  assert.equal(rateForStallId('KK-01'), 1000, 'legacy prefixes still quote');
  assert.equal(rateForStallId('CS-28'), 1500, 'the earlier directory\'s chicken stalls still quote');
  assert.equal(rateForStallId('VS-11'), 1000);
  assert.deepEqual(['KS-10', 'KS-2', 'FS-105', 'KS-1'].sort(compareStallIds), ['FS-105', 'KS-1', 'KS-2', 'KS-10']);
  assert.deepEqual(['FS-105', 'DS-5', 'KS-74', 'KS-1', '—'].sort(compareStallNumbers), ['KS-1', 'DS-5', 'KS-74', 'FS-105', '—']);
  // Each floor numbers from 1: the 2nd floor follows the ground floor, and a new stall continues its own floor.
  assert.deepEqual(['PS-2', 'KS-1', 'PS-10', 'FS-105', 'PS-1'].sort(compareStallNumbers), ['KS-1', 'FS-105', 'PS-1', 'PS-2', 'PS-10']);
  assert.equal(nextStallNumber(['KS-1', 'DS-212', 'PS-54'], 1), 213);
  assert.equal(nextStallNumber(['KS-1', 'DS-212', 'PS-54'], 2), 55);
  assert.deepEqual(parseStallId('PS-01', '2nd Floor'), { id: 'PS-1' });
  assert.equal(rateForStallId('PS-1'), 0, 'no 2nd-floor rate until the office confirms one');
});
