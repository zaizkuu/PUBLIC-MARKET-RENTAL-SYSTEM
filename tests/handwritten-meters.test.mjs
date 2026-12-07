import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_METERS, GREEN_PRINTED_METERS, fillHandwrittenMeters } from '../src/market/handwrittenMeters.ts';
import { buildDirectory } from '../src/market/directory.ts';

const tenants = buildDirectory().tenancies.map(t => ({ ...t, meters: { Electricity: '', Water: 'water-kept' } }));
/* The masterlist puts someone else on these four stalls, so their meters wait for the office:
   MS-16 to MS-18 were illegible on the earlier directory, and FS-131 is now vacant. */
const NOT_CARRIED = new Set(['MS-16', 'MS-17', 'MS-18', 'FS-131']);
test('37 of the 41 photo stall assignments match their masterlist holders', () => {
  const filled = fillHandwrittenMeters(tenants);
  assert.equal(filled.filter(t => t.meters.Electricity).length, 37);
  for (const [stall, , serial] of PHOTO_METERS) {
    if (NOT_CARRIED.has(stall)) { assert.notEqual(filled.find(t => t.stallId === stall)?.meters.Electricity, serial); continue; }
    assert.equal(filled.find(t => t.stallId === stall).meters.Electricity, serial);
  }
  assert.ok(filled.every(t => t.meters.Water === 'water-kept'));
});
test('printed meters preserve letter suffixes, including the subsequently confirmed Cinco entry', () => {
  assert.equal(GREEN_PRINTED_METERS.length, 8);
  const filled = fillHandwrittenMeters(tenants);
  assert.equal(filled.find(t => t.stallId === 'FS-116').meters.Electricity, 'KW202392137224I');
  assert.equal(filled.find(t => t.stallId === 'MS-21').meters.Electricity, '202205304699I');
  assert.equal(filled.find(t => t.stallId === 'FV-71').meters.Electricity, '202205305666I');
});
test('existing serials, other tenants, and unconfirmed rows are preserved', () => {
  const original = tenants.find(t => t.stallId === 'FS-107');
  const existing = { ...original, meters: { ...original.meters, Electricity: 'OFFICE-ENTRY' } };
  const replacement = { ...original, name: 'New tenant' };
  assert.equal(fillHandwrittenMeters([existing])[0], existing);
  assert.equal(fillHandwrittenMeters([replacement])[0], replacement);
  for (const stall of ['KS-177']) {
    assert.equal(fillHandwrittenMeters(tenants).find(t => t.stallId === stall)?.meters.Electricity ?? '', '');
  }
});
test('new confirmed serials preserve punctuation and the other Saclay stall', () => {
  const filled = fillHandwrittenMeters(tenants);
  const serial = stall => filled.find(t => t.stallId === stall).meters.Electricity;
  assert.equal(serial('FV-70'), '42312.2');
  assert.equal(serial('FV-8'), '228775112');
  assert.equal(serial('FV-160'), 'WJF95902029');
  assert.equal(serial('MS-40'), '201800005435');
  assert.equal(serial('FV-184'), '2018000045793');   // VS-185 on the earlier directory
});
test('confirmed individual meters stay separate and Emoylan retains the other stall meter', () => {
  const filled = fillHandwrittenMeters(tenants);
  const serial = stall => filled.find(t => t.stallId === stall).meters.Electricity;
  assert.equal(serial('FS-118'), '2025929829481');
  assert.equal(serial('MS-56'), '250121231841');
  assert.equal(serial('FV-71'), '202205305666I');
  assert.equal(serial('MS-60'), '22007578');
  assert.equal(serial('MS-59'), '587782');
});
test('import is idempotent and accepts surname-first formatting', () => {
  const filled = fillHandwrittenMeters(tenants);
  assert.deepEqual(fillHandwrittenMeters(filled), filled);
  const holder = { ...tenants.find(t => t.stallId === 'FS-107'), name: 'ABANDO, JOEY' };
  assert.equal(fillHandwrittenMeters([holder])[0].meters.Electricity, '586854');
});
