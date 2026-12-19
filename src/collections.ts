/* ---------- Rent collections: the report and the income graph ----------

   Kept apart from App.tsx, with only the shapes it reads, so the arithmetic
   that goes on paper above a signature can be tested on its own. */

export type CollectionPayment = { period: string; paidOn: string; amount: number; discount: number };
export type CollectionTenant = {
  id: string;
  name: string;
  stallId: string;
  section: string;
  rentPayments: Record<string, CollectionPayment>;
};
export type CollectionBill = { type: string; period: string; amount: number; status: string };

export type CollectionRow = {
  tenantId: string;
  name: string;
  stallId: string;
  section: string;
  /* The month the payment settles, YYYY-MM. */
  period: string;
  /* The day the cash came in, YYYY-MM-DD; '' for a payment recorded before
     the system kept the date. */
  paidOn: string;
  /* What the month cost before the early-payment discount: what was collected
     plus what was taken off, so a later change of rent never rewrites it. */
  rent: number;
  discount: number;
  amount: number;
  /* Whether the tenancy has since ended. Its cash still counts. */
  ended: boolean;
};

export type CollectionFilter = { from: string; to: string; section?: string };

/* The day a payment is filed under: the date paid, or for an old payment with
   no date, the first of the month it settles. */
export function collectionDay(p: { paidOn: string; period: string }) {
  return p.paidOn || `${p.period}-01`;
}

/* Every rent payment received between `from` and `to` (inclusive, by the day
   it was paid), from current tenants and ended tenancies alike, in the order
   the money came in. */
export function collectionRows(tenants: CollectionTenant[], ended: CollectionTenant[], filter: CollectionFilter): CollectionRow[] {
  const rows: CollectionRow[] = [];
  const add = (list: CollectionTenant[], isEnded: boolean) => {
    for (const t of list) {
      if (filter.section && t.section !== filter.section) continue;
      for (const p of Object.values(t.rentPayments ?? {})) {
        const day = collectionDay(p);
        if (filter.from && day < filter.from) continue;
        if (filter.to && day > filter.to) continue;
        const amount = Number(p.amount) || 0;
        const discount = Number(p.discount) || 0;
        rows.push({
          tenantId: t.id, name: t.name, stallId: t.stallId, section: t.section,
          period: p.period, paidOn: p.paidOn, amount, discount,
          rent: Math.round((amount + discount) * 100) / 100,
          ended: isEnded,
        });
      }
    }
  };
  add(tenants, false);
  add(ended, true);
  return rows.sort((a, b) =>
    collectionDay(a).localeCompare(collectionDay(b))
    || a.stallId.localeCompare(b.stallId, undefined, { numeric: true })
    || a.period.localeCompare(b.period));
}

const cents = (n: number) => Math.round(n * 100) / 100;

export function collectionTotals(rows: CollectionRow[]) {
  return {
    count: rows.length,
    tenants: new Set(rows.map((r) => r.tenantId)).size,
    rent: cents(rows.reduce((s, r) => s + r.rent, 0)),
    discount: cents(rows.reduce((s, r) => s + r.discount, 0)),
    collected: cents(rows.reduce((s, r) => s + r.amount, 0)),
  };
}

/* The total collected per market section, largest first. */
export function collectionsBySection(rows: CollectionRow[]) {
  const map = new Map<string, { section: string; count: number; collected: number }>();
  for (const r of rows) {
    const key = r.section || 'Unassigned';
    const entry = map.get(key) ?? { section: key, count: 0, collected: 0 };
    entry.count += 1;
    entry.collected = cents(entry.collected + r.amount);
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => b.collected - a.collected || a.section.localeCompare(b.section));
}

/* The `count` months ending with `last` (YYYY-MM), oldest first. */
export function monthsEnding(last: string, count: number): string[] {
  const [y, m] = last.split('-').map(Number);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export type MonthlyIncome = { period: string; rent: number; electricity: number; water: number; total: number };

/* The market's income month by month. Rent counts in the month it was paid —
   when the cash came in. A utility bill records no date paid, so a bill marked
   Paid counts in the month it covers. */
export function monthlyIncome(tenants: CollectionTenant[], ended: CollectionTenant[], bills: CollectionBill[], months: string[]): MonthlyIncome[] {
  const byMonth = new Map(months.map((period) => [period, { period, rent: 0, electricity: 0, water: 0, total: 0 }]));
  for (const t of [...tenants, ...ended]) {
    for (const p of Object.values(t.rentPayments ?? {})) {
      const entry = byMonth.get(collectionDay(p).slice(0, 7));
      if (entry) entry.rent += Number(p.amount) || 0;
    }
  }
  for (const b of bills) {
    if (b.status !== 'Paid') continue;
    const entry = byMonth.get(b.period);
    if (!entry) continue;
    if (b.type === 'Electricity') entry.electricity += Number(b.amount) || 0;
    else if (b.type === 'Water') entry.water += Number(b.amount) || 0;
  }
  return months.map((period) => {
    const e = byMonth.get(period)!;
    const rent = cents(e.rent), electricity = cents(e.electricity), water = cents(e.water);
    return { period, rent, electricity, water, total: cents(rent + electricity + water) };
  });
}

/* ---------- Signatories ----------

   The people who sign the last page of a printed report. Kept per computer, so
   the names typed once come back on the next report. */
export type Signatory = { role: string; name: string; position: string };

export const SIGNATORY_ROLES = ['Prepared by', 'Certified correct', 'Approved by'] as const;

export function defaultSignatories(preparedBy: { name: string; position: string }, supervisor?: { name: string; position: string }): Signatory[] {
  const sameAsPreparer = supervisor && supervisor.name.trim().toLowerCase() === preparedBy.name.trim().toLowerCase();
  return [
    { role: 'Prepared by', name: preparedBy.name, position: preparedBy.position },
    { role: 'Certified correct', name: sameAsPreparer ? '' : supervisor?.name ?? '', position: sameAsPreparer ? '' : supervisor?.position ?? '' },
    { role: 'Approved by', name: '', position: 'Municipal Treasurer' },
  ];
}

/* Whatever was saved, made safe to print: three roles in order, text only. */
export function cleanSignatories(raw: unknown, fallback: Signatory[]): Signatory[] {
  if (!Array.isArray(raw)) return fallback;
  return fallback.map((f, i) => {
    const r = raw[i] as Partial<Signatory> | undefined;
    return {
      role: f.role,
      name: typeof r?.name === 'string' ? r.name.slice(0, 80) : f.name,
      position: typeof r?.position === 'string' ? r.position.slice(0, 80) : f.position,
    };
  });
}
