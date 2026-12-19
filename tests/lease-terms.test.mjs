import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLANK, LEASE_TERMS, OTHER_PROVISIONS, businessForSection, contractDay, contractName, leaseEnds, longDate, ordinal, rentFigure, countInWords,
} from '../src/leaseTerms.ts';

test('the contract names a party given names first, in capitals', () => {
  assert.equal(contractName('Lerios, Noridan'), 'NORIDAN LERIOS');
  assert.equal(contractName('Juan Santos'), 'JUAN SANTOS');
  assert.equal(contractName('Dela Cruz, Juan Jr.'), 'JUAN DELA CRUZ JR.');
  assert.equal(contractName('  Reyes,  Maria   Clara '), 'MARIA CLARA REYES');
});

test('the opening line reads the day as an ordinal', () => {
  assert.deepEqual(['1', '2', '3', '4', '11', '12', '13', '21', '22', '23', '31'].map((n) => ordinal(Number(n))),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
  assert.deepEqual(contractDay('2026-12-14'), { day: '14th', month: 'December', year: '2026' });
  assert.equal(contractDay(''), null);
  assert.equal(contractDay('2026-02-30'), null);
});

test('a lease runs five full years, ending the day before the anniversary', () => {
  assert.equal(leaseEnds('2027-01-01'), '2031-12-31');
  assert.equal(leaseEnds('2026-12-14'), '2031-12-13');
  assert.equal(leaseEnds('2028-02-29'), '2033-02-28');
  assert.equal(leaseEnds('2026-03-01', 1), '2027-02-28');
  assert.equal(leaseEnds(''), '');
  assert.equal(longDate('2031-12-13'), 'December 13, 2031');
  assert.equal(longDate('not a date'), '');
});

test('rent prints in pesos and centavos, or as the blank', () => {
  assert.equal(rentFigure(1000), '1,000.00');
  assert.equal(rentFigure(1500.5), '1,500.50');
  assert.equal(rentFigure(0), '');
});

test('the business follows the section, except sections named for a place', () => {
  assert.equal(businessForSection('Kakanin'), 'selling kakanin');
  assert.equal(businessForSection('Fruits & Vegetables'), 'selling fruits and vegetables');
  assert.equal(businessForSection('Temporary'), '');
  assert.equal(businessForSection('2nd Floor'), '');
  assert.equal(businessForSection(''), '');
});

test('the wording matches the office document', () => {
  assert.equal(LEASE_TERMS.length, 10);
  assert.equal(OTHER_PROVISIONS.length, 3);
  assert.match(LEASE_TERMS[2], /minimum of five \(5\) years, from \{from\} to \{to\}, and may be renewed/);
  assert.equal(LEASE_TERMS[2].split(/\{from\}|\{to\}/).length, 3);
  assert.match(LEASE_TERMS[3], /for a period of fifteen \(15\) days/);
  assert.match(LEASE_TERMS[9], /at least thirty \(30\) days in advance/);
  assert.deepEqual(OTHER_PROVISIONS.map((p) => p.title), [
    'Vacancy Before Expiration of Lease (Sec. 30).', 'Certification (Sec. 33).', 'Documentation (Sec. 31).',
  ]);
  assert.equal(BLANK.party.length, 36);
});

test('the acknowledgment counts the pages in words and figures', () => {
  assert.equal(countInWords(3), 'three (3)');
  assert.equal(countInWords(12), 'twelve (12)');
  assert.equal(countInWords(25), '25');
});
