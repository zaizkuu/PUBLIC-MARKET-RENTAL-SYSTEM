import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDirectory } from '../src/market/directory.ts';
import { SECOND_FLOOR_IMPORT, missingSecondFloor } from '../src/market/secondFloor.ts';

/* The system is handed over with no demonstration records in it: a new
   installation holds only the stall masterlist, the 2nd floor vendor list and
   the office roster. These checks keep the old demo tenants and placeholder
   records from finding their way back into anything that ships. */

const root = fileURLToPath(new URL('..', import.meta.url));

/* Only what the installer carries: the app's own code (src → dist) and the
   desktop shell (electron). The dev-only map server, the manual and the
   tests are not shipped. */
function shippedFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return shippedFiles(path);
    return /\.(ts|tsx|mjs|cjs|js|json)$/.test(name) ? [path] : [];
  });
}
const SHIPPED = [...shippedFiles(join(root, 'src')), ...shippedFiles(join(root, 'electron'))]
  /* The map editor's sketch is loaded only by the dev map server (server/map-api.mjs). */
  .filter((path) => !path.endsWith(join('market', 'seed.json')));

/* Names and words the demonstration data used before it was taken out. */
const DEMO_MARKERS = [
  /SAMPLE,\s*VENDOR/i,
  /Deep Blue Catch/i,
  /Maria Santos/i,
  /Juan Santos/i,
  /Juan Dela Cruz(?!\s*Jr)/i,
  /\bdemo(nstration)? (data|records?|tenants?)\b/i,
  /\bdummy\b/i,
  /lorem ipsum/i,
];

test('no demonstration names or placeholder records in the shipped code', () => {
  const hits = [];
  for (const path of SHIPPED) {
    const text = readFileSync(path, 'utf8');
    for (const marker of DEMO_MARKERS) {
      const line = text.split('\n').findIndex((l) => marker.test(l));
      if (line >= 0) hits.push(`${relative(root, path)}:${line + 1} matches ${marker}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('the masterlist stalls carry no made-up tenants or readings', () => {
  const { stalls } = buildDirectory();
  assert.ok(stalls.length > 200);
  for (const s of stalls) assert.doesNotMatch(JSON.stringify(s), /sample|demo|test/i, s.id);
});

test('the 2nd floor vendor list is the office list, not sample vendors', () => {
  const { stalls, tenancies } = missingSecondFloor([], []);
  assert.ok(SECOND_FLOOR_IMPORT.length > 0);
  assert.ok(stalls.length > 0 && tenancies.length > 0);
  for (const t of tenancies) assert.doesNotMatch(t.name, /sample|demo|vendor [a-z]\b|test/i, t.stallId);
});
