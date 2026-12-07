import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDirectory } from '../src/market/directory.ts';
import { REGISTER_NAMES, registerName, sameHolder } from '../src/market/registerNames.ts';

const words = (text) => text.toUpperCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean).sort();

test('the masterlist already writes every holder as the register does', () => {
  /* REGISTER_NAMES now only serves records and backups from the earlier directory. */
  for (const { name } of buildDirectory().tenancies) {
    assert.equal(registerName(name), name, `${name} is SURNAME, GIVEN in capitals`);
    assert.equal(REGISTER_NAMES[name], undefined);
  }
});

test('the same holder is recognised across spellings, and nobody else is', () => {
  assert.ok(sameHolder('Norida Lerios', 'LERIOS, NORIDAN'));
  assert.ok(sameHolder('Lyza Dela Cruz', 'DE LA CRUZ, CORAZO/LYZA'));
  assert.ok(sameHolder('Joy Almaden (P)', 'ALMADEN, JOY'));
  assert.ok(!sameHolder('Jennifer Almaden (P)', 'ALMADEN, JOY'));
  assert.ok(!sameHolder('Lorena Lipayon', 'LIPAYON, ROMEO'));
  assert.ok(!sameHolder('Lorena Lipayon', 'TABOADA, LORENA'));
});

test('a register name only reorders and capitalises the directory name', () => {
  for (const [name, register] of Object.entries(REGISTER_NAMES)) {
    assert.equal(register, register.toUpperCase(), `${register} is in capitals`);
    assert.equal(register.split(',').length, 2, `${register} has one comma`);
    assert.deepEqual(words(register), words(name), `${register} holds the words of ${name}`);
  }
});

test('names written either way round in the directory come out the same', () => {
  assert.equal(registerName('Narcisa Redona'), 'REDONA, NARCISA');
  assert.equal(registerName('Operio Jenefer'), 'OPERIO, JENEFER');
  assert.equal(registerName('Jade Modesto'), registerName('Modesto Jade'));
  assert.equal(registerName('  Corazon   Dela Cruz '), 'DELA CRUZ, CORAZON');
});

test('a name typed later is set out from its comma, or from its last word', () => {
  assert.equal(registerName('Salve, Nida Monte'), 'SALVE, NIDA MONTE');
  assert.equal(registerName('Juan Dela Cruz'), 'DELA CRUZ, JUAN');
  assert.equal(registerName('Pedro De Los Reyes Jr.'), 'DE LOS REYES, PEDRO JR.');
  assert.equal(registerName('Maria Santos (P)'), 'SANTOS, MARIA (P)');
  assert.equal(registerName('Cher'), 'CHER');
  assert.equal(registerName(''), '');
});
