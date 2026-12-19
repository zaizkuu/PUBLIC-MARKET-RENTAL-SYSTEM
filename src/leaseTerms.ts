/* ---------- Contract of Lease (Public Market Stall) ----------

   The contract the Public Market Office signs with a lessee, word for word as
   the office's own document ("Contract of Lease - Public Market Stall.docx")
   has it. The blanks the office fills in for each lessee are the fields of
   `LeaseContract`; a field left empty prints as the document's blank line, to
   be written in by hand. Kept apart from the page that prints it so the tests
   read the same words. */

export type LeaseContract = {
  applicantId: string;
  /* As the office keeps it, e.g. "Lerios, Noridan"; printed given names first. */
  lessee: string;
  residence: string;
  stallNo: string;
  section: string;
  business: string;
  /* Pesos a month; 0 prints the blank. */
  monthlyRent: number;
  /* Dates as YYYY-MM-DD, '' for a blank to write in. */
  signedOn: string;
  termFrom: string;
  termTo: string;
  officeHead: string;
};

/* "That this contract of lease is good for a minimum of five (5) years". */
export const LEASE_YEARS = 5;

/* The document's blank lines, the length it gives each. */
export const BLANK = {
  day: '____',
  month: '______________',
  year: '___',
  party: '____________________________________',
  stall: '________',
  section: '____________________',
  business: '______________________________',
  rent: '______________',
  date: '________________',
  signDate: '__________________',
} as const;

export const LEASE_TERMS: readonly string[] = [
  'That market rates, rentals and fees shall be subject to adjustments based on the prevailing inflation rates and other similar factors determined by the Market Board, subject to the approval of the Sangguniang Bayan;',
  'That the lease contract shall be subject to a two (2) months rental deposit and one (1) month advance, which shall be refundable without delay upon surrender and/or termination of contract;',
  /* Term 3 carries the lease period; the page puts the dates in at {from} and {to}. */
  'That this contract of lease is good for a minimum of five (5) years, from {from} to {to}, and may be renewed if the LESSEE is found to have religiously complied with the terms of this contract. Business operators/stallholders who have violated the Market Code shall be banned and not be allowed to apply for the occupancy of market stalls;',
  'That the LESSEE must be prompt in paying his/her rentals in accordance with this contract, so that failure on the part of the LESSEE to pay his/her monthly rentals for a period of fifteen (15) days, or if found to have violated any of the terms and conditions of this contract, will give rise to the right of the LESSOR to automatically terminate this contract through the Municipal Mayor upon the recommendation of the Market Board;',
  'That by occupying or leasing said space, the LESSEE shall at all times have his/her updated license and permits conveniently framed and displayed conspicuously within the premises;',
  'That the LESSEE keeps the premises at all times in good sanitary condition and complies strictly with all sanitary market rules and regulations now existing or which may hereafter be promulgated. Any violation thereof may be subjected to cancellation of the lease contract;',
  'That before any repair could be done, the LESSEE has to file an application specifying the area to be repaired, which shall be indicated in the permit to repair issued by the Mayor through the Market Supervisor;',
  'That the lease contract of the stall/space granted is strictly non-transferable. If upon investigation the stallholder/lessee has been found to have transferred, sub-leased or sold his rights to anybody, his lease contract shall automatically be terminated or revoked by the Municipal Mayor upon recommendation of the Market Board, and payments made shall not be refunded by the LGU. The personnel and other designated helpers of the LESSEE shall also be registered at the Licensing Office;',
  'That the LESSEE shall use the leased premises exclusively for the business applied for and shall have no right to use the same for exclusive dwelling purposes, sleeping quarters, “bodega” or storage, and the like. The business to be conducted shall sell goods and commodities as authorized per establishment sectioning. A new applicant is only limited to one (1) stall; however, if there are still vacant stalls, he/she may opt to apply for vacant stalls, provided that he/she shall not occupy more than two (2) stalls;',
  'That the LESSEE shall notify the LESSOR at least thirty (30) days in advance should the former decide to abandon and/or vacate the leased premises, and surrender his/her business at the Office of the Market Supervisor.',
];

export const OTHER_PROVISIONS: readonly { title: string; text: string }[] = [
  {
    title: 'Vacancy Before Expiration of Lease (Sec. 30).',
    text: 'Should the LESSEE, for any reason, discontinue the business before the lease term expires, the stall shall be considered vacant and its occupancy thereafter shall be adjudicated in the manner prescribed in the Market Code. Applicants on the waitlist shall be given priority, provided they are still qualified upon assessment by the Lease Evaluation Board.',
  },
  {
    title: 'Certification (Sec. 33).',
    text: 'A certificate shall be issued to the LESSEE as the successful applicant. Its date of issuance shall be the basis for the start of payment of rental, notwithstanding when the actual occupancy or start of business operation begins.',
  },
  {
    title: 'Documentation (Sec. 31).',
    text: 'Documentation, such as notarization and other similar expenses, shall be borne by the LESSEE.',
  },
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i;

function parseIso(iso: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(y, m - 1, d);
  return check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d ? { y, m, d } : null;
}

/** A party's name as the contract writes it: given names first, in capitals.
    "Lerios, Noridan" → "NORIDAN LERIOS"; "Dela Cruz, Juan Jr." → "JUAN DELA CRUZ JR." */
export function contractName(name: string): string {
  const typed = name.trim().replace(/\s+/g, ' ');
  const comma = typed.indexOf(',');
  if (comma <= 0) return typed.toUpperCase();
  const surname = typed.slice(0, comma).trim();
  const given = typed.slice(comma + 1).trim().split(' ').filter(Boolean);
  const tail: string[] = [];
  while (given.length > 1 && SUFFIX.test(given[given.length - 1])) tail.unshift(given.pop()!);
  return [...given, surname, ...tail].join(' ').toUpperCase();
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 22 → "22nd". */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const end = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${end}`;
}

/** "this 14th day of December, 2026": the parts of a date for the opening line, or null for a blank. */
export function contractDay(iso: string): { day: string; month: string; year: string } | null {
  const date = parseIso(iso);
  return date ? { day: ordinal(date.d), month: MONTHS[date.m - 1], year: String(date.y) } : null;
}

/** "December 14, 2026", or '' for a date not given. */
export function longDate(iso: string): string {
  const date = parseIso(iso);
  return date ? `${MONTHS[date.m - 1]} ${date.d}, ${date.y}` : '';
}

/** The last day of a lease that starts on `fromIso` and runs `years` full
    years: January 1, 2027 → December 31, 2031. '' if the start is not a date. */
export function leaseEnds(fromIso: string, years = LEASE_YEARS): string {
  const date = parseIso(fromIso);
  if (!date) return '';
  const end = new Date(date.y + years, date.m - 1, date.d - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`;
}

/** 1000 → "1,000.00"; the page sets the ₱ before it, as the document does. */
export function rentFigure(pesos: number): string {
  return pesos > 0 ? pesos.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
}

/** The usual "business of …" for a market section: what its stalls sell.
    Sections named for a place rather than goods (Temporary, 2nd Floor) have none. */
export function businessForSection(section: string): string {
  if (!section || /^(temporary|\d+(st|nd|rd|th) floor)$/i.test(section.trim())) return '';
  return `selling ${section.trim().toLowerCase().replace(/\s*&\s*/g, ' and ')}`;
}

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

/** A count as legal documents write it: "three (3)"; past twenty, the figure alone. */
export function countInWords(n: number): string {
  return Number.isInteger(n) && n >= 0 && n < COUNT_WORDS.length ? `${COUNT_WORDS[n]} (${n})` : String(n);
}
