import { sameHolder } from './market/registerNames.ts';

/** Resolve approval without assigning an occupied stall or duplicating a tenancy. */
export function approvalTarget<A extends { id: string; status: string; stallId?: string }, S extends { id: string; status: string }, T extends { applicantId?: string; stallId: string }>(applicant: A, stalls: S[], tenants: T[]) {
  const tenant = tenants.find(t => t.applicantId === applicant.id);
  const stall = applicant.status === 'Approved' && !tenant
    ? stalls.find(s => s.id === applicant.stallId && s.status === 'Available' && !tenants.some(t => t.stallId === s.id))
    : undefined;
  return { tenant, stall, needsStall: applicant.status === 'Approved' && !tenant && !stall };
}

/* ---------- The 2x2 ID photo ----------

   One person, one photo. An applicant hands in a 2x2 photo with their papers;
   once approved, the tenant record made from that application is the same
   person, so the photo is shared between the two records: uploaded on either,
   it shows on both. A tenant added directly, with no application behind them,
   simply keeps their own. */

/** The checklist line a 2x2 photo on file satisfies. */
export const ID_PHOTO_REQUIREMENT = '2x2 ID Photo';

/** A stored photo is a JPEG data URL the app made itself, small enough to keep
    with the records; anything else read back from storage or a backup is
    dropped rather than shown. */
export function cleanPhoto(value: unknown): string {
  return typeof value === 'string' && value.length < 200000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value) ? value : '';
}

/** The applicant with this photo on file. A photo on record means the 2x2
    requirement is in, so the box is ticked; taking the photo off leaves the
    tick alone, since the printed photo may still be in the folder. */
export function withApplicantPhoto<A extends { photo?: string; requirements: string[] }>(applicant: A, photo: string): A {
  const requirements = photo && !applicant.requirements.includes(ID_PHOTO_REQUIREMENT)
    ? [...applicant.requirements, ID_PHOTO_REQUIREMENT]
    : applicant.requirements;
  if ((applicant.photo ?? '') === photo && requirements === applicant.requirements) return applicant;
  return { ...applicant, photo, requirements };
}

/** Puts `photo` on the application `applicantId` and on every tenant record
    made from it. Lists are returned untouched when nothing is linked. */
export function sharePhoto<A extends { id: string; photo?: string; requirements: string[] }, T extends { applicantId?: string; photo?: string }>(
  applicants: A[], tenants: T[], applicantId: string | undefined, photo: string,
): { applicants: A[]; tenants: T[] } {
  if (!applicantId) return { applicants, tenants };
  return {
    applicants: applicants.map((a) => (a.id === applicantId ? withApplicantPhoto(a, photo) : a)),
    tenants: tenants.map((t) => (t.applicantId === applicantId && (t.photo ?? '') !== photo ? { ...t, photo } : t)),
  };
}

/* ---------- A tenancy's utility bills ----------

   A bill names the tenancy it was made out to (`tenantId`). One from before
   bills did, or written for a stall with no tenant chosen, counts only if it
   is for this tenant's stall and does not name somebody else, so a previous
   holder's bills never land on the tenant who took the stall after them. */
export function billsOfTenant<B extends { tenantId: string; stallId: string; tenantName: string }>(bills: B[], tenant: { id: string; stallId: string; name: string }): B[] {
  const name = tenant.name.trim().toLowerCase();
  const hasStall = !!tenant.stallId && tenant.stallId !== '\u2014';
  return bills.filter((b) => {
    if (b.tenantId) return b.tenantId === tenant.id;
    if (!hasStall || b.stallId !== tenant.stallId) return false;
    const billed = b.tenantName.trim();
    return !billed || billed.toLowerCase() === name || sameHolder(billed, tenant.name);
  });
}
