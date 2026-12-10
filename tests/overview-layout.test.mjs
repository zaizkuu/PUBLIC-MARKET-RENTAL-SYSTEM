import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCorridor, buildOverview, turnOverview } from '../src/market/overviewLayout.ts';
import { buildDirectory } from '../src/market/directory.ts';
import { PHOTO_POSITIONS } from '../src/market/photoLayout.ts';

/* The ground floor's stalls where the layout sheets put them, as the map passes them in. */
const directory = buildDirectory().stalls;
/* A position the masterlist has no stall for (KS #179, 212) stays off the map. */
const stalls = PHOTO_POSITIONS.flatMap((p) => { const row = directory.find((s) => Number(s.id.split('-')[1]) === p.number); return row ? [{ ...p, id: row.id }] : []; });
const plan = buildOverview(stalls);
const slots = [...plan.slots.entries()].map(([id, s]) => ({ id, code: id.split('-')[0], number: Number(id.split('-')[1]), ...s }));
const overlaps = (a, b) => a.x < b.x + b.w - 0.001 && a.x + a.w > b.x + 0.001 && a.z < b.z + b.d - 0.001 && a.z + a.d > b.z + 0.001;

test('every ground-floor stall in the directory has one place in the overview', () => {
  assert.deepEqual([...plan.slots.keys()].sort(), stalls.map((s) => s.id).sort());
});

test('stalls never overlap each other, the hallway or the entrance, and stay on the floor', () => {
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
    assert.ok(!overlaps(slots[i], slots[j]), `Overlap: ${slots[i].id} and ${slots[j].id}`);
  }
  for (const s of slots) {
    assert.ok(!overlaps(s, plan.hallway), `${s.id} stands in the hallway`);
    assert.ok(!overlaps(s, plan.entrance), `${s.id} stands in the entrance`);
    assert.ok(s.x >= plan.floor.minX && s.x + s.w <= plan.floor.maxX && s.z >= plan.floor.minZ && s.z + s.d <= plan.floor.maxZ, `${s.id} is off the floor`);
  }
});

test('from the entrance: Kakanin, then Vegetables, then Fish and Meat, on both sides of the hallway', () => {
  const order = [['KS'], ['FV', 'DS', 'TS'], ['FS'], ['MS']];
  for (const side of ['left', 'right']) {
    const groups = order.map((codes) => slots.filter((s) => s.side === side && codes.includes(s.code)));
    groups.forEach((g, i) => assert.ok(g.length > 0, `${order[i].join('/')} has no stalls on the ${side}`));
    for (let i = 1; i < groups.length; i++) {
      const nearer = Math.min(...groups[i - 1].map((s) => s.z)), further = Math.max(...groups[i].map((s) => s.z + s.d));
      assert.ok(further <= nearer, `${order[i].join('/')} reaches nearer the entrance than ${order[i - 1].join('/')} on the ${side}`);
    }
  }
  for (const s of slots) {
    const besideHallway = s.side === 'left' ? s.x + s.w <= plan.hallway.x : s.x >= plan.hallway.x + plan.hallway.w;
    assert.ok(besideHallway, `${s.id} is on the wrong side of the hallway`);
  }
  assert.deepEqual(plan.boards.toSorted((a, b) => b.z - a.z).map((b) => b.text), ['KAKANIN', 'VEGETABLES', 'FISH', 'MEAT']);
});

test('each section is split evenly between the sides of the hallway', () => {
  for (const code of new Set(slots.map((s) => s.code))) {
    const left = slots.filter((s) => s.code === code && s.side === 'left').length, right = slots.filter((s) => s.code === code && s.side === 'right').length;
    assert.ok(Math.abs(left - right) <= 3, `${code} is split ${left}/${right}`);
  }
});

test('stalls keep the order and neighbours of the layout sheets', () => {
  const at = (id) => plan.slots.get(id);
  const sideOf = (ids) => [...new Set(ids.map((id) => at(id).side))];
  const range = (code, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${code}-${from + i}`);
  /* Facing rows on the meat and fish sheets face each other across the hallway. */
  assert.deepEqual(sideOf(range('MS', 15, 38)), ['right']); assert.deepEqual(sideOf(range('MS', 39, 62)), ['left']);
  assert.deepEqual(sideOf(range('FS', 105, 125)), ['right']); assert.deepEqual(sideOf(range('FS', 126, 149)), ['left']);
  /* Neighbours on a sheet row stand side by side in the same row. */
  for (const [a, b] of [['KS-1', 'KS-2'], ['KS-2', 'KS-3'], ['MS-15', 'MS-16'], ['MS-28', 'MS-29'], ['FS-117', 'FS-118'], ['FS-108', 'FS-109'], ['FV-11', 'FV-12'], ['DS-5', 'DS-6'], ['FV-7', 'FV-8']]) {
    assert.equal(at(a).z, at(b).z, `${a} and ${b} are not in one row`);
    assert.ok(Math.abs(Math.abs(at(a).x - at(b).x) - 1.9) < 0.001, `${a} and ${b} are not side by side`);
  }
  /* Read from the Kakanin end: KS-1 is the first stall in from the entrance, beside the hallway. */
  const kakanin = slots.filter((s) => s.code === 'KS' && s.side === 'right');
  assert.equal(at('KS-1').z, Math.max(...kakanin.map((s) => s.z)));
  assert.ok(Math.abs(at('KS-1').x - (plan.hallway.x + plan.hallway.w)) < 1.5, 'KS-1 is beside the hallway');
  /* In Vegetables, the temporary vendors and dried fish/eggs come first from the entrance, then fruits & vegetables. */
  for (const side of ['left', 'right']) {
    const near = (code) => Math.min(...slots.filter((s) => s.code === code && s.side === side).map((s) => s.z));
    const far = (code) => Math.max(...slots.filter((s) => s.code === code && s.side === side).map((s) => s.z));
    assert.ok(far('DS') < near('TS') && far('FV') < near('DS'), `Vegetables are out of the sheet's order on the ${side}`);
  }
});

test('the entrance opens the front of the hall onto the hallway, wider than it, as sketched', () => {
  const { entrance: e, hallway: h, floor } = plan;
  assert.equal(e.z + e.d, floor.maxZ, 'the entrance reaches the front');
  assert.equal(h.z + h.d, e.z, 'the hallway starts where the entrance ends');
  assert.ok(Math.abs((e.x + e.w / 2) - (h.x + h.w / 2)) < 0.001 && Math.abs((floor.minX + floor.maxX) / 2 - (h.x + h.w / 2)) < 0.001, 'hallway and entrance are centred');
  assert.ok(e.w > 2 * h.w, 'the entrance is wider than the hallway');
  const length = floor.maxZ - floor.minZ, width = floor.maxX - floor.minX;
  assert.ok(length > 1.4 * width, 'the hall is long and narrow, entered from one end');
  assert.ok(e.d > 0.2 * length, 'the entrance is a large open area');
});

test('rows stand back to back in pairs, counters opening onto the aisles', () => {
  const rows = new Map();
  for (const s of slots) rows.set(`${s.side}:${s.z.toFixed(3)}`, s);
  /* A row that opens away from the entrance always has a row behind it that
     opens toward it; only a block's odd last row stands alone. */
  for (const s of slots.filter((s) => s.face === -1)) {
    const partner = rows.get(`${s.side}:${(s.z + s.d).toFixed(3)}`);
    assert.ok(partner && partner.face === 1, `${s.id} has no row back to back with it`);
  }
  assert.ok(slots.filter((s) => s.face === -1).length > slots.length / 3, 'most rows are paired');
});

test('the 2nd floor is one long hallway: stairs at the left end, one row of stalls facing each other on each side', async () => {
  const { UPPER_POSITIONS } = await import('../src/market/photoLayout.ts');
  /* As the map passes them in: every stall on the vendor list, in number order. */
  const upper = [...UPPER_POSITIONS].sort((a, b) => a.number - b.number).map((p) => ({ id: `PS-${p.number}` }));
  const up = buildCorridor(upper);
  assert.equal(up.kind, 'corridor');
  assert.deepEqual([...up.slots.keys()].sort(), upper.map((s) => s.id).sort());
  const placed = [...up.slots.entries()].map(([id, s]) => ({ id, number: Number(id.split('-')[1]), ...s }));
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    assert.ok(!overlaps(placed[i], placed[j]), `Overlap: ${placed[i].id} and ${placed[j].id}`);
  }
  const { hallway: h, entrance: stairs, floor } = up;
  for (const s of placed) {
    assert.ok(!overlaps(s, h) && !overlaps(s, stairs), `${s.id} stands in the hallway or the stairwell`);
    assert.ok(s.x >= stairs.x + stairs.w, `${s.id} is not past the stairs`);
    assert.ok(s.x >= floor.minX && s.x + s.w <= floor.maxX && s.z >= floor.minZ && s.z + s.d <= floor.maxZ, `${s.id} is off the floor`);
  }
  /* Exactly two rows, one above the hallway and one below it, facing each other. */
  const rows = [...new Set(placed.map((s) => s.z))].sort((a, b) => a - b);
  assert.equal(rows.length, 2);
  const top = placed.filter((s) => s.z === rows[0]).sort((a, b) => a.x - b.x), bottom = placed.filter((s) => s.z === rows[1]).sort((a, b) => a.x - b.x);
  assert.ok(top.every((s) => s.z + s.d <= h.z) && bottom.every((s) => s.z >= h.z + h.d), 'the rows are on either side of the hallway');
  assert.ok(Math.abs(top.length - bottom.length) <= 1);
  /* In number order from the stairs: the first half along the top, the rest along the bottom. */
  assert.deepEqual(top.map((s) => s.id), upper.slice(0, top.length).map((s) => s.id));
  assert.deepEqual(bottom.map((s) => s.id), upper.slice(top.length).map((s) => s.id));
  assert.equal(top[0].id, 'PS-1');
  /* Long, across the page, the hallway running from the stairs to the far end. */
  assert.ok(floor.maxX - floor.minX > 3 * (floor.maxZ - floor.minZ), 'the floor is long');
  assert.ok(h.w > h.d && h.x <= stairs.x + stairs.w + 0.01 && h.x + h.w >= Math.max(...placed.map((s) => s.x + s.w)), 'the hallway runs the length of the floor');
  assert.ok(stairs.x < floor.minX + 1, 'the stairs are at the left end');
});

test('turned for the map, the ground floor lies across like the 2nd floor: entrance on the left, nothing moved but turned', () => {
  const across = turnOverview(plan);
  const { entrance: e, hallway: h, floor: f } = across;
  assert.ok(f.maxX - f.minX > f.maxZ - f.minZ, 'the hall lies across the page');
  assert.ok(h.w > h.d, 'the hallway runs left to right');
  assert.ok(Math.abs(e.x - f.minX) < 0.001, 'the entrance is at the left end');
  assert.ok(Math.abs(h.x - (e.x + e.w)) < 0.001, 'the hallway starts where the entrance ends');
  const turned = [...across.slots.entries()].map(([id, s]) => ({ id, ...s }));
  assert.equal(turned.length, slots.length);
  for (let i = 0; i < turned.length; i++) {
    const s = turned[i];
    assert.ok(s.x >= f.minX && s.x + s.w <= f.maxX && s.z >= f.minZ && s.z + s.d <= f.maxZ, `${s.id} is off the floor`);
    assert.ok(!overlaps(s, h) && !overlaps(s, e), `${s.id} stands in the hallway or the entrance`);
    for (let j = i + 1; j < turned.length; j++) assert.ok(!overlaps(s, turned[j]), `Overlap: ${s.id} and ${turned[j].id}`);
    /* Turned, not flipped: walking in from the entrance, the left-hand side is at the top. */
    assert.ok(s.side === 'left' ? s.z + s.d <= h.z : s.z >= h.z + h.d, `${s.id} is on the wrong side of the hallway`);
  }
  /* Kakanin is still first in from the entrance, Meat at the far end. */
  const reach = (code) => turned.filter((s) => s.id.startsWith(code + '-')).map((s) => s.x);
  assert.ok(Math.max(...reach('KS')) < Math.min(...reach('MS')));
  assert.deepEqual(across.boards.map((b) => b.text), plan.boards.map((b) => b.text));
  assert.ok(across.boards.every((b) => Math.abs(b.z - (h.z + h.d / 2)) < 0.01 && b.x >= h.x && b.x <= h.x + h.w), 'the signs hang over the hallway');
});
