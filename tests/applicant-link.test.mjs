import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalTarget, billsOfTenant, cleanPhoto, sharePhoto, withApplicantPhoto } from '../src/applicantLink.ts';

const applicant = { id: 'APP-1', status: 'Approved', stallId: 'VS-1' };
const stall = { id: 'VS-1', status: 'Available' };
test('approval selects the preferred vacant stall', () => {
  assert.equal(approvalTarget(applicant, [stall], []).stall, stall);
});
test('pending applicants do not receive a tenancy', () => {
  assert.deepEqual(approvalTarget({ ...applicant, status: 'Pending Review' }, [stall], []), { tenant: undefined, stall: undefined, needsStall: false });
});
test('repeat approval keeps the existing linked tenant', () => {
  const tenant = { applicantId: applicant.id, stallId: stall.id };
  assert.deepEqual(approvalTarget(applicant, [stall], [tenant]), { tenant, stall: undefined, needsStall: false });
});
test('missing, unavailable and already assigned stalls require a choice', () => {
  for (const [a, stalls, tenants] of [
    [{ ...applicant, stallId: undefined }, [stall], []],
    [applicant, [], []],
    [applicant, [{ ...stall, status: 'Occupied' }], []],
    [applicant, [stall], [{ applicantId: 'APP-2', stallId: stall.id }]],
  ]) {
    const result = approvalTarget(a, stalls, tenants);
    assert.equal(result.stall, undefined);
    assert.equal(result.needsStall, true);
  }
});

const photo = 'data:image/jpeg;base64,dGVzdA==';
test('only a JPEG data URL the app made is kept as a photo', () => {
  assert.equal(cleanPhoto(photo), photo);
  for (const bad of [undefined, 42, '', 'https://example.com/a.jpg', 'data:image/png;base64,dGVzdA==', 'data:image/jpeg;base64,<script>', `data:image/jpeg;base64,${'A'.repeat(200000)}`]) {
    assert.equal(cleanPhoto(bad), '');
  }
});
test('a photo on an application ticks the 2x2 requirement; taking it off leaves the tick', () => {
  const applicant = { id: 'APP-1', photo: '', requirements: ['Business Permit'] };
  const withPhoto = withApplicantPhoto(applicant, photo);
  assert.equal(withPhoto.photo, photo);
  assert.deepEqual(withPhoto.requirements, ['Business Permit', '2x2 ID Photo']);
  const removed = withApplicantPhoto(withPhoto, '');
  assert.equal(removed.photo, '');
  assert.deepEqual(removed.requirements, ['Business Permit', '2x2 ID Photo']);
  assert.equal(withApplicantPhoto(withPhoto, photo), withPhoto, 'nothing to change returns the same record');
});
test('a photo is shared between an application and the tenant made from it, and nobody else', () => {
  const applicants = [{ id: 'APP-1', photo: '', requirements: [] }, { id: 'APP-2', photo: '', requirements: [] }];
  const tenants = [{ id: 'TEN-1', applicantId: 'APP-1', photo: '' }, { id: 'TEN-2', applicantId: 'APP-2', photo: '' }, { id: 'TEN-3', photo: '' }];
  const linked = sharePhoto(applicants, tenants, 'APP-1', photo);
  assert.equal(linked.applicants[0].photo, photo);
  assert.equal(linked.tenants[0].photo, photo);
  assert.equal(linked.applicants[1], applicants[1]);
  assert.equal(linked.tenants[1], tenants[1]);
  assert.equal(linked.tenants[2], tenants[2]);
  const none = sharePhoto(applicants, tenants, undefined, photo);
  assert.equal(none.applicants, applicants);
  assert.equal(none.tenants, tenants);
});

test('a tenant\'s record counts only their own utility bills, never a previous holder\'s', () => {
  const tenant = { id: 'TEN-9', stallId: 'MS-4', name: 'Dela Cruz, Juan' };
  const bills = [
    { id: 'B1', tenantId: 'TEN-9', stallId: 'MS-4', tenantName: 'Dela Cruz, Juan' },
    { id: 'B2', tenantId: 'TEN-3', stallId: 'MS-4', tenantName: 'Santos, Maria' },   // the stall's last holder
    { id: 'B3', tenantId: 'TEN-9', stallId: 'MS-2', tenantName: 'Dela Cruz, Juan' }, // billed before a move
    { id: 'B4', tenantId: '', stallId: 'MS-4', tenantName: '' },                      // old bill, nobody named
    { id: 'B5', tenantId: '', stallId: 'MS-4', tenantName: 'DELA CRUZ, JUAN' },       // old bill, same person
    { id: 'B6', tenantId: '', stallId: 'MS-4', tenantName: 'Santos, Maria' },         // old bill, somebody else
    { id: 'B7', tenantId: '', stallId: 'MS-5', tenantName: 'Dela Cruz, Juan' },       // old bill, another stall
  ];
  assert.deepEqual(billsOfTenant(bills, tenant).map((b) => b.id), ['B1', 'B3', 'B4', 'B5']);
  // A tenant with no stall picks up no unnamed stall bills.
  assert.deepEqual(billsOfTenant([{ id: 'B8', tenantId: '', stallId: '\u2014', tenantName: '' }], { ...tenant, stallId: '\u2014' }), []);
});
