import { backupRecords } from './backup';
import { approvalTarget, billsOfTenant, cleanPhoto, ID_PHOTO_REQUIREMENT, sharePhoto } from './applicantLink';
import { PHOTO_METERS, fillHandwrittenMeters } from './market/handwrittenMeters';
import MarketMap from './market/PhotoFloorPlan';
import { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import {
  loadStored, persist, replaceAll, clearStored, keepCopyBefore, loadAccounts, saveAccounts,
  usingDatabase, backendName, databaseStats, backupDatabase, checkIntegrity, saveReportPdf,
  revealDataFolder, formatBytes, backupStatus,
} from './db';
import type { LoadResult } from './db';
import LoginScreen from './security/LoginScreen';
import type { SignInEvent } from './security/LoginScreen';
import AccountSettings from './security/AccountSettings';
import { officeAccounts, normalizeAccount, initialsOf } from './security/accounts';
import type { Account } from './security/accounts';
import type { BackupStatus, DatabaseStats, IdCounters } from './db';
import { usePaperZoom, PaperSizePicker, PAPER, PAPER_SIZES, applyPrintPaper, stampPrintWatermark, PrintWatermark } from './printPreview';
import { LeaseContractMeasure, LeaseContractPages } from './leaseContract';
import { businessForSection, contractName, leaseEnds, longDate } from './leaseTerms';
import type { LeaseContract } from './leaseTerms';
import type { PaperSize } from './printPreview';
import { cleanSignatories, collectionRows, collectionTotals, collectionsBySection, defaultSignatories, monthlyIncome, monthsEnding } from './collections';
import type { CollectionRow, MonthlyIncome, Signatory } from './collections';
import {
  SECTION_LIST, SECTION_NAMES, buildDirectory, sectionByCode, sectionInfo,
  parseStallId, renumberForSection, nextStallNumber, stallIdFor, compareStallNumbers, DIRECTORY_EDITION, DIRECTORY_SOURCE,
} from './market/directory';
import { electricMetersByStall, meterSuggestions } from './market/meters';
import { OFFICE_ORDER_STAFF, ROSTER_EDITION, SUPERVISOR, missingStaff, nameKey, placeStaff } from './market/officeOrders';
import { registerName } from './market/registerNames';
import { SECOND_FLOOR_IMPORT, SECOND_FLOOR_AS_OF, missingSecondFloor } from './market/secondFloor';
import type { OfficeOrderSeat } from './market/officeOrders';
import {
  adoptTenantRents, applySectionRate, defaultSectionRents, hasOwnRent, normalizeSectionRents, ownRentFor,
  sectionRate, sectionRateForStallId, stallRent,
} from './market/rents';
import type { SectionRent } from './market/rents';
import { WATER_TIERS, defaultWaterRates, normalizeWaterRates, waterCharge } from './market/waterRates';
import type { WaterRate, WaterRateId } from './market/waterRates';

/* ============================================================
   Types
   ============================================================ */

type ModuleKey =
  | 'dashboard'
  | 'stalls'
  | 'tenants'
  | 'applicants'
  | 'utilities'
  | 'violations'
  | 'analytics'
  | 'logbook'
  | 'officers'
  | 'settings'
  | 'support';

/* 'No BP' is a sitting stallholder the occupancy survey marked X in the WITH
   BP column — trading without a business permit. It is not a stage of an
   application, it is a compliance flag that clears when the permit is filed. */
type ApplicantStatus = 'Pending Review' | 'Incomplete' | 'Approved' | 'Rejected' | 'No BP';
/* 'Temporarily Closed' and 'Abandoned' come straight off the occupancy sheet:
   a closed stall is still held by its tenant, an abandoned one is not yet
   released. Neither is Available — the stall cannot be reassigned as it stands. */
type StallStatus = 'Occupied' | 'Available' | 'Maintenance' | 'Temporarily Closed' | 'Closed' | 'Abandoned';

/* Whether a business permit was sighted for the stall on the last survey.
   'Not Recorded' is its own answer — the sheet leaves the column blank. */
type PermitStatus = 'With BP' | 'No BP' | 'Not Recorded';

/* A citation is Open until the offender has been reprimanded for it. Records
   from before were marked 'Resolved', which now reads as Reprimanded. */
type ViolationStatus = 'Open' | 'Reprimanded';

type UtilityType = 'Electricity' | 'Water';
type BillStatus = 'Unpaid' | 'Paid';

/* Rent standing for one month. 'Overdue' is not a state anyone sets — it is
   what 'Unpaid' becomes once the due date has passed. 'No Rent Set' is a
   tenancy whose monthly rent is ₱0 — the 2nd floor until the office confirms
   its rate — so it owes nothing and is never counted as unpaid. */
type RentStatus = 'Paid' | 'Unpaid' | 'Overdue' | 'No Rent Set';

/* One receipt on a sheet. `label` names which copy it is when the same bill is
   printed more than once (tenant's, office's); it is blank when a sheet is
   carrying four different bills. */
type PrintReceipt = { bill: UtilityBill; label: string };

/* `single` distinguishes one bill printed in several copies from a batch of
   different bills tiled onto the same sheets. */
type PrintRequest = { bills: UtilityBill[]; single: boolean };

/* ---------- Stall / space verification ----------

   The slip the market office hands a stallholder to take to the licensing
   office. It is what says the stall is really theirs, that the rent and the
   utilities are settled, and that nothing is outstanding against it — the
   licensing office will not issue or renew a business permit without one.

   Whether it is a first permit or a renewal is the same slip with a different
   set of boxes ticked, which is how the paper pad has always worked. */
type VerificationPurpose = 'Issuance' | 'Renewal';

type VerificationSlip = {
  /* The number on the leaf. Its whole point is that a slip presented at the
     licensing office can be traced back to the one this office issued. */
  controlNo: string;
  purpose: VerificationPurpose;
  issuedTo: string;
  section: string;
  stallNo: string;
  /* Which of the checklist lines were ticked, by their exact printed wording. */
  checked: string[];
  /* The write-in on the "Others" line. */
  others: string;
  dateIssued: string;
  validUntil: string;
  issuedBy: string;
};

/* A whole register laid out for paper — every row a page is showing, not the
   ten of them on screen. The active filters carry into the print, so a single
   market section is printed by filtering to it first, which is how the office
   keeps its occupancy sheets. */
type RegisterJob = {
  title: string;
  subtitle: string;
  columns: string[];
  rows: string[][];
  printedAt: string;
  paper: PaperSize;
};

/* A report of rent collected between two dates, laid out for paper with the
   names that sign its last page. */
type CollectionJob = {
  from: string;
  to: string;
  section: string;
  rows: CollectionRow[];
  signatories: Signatory[];
  printedAt: string;
  paper: PaperSize;
};

type ModalType =
  | null
  | 'add-stall' | 'add-applicant' | 'add-tenant' | 'add-log' | 'assign-stall' | 'add-violation'
  | 'add-officer' | 'section-rents'
  | 'view-stall' | 'view-applicant' | 'view-tenant' | 'view-bill' | 'view-violation'
  | 'view-officer'
  | 'edit-tenant' | 'edit-stall' | 'edit-applicant' | 'edit-violation' | 'edit-officer' | 'edit-bill'
  | 'confirm-logout' | 'confirm-reset' | 'confirm-delete-bill' | 'confirm-delete-stall'
  | 'confirm-delete-tenant' | 'confirm-delete-applicant' | 'confirm-delete-log'
  | 'confirm-delete-violation' | 'confirm-delete-officer';

/* ---------- The market office's own people ----------

   An officer is a seat on the Market Officers board, not a user account. The
   board is drawn from `reportsTo`, which holds another officer's id, so the
   office arranges its own hierarchy rather than the app assuming one. A seat
   with no name on it is a vacancy the board still has to show. */
type OfficerStatus = 'Active' | 'On Leave' | 'Vacant';

type Officer = {
  id: string;
  photo?: string;
  name: string;
  position: string;
  office: string;
  /* Another officer's id, or '' for a seat at the head of the board. */
  reportsTo: string;
  phone: string;
  email: string;
  status: OfficerStatus;
  /* When this person took the seat, as YYYY-MM-DD. Blank when not recorded. */
  appointed: string;
};

type Applicant = {
  id: string;
  name: string;
  phone: string;
  /* The stall this record concerns: the vacancy an applicant asked for, or
     the stall a sitting holder already occupies while working off a missing
     requirement. Absent when no particular stall has been settled on. */
  stallId?: string;
  status: ApplicantStatus;
  dateApplied: string;
  requirements: string[];
  /* The 2x2 ID photo, as a JPEG data URL; '' when none is on file. Shared
     with the tenant record made from this application (src/applicantLink.ts). */
  photo?: string;
};

/* A stall may be tended by more than one person — a spouse on market days, a
   hired helper on the rest — so a tenant carries a list of them. */
type Stallkeeper = {
  id: string;
  name: string;
  phone: string;
  relation: string;
  barangay: string;
};

/* One month's rent settled by a tenant. Held on the tenant record under the
   period it settles, so a month can only ever be paid once. */
type RentPayment = {
  period: string;
  paidOn: string;
  /* What was actually collected, kept as its own figure so a later change to
     the monthly rent never rewrites what a past month was paid. Already net of
     `discount` — this is the peso figure that went in the drawer. */
  amount: number;
  /* The early-payment discount taken off, if the month was settled on or
     before its due date. Held separately so a past payment can still show why
     it came to less than the monthly rent, and so changing the discount rate
     later never rewrites what an earlier month was actually given. */
  discount: number;
};

/* The meters serving a tenant's stall, by utility. The number is a property of
   the tenancy, not of any one bill — every bill copies it as it stood. */
type MeterNumbers = Record<UtilityType, string>;

type Tenant = {
  id: string;
  name: string;
  phone: string;
  barangay: string;
  stallId: string;
  section: string;
  rent: number;
  status: string;
  applicantId?: string;
  /* The 2x2 ID photo, as a JPEG data URL; '' when none is on file. A tenant
     who came in through an application shares it with that application. */
  photo?: string;
  keepers: Stallkeeper[];
  meters: MeterNumbers;
  /* Day of the month rent falls due, and every month settled so far. */
  rentDueDay: number;
  rentPayments: Record<string, RentPayment>;
};

/* A tenancy that has ended: the tenant was removed from the records, or their
   stall was released. It is kept whole, payments included, so a past month's
   collections never change after the fact and the office can still look up
   who held a stall and what they paid. */
type EndedTenancy = Tenant & {
  endedOn: string;
  endReason: string;
  endedBy: string;
};

type Stall = {
  id: string;
  section: string;
  tenant: string;
  status: StallStatus;
  permit: PermitStatus;
  lastInspection: string;
  /* Anything the occupancy sheet noted in the margin — a deceased former
     tenant, a newly issued stall. Empty for most rows. */
  note: string;
  /* The stall's own monthly rate, agreed apart from its section's. 0 means it
     follows the section rate (src/market/rents.ts). */
  ownRent: number;
  /* LCA: the Lease of Contract Agreement for the stall is signed. Ticked
     beside BP (`permit`), and cleared when the stall is released, since the
     next tenant signs a contract of their own. */
  lca: boolean;
};

type Violation = {
  id: string;
  tenant: string;
  issue: string;
  status: ViolationStatus;
  points: number;
  dateRecorded: string;
  /* The day the offender was reprimanded. Named for its old meaning, so
     records and backups from before keep their dates. */
  dateResolved: string;
  /* First, second or third offence of this kind by the same party. */
  offence: number;
  notes: string;
};

type UtilityBill = {
  id: string;
  type: UtilityType;
  stallId: string;
  tenantId: string;
  tenantName: string;
  section: string;
  /* The meter the readings came off, copied from the tenant record when the
     bill is raised so the receipt can be traced back to a physical meter. */
  meterNumber: string;
  /* `period` is the YYYY-MM the bill belongs to — it groups and de-duplicates
     bills by month. `periodStart`/`periodEnd` are the actual days covered,
     which is what the tenant is shown. */
  period: string;
  periodStart: string;
  periodEnd: string;
  previousReading: number;
  currentReading: number;
  consumption: number;
  rate: number;
  /* `amount` is the usage charge alone (consumption × rate) — the market
     dropped the fixed/service charge, so it no longer has a second component
     to add in. A late surcharge is deliberately not folded in here: it is not
     something a bill is ever "worth" in the record, only something a receipt
     picks up at the moment it happens to be printed past the due date. See
     `surchargeAmount`. */
  amount: number;
  /* Water only: the tier rates this bill was worked out on (see
     src/market/waterRates.ts). Kept on the bill so changing the rates later
     never rewrites it. Absent on a water bill from before tiered billing,
     which was charged a flat `rate` per cu.m. For a tiered bill `rate` holds
     the 0–10 cu.m minimum charge. */
  waterRates?: WaterRate[];
  status: BillStatus;
  dateIssued: string;
  dueDate: string;
  notes: string;
};

type LogEntry = {
  id: string;
  date: string;
  time: string;
  type: string;
  details: string;
  /* Who was signed in when the entry was made. Blank on entries from before
     the system had sign-in, and on failed sign-ins, where nobody was. */
  recordedBy?: string;
  /* A visitation: how many people came to the office, and the names of those
     who gave one — there may be fewer names than visitors. 0 and [] otherwise. */
  visitorCount?: number;
  visitors?: string[];
};

type ActivityItem = {
  id: string;
  icon: string;
  iconColor: string;
  text: string;
  highlight: string;
  time: string;
};

/* ============================================================
   Constants
   ============================================================ */

const ITEMS_PER_PAGE = 15;
const MAX_ACTIVITIES = 50;
/* The sections of the stall masterlist, with their stall-ID codes
   (Kakanin is KS, and so on) — see src/market/directory.ts. */
const SECTIONS = SECTION_NAMES;
const STALL_STATUSES: StallStatus[] = ['Occupied', 'Available', 'Maintenance', 'Temporarily Closed', 'Closed', 'Abandoned'];
const PERMIT_STATUSES: PermitStatus[] = ['With BP', 'No BP', 'Not Recorded'];
/* A stall in one of these states is spoken for — it cannot be let to anyone
   else, whether or not the tenant is trading today. */
const HELD_STATUSES: StallStatus[] = ['Occupied', 'Temporarily Closed', 'Closed', 'Abandoned'];
const countStatus = (stalls: Stall[], status: StallStatus) => stalls.filter((s) => s.status === status).length;
const KEEPER_RELATIONS = ['Self (tenant tends the stall)', 'Spouse', 'Child', 'Parent', 'Sibling', 'Other Relative', 'Hired Helper'];
/* 'Security' holds sign-ins, sign-outs, locks and account changes — the trail
   of who had the records open, written by the system itself. */
const LOG_TYPES = ['Inspection', 'Visitation', 'Incident', 'Maintenance', 'Collection', 'Announcement', 'Security'];

/* The most visitors one visitation entry takes — a name box is shown for each. */
const MAX_VISITORS = 100;

/* Who came on a visitation, in a line: "3 visitors: LERIOS, NORIDAN; Ana
   Cruz; 1 not named". Names are set apart with semicolons, since a name
   written surname first has a comma of its own. '' for any other entry. */
function visitorSummary(log: LogEntry): string {
  const count = log.visitorCount ?? 0;
  if (log.type !== 'Visitation' || count <= 0) return '';
  const names = log.visitors ?? [];
  const unnamed = Math.max(0, count - names.length);
  const label = `${count} visitor${count === 1 ? '' : 's'}`;
  if (names.length === 0) return `${label}, not named`;
  return `${label}: ${[...names, ...(unnamed > 0 ? [`${unnamed} not named`] : [])].join('; ')}`;
}
/* The offences a stallholder can be cited for, as the office's "Market
   Violations — Dropdown List": short labels for the prohibited acts of
   Section 22 and the duties of Section 23, each with the section and item it
   comes from. A citation stores the label; the code is looked up from it, so
   an older citation typed in free text still reads as it was written. */
const VIOLATION_GROUPS: Array<{ title: string; items: Array<{ code: string; label: string }> }> = [
  {
    title: 'Sec. 22 — Prohibited acts',
    items: [
      { code: '22-i', label: 'Selling outside assigned area' },
      { code: '22-ii', label: 'Stall extension / blocking pathways' },
      { code: '22-iii', label: 'Short weighing / false measures' },
      { code: '22-iv', label: 'Vehicles or pushcarts inside market (not for loading)' },
      { code: '22-v', label: 'Using stall as residence' },
      { code: '22-vi', label: 'Littering / vandalism / uncleanliness' },
      { code: '22-vii', label: 'Subleasing or transferring stall' },
      { code: '22-viii', label: 'Selling illegal items' },
      { code: '22-ix', label: 'Inappropriate attire (half-naked / topless)' },
      { code: '22-x', label: 'Drinking alcohol in market' },
      { code: '22-xi', label: 'Illegal gambling' },
    ],
  },
  {
    title: 'Sec. 23 — Duties not followed',
    items: [
      { code: '23-a', label: 'No / expired license or permit, or not displayed' },
      { code: '23-b', label: 'Unsanitary stall / no garbage receptacle' },
      { code: '23-c', label: 'Unpaid market dues and fees' },
      { code: '23-d', label: 'Weighing scale not calibrated and sealed' },
      { code: '23-e', label: 'Discourtesy / stall closed or not accessible' },
      { code: '23-f', label: 'No SRP price tags displayed' },
      { code: '23-g', label: 'Not following market policies' },
      { code: '23-h', label: 'Missing business permit / BIR clearance / fees' },
      { code: '23-i', label: 'No fire extinguisher or meters / unpaid monthly bill' },
    ],
  },
  {
    title: 'Other',
    items: [
      { code: 'Other', label: 'No health certificate / yearly medical exam (food handlers)' },
    ],
  },
];
const VIOLATION_CODES = new Map(VIOLATION_GROUPS.flatMap((g) => g.items.map((i) => [i.label, i.code] as const)));
/* The choice that opens a text box for an offence the list does not name. */
const OTHER_OFFENCE = '__other__';

const OFFENCES = [1, 2, 3];
const OFFENCE_LABELS: Record<number, string> = { 1: '1st Offence', 2: '2nd Offence', 3: '3rd Offence' };
const clampOffence = (raw: unknown) => Math.min(3, Math.max(1, Math.round(Number(raw)) || 1));
const offenceLabel = (n: number) => OFFENCE_LABELS[clampOffence(n)];

/* How many times this party has been cited for this offence already, plus
   one — what a new citation would be. A fourth and later still count as the
   third, the highest the schedule goes. */
function nextOffence(violations: Violation[], tenant: string, issue: string, except = '') {
  const party = tenant.trim().toLowerCase();
  if (!party || !issue.trim()) return 1;
  const before = violations.filter((v) => v.id !== except && v.tenant.trim().toLowerCase() === party && v.issue === issue).length;
  return clampOffence(before + 1);
}

/** The ordinance code for a citation's offence, or '' when it was typed in. */
function violationCode(issue: string) {
  return VIOLATION_CODES.get(issue) ?? '';
}

/** "22-i — Selling outside assigned area", for prints and exports. */
function issueWithCode(issue: string) {
  const code = violationCode(issue);
  return code ? `${code} — ${issue}` : issue;
}

/* A citation names its party in free text, so a tenant's record finds theirs by
   name: the words alone, in any order, without accents, commas or capitals.
   "AQUITANIA, KAREN KAPUNAN" and "Karen Kapunan Aquitania" are the same person. */
function partyKey(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).sort().join(' ');
}

/** The violations recorded against the person of this name. */
function violationsOf(violations: Violation[], name: string): Violation[] {
  const key = partyKey(name);
  return key ? violations.filter((v) => partyKey(v.tenant) === key) : [];
}
/* Records are read and written through ./db — a SQLite database in the desktop
   application, localStorage in a plain browser. */

/* Who last printed a receipt — offered back as the default the next time, so
   the officer on duty types their name once a shift rather than once a bill. */
const printedByKey = 'pmrms-printed-by';

/* Four receipts to an A4 sheet, in two columns of two, cut apart afterwards. */
const RECEIPTS_PER_SHEET = 4;
/* Which copy each of the four is, when one bill is issued in duplicate or more.
   The office keeps its own copy of anything a tenant is handed. */
const RECEIPT_COPY_LABELS = ["Tenant's Copy", 'Market Office Copy', "Treasurer's Copy", 'File Copy'];

/* Print previews are drawn at the size of the real A4 paper — see printPreview.tsx. */

/* Four verification slips to an A4 sheet as well, cut apart into a pad. */
const SLIPS_PER_SHEET = 4;

/* Who last issued a verification slip, kept the same way the receipt printer's
   name is — typed once a shift rather than once a slip. */
const verifiedByKey = 'pmrms-verified-by';

/* The checklist, in the order the printed pad has it. The wording is the
   office's own and is reproduced exactly, because a licensing clerk reads the
   slip against the pad they already know — the one correction is "Clearance",
   which the printed pad has misspelled. */
const VERIFICATION_CHECKLIST = [
  'Latest Business Permit (Original)',
  'DTI Registration',
  'OR of Last Monthly Rental Paid',
  'OR of Last Electric/Water Bill Paid',
  "Meat Inspector's Clearance",
  'Existing Lessee',
  'Inspection of Stall',
  'New Lessee',
];

/* What each errand ticks by default. A renewal is an existing lessee proving
   the year just past was paid up; a first issuance is a new lessee whose stall
   has to be inspected before anything is signed. Meat clearance is left to the
   counter either way — it only applies to the meat and poultry section. */
const VERIFICATION_DEFAULTS: Record<VerificationPurpose, string[]> = {
  Renewal: [
    'Latest Business Permit (Original)',
    'OR of Last Monthly Rental Paid',
    'OR of Last Electric/Water Bill Paid',
    'Existing Lessee',
  ],
  Issuance: [
    'DTI Registration',
    'OR of Last Monthly Rental Paid',
    'Inspection of Stall',
    'New Lessee',
  ],
};

/* A slip is good for one week. Long enough to get to the licensing office,
   short enough that the standing it certifies cannot have gone stale — a stall
   can fall behind on rent in a month, so a month-old slip proves nothing. */
const VERIFICATION_VALID_DAYS = 7;

/* ---------- Philippine time ----------

   Every date the system reasons about is Philippine Standard Time, whatever
   the computer itself is set to. A market office in Tanauan should not get a
   different answer about whose rent is overdue because a machine came back
   from repair on the wrong timezone. PST has no daylight saving, so the offset
   never moves; reading it through Intl rather than a fixed +08:00 keeps it
   correct regardless. */
const MARKET_TIME_ZONE = 'Asia/Manila';

const manilaPartsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/* The wall-clock reading in Tanauan right now, broken into parts. */
function manilaParts(when: Date = new Date()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of manilaPartsFmt.formatToParts(when)) out[part.type] = part.value;
  // hour12:false reports midnight as 24 in some engines; the day has rolled by then.
  if (out.hour === '24') out.hour = '00';
  return out;
}

const manilaDateFmt = new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' });
const manilaTimeFmt = new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: true });
const manilaLongFmt = new Intl.DateTimeFormat('en-PH', { timeZone: MARKET_TIME_ZONE, dateStyle: 'long', timeStyle: 'short' });
/* The clock face in the topbar. */
const clockDateFmt = new Intl.DateTimeFormat('en-PH', { timeZone: MARKET_TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const clockTimeFmt = new Intl.DateTimeFormat('en-PH', { timeZone: MARKET_TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });

function todayStr() {
  return manilaDateFmt.format(new Date());
}

function nowTimeStr() {
  return manilaTimeFmt.format(new Date());
}

/* A full date and time stamp, for receipts and reports. */
function manilaStamp(when: Date = new Date()) {
  return `${manilaLongFmt.format(when)} PHT`;
}

const DEFAULT_RENT_DUE_DAY = 5;
/* Every month has a 28th, so a due day is never dragged forward in February. */
const MAX_RENT_DUE_DAY = 28;

/* Settling a month's rent on or before its due date earns this much off, as a
   percentage of the monthly rent — the market's incentive for paying early.
   Unlike the utility surcharge, this IS recorded on the payment: a discount
   changes what was actually collected, so the ledger has to hold it. */
const EARLY_RENT_DISCOUNT_PCT = 20;

/* What the office collects before an application is complete. The contract of
   lease is last because it is last in fact: Title VII, Section 31 has the
   successful applicant sign it, so the box is ticked once the signed copy is
   back over the counter, after the rest of the papers are in. Approving an
   application does not wait on it — Approved and Rejected are set by hand and
   `deriveStatus` leaves them alone. */
const REQUIREMENTS = [
  'Business Permit',
  'Barangay Clearance',
  'Community Tax Certificate (Cedula)',
  'Health / Sanitary Permit',
  ID_PHOTO_REQUIREMENT,
  'Signed Contract of Lease',
];

const UTILITY_TYPES: UtilityType[] = ['Electricity', 'Water'];

const UTILITY_PRESETS: Record<UtilityType, { rate: number; unit: string; icon: string }> = {
  Electricity: { rate: 11.5, unit: 'kWh', icon: 'bolt' },
  Water: { rate: 25, unit: 'cu.m', icon: 'water_drop' },
};

/* Late-payment surcharge, as a percentage of the bill — the market's fee
   schedule penalizes an overdue electricity connection differently from an
   overdue water one. Kept as the plain percentage (not the 0.0335 fraction)
   so a receipt can print "3.35%" straight off the constant with no rounding
   artifact from multiplying it back out. See `surchargeAmount`. */
const SURCHARGE_RATES: Record<UtilityType, number> = {
  Electricity: 3.35,
  Water: 10,
};

/* ---------- The market office ---------- */

const OFFICER_STATUSES: OfficerStatus[] = ['Active', 'On Leave', 'Vacant'];
/* The offices a market seat can belong to. Free text is allowed on the form —
   this list is only what the picker offers first. */
const OFFICE_UNITS = [
  'Office of the Municipal Mayor',
  'Market Office',
  'Market Board',
  'Municipal Treasurer’s Office',
  'Business Permit & Licensing Office',
  'Municipal Health Office',
  'Municipal Engineering Office',
  'Sangguniang Bayan',
];

/* ---------- Section 43. Market Stall Rates ----------

   The schedule of rates the market charges, transcribed from the ordinance
   sheet as revised: the printed figures for fish, meat, fruit & vegetable,
   local delicacies and dried fish were each struck through and raised by hand,
   and those revised figures are what is charged here. The agora's 99,000 was
   marked "very high" without a replacement, so it stands as printed. `monthly` is what a stall of that description pays each month; the
   two market-day lines are charged by the day instead, which is why they carry
   no monthly figure.

   Six of these descriptions correspond to sections the register holds (fish,
   meat, chicken, fruit & vegetable, kakanin, dried fish and eggs). The rest are kept
   because they are the office's own schedule and the stalls exist on the
   ground, whether or not a row has been opened for them yet. */
const STALL_RATE_SCHEDULE: Array<{
  description: string;
  stalls: number | null;
  area: string;
  perSqM: number | null;
  monthly: number | null;
  perMarketDay?: number;
  note?: string;
}> = [
  { description: 'Peripheral stalls', stalls: 83, area: '25 sq. meters', perSqM: 180, monthly: 4000 },
  { description: 'Corner stall at peripheral', stalls: 6, area: '25 sq. meters', perSqM: 200, monthly: 5000 },
  { description: 'Fish stalls', stalls: 60, area: '1.2 sq. meters', perSqM: null, monthly: 1000 },
  { description: 'Meat stalls', stalls: 46, area: '1.8 sq. meters', perSqM: null, monthly: 1500 },
  { description: 'Chicken stalls', stalls: 22, area: '1.8 sq. meters', perSqM: null, monthly: 1500, note: 'Charged as meat' },
  { description: 'Fruit & vegetable stalls', stalls: 64, area: '1m x 1.8m', perSqM: null, monthly: 1000 },
  { description: 'Local delicacies (kakanin)', stalls: 18, area: '1m x 1.8m', perSqM: null, monthly: 1000 },
  { description: 'Lechon', stalls: 16, area: '.7m x 1.25m', perSqM: null, monthly: 1000 },
  { description: 'Dried fish and eggs', stalls: 12, area: '1m x 1.8m', perSqM: null, monthly: 1000 },
  { description: 'Ground & 2nd floor agora', stalls: 2, area: '330 sq. meters', perSqM: 300, monthly: 99000, note: 'Marked “very high” for review' },
  { description: 'Dry goods', stalls: 46, area: '9 sq. meters', perSqM: 166.67, monthly: 1500 },
  { description: 'Tents (during market days)', stalls: null, area: '', perSqM: null, monthly: null, perMarketDay: 100 },
  { description: 'Tables (during market days)', stalls: null, area: '', perSqM: null, monthly: null, perMarketDay: 40 },
];

/* The monthly rate a stall pays, worked out from its section code. The
   masterlist lists chicken stalls under Meat, which is also how the schedule
   charges them; the rate per section is kept beside its code in
   src/market/directory.ts. */
function monthlyRentForStall(stallId: string): number {
  return sectionRateForStallId(activeSectionRents, stallId);
}

/* The section rates in force. The office can change them, so they live in the
   records (`sectionRents`); this copy is what the forms and lookups below read.
   The App puts the records' rates here on every render, and loading records
   does the same, so it never lags behind what is on file. */
let activeSectionRents: SectionRent[] = defaultSectionRents();
function setActiveSectionRents(rates: SectionRent[]) {
  activeSectionRents = rates;
}

/* What a stall rents for: its own rate if it has one, else its section's.
   A stall ID not in the register falls back to the rate for its prefix. */
function rentForStall(stallId: string, stalls: Stall[]): number {
  const stall = stalls.find((s) => s.id === stallId);
  return stall ? stallRent(activeSectionRents, stall) : monthlyRentForStall(stallId);
}

/* What a stall in a section rents for each month. A directory section carries
   its rate beside its code. A section from an older backup does not, so the
   figure is read back off the register instead: whatever rate the stalls
   already in that section carry — the commonest, if they differ. */
function monthlyRentForSection(section: string, stalls: Stall[]): number {
  const scheduled = sectionRate(activeSectionRents, section);
  if (scheduled) return scheduled;
  const tally = new Map<number, number>();
  stalls.forEach((stall) => {
    if (stall.section !== section) return;
    const rate = monthlyRentForStall(stall.id);
    if (rate > 0) tally.set(rate, (tally.get(rate) ?? 0) + 1);
  });
  let rate = 0;
  let commonest = 0;
  tally.forEach((count, value) => { if (count > commonest) { rate = value; commonest = count; } });
  return rate;
}

/* ============================================================
   Initial Data
   ============================================================ */

/* The register opens on the office's stall masterlist of 11 November 2026:
   stalls 1–211 in the sections it lists, each holder as the
   sheet prints them (see src/market/directory.ts). A vendor holding several
   stalls has a tenant record per stall, which is how each one is billed.

   The masterlist's W/LCA and BP columns tick LCA and BP on each stall. It
   records no contact details or inspection dates, so those start blank for
   the office to fill in. */

/* Tenant records for the directory's vendors, each numbered by its stall's
   number in the directory: the vendor on stall 5 is tenant record 5. The
   electric meter is the serial from the cooperative's calibration sheets
   (src/market/meters.ts), so billing fills it in on choosing the stall. */
function directoryTenants(): Tenant[] {
  const { tenancies } = buildDirectory();
  const electric = electricMetersByStall(tenancies.map((t) => [t.stallId, t.name]));
  return fillHandwrittenMeters(tenancies.map((t) => ({
    id: `TEN-${String(t.number).padStart(3, '0')}`,
    name: t.name,
    phone: '',
    barangay: '',
    stallId: t.stallId,
    section: t.section,
    rent: t.rent,
    status: 'Active',
    keepers: [],
    meters: { Electricity: electric.get(t.stallId)?.[3] ?? '', Water: '' },
    rentDueDay: DEFAULT_RENT_DUE_DAY,
    rentPayments: {},
  })));
}

/* Every serial on the calibration sheets, offered in the meter number boxes
   so a meter not yet on a tenant record can be picked by number or name. */
const ELECTRIC_METER_OPTIONS = [...meterSuggestions(), ...PHOTO_METERS.map(([stall, name, serial]) => ({ serial, label: `${name} · ${stall} · supplied meter sheet` }))];

function ElectricMeterOptions({ id }: { id: string }) {
  return <datalist id={id}>{ELECTRIC_METER_OPTIONS.map((m) => <option key={`${m.serial}-${m.label}`} value={m.serial}>{m.label}</option>)}</datalist>;
}

const initialState = {
  applicants: [] as Applicant[],
  tenants: directoryTenants(),
  endedTenancies: [] as EndedTenancy[],
  stalls: buildDirectory().stalls.map((s) => ({ ...s, ownRent: 0 })) as Stall[],
  violations: [] as Violation[],

  /* What each section charges a month, editable from Stall Management. */
  sectionRents: defaultSectionRents(),

  /* The tiered water rates in force, editable from Utility Billing. */
  waterRates: defaultWaterRates(),

  /* The market office's own board, seeded as the seats rather than the people
     — the office types in who holds each one. A seat stays on the board while
     it is vacant, because the post exists whether or not anybody holds it. */
  /* The market office as it actually stands, from the office's own roster:
     the supervisor, two officers in charge of market operation, a clerk,
     three collectors and nine sweepers — and, since October 2026, the seven
     staff the Mayor's office orders assigned to it (src/market/officeOrders.ts).
     The roster names no reporting line below the supervisor, so everyone is
     seated under her rather than inventing a hierarchy the office has not set. */
  officers: withOfficeOrderStaff([
    { id: 'OFC-001', name: 'Engr. Luz M. Maderazo', position: 'Market Supervisor III', office: 'Market Office', reportsTo: '', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-002', name: 'Manuel G. Mercado', position: 'In Charge — Market Operation', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-003', name: 'Felmar Pica', position: 'In Charge — Market Operation', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-004', name: 'Louwhie Jane Bengero', position: 'Clerk I', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-005', name: 'Lorna Tangpuz', position: 'Market Collector', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-006', name: 'Ericson Aguipo', position: 'Market Collector', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-007', name: 'Stephen Lopez', position: 'Market Collector', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-008', name: 'Virginia Montilla', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-009', name: 'Ponciano Lugasan', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-010', name: 'Lolito Cuna', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-011', name: 'Niel Salarda', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-012', name: 'Joseph Mendiola', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-013', name: 'Ronhelito Mendiola', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-014', name: 'Carmelo Villero', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-015', name: 'Junel Guiron', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
    { id: 'OFC-016', name: 'Bonifacio Lopez', position: 'Sweeper', office: 'Market Office', reportsTo: 'OFC-001', phone: '', email: '', status: 'Active' as OfficerStatus, appointed: '' },
  ], OFFICE_ORDER_STAFF, OFFICE_ORDER_STAFF.map((_, i) => `OFC-${String(17 + i).padStart(3, '0')}`)),

  utilities: [] as UtilityBill[],

  /* Every stall/space verification slip this office has issued. A slip is a
     controlled document — the licensing office may ring up to ask whether
     number 042 is really ours and who it was written for — so the register is
     kept rather than the number simply being burned off a counter. */
  verifications: [] as VerificationSlip[],

  logs: [] as LogEntry[],
  activities: [] as ActivityItem[],
};

type AppState = typeof initialState;

/* ============================================================
   Navigation Config
   ============================================================ */

const navigation: Array<{ key: ModuleKey; label: string; icon: string }> = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { key: 'stalls', label: 'Stall Management', icon: 'storefront' },
  { key: 'tenants', label: 'Tenant Records', icon: 'groups' },
  { key: 'applicants', label: 'Applicants', icon: 'person_add' },
  { key: 'utilities', label: 'Utility Billing', icon: 'bolt' },
  { key: 'violations', label: 'Violations', icon: 'gavel' },
  { key: 'analytics', label: 'Analytics', icon: 'analytics' },
  { key: 'logbook', label: 'Logbook', icon: 'menu_book' },
  { key: 'officers', label: 'Officers', icon: 'account_tree' },
];

const searchPlaceholders: Record<ModuleKey, string> = {
  dashboard: 'Search tenants, stalls, applicants, bills, violations...',
  stalls: 'Search stall ID, tenant, or section...',
  tenants: 'Search tenant name, stall, or section...',
  applicants: 'Search applicant name, phone, or stall type...',
  utilities: 'Search bill ID, stall number, or tenant...',
  violations: 'Search violation ID, tenant, or issue...',
  analytics: 'Search is not used on Analytics',
  logbook: 'Search log details or type...',
  officers: 'Search officer name, position, or office...',
  settings: 'Search is not used on Settings',
  support: 'Search is not used on Support',
};

const searchableModules: ModuleKey[] = ['dashboard', 'stalls', 'tenants', 'applicants', 'utilities', 'violations', 'logbook', 'officers'];

/* ============================================================
   Helpers
   ============================================================ */

function normalizeApplicant(raw: Applicant): Applicant {
  const legacy = raw as unknown as { requirementsUploaded?: unknown };
  const requirements = Array.isArray(raw?.requirements)
    ? raw.requirements.filter((r) => typeof r === 'string' && REQUIREMENTS.includes(r))
    : REQUIREMENTS.slice(0, Math.min(REQUIREMENTS.length, Math.max(0, Number(legacy?.requirementsUploaded) || 0)));
  return {
    id: raw.id,
    name: raw.name,
    phone: raw.phone,
    stallId: typeof raw.stallId === 'string' ? raw.stallId : undefined,
    status: raw.status,
    dateApplied: raw.dateApplied,
    requirements,
    photo: cleanPhoto((raw as Partial<Applicant>)?.photo),
  };
}

/* A tenant used to hold one stallkeeper in four flat fields. Those records are
   read as a list of one, so nothing filed before this change is lost. */
function normalizeTenant(raw: Tenant): Tenant {
  const legacy = raw as unknown as { keeperName?: unknown; keeperPhone?: unknown; keeperRelation?: unknown; keeperBarangay?: unknown };
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const fromList = Array.isArray(raw?.keepers)
    ? raw.keepers
        .map((k, i) => ({
          id: text((k as Stallkeeper)?.id) || `KPR-${i + 1}`,
          name: text((k as Stallkeeper)?.name),
          phone: text((k as Stallkeeper)?.phone),
          relation: text((k as Stallkeeper)?.relation),
          barangay: text((k as Stallkeeper)?.barangay),
        }))
        .filter((k) => k.name)
    : text(legacy.keeperName)
      ? [{ id: 'KPR-1', name: text(legacy.keeperName), phone: text(legacy.keeperPhone), relation: text(legacy.keeperRelation), barangay: text(legacy.keeperBarangay) }]
      : [];
  /* Records saved before rent was tracked carry no payments and no meters —
     they read as a tenant who has simply not paid anything yet. */
  const rawMeters = (raw as { meters?: Partial<MeterNumbers> })?.meters;
  const meters = { Electricity: text(rawMeters?.Electricity), Water: text(rawMeters?.Water) };

  const rentPayments: Record<string, RentPayment> = {};
  const rawPayments = (raw as { rentPayments?: unknown })?.rentPayments;
  if (rawPayments && typeof rawPayments === 'object') {
    Object.entries(rawPayments as Record<string, Partial<RentPayment>>).forEach(([key, value]) => {
      const period = /^\d{4}-\d{2}$/.test(key) ? key : text(value?.period).slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(period)) return;
      const amount = Number(value?.amount);
      const discount = Number(value?.discount);
      rentPayments[period] = {
        period,
        paidOn: typeof value?.paidOn === 'string' ? value.paidOn : '',
        amount: Number.isFinite(amount) ? amount : Number(raw?.rent) || 0,
        /* A payment recorded before the discount existed keeps a discount of
           zero. It is not back-dated into one: that month really was collected
           in full, and inventing a discount now would falsify the ledger. */
        discount: Number.isFinite(discount) && discount > 0 ? discount : 0,
      };
    });
  }

  return {
    id: raw.id,
    name: raw.name,
    phone: typeof raw?.phone === 'string' && raw.phone ? raw.phone : '—',
    barangay: text(raw?.barangay),
    stallId: raw.stallId,
    section: raw.section,
    /* Records filed before Section 43 was entered carry no rent at all. Rather
       than leave the register showing nothing owed, a stall with no rent on it
       takes the schedule's rate for its kind; a rent already set is left alone. */
    rent: Number.isFinite(Number(raw?.rent)) && Number(raw.rent) > 0
      ? Number(raw.rent)
      : monthlyRentForStall(typeof raw?.stallId === 'string' ? raw.stallId : ''),
    status: raw.status,
    applicantId: raw.applicantId,
    photo: cleanPhoto((raw as Partial<Tenant>)?.photo),
    keepers: fromList,
    meters,
    rentDueDay: clampDueDay(raw?.rentDueDay),
    rentPayments,
  };
}

/* Bills used to carry only the month they covered. An older bill keeps that
   month and is read as running from its first day to its last.

   Bills also used to carry a fixed/service charge, folded into `amount`
   before the market dropped that charge. An old bill's `amount` is left
   exactly as recorded — it was genuinely billed at that figure — and any
   leftover `fixedCharge` key from before is simply never read again. */
function normalizeBill(raw: UtilityBill): UtilityBill {
  const period = typeof raw?.period === 'string' && raw.period ? raw.period.slice(0, 7) : currentPeriod();
  const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const periodStart = isDay(raw?.periodStart) ? raw.periodStart : monthStartIso(period);
  const periodEnd = isDay(raw?.periodEnd) ? raw.periodEnd : monthEndIso(period);
  const meterNumber = typeof raw?.meterNumber === 'string' ? raw.meterNumber.trim() : '';
  const bill: UtilityBill = { ...raw, meterNumber, period: periodOf(periodEnd) || period, periodStart, periodEnd };
  if (bill.type === 'Water' && Array.isArray(raw?.waterRates) && raw.waterRates.length) bill.waterRates = normalizeWaterRates(raw.waterRates);
  else delete bill.waterRates;
  return bill;
}

/* A stall saved before the occupancy sheet was imported carries no permit or
   note. A missing permit is 'Not Recorded' — the sheet's own answer for a
   blank cell — never an assumption that the stall has no permit. */
function normalizeStall(s: Stall): Stall {
  const loose = s as Partial<Stall>;
  return {
    ...s,
    permit: PERMIT_STATUSES.includes(loose.permit as PermitStatus) ? (loose.permit as PermitStatus) : 'Not Recorded',
    note: typeof loose.note === 'string' ? loose.note : '',
    ownRent: Number.isFinite(Number(loose.ownRent)) && Number(loose.ownRent) > 0 ? Math.round(Number(loose.ownRent) * 100) / 100 : 0,
    lca: loose.lca === true,
  };
}

/* An officer read back from storage or an imported backup. Every field is
   forced to the shape the rest of the app relies on: a bad `reportsTo` would
   otherwise drop a seat off the board, and an unknown status would fall
   through every badge and filter. `reportsTo` is only checked for shape here;
   it is resolved against the other officers in `linkOfficers`, which is the
   only place that can see the whole board at once. */
function normalizeOfficer(raw: Officer): Officer {
  const loose = (raw ?? {}) as Partial<Officer>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const name = str(loose.name);
  const status = OFFICER_STATUSES.includes(loose.status as OfficerStatus) ? (loose.status as OfficerStatus) : 'Active';
  return {
    id: str(loose.id),
    photo: cleanPhoto(loose.photo),
    name,
    position: str(loose.position),
    office: str(loose.office),
    reportsTo: str(loose.reportsTo),
    phone: digitsOnly(str(loose.phone)),
    email: str(loose.email),
    /* Vacancy is not a status somebody can be in — it is what a seat with
       nobody in it is. Naming a seat makes it Active unless the record says
       the holder is away; emptying it makes it vacant again. */
    status: name ? (status === 'Vacant' ? 'Active' : status) : 'Vacant',
    appointed: /^\d{4}-\d{2}-\d{2}$/.test(str(loose.appointed)) ? str(loose.appointed) : '',
  };
}

/* Makes the board a tree that can actually be walked. Four things can go
   wrong with `reportsTo` and all four are repaired here rather than left for
   the renderer to trip over:

     - a seat reporting to an id no longer on the board (its superior was
       deleted) is lifted to the head of the board;
     - a seat reporting to itself is lifted the same way;
     - a cycle — A under B, B under A — is cut at the seats that are actually
       in it, and only those. A seat that merely reports into a cycle keeps
       its superior, because once the cycle is cut that link is sound again;
     - a seat with a blank or duplicated id is dropped, because two seats
       sharing an id make every lookup in the module ambiguous.

   The result is always a forest: every seat is reachable from some head. */
function linkOfficers(list: Officer[]): Officer[] {
  const seenIds = new Set<string>();
  const board: Officer[] = [];
  for (const officer of list) {
    if (!officer.id || seenIds.has(officer.id)) continue;
    seenIds.add(officer.id);
    board.push({ ...officer });
  }
  const byId = new Map(board.map((o) => [o.id, o]));

  // Self-references and superiors that are not on the board.
  for (const officer of board) {
    if (officer.reportsTo && (officer.reportsTo === officer.id || !byId.has(officer.reportsTo))) {
      officer.reportsTo = '';
    }
  }

  /* Cut only the seats that close a cycle. Walking up from a seat and
     arriving back at that same seat is what says it is in one; meeting some
     other seat twice means the loop is further up, and whichever seat closes
     it will be cut when the walk reaches it. Links already cut are visible to
     later walks, so one pass settles the whole board. */
  for (const officer of board) {
    const walked = new Set<string>();
    let cursor = officer.reportsTo ? byId.get(officer.reportsTo) : undefined;
    while (cursor) {
      if (cursor.id === officer.id) { officer.reportsTo = ''; break; }
      if (walked.has(cursor.id)) break;
      walked.add(cursor.id);
      cursor = cursor.reportsTo ? byId.get(cursor.reportsTo) : undefined;
    }
  }

  return board;
}

/* Seats the staff named in the Mayor's office orders on a board, under the
   Market Supervisor the orders place them with — found by name, then by post,
   then the head of the board — each slotted in beside the posts like it.
   `ids` gives each seat its officer id, in the order of `seats`. */
function withOfficeOrderStaff(board: Officer[], seats: OfficeOrderSeat[], ids: string[]): Officer[] {
  const supervisor = board.find((o) => nameKey(o.name) === nameKey(SUPERVISOR.name))
    ?? board.find((o) => o.position === SUPERVISOR.position && o.name)
    ?? board.find((o) => !o.reportsTo);
  return placeStaff(board, seats.map((seat, i) => ({
    after: seat.after,
    seat: {
      id: ids[i], name: seat.name, position: seat.position, office: 'Market Office', reportsTo: supervisor?.id ?? '',
      phone: '', email: '', status: 'Active' as OfficerStatus, appointed: seat.appointed,
    },
  })));
}

function normalizeEndedTenancy(raw: EndedTenancy): EndedTenancy {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return { ...normalizeTenant(raw), endedOn: text(raw?.endedOn), endReason: text(raw?.endReason), endedBy: text(raw?.endedBy) };
}

function mergeState(input: unknown): AppState {
  const parsed = (input && typeof input === 'object' ? input : {}) as Partial<AppState>;
  const pick = <K extends keyof AppState>(key: K): AppState[K] =>
    (Array.isArray(parsed[key]) ? parsed[key] : initialState[key]) as AppState[K];
  /* Rates first: a tenant record filed with no rent takes its section's. */
  const sectionRents = normalizeSectionRents(parsed.sectionRents);
  setActiveSectionRents(sectionRents);
  const tenants = pick('tenants').map(normalizeTenant);
  /* Version 0.3.1 kept a contract number and dates on the tenant record; a
     stall whose tenant had any of them filled in starts with LCA ticked. */
  const signedLeaseStalls = new Set((Array.isArray(parsed.tenants) ? parsed.tenants : [])
    .filter((t) => { const l = (t as { lease?: Record<string, unknown> })?.lease; return !!l && ['contractNo', 'dateSigned', 'startDate', 'endDate'].some((k) => typeof l[k] === 'string' && (l[k] as string).trim()); })
    .map((t) => t.stallId));
  return {
    sectionRents,
    waterRates: normalizeWaterRates(parsed.waterRates),
    applicants: pick('applicants').map(normalizeApplicant),
    tenants,
    endedTenancies: pick('endedTenancies').map(normalizeEndedTenancy),
    officers: linkOfficers(pick('officers').map(normalizeOfficer)),
    logs: pick('logs').map((l) => {
      const raw = (l ?? {}) as unknown as Record<string, unknown>;
      const visitors: unknown[] = Array.isArray(raw.visitors) ? raw.visitors : typeof raw.visitors === 'string' ? raw.visitors.split('\n') : [];
      return {
        ...l,
        date: typeof l?.date === 'string' ? l.date : '',
        recordedBy: typeof l?.recordedBy === 'string' ? l.recordedBy : '',
        visitorCount: Math.max(0, Math.floor(Number(raw.visitorCount) || 0)),
        visitors: visitors.map((n) => String(n).trim()).filter(Boolean),
      };
    }),
    activities: pick('activities').slice(0, MAX_ACTIVITIES),
    /* A stall saved before rates could be set per stall takes its tenant's
       rent as its own rate where that differs from the section's. */
    stalls: adoptTenantRents(sectionRents, pick('stalls') as Array<Stall & { ownRent?: number }>, tenants)
      .map((s) => (s.lca === undefined && signedLeaseStalls.has(s.id) ? { ...s, lca: true } : s))
      .map(normalizeStall),
    violations: pick('violations').map((v) => ({
      ...v,
      points: Math.max(0, Number(v?.points) || 0),
      dateRecorded: typeof v?.dateRecorded === 'string' ? v.dateRecorded : '',
      status: (v?.status as string) === 'Resolved' || v?.status === 'Reprimanded' ? 'Reprimanded' : 'Open',
      dateResolved: typeof v?.dateResolved === 'string' ? v.dateResolved : '',
      offence: clampOffence(v?.offence),
      notes: typeof v?.notes === 'string' ? v.notes : '',
    })),
    utilities: pick('utilities').map(normalizeBill),
    verifications: pick('verifications').map((v) => ({
      ...v,
      checked: Array.isArray(v?.checked) ? v.checked : [],
      others: typeof v?.others === 'string' ? v.others : '',
    })),
  };
}

/* Turns whatever storage handed back into a usable set of records. Nothing
   filed yet — a brand new installation — starts from the stall masterlist and
   the office roster, with no applications, bills, violations or logbook
   entries; tests/no-demo-data.test.mjs keeps it that way. */
function stateFrom(raw: unknown | null): AppState {
  if (!raw) return initialState;
  try { return mergeState(raw); } catch { return initialState; }
}

/* Starts an installation over on the stall masterlist, once. The
   directory is the office's latest word on the market, so nothing recorded
   before it is carried forward: stalls, tenants, applications, bills,
   violations, verification slips, the logbook and the activity feed all
   start empty again, and the ID counters with them. Only the office board is
   kept — it is the office's own roster, not market data — and the sign-in
   accounts, which are stored apart from the records.

   The caller has already put a copy of the old records aside (`copyAt` says
   where), and the one logbook entry records both the fresh start and where
   to find that copy. */
function freshFromDirectory(previous: AppState, copyAt: string): AppState {
  resetIdCounters();
  const { stalls } = buildDirectory();
  const tenants = directoryTenants();
  const details = `Records started afresh from the stall ${DIRECTORY_SOURCE}: ${stalls.length} stalls in ${SECTION_LIST.length} sections and ${tenants.length} tenant records. `
    + `Everything recorded before it — ${previous.stalls.length} stalls, ${previous.tenants.length} tenants, ${previous.utilities.length} bills, ${previous.violations.length} violations, ${previous.applicants.length} applications and ${previous.logs.length} logbook entries — was cleared; a copy was saved to ${copyAt}.`;
  return {
    ...initialState,
    officers: previous.officers,
    logs: [{ id: nextId('LOG', []), date: todayIso(), time: nowTimeStr(), type: 'Announcement', details, recordedBy: 'System update' }],
    activities: [{ id: `ACT-${Date.now()}-dir`, icon: 'storefront', iconColor: 'blue', highlight: 'Stall masterlist', text: ` loaded — ${stalls.length} stalls in ${SECTION_LIST.length} sections.`, time: 'Just now' }],
  };
}

function money(value: number) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 2 }).format(value);
}

function moneyShort(value: number) {
  if (value >= 1_000_000) return `₱${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `₱${(value / 1000).toFixed(0)}K`;
  return money(value);
}

function percent(value: number) {
  return `${value.toFixed(1)}%`;
}

function ratio(part: number, total: number) {
  return total > 0 ? (part / total) * 100 : 0;
}

function submittedCount(a: Applicant) {
  return REQUIREMENTS.filter((r) => a.requirements.includes(r)).length;
}

/* Ticking Business Permit on an application is the office recording that the
   permit is in hand, so the stall it names stops reading No BP without anyone
   having to go and edit the stall as well.

   It only ever upgrades. Clearing the tick is treated as a correction to the
   application, not as a permit being revoked on the stall — that is a
   decision for the stall record, made deliberately. */
function stallGainingPermit(stalls: Stall[], applicant: Applicant): Stall | undefined {
  if (!applicant.stallId || !applicant.requirements.includes('Business Permit')) return undefined;
  return stalls.find((st) => st.id === applicant.stallId && st.permit !== 'With BP');
}

function applyPermitFromApplicant(stalls: Stall[], applicant: Applicant): Stall[] {
  if (!stallGainingPermit(stalls, applicant)) return stalls;
  return stalls.map((st) => (st.id === applicant.stallId ? { ...st, permit: 'With BP' as PermitStatus } : st));
}

function deriveStatus(current: ApplicantStatus, requirements: string[]): ApplicantStatus {
  if (current === 'Approved' || current === 'Rejected') return current;
  const settled = REQUIREMENTS.every((r) => requirements.includes(r)) ? 'Pending Review' : 'Incomplete';
  /* Only a record already flagged No BP behaves this way, so a normal
     application still runs Incomplete → Pending Review as it always did. */
  if (current === 'No BP') return requirements.includes('Business Permit') ? settled : 'No BP';
  return settled;
}

/* Puts a 2x2 photo on an application and the tenant record made from it
   (src/applicantLink.ts). Where that ticks the application's 2x2 requirement,
   its standing moves the way a tick in the review form would move it. */
function linkPhoto(applicants: Applicant[], tenants: Tenant[], applicantId: string | undefined, photo: string) {
  const linked = sharePhoto(applicants, tenants, applicantId, photo);
  return {
    tenants: linked.tenants,
    applicants: linked.applicants.map((a, i) => (a.requirements !== applicants[i].requirements ? { ...a, status: deriveStatus(a.status, a.requirements) } : a)),
  };
}

function toNumber(raw: string) {
  const n = parseFloat(raw);
  return isNaN(n) ? 0 : n;
}

function toAmount(raw: string) {
  return Math.max(0, toNumber(raw));
}

function isNegative(raw: string) {
  return toNumber(raw) < 0;
}

function getInitials(name: string) {
  return name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
}

const avatarColors = ['blue', 'teal', 'purple', 'rose', 'amber'];
function getAvatarColor(i: number) { return avatarColors[i % avatarColors.length]; }

/* ---------- Stallkeepers ---------- */

/* A row in the stallkeeper editor. `base` is the person already on record:
   their inputs open blank and a blank field keeps what is filed, exactly like
   every other field on an edit form. A row with no `base` is a new entry, so
   its inputs are the values themselves. */
type KeeperDraft = {
  key: string;
  base?: Stallkeeper;
  name: string;
  phone: string;
  relation: string;
  barangay: string;
};

function newKeeperKey() {
  return `KPR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function blankKeeperDraft(): KeeperDraft {
  return { key: newKeeperKey(), name: '', phone: '', relation: '', barangay: '' };
}

function keeperDraftsFrom(keepers: Stallkeeper[]): KeeperDraft[] {
  return keepers.map((k) => ({ key: k.id, base: k, name: '', phone: '', relation: '', barangay: '' }));
}

/* What a single row amounts to: the person on record with whatever has been
   typed over them, or the new entry as typed. */
function resolveKeeperDraft(d: KeeperDraft): Stallkeeper {
  return d.base
    ? {
        ...d.base,
        name: keepText(d.name, d.base.name),
        phone: keepText(d.phone, d.base.phone),
        relation: d.relation || d.base.relation,
        barangay: keepText(d.barangay, d.base.barangay),
      }
    : { id: d.key, name: d.name.trim(), phone: d.phone.trim(), relation: d.relation, barangay: d.barangay.trim() };
}

/* What the rows amount to once saved. A new row left without a name is one the
   officer opened and did not use, so it is dropped. */
function resolveKeepers(drafts: KeeperDraft[]): Stallkeeper[] {
  return drafts.map(resolveKeeperDraft).filter((k) => k.name);
}

/* Anything typed into a row counts as a change, even a row that would resolve
   away — otherwise a half-filled entry leaves Save disabled and the officer is
   never told why it is being ignored. */
function keeperDraftsTouched(drafts: KeeperDraft[]) {
  return drafts.some((d) => d.name.trim() || d.phone.trim() || d.relation || d.barangay.trim());
}

/* '' when the rows can be saved, otherwise what is wrong with them. An entry is
   named in the complaint, never numbered — the officer knows the person, not
   their position in the list. */
function keeperDraftsProblem(drafts: KeeperDraft[]) {
  for (const d of drafts) {
    const who = d.base ? `${d.base.name}'s` : 'The new stallkeeper’s';
    const badPhone = phoneProblem(d.phone, `${who} contact number`);
    if (badPhone) return badPhone;
    if (!d.base && !d.name.trim() && (d.phone.trim() || d.relation || d.barangay.trim())) {
      return 'The new stallkeeper needs a name — enter one, or remove the entry.';
    }
  }
  const names = resolveKeepers(drafts).map((k) => k.name.toLowerCase());
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated) return 'The same stallkeeper is listed twice. Remove the duplicate entry.';
  return '';
}

function keeperSummary(keepers: Stallkeeper[]) {
  if (keepers.length === 0) return '';
  return keepers.map((k) => (k.relation ? `${k.name} — ${k.relation}` : k.name)).join('; ');
}

/* ---------- Contact numbers ---------- */

/* A Philippine mobile number: eleven digits, 09 prefix. Contact fields accept
   nothing but digits — letters and punctuation are dropped as they are typed
   rather than reported back afterwards. */
const PHONE_LENGTH = 11;

function digitsOnly(raw: string) {
  return raw.replace(/\D/g, '').slice(0, PHONE_LENGTH);
}

/* Groups a stored number for reading: 09171234567 → 0917 123 4567. Anything
   that is not a full mobile number (legacy records, '—') is left as it is. */
function formatPhone(raw?: string) {
  const value = (raw ?? '').trim();
  const digits = value.replace(/\D/g, '');
  if (digits.length !== PHONE_LENGTH) return value;
  return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
}

/* '' when the typed number is acceptable, otherwise why it is not. Blank is
   acceptable — a contact number is optional everywhere it appears. */
function phoneProblem(typed: string, label = 'Mobile number') {
  const digits = typed.trim();
  if (!digits) return '';
  if (digits.length !== PHONE_LENGTH || !digits.startsWith('09')) {
    return `${label} must be 11 digits starting with 09 — for example 09171234567.`;
  }
  return '';
}

/* The highest number handed out per record prefix (TEN, APP, UTL...). Held here
   so an ID can still be produced the instant a form needs one, and written to
   storage with the records it belongs to. A deleted record's number is never
   reissued, which keeps every reference in the paper files pointing at one
   record for good. */
let idCounters: IdCounters = {};

function seedIdCounters(values: IdCounters) {
  idCounters = { ...values };
}

function currentIdCounters(): IdCounters {
  return idCounters;
}

function resetIdCounters() {
  idCounters = {};
}

/* The numbers that would be handed out next, without handing them out. The
   verification preview needs this: the slip on screen has to show the control
   number that will actually print, but a preview the officer backs out of must
   not tear a number off the pad. Nothing is claimed until it prints. */
function peekIds(prefix: string, existingIds: string[], count: number) {
  const nums = existingIds.map((id) => parseInt(id.replace(/\D/g, ''), 10)).filter((n) => !isNaN(n));
  const maxExisting = nums.length > 0 ? Math.max(...nums) : 0;
  const previous = typeof idCounters[prefix] === 'number' ? idCounters[prefix] : 0;
  const base = Math.max(maxExisting, previous);
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(base + i + 1).padStart(3, '0')}`);
}

/* Takes a run of numbers and moves the counter past them, so a sheet of four
   slips claims four numbers in one go and the next sheet starts after them.
   The counter belongs to the records, and is written out with them. */
function claimIds(prefix: string, existingIds: string[], count: number) {
  const ids = peekIds(prefix, existingIds, count);
  if (ids.length === 0) return ids;
  idCounters[prefix] = parseInt(ids[ids.length - 1].replace(/\D/g, ''), 10);
  return ids;
}

function nextId(prefix: string, existingIds: string[]) {
  return claimIds(prefix, existingIds, 1)[0];
}

/* ---------- Graph data ---------- */

const STALL_STATUS_SERIES: GraphSeries[] = [
  { key: 'Occupied', label: 'Occupied', tone: 'occupied' },
  { key: 'Available', label: 'Available', tone: 'available' },
  { key: 'Maintenance', label: 'Maintenance', tone: 'maintenance' },
  { key: 'Temporarily Closed', label: 'Temp. Closed', tone: 'closed' },
  { key: 'Closed', label: 'Closed', tone: 'shut' },
  { key: 'Abandoned', label: 'Abandoned', tone: 'abandoned' },
];

/* The market's income by month: rent and the two utilities. */
const INCOME_SERIES: GraphSeries[] = [
  { key: 'rent', label: 'Rent', tone: 'rent' },
  { key: 'electricity', label: 'Electricity', tone: 'electricity' },
  { key: 'water', label: 'Water', tone: 'water' },
];

const UTILITY_SERIES: GraphSeries[] = [
  { key: 'Electricity', label: 'Electricity', tone: 'electricity' },
  { key: 'Water', label: 'Water', tone: 'water' },
];

/* Axis labels have a column's width to live in — 'Meat - Carabeef/Beef & Pork'
   does not fit, so each section carries a short name of its own. */
function shortSection(section: string) {
  return sectionInfo(section)?.short ?? section.split(' & ')[0];
}

/* Every section a list of records actually uses, the directory's first. A
   backup restored from before the directory can still hold older section
   names, and those must stay reachable from the filters. */
function sectionsIn(records: Array<{ section: string }>): string[] {
  return [...new Set([...SECTIONS, ...records.map((r) => r.section).filter(Boolean)])];
}

/* One column per market section, stacked by stall status. Shared by the
   dashboard overview graph and the analytics report so both read alike. */
function sectionOccupancyColumns(stalls: Stall[]): GraphColumn[] {
  return Array.from(new Set(stalls.map((s) => s.section))).map((section) => {
    const inSection = stalls.filter((s) => s.section === section);
    return {
      label: shortSection(section),
      caption: `${inSection.length} stall${inSection.length === 1 ? '' : 's'}`,
      values: {
        Occupied: inSection.filter((s) => s.status === 'Occupied').length,
        Available: inSection.filter((s) => s.status === 'Available').length,
        Maintenance: inSection.filter((s) => s.status === 'Maintenance').length,
        'Temporarily Closed': inSection.filter((s) => s.status === 'Temporarily Closed').length,
        Closed: inSection.filter((s) => s.status === 'Closed').length,
        Abandoned: inSection.filter((s) => s.status === 'Abandoned').length,
      },
    };
  });
}

function paginate<T>(items: T[], page: number, perPage = ITEMS_PER_PAGE) {
  const total = items.length;
  /* 0 asks for every row on one page. */
  const size = perPage > 0 ? perPage : Math.max(1, total);
  const totalPages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * size;
  return {
    items: items.slice(start, start + size),
    totalPages,
    total,
    start: total > 0 ? start + 1 : 0,
    end: Math.min(start + size, total),
    page: safePage,
    perPage,
  };
}

/* ---------- Utility billing helpers ---------- */

function isoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Today in Tanauan, as YYYY-MM-DD. Every overdue test is a string comparison
   against this, so the whole system turns over at midnight Philippine time. */
function todayIso() {
  const p = manilaParts();
  return `${p.year}-${p.month}-${p.day}`;
}

function isoPlusDays(iso: string, days: number) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return isoDate(dt);
}

function formatIsoDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso || '—';
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function currentPeriod() {
  const p = manilaParts();
  return `${p.year}-${p.month}`;
}

function formatPeriod(period: string) {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period || '—';
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/* "Aug 2026" — for column headings and buttons, where the long form crowds. */
function formatPeriodShort(period: string) {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period || '—';
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

/* ---------- Monthly rent ---------- */

function clampDueDay(raw: unknown) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RENT_DUE_DAY;
  return Math.min(MAX_RENT_DUE_DAY, n);
}

/* The day this tenant's rent falls due in a given month. */
function rentDueIso(tenant: Tenant, period: string) {
  return `${period}-${String(clampDueDay(tenant.rentDueDay)).padStart(2, '0')}`;
}

function rentPaymentFor(tenant: Tenant, period: string): RentPayment | undefined {
  return tenant.rentPayments[period];
}

/* Whether a month settled on `paidOn` qualifies for the early-payment
   discount. "Early" is on or before the due date — paying on the due date
   itself still counts, which is how the office has always read it. */
function qualifiesForRentDiscount(tenant: Tenant, period: string, paidOn: string) {
  return !!paidOn && paidOn <= rentDueIso(tenant, period);
}

/* What the discount comes to for this tenant's monthly rent. Rounded to
   centavos so the ledger never carries a fraction it cannot collect. */
function rentDiscountAmount(rent: number) {
  return Math.round(rent * (EARLY_RENT_DISCOUNT_PCT / 100) * 100) / 100;
}

/* What a month would cost this tenant if it were settled today — used by the
   register and the tenant sheet to show the incentive while it is still
   available, before anything is recorded. */
function rentQuoteToday(tenant: Tenant, period: string) {
  const early = qualifiesForRentDiscount(tenant, period, todayIso());
  const discount = early ? rentDiscountAmount(tenant.rent) : 0;
  return { early, discount, payable: Math.round((tenant.rent - discount) * 100) / 100 };
}

/* Unpaid rent turns overdue on its own the day after it falls due — nothing has
   to be run, clicked or rolled over for the register to go red. */
function rentStatusOf(tenant: Tenant, period: string): RentStatus {
  if (rentPaymentFor(tenant, period)) return 'Paid';
  if (!(tenant.rent > 0)) return 'No Rent Set';
  return rentDueIso(tenant, period) < todayIso() ? 'Overdue' : 'Unpaid';
}

function rentDaysLate(tenant: Tenant, period: string) {
  if (rentStatusOf(tenant, period) !== 'Overdue') return 0;
  return Math.max(0, periodDays(rentDueIso(tenant, period), todayIso()) - 1);
}

/* Every month this tenant has settled, newest first. */
function rentPaymentHistory(tenant: Tenant): RentPayment[] {
  return Object.values(tenant.rentPayments).sort((a, b) => b.period.localeCompare(a.period));
}

/* What one tenant has paid across every month. Reads the payments unsorted —
   only the ledger needs them in order. */
function rentTotalPaid(tenant: Tenant) {
  return Object.values(tenant.rentPayments).reduce((s, p) => s + p.amount, 0);
}

/* Every peso of rent ever recorded as collected, across all tenants. */
function rentCollectedToDate(tenants: Tenant[]) {
  return tenants.reduce((sum, t) => sum + rentTotalPaid(t), 0);
}

/* Where one month's rent stands across the whole register. `due` is the rent
   roll — what the market is contracted to earn in a month. `ended` are
   tenancies that have since ended: whatever they paid for the month is still
   cash collected that month, though they no longer count as owing it. */
function rentRollFor(tenants: Tenant[], period: string, ended: Tenant[] = []) {
  const due = tenants.reduce((s, t) => s + t.rent, 0);
  const paid = tenants.filter((t) => rentStatusOf(t, period) === 'Paid');
  const endedPaid = ended.map((t) => rentPaymentFor(t, period)).filter((p): p is RentPayment => !!p);
  const collected = paid.reduce((s, t) => s + (rentPaymentFor(t, period)?.amount ?? t.rent), 0) + endedPaid.reduce((s, p) => s + p.amount, 0);
  const discounted = paid.reduce((s, t) => s + (rentPaymentFor(t, period)?.discount ?? 0), 0) + endedPaid.reduce((s, p) => s + p.discount, 0);
  return {
    due,
    collected,
    /* Total early-payment discount given this month — the gap between the rent
       roll and the cash, which is otherwise unexplained once discounts exist. */
    discounted,
    /* What is still owed, summed from the tenants who have not settled — not
       `due - collected`. With an early-payment discount those two differ by the
       discount given, so the subtraction would report a fully-collected month
       as still partly outstanding. */
    outstanding: tenants.filter((t) => rentStatusOf(t, period) !== 'Paid').reduce((s, t) => s + t.rent, 0),
    paidCount: paid.length,
    unpaidCount: tenants.filter((t) => { const s = rentStatusOf(t, period); return s === 'Unpaid' || s === 'Overdue'; }).length,
    overdueCount: tenants.filter((t) => rentStatusOf(t, period) === 'Overdue').length,
  };
}

/* ---------- Billing period (the days a bill covers) ---------- */

/* The month a dated period belongs to — bills are still grouped and
   de-duplicated by month even though they are read to the day. */
function periodOf(endIso: string) {
  return endIso.slice(0, 7);
}

function monthStartIso(period: string) {
  return `${period}-01`;
}

function monthEndIso(period: string) {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period;
  return isoDate(new Date(y, m, 0)); // day 0 of the next month is the last of this one
}

/* "Sep 1 – 30, 2023", collapsing whatever the two dates share. */
function formatPeriodRange(start: string, end: string) {
  if (!start || !end) return formatPeriod(periodOf(end || start));
  if (start === end) return formatIsoDate(start);
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  if (!sy || !ey) return formatPeriod(periodOf(end));
  const from = new Date(sy, sm - 1, sd);
  const to = new Date(ey, em - 1, ed);
  const month = (d: Date) => d.toLocaleDateString('en-US', { month: 'short' });
  if (sy === ey && sm === em) return `${month(from)} ${sd} – ${ed}, ${ey}`;
  if (sy === ey) return `${month(from)} ${sd} – ${month(to)} ${ed}, ${ey}`;
  return `${month(from)} ${sd}, ${sy} – ${month(to)} ${ed}, ${ey}`;
}

function billPeriodText(bill: UtilityBill) {
  return formatPeriodRange(bill.periodStart, bill.periodEnd);
}

/* Days covered, inclusive of both ends — a 1st-to-30th period is 30 days. */
function periodDays(start: string, end: string) {
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  if (!sy || !ey) return 0;
  const ms = new Date(ey, em - 1, ed).getTime() - new Date(sy, sm - 1, sd).getTime();
  return Math.round(ms / 86400000) + 1;
}

function computeBill(previousReading: number, currentReading: number, rate: number) {
  const consumption = Math.max(0, currentReading - previousReading);
  const amount = Math.round(consumption * rate * 100) / 100;
  return { consumption, amount };
}

/* A water bill raised on the tiered schedule. One from before carries a flat
   rate per cu.m and no tiers, and is shown the way it was billed. */
function isTieredWater(bill: UtilityBill) {
  return bill.type === 'Water' && !!bill.waterRates?.length;
}

/* "4 cu.m × ₱54.93" or "0–10 cu.m minimum" — one tier line on a bill. */
function waterLineText(line: { label: string; units: number; rate: number; flat: boolean }) {
  return line.flat ? `${line.label} minimum charge` : `${line.label}: ${line.units.toLocaleString()} cu.m × ${money(line.rate)}`;
}

/* The rate column of a list or export: a tiered water bill has no single rate. */
function billRateText(bill: UtilityBill) {
  return isTieredWater(bill) ? 'Tiered' : bill.rate.toFixed(2);
}

function isOverdue(bill: UtilityBill) {
  return bill.status === 'Unpaid' && !!bill.dueDate && bill.dueDate < todayIso();
}

/* The surcharge a bill picks up at the moment it is printed, not before. It is
   `isOverdue` — the exact same test already driving the OVERDUE badge on the
   Billing Records table — so a receipt's surcharge can never disagree with
   what the office is looking at when it decides to print. A bill paid off
   before it is ever printed late never carries one; printing the same overdue
   bill twice adds it both times, because both are genuinely late. */
function surchargeAmount(bill: UtilityBill) {
  return isOverdue(bill) ? Math.round(bill.amount * (SURCHARGE_RATES[bill.type] / 100) * 100) / 100 : 0;
}

/* What the surcharge comes to once it applies, worked out whether or not the
   bill is late yet. The receipt always shows it, so a tenant paying on time
   can still see what a late payment would cost. */
function potentialSurcharge(bill: UtilityBill) {
  return Math.round(bill.amount * (SURCHARGE_RATES[bill.type] / 100) * 100) / 100;
}

function amountWithSurcharge(bill: UtilityBill) {
  return Math.round((bill.amount + surchargeAmount(bill)) * 100) / 100;
}

function lastReadingFor(bills: UtilityBill[], stallId: string, type: UtilityType) {
  const matches = bills
    .filter((b) => b.stallId === stallId && b.type === type)
    .sort((a, b) => a.period.localeCompare(b.period));
  return matches.length > 0 ? matches[matches.length - 1].currentReading : null;
}

/* Fallback for a stall whose tenant has no meter on file — the number the last
   bill for that stall was raised against. */
function lastMeterFor(bills: UtilityBill[], stallId: string, type: UtilityType) {
  const matches = bills
    .filter((b) => b.stallId === stallId && b.type === type && b.meterNumber)
    .sort((a, b) => a.period.localeCompare(b.period));
  return matches.length > 0 ? matches[matches.length - 1].meterNumber : '';
}

function downloadJSON(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function csvCell(value: string) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function downloadCSV(headers: string[], rows: string[][], filename: string) {
  const csv = [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

/* ============================================================
   Main App Component
   ============================================================ */

/* What start-up read out of storage, handed to the app once it is ready. */
type BootData = {
  state: AppState;
  savedAt: string;
  /* Set when the stored records could not be read. Saving is held back for the
     rest of the session so a screen full of defaults is never written over
     records that are still on disk. */
  problem: string;
  /* Set when records were carried over from a version that stored them in the
     browser, so the operator can be told it happened. */
  imported: boolean;
  /* The stall-directory edition the records are at, saved alongside them. */
  dataset: string;
  /* Anything the start-up did that the operator should hear about once
     signed in — the register brought up to the directory, or why it was not. */
  notice: string;
  accounts: Account[];
  /* Set when the sign-in accounts could not be read; nobody is let in then. */
  accountsProblem: string;
};

/* How long the system may sit unused before the screen locks itself. A
   setting of this computer, like the appearance, so it lives in local
   storage; 0 means never. */
const idleLockKey = 'pmrms-idle-lock-minutes';

/* True while the lock screen is up. The dialogs underneath listen for Escape
   on the window, which the lock screen cannot stop reaching them, so they ask
   this first — a key pressed at the lock screen must never close a form. */
let screenLocked = false;
const DEFAULT_IDLE_MINUTES = 15;

function readIdleMinutes(): number {
  try {
    const stored = localStorage.getItem(idleLockKey);
    const minutes = stored === null ? DEFAULT_IDLE_MINUTES : Number(stored);
    return Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_IDLE_MINUTES;
  } catch { return DEFAULT_IDLE_MINUTES; }
}

/* Calls `onIdle` once nobody has touched the mouse or keyboard for `minutes`.
   Any input starts the wait over. */
function useIdleLock(active: boolean, minutes: number, onIdle: () => void) {
  const latest = useRef(onIdle);
  latest.current = onIdle;
  useEffect(() => {
    if (!active || minutes <= 0) return;
    let timer = window.setTimeout(() => latest.current(), minutes * 60_000);
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current(), minutes * 60_000);
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((name) => window.addEventListener(name, restart, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, restart));
    };
  }, [active, minutes]);
}

type BackupSchedule = { enabled: boolean; nextDate: string; lastDownload: string };
const backupScheduleKey = 'pmrms-automatic-backup';

function twoMonthsAfter(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + 2, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

function readBackupSchedule(): BackupSchedule {
  try {
    const value = JSON.parse(localStorage.getItem(backupScheduleKey) ?? 'null');
    const validDate = (date: unknown): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date));
    if (value && typeof value.enabled === 'boolean' && validDate(value.nextDate)) {
      return { enabled: value.enabled, nextDate: value.nextDate, lastDownload: validDate(value.lastDownload) ? value.lastDownload : '' };
    }
  } catch { /* Use a fresh schedule if none can be read. */ }
  return { enabled: true, nextDate: twoMonthsAfter(todayIso()), lastDownload: '' };
}

function useAutomaticBackup(state: AppState, ready: boolean) {
  const [schedule, setSchedule] = useState(readBackupSchedule);
  const [problem, setProblem] = useState('');
  const latest = useRef(state);
  latest.current = state;
  const update = useCallback((value: BackupSchedule) => {
    try {
      localStorage.setItem(backupScheduleKey, JSON.stringify(value));
      setSchedule(value);
      setProblem('');
      return true;
    } catch {
      setProblem('The backup schedule could not be saved. Allow local storage and try again.');
      return false;
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const check = () => {
      const current = readBackupSchedule();
      setSchedule(current);
      if (!current.enabled || current.nextDate > todayIso()) return;
      const next = { ...current, lastDownload: todayIso(), nextDate: twoMonthsAfter(todayIso()) };
      if (!update(next)) return;
      try {
        downloadJSON(latest.current, `pmrms-automatic-backup-${todayIso()}.json`);
      } catch {
        update(current);
        setProblem('The automatic download could not start. Use Download Full Backup to save your records.');
      }
    };
    try {
      if (!localStorage.getItem(backupScheduleKey)) localStorage.setItem(backupScheduleKey, JSON.stringify(readBackupSchedule()));
    } catch { setProblem('Automatic backups require local storage to save the schedule.'); return; }
    check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener('focus', check);
    window.addEventListener('storage', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('storage', check);
    };
  }, [ready, update]);

  return { schedule, problem, toggle: () => update({ ...schedule, enabled: !schedule.enabled }) };
}

/* Shown on every page while saving is failing, and gone the moment a save gets
   through. Until then, changes exist only on screen, so it says so plainly and
   offers the two things worth doing: try again, or take a backup now. */
export function SaveProblemBanner({ problem, lastSaved, onRetry, onBackup }: { problem: string; lastSaved: string; onRetry: () => void; onBackup: () => void }) {
  const since = lastSaved ? new Date(lastSaved).toLocaleString() : '';
  return (
    <div className="save-problem" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">sync_problem</span>
      <div className="save-problem-text">
        <strong>Changes are not being saved.</strong>
        <span>
          {problem} Anything changed {since ? `since ${since}` : 'since the system opened'} is only on this screen until saving works again — keep the system open,
          and download a full backup before closing it.
        </span>
      </div>
      <div className="save-problem-actions">
        <button type="button" className="btn-outline-sm" onClick={onRetry}><span className="material-symbols-outlined" aria-hidden="true">refresh</span>Try again</button>
        <button type="button" className="btn-outline-sm" onClick={onBackup}><span className="material-symbols-outlined" aria-hidden="true">download</span>Back up now</button>
      </div>
    </div>
  );
}

/* The desktop app's daily copies and the last copy saved off this computer,
   re-read when the window regains focus and every half hour. Null in a
   browser, where there is no database file to copy. */
function useBackupStatus() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const refresh = useCallback(() => { void backupStatus().then(setStatus); }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 30 * 60_000);
    return () => { window.removeEventListener('focus', refresh); window.clearInterval(timer); };
  }, [refresh]);
  return { status, refresh };
}

/* How often a copy should leave this computer. A daily copy on the same disk
   is lost with the disk, so the office is asked monthly for one elsewhere. */
const COPY_ELSEWHERE_DAYS = 30;

/* Why a copy off this computer is due, or '' when one is recent enough. */
function copyElsewhereDue(status: BackupStatus | null): string {
  if (!status) return '';
  const last = status.lastCopyElsewhere;
  if (!last?.date) return 'No copy of the records has been saved off this computer yet.';
  const days = Math.floor((Date.parse(todayIso()) - Date.parse(last.date)) / 86_400_000);
  if (last.sameDrive) return `The last copy (${formatIsoDate(last.date)}) was saved on the same drive as the records, so it would be lost with them.`;
  if (days > COPY_ELSEWHERE_DAYS) return `The last copy off this computer was saved ${days} days ago.`;
  return '';
}

function AutomaticBackupSettings({ backup }: { backup: ReturnType<typeof useAutomaticBackup> }) {
  return (
    <section className="settings-section full">
      <div className="settings-section-header">Automatic Data Backup</div>
      <div className="settings-section-body">
        <div className="settings-item">
          <label className="settings-item-label" htmlFor="automatic-backup">Download all records every 2 months</label>
          <button id="automatic-backup" type="button" className="btn-outline" role="switch" aria-checked={backup.schedule.enabled} onClick={backup.toggle}>{backup.schedule.enabled ? 'On' : 'Off'}</button>
        </div>
        <div className="settings-item"><span className="settings-item-label">Next download</span><span className="settings-item-value">{backup.schedule.enabled ? formatIsoDate(backup.schedule.nextDate) : 'Paused'}</span></div>
        <div className="settings-item"><span className="settings-item-label">Last automatic download requested</span><span className="settings-item-value">{backup.schedule.lastDownload ? formatIsoDate(backup.schedule.lastDownload) : 'None yet'}</span></div>
        <p className="settings-note">Downloads a full, restorable JSON backup while the system is open. If closed on the scheduled date, it downloads when next opened. Allow downloads in your browser and check your Downloads folder.</p>
        {backup.problem && <div className="form-error" role="alert">{backup.problem}</div>}
      </div>
    </section>
  );
}
function App({ boot }: { boot: BootData }) {
  const [active, setActive] = useState<ModuleKey>('dashboard');
  const [state, setState] = useState<AppState>(boot.state);
  /* Every rent lookup and quoting form reads the section rates on file. */
  setActiveSectionRents(state.sectionRents);
  const automaticBackup = useAutomaticBackup(state, !boot.problem);
  const backups = useBackupStatus();
  const [searchTerm, setSearchTerm] = useState('');
  const [modal, setModal] = useState<{ type: ModalType; data?: unknown }>({ type: null });
  const [toasts, setToasts] = useState<Array<{ id: number; message: string }>>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const toastSeq = useRef(0);

  /* Who is signed in. Nobody is when the app starts: the sign-in page comes
     first, every time. The records stay loaded underneath, so signing out and
     back in never reads them again or loses anything not yet saved. */
  const [accounts, setAccounts] = useState<Account[]>(boot.accounts);
  const [accountsProblem, setAccountsProblem] = useState(boot.accountsProblem);
  const [sessionId, setSessionId] = useState('');
  const [locked, setLocked] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState(readIdleMinutes);
  const user = sessionId ? accounts.find((a) => a.id === sessionId) : undefined;
  /* Read from inside state updates, which may run after a render has moved on. */
  const userRef = useRef(user);
  userRef.current = user;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const datasetRef = useRef(boot.dataset);
  const shellRef = useRef<HTMLDivElement>(null);

  const [lastSaved, setLastSaved] = useState<string>(boot.savedAt);
  const storageWarned = useRef(false);
  /* Why the last save failed, or '' — shown in a banner on every page until a
     save gets through, so nobody keeps working on records that are not kept. */
  const [saveProblem, setSaveProblem] = useState('');
  const [saveAttempt, setSaveAttempt] = useState(0);

  /* Printing runs in two steps: `printRequest` is what the preview dialog is
     open on, `printJob` is the sheet already laid out on the page. The sheet is
     hidden on screen and is the only thing the print stylesheet lets through. */
  const [printRequest, setPrintRequest] = useState<PrintRequest | null>(null);
  const [printJob, setPrintJob] = useState<{ receipts: PrintReceipt[]; printedBy: string; printedAt: string; paper: PaperSize } | null>(null);
  /* A list has no preview, so it waits here while the officer chooses the paper. */
  const [registerRequest, setRegisterRequest] = useState<Omit<RegisterJob, 'printedAt' | 'paper'> | null>(null);
  const [registerJob, setRegisterJob] = useState<RegisterJob | null>(null);
  /* The analytics report laid out for a PDF, stamped when Export was pressed,
     once the paper it is laid out on has been chosen. */
  const [reportRequest, setReportRequest] = useState(false);
  const [reportJob, setReportJob] = useState<{ at: Date; paper: PaperSize; signatories: Signatory[] } | null>(null);
  /* The rent collection report: the dialog that picks its dates and signers
     (opened on a section when started from a filtered register), then the
     sheet laid out while it prints. */
  const [collectionRequest, setCollectionRequest] = useState<{ section: string } | null>(null);
  const [collectionJob, setCollectionJob] = useState<CollectionJob | null>(null);

  /* Verification slips run the same two steps. `verifyRequest` carries the
     stall the slip was started from, when it was started from one. */
  const [verifyRequest, setVerifyRequest] = useState<{ stall?: Stall } | null>(null);
  const [verifyJob, setVerifyJob] = useState<{ slips: VerificationSlip[]; paper: PaperSize } | null>(null);
  /* An applicant's Contract of Lease: the dialog that fills it in, then the
     pages laid out for the printer while it prints. */
  const [contractRequest, setContractRequest] = useState<Applicant | null>(null);
  const [contractJob, setContractJob] = useState<{ contract: LeaseContract; pages: number[][]; paper: PaperSize } | null>(null);

  const requestPrint = (bill: UtilityBill) => setPrintRequest({ bills: [bill], single: true });
  /* A batch of different bills tiled onto sheets — one receipt each, no copy
     labels, since each quarter goes to a different stall. */
  const requestPrintBatch = (batch: UtilityBill[]) => {
    if (batch.length === 0) { showToast('Select at least one bill to print'); return; }
    setPrintRequest({ bills: batch, single: false });
  };

  /* The anti-forgery watermark on everything printed names who printed it and
     when. Kept current while signed in, and restamped as each print starts —
     plain File > Print included — so the time on paper is the real one. The
     analytics PDF is restamped as it is laid out, below. */
  const watermarkName = user?.name ?? '';
  useEffect(() => {
    const stamp = () => stampPrintWatermark(watermarkName, manilaStamp());
    stamp();
    const timer = window.setInterval(stamp, 30_000);
    window.addEventListener('beforeprint', stamp);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeprint', stamp);
    };
  }, [watermarkName]);

  /* One tick so the receipt is laid out before the print dialog snapshots it.
     The body class is what narrows the print stylesheet down to the receipt —
     without it, the desktop app's own File > Print would print a blank page.

     The job is dropped again as soon as the print dialog closes, whether it was
     printed or cancelled. Leaving it mounted would leave the page in its
     printing state, and the next plain Ctrl+P would silently reprint the last
     receipt instead of the screen the officer is looking at. */
  useEffect(() => {
    if (!printJob) return;
    applyPrintPaper(printJob.paper);
    document.body.classList.add('printing');
    const finish = () => setPrintJob(null);
    window.addEventListener('afterprint', finish);
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing');
    };
  }, [printJob]);

  /* Printing files the bill. A receipt is the office's word that the charge
     exists, so anything on the sheet that was still a draft goes onto the
     record here, under the number it prints with — the bill numbers are
     claimed at this moment and nowhere else, so a preview backed out of files
     nothing. Bills already on record are reprinted, not re-filed. */
  const confirmPrint = (receipts: PrintReceipt[], printedBy: string, paper: PaperSize) => {
    try { localStorage.setItem(printedByKey, printedBy); } catch { /* full storage must not stop a receipt printing */ }

    const onSheet = receipts.map((r) => r.bill);
    const pending = unsavedBills(onSheet);
    const numbered = numberBills(onSheet, claimIds('UTL', state.utilities.map((b) => b.id), pending.length));
    const filed = [...numbered.values()];
    /* Every copy of a bill picks up the number its original was just given. */
    const printed = receipts.map((r) => ({ ...r, bill: numbered.get(r.bill) ?? r.bill }));

    if (filed.length > 0) {
      setState((p) => ({
        ...p,
        /* Newest first, the order `addBill` files a single bill in. */
        utilities: [...filed.slice().reverse(), ...p.utilities],
        activities: filed.reduce((acc, b) => withActivity(acc, UTILITY_PRESETS[b.type].icon, b.type === 'Electricity' ? 'amber' : 'blue', `${b.type} bill ${b.id}`, ` of ${money(b.amount)} issued to stall ${b.stallId} on printing.`), p.activities),
        logs: filed.reduce((acc, b) => [...acc, makeLog(acc, 'Collection', `${b.type} bill ${b.id} (${billPeriodText(b)}) issued to stall ${b.stallId}${b.tenantName ? ` — ${b.tenantName}` : ''}: ${money(b.amount)}. Filed on printing.`)], p.logs),
      }));
    }

    setPrintJob({ receipts: printed, printedBy, printedAt: manilaStamp(), paper });
    setPrintRequest(null);
    const sheets = Math.ceil(receipts.length / RECEIPTS_PER_SHEET);
    const sent = `${receipts.length} receipt${receipts.length === 1 ? '' : 's'} on ${sheets} sheet${sheets === 1 ? '' : 's'} sent to print`;
    showToast(filed.length === 0
      ? sent
      : `${sent} — ${filed.length === 1 ? `bill ${filed[0].id} saved to records` : `${filed.length} bills saved to records (${filed[0].id}–${filed[filed.length - 1].id})`}`);
  };

  /* The control numbers are torn off the pad here and nowhere else — a preview
     that was cancelled leaves the counter where it was. Each slip goes onto the
     register as it is numbered, so the office can answer for any number that
     comes back to it later. */
  const confirmVerification = (drafts: Omit<VerificationSlip, 'controlNo'>[], paper: PaperSize) => {
    if (drafts.length === 0) return;
    const issuedBy = drafts[0].issuedBy;
    try { localStorage.setItem(verifiedByKey, issuedBy); } catch { /* full storage must not stop a slip printing */ }

    const numbers = claimIds('SSV', state.verifications.map((v) => v.controlNo), drafts.length);
    const slips: VerificationSlip[] = drafts.map((d, i) => ({ ...d, controlNo: numbers[i] }));
    const span = slips.length === 1 ? slips[0].controlNo : `${slips[0].controlNo}–${slips[slips.length - 1].controlNo}`;
    /* A sheet may carry slips for different tenants; the logbook names each. */
    const named = slips.map((s) => s.issuedTo
      ? `${s.controlNo} ${s.issuedTo}${s.stallNo ? ` (stall ${s.stallNo})` : ''}`
      : `${s.controlNo} blank, to be filled in at the counter`);
    const forWhom = new Set(slips.map((s) => `${s.issuedTo}|${s.stallNo}`)).size === 1
      ? named[0].replace(/^\S+ /, '')
      : named.join('; ');

    setState((p) => ({
      ...p,
      verifications: [...p.verifications, ...slips],
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `Stall/space verification ${span} issued for business permit ${slips[0].purpose.toLowerCase()} — ${forWhom}. Valid until ${formatIsoDate(slips[0].validUntil)}.`)],
      activities: withActivity(p.activities, 'fact_check', 'blue', span, ` issued for business permit ${slips[0].purpose.toLowerCase()}.`),
    }));

    setVerifyJob({ slips, paper });
    setVerifyRequest(null);
    showToast(`Verification ${span} issued and sent to print`);
  };

  /* Same two-step as a receipt, and the job is dropped when the dialog closes
     so a later plain Ctrl+P does not silently reprint a numbered slip. */
  useEffect(() => {
    if (!verifyJob) return;
    applyPrintPaper(verifyJob.paper);
    document.body.classList.add('printing');
    const finish = () => setVerifyJob(null);
    window.addEventListener('afterprint', finish);
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing');
    };
  }, [verifyJob]);

  /* The logbook notes each contract printed, with the stall, rent and term it
     was printed for, so a signed copy can be matched to what was issued. */
  const confirmContract = (contract: LeaseContract, pages: number[][], paper: PaperSize) => {
    const lessee = contract.lessee.trim() || 'a lessee to be written in';
    const details = [
      contract.stallNo.trim() && `stall ${contract.stallNo.trim()}`,
      contract.monthlyRent > 0 && `${money(contract.monthlyRent)} a month`,
      contract.termFrom && contract.termTo && `${longDate(contract.termFrom)} to ${longDate(contract.termTo)}`,
    ].filter(Boolean).join(', ');
    setState((p) => ({
      ...p,
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `Contract of lease printed for ${lessee} (application ${contract.applicantId})${details ? ` — ${details}` : ''}.`)],
    }));
    setContractJob({ contract, pages, paper });
    setContractRequest(null);
    showToast(`Contract of lease for ${contract.lessee.trim() ? contractName(contract.lessee) : 'the applicant'} sent to print`);
  };

  /* Same two-step as a receipt; dropped when the print window closes. */
  useEffect(() => {
    if (!contractJob) return;
    applyPrintPaper(contractJob.paper);
    /* The contract of lease is the one printout left without the watermark. */
    document.body.classList.add('printing', 'printing-contract');
    const finish = () => setContractJob(null);
    window.addEventListener('afterprint', finish);
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing', 'printing-contract');
    };
  }, [contractJob]);

  const showToast = useCallback((message: string, ms = 3000) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), ms);
  }, []);

  /* Every list page prints through here, so one sheet layout serves them all. */
  const printRegister = useCallback((title: string, subtitle: string, columns: string[], rows: string[][]) => {
    if (rows.length === 0) {
      showToast('Nothing to print — no records match the current filters');
      return;
    }
    setRegisterRequest({ title, subtitle, columns, rows });
  }, [showToast]);

  /* Same two-step as a receipt: lay the sheet out, let the print stylesheet cut
     everything else away, then drop it so a later plain Ctrl+P prints the
     screen rather than silently reprinting this register. */
  useEffect(() => {
    if (!registerJob) return;
    applyPrintPaper(registerJob.paper);
    document.body.classList.add('printing');
    const finish = () => setRegisterJob(null);
    window.addEventListener('afterprint', finish);
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing');
    };
  }, [registerJob]);

  /* The collection report prints the same way as a register. */
  useEffect(() => {
    if (!collectionJob) return;
    applyPrintPaper(collectionJob.paper);
    document.body.classList.add('printing');
    const finish = () => setCollectionJob(null);
    window.addEventListener('afterprint', finish);
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing');
    };
  }, [collectionJob]);

  /* The analytics report as a PDF. Lay the report out for print, then in the
     desktop app ask where to save it and write the PDF straight there; in a
     browser, open the print window with "Save as PDF" as the way to keep it. */
  useEffect(() => {
    if (!reportJob) return;
    let dropped = false;
    applyPrintPaper(reportJob.paper);
    stampPrintWatermark(userRef.current?.name ?? '', manilaStamp());
    document.body.classList.add('printing');
    const finish = () => setReportJob(null);
    const fileName = `Market Analytics Report ${isoDate(reportJob.at)}.pdf`;
    const laidOut = new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    void (async () => {
      await laidOut;
      await document.fonts?.ready;
      if (dropped) return;
      try {
        const saved = await saveReportPdf(fileName);
        if (dropped) return;
        if (saved === null) {
          window.addEventListener('afterprint', finish, { once: true });
          showToast('Choose “Save as PDF” as the printer to keep the report as a PDF.', 6000);
          window.print();
          return;
        }
        if (!saved.canceled) showToast(`Report saved to ${saved.filePath}${saved.opened ? ' and opened' : ''}.`, 6000);
        finish();
      } catch (error) {
        showToast(`The report could not be saved as a PDF${error instanceof Error ? `: ${error.message}` : ''}.`, 6000);
        finish();
      }
    })();
    return () => {
      dropped = true;
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('printing');
    };
  }, [reportJob, showToast]);

  /* Every change to the records is written straight back to storage. The short
     delay collapses a burst of edits into one write; the guard makes sure a
     failed read earlier never turns into a destructive write now. */
  useEffect(() => {
    if (boot.problem) return;
    let dropped = false;
    const timer = setTimeout(() => {
      persist(state, currentIdCounters(), datasetRef.current)
        .then((stamp) => {
          if (dropped) return;
          setLastSaved(stamp);
          setSaveProblem('');
          storageWarned.current = false;
        })
        .catch((error: unknown) => {
          if (dropped) return;
          const where = usingDatabase() ? 'the records database' : 'browser storage';
          setSaveProblem(`The system could not write to ${where}${error instanceof Error && error.message ? ` (${error.message})` : ''}.`);
          /* The banner stays; the toast only marks the moment it started. */
          if (storageWarned.current) return;
          storageWarned.current = true;
          showToast(`Could not save to ${where} — see the warning at the top of the page.`, 6000);
        });
    }, 150);
    return () => { dropped = true; clearTimeout(timer); };
  }, [state, showToast, boot.problem, saveAttempt]);

  /* Said once, to whoever signs in first: records were brought over, cannot
     be read, or were brought up to the stall directory. */
  const greeted = useRef(false);
  useEffect(() => {
    if (!user || greeted.current) return;
    greeted.current = true;
    if (boot.problem) {
      showToast('The records database could not be opened — changes will not be saved.', 8000);
    } else if (boot.imported) {
      showToast('Existing records moved into the database.');
    }
    if (boot.notice) showToast(boot.notice, 12000);
  }, [user, boot.problem, boot.imported, boot.notice, showToast]);

  const closeModal = useCallback(() => setModal({ type: null }), []);

  useEffect(() => {
    if (!modal.type) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !screenLocked) closeModal(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal.type, closeModal]);

  const occupiedCount = useMemo(() => state.stalls.filter((s) => s.status === 'Occupied').length, [state.stalls]);
  const availableCount = useMemo(() => state.stalls.filter((s) => s.status === 'Available').length, [state.stalls]);
  const maintenanceCount = useMemo(() => state.stalls.filter((s) => s.status === 'Maintenance').length, [state.stalls]);
  const pendingApplicants = useMemo(() => state.applicants.filter((a) => a.status === 'Pending Review').length, [state.applicants]);
  const incompleteApplicants = useMemo(() => state.applicants.filter((a) => a.status === 'Incomplete').length, [state.applicants]);
  const approvedApplicants = useMemo(() => state.applicants.filter((a) => a.status === 'Approved').length, [state.applicants]);
  const unpaidBills = useMemo(() => state.utilities.filter((b) => b.status === 'Unpaid'), [state.utilities]);
  const outstandingUtilities = useMemo(() => unpaidBills.reduce((sum, b) => sum + b.amount, 0), [unpaidBills]);

  const notifications = useMemo(() => {
    const items: Array<{ id: string; icon: string; tone: string; title: string; detail: string; target: ModuleKey }> = [];
    const rentPeriod = currentPeriod();
    const rentLate = state.tenants.filter((t) => rentStatusOf(t, rentPeriod) === 'Overdue');
    if (rentLate.length > 0) items.push({ id: 'n-rent', icon: 'payments', tone: 'danger', title: `${rentLate.length} tenant${rentLate.length > 1 ? 's' : ''} past due on rent`, detail: `${money(rentLate.reduce((s, t) => s + t.rent, 0))} uncollected for ${formatPeriod(rentPeriod)}`, target: 'tenants' });
    const overdue = state.utilities.filter(isOverdue);
    if (overdue.length > 0) items.push({ id: 'n-overdue', icon: 'receipt_long', tone: 'danger', title: `${overdue.length} overdue utility bill${overdue.length > 1 ? 's' : ''}`, detail: `${money(overdue.reduce((s, b) => s + b.amount, 0))} past due`, target: 'utilities' });
    if (unpaidBills.length > 0) items.push({ id: 'n-unpaid', icon: 'payments', tone: 'warning', title: `${unpaidBills.length} unpaid utility bill${unpaidBills.length > 1 ? 's' : ''}`, detail: `${money(outstandingUtilities)} outstanding`, target: 'utilities' });
    if (pendingApplicants > 0) items.push({ id: 'n-applicants', icon: 'person_add', tone: 'warning', title: `${pendingApplicants} applicant${pendingApplicants > 1 ? 's' : ''} awaiting review`, detail: 'Open the Applicants module', target: 'applicants' });
    const expiring = state.tenants.filter((t) => t.status === 'Expiring Soon').length;
    if (expiring > 0) items.push({ id: 'n-expiring', icon: 'schedule', tone: 'warning', title: `${expiring} lease${expiring > 1 ? 's' : ''} expiring soon`, detail: 'Review tenant records', target: 'tenants' });
    if (maintenanceCount > 0) items.push({ id: 'n-maintenance', icon: 'build', tone: 'danger', title: `${maintenanceCount} stall${maintenanceCount > 1 ? 's' : ''} under maintenance`, detail: 'Check stall management', target: 'stalls' });
    const openViolations = state.violations.filter((v) => v.status === 'Open').length;
    if (openViolations > 0) items.push({ id: 'n-violations', icon: 'gavel', tone: 'danger', title: `${openViolations} open violation${openViolations > 1 ? 's' : ''}`, detail: 'Open the Violations register', target: 'violations' });
    if (backups.status?.dailyError) items.push({ id: 'n-daily-backup', icon: 'error', tone: 'danger', title: 'Today\'s automatic backup failed', detail: `${backups.status.dailyError} — save a copy from Settings`, target: 'settings' });
    const copyDue = copyElsewhereDue(backups.status);
    if (copyDue) items.push({ id: 'n-copy-elsewhere', icon: 'save', tone: 'warning', title: 'Copy the records off this computer', detail: `${copyDue} Save one to a USB drive from Settings.`, target: 'settings' });
    return items;
  }, [state.utilities, state.tenants, state.violations, unpaidBills, outstandingUtilities, pendingApplicants, maintenanceCount, backups.status]);

  /* A modal holds the record as it was when it opened. A save made from one
     form leaves that snapshot stale, so detail sheets and the "on record"
     hints read the live copy instead. */
  const liveStall = (s: Stall) => state.stalls.find((x) => x.id === s.id) ?? s;
  const liveTenant = (t: Tenant) => state.tenants.find((x) => x.id === t.id) ?? t;
  const liveApplicant = (a: Applicant) => state.applicants.find((x) => x.id === a.id) ?? a;
  const liveViolation = (v: Violation) => state.violations.find((x) => x.id === v.id) ?? v;
  const liveOfficer = (o: Officer) => state.officers.find((x) => x.id === o.id) ?? o;
  const liveBill = (b: UtilityBill) => state.utilities.find((x) => x.id === b.id) ?? b;

  const withActivity = (list: ActivityItem[], icon: string, iconColor: string, highlight: string, text: string): ActivityItem[] =>
    [{ id: `ACT-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, icon, iconColor, highlight, text, time: 'Just now' }, ...list].slice(0, MAX_ACTIVITIES);

  const makeLog = (existing: LogEntry[], type: string, details: string, by = userRef.current?.name ?? ''): LogEntry =>
    ({ id: nextId('LOG', existing.map((l) => l.id)), date: todayIso(), time: nowTimeStr(), type, details, recordedBy: by });

  /* A tenancy as it ends, stamped with when, why and by whom. Its payments go
     with it into Ended tenancies, so they are never lost. */
  const endTenancy = (t: Tenant, reason: string): EndedTenancy =>
    ({ ...t, endedOn: todayIso(), endReason: reason, endedBy: userRef.current?.name ?? '' });
  const paymentsNote = (t: Tenant) => {
    const n = Object.keys(t.rentPayments).length;
    return n === 0 ? 'their record is kept under Ended tenancies' : `their record and ${n} rent payment${n === 1 ? '' : 's'} are kept under Ended tenancies`;
  };

  /* ---------- Signing in and out ---------- */

  /* Accounts are saved before the screen moves on, so a password someone has
     just chosen is on disk before they are let in on it. */
  const saveAccountList = async (next: Account[]) => {
    await saveAccounts(next);
    accountsRef.current = next;
    setAccounts(next);
  };
  const saveAccount = (account: Account) =>
    saveAccountList(accountsRef.current.map((a) => (a.id === account.id ? account : a)));

  const audit = (details: string, by?: string) =>
    setState((p) => ({ ...p, logs: [...p.logs, makeLog(p.logs, 'Security', details, by)] }));

  const signIn = (account: Account, event: SignInEvent) => {
    const said: Record<SignInEvent, string> = {
      'signed-in': `${account.name} signed in.`,
      'password-set': `${account.name} chose a new password and signed in.`,
      recovered: `${account.name} signed in after resetting the password with the recovery code.`,
      unlocked: `${account.name} unlocked the screen.`,
    };
    audit(said[event], account.name);
    userRef.current = account;
    setSessionId(account.id);
    setLocked(false);
    if (event !== 'unlocked') showToast(`Welcome, ${account.name}`);
  };

  const signOut = () => {
    if (userRef.current) audit(`${userRef.current.name} signed out.`);
    setModal({ type: null });
    setMenuOpen(false);
    setNotifOpen(false);
    setPrintRequest(null);
    setVerifyRequest(null);
    setSearchTerm('');
    setActive('dashboard');
    setLocked(false);
    setSessionId('');
  };

  const lockScreen = (why: 'idle' | 'manual') => {
    if (!userRef.current || locked) return;
    setMenuOpen(false);
    setNotifOpen(false);
    audit(why === 'idle'
      ? `The screen locked itself after ${idleMinutes} minutes without use (${userRef.current.name} was signed in).`
      : `${userRef.current.name} locked the screen.`);
    setLocked(true);
  };
  useIdleLock(!!user && !locked, idleMinutes, () => lockScreen('idle'));

  /* While locked, the page underneath can be neither reached nor read. */
  useEffect(() => {
    screenLocked = locked;
    if (shellRef.current) shellRef.current.inert = locked;
  }, [locked, user]);

  const retryAccounts = () => {
    void readAccounts().then((read) => {
      setAccountsProblem(read.accountsProblem);
      if (!read.accountsProblem) { accountsRef.current = read.accounts; setAccounts(read.accounts); }
    });
  };

  const changeAccounts = async (next: Account[], details: string, toast: string) => {
    await saveAccountList(next);
    audit(details);
    showToast(toast);
  };

  const chooseIdleMinutes = (minutes: number) => {
    setIdleMinutes(minutes);
    try { localStorage.setItem(idleLockKey, String(minutes)); } catch { /* the choice lasts this session */ }
    audit(`${userRef.current?.name ?? 'An administrator'} set the screen to lock ${minutes > 0 ? `after ${minutes} minutes without use` : 'never'}.`);
  };

  const isAdmin = user?.role === 'Administrator';

  const addStall = (stall: Stall) => { setState((p) => ({ ...p, stalls: [...p.stalls, stall], activities: withActivity(p.activities, 'storefront', 'blue', stall.id, ` added as new stall in ${stall.section}.`) })); showToast(`Stall ${stall.id} added successfully`); closeModal(); };
  const addApplicant = (app: Applicant) => {
    const permitted = stallGainingPermit(state.stalls, app);
    setState((p) => ({
      ...p,
      applicants: [...p.applicants, app],
      stalls: applyPermitFromApplicant(p.stalls, app),
      activities: withActivity(p.activities, 'person_add', 'green', app.name, ` applied${app.stallId ? ` for stall ${app.stallId}` : ''}.`),
      ...(permitted
        ? { logs: [...p.logs, makeLog(p.logs, 'Announcement', `Stall ${permitted.id} recorded as With BP from application ${app.id} (${app.name}).`)] }
        : {}),
    }));
    showToast(permitted ? `Applicant ${app.name} added — stall ${permitted.id} is now With BP` : `Applicant ${app.name} added successfully`);
    closeModal();
  };
  const addLog = (l: LogEntry) => { setState((p) => ({ ...p, logs: [...p.logs, { ...l, recordedBy: userRef.current?.name ?? '' }] })); showToast('Log entry added'); closeModal(); };

  /* True when the tenant was added, so a caller can go on to print their contract. */
  const addTenant = (t: Tenant, checks?: Partial<StallChecks>): boolean => {
    if (state.tenants.some(existing => existing.stallId === t.stallId || (t.applicantId && existing.applicantId === t.applicantId)) || !state.stalls.some(s => s.id === t.stallId && s.status === 'Available')) {
      showToast('This applicant or stall already has a tenant. Choose an available stall.');
      return false;
    }
    setState((p) => {
      /* A tenant made from an application shares its 2x2 photo: one added
         while creating the tenant goes back onto the application too. The
         photo the application already had is left alone, and so is its
         checklist, which the officer may have unticked on purpose. */
      const photo = t.photo ?? '';
      const fromApplication = p.applicants.find((a) => a.id === t.applicantId);
      const newPhoto = !!photo && !!fromApplication && (fromApplication.photo ?? '') !== photo;
      return {
        ...p,
        ...linkPhoto(p.applicants.map(a => a.id === t.applicantId ? { ...a, stallId: t.stallId } : a), [...p.tenants, t], newPhoto ? t.applicantId : undefined, photo),
        /* A rent typed apart from the section rate becomes the stall's own rate. */
        stalls: p.stalls.map((s) => (s.id === t.stallId ? { ...s, tenant: t.name, status: 'Occupied' as StallStatus, lastInspection: s.lastInspection === '-' ? todayStr() : s.lastInspection, ownRent: ownRentFor(p.sectionRents, s.section, t.rent), ...(checks ?? {}) } : s)),
        activities: withActivity(p.activities, 'groups', 'blue', t.name, ` added as tenant at stall ${t.stallId}.`),
      };
    });
    showToast(`Tenant ${t.name} added successfully`);
    closeModal();
    return true;
  };

  const addBill = (bill: UtilityBill) => {
    setState((p) => ({
      ...p,
      utilities: [bill, ...p.utilities],
      activities: withActivity(p.activities, UTILITY_PRESETS[bill.type].icon, bill.type === 'Electricity' ? 'amber' : 'blue', `${bill.type} bill`, ` of ${money(bill.amount)} issued to stall ${bill.stallId}.`),
      logs: [...p.logs, makeLog(p.logs, 'Collection', `${bill.type} bill ${bill.id} (${billPeriodText(bill)}) issued to stall ${bill.stallId}${bill.tenantName ? ` — ${bill.tenantName}` : ''}: ${money(bill.amount)}.`)],
    }));
    showToast(`${bill.type} bill ${bill.id} saved to stall ${bill.stallId}`);
  };

  const updateBill = (updated: UtilityBill) => {
    const previous = state.utilities.find((b) => b.id === updated.id);
    if (!previous) return;
    const changes = [
      previous.tenantName !== updated.tenantName ? `billed to ${updated.tenantName || 'nobody'} (was ${previous.tenantName || 'unassigned'})` : '',
      previous.dueDate !== updated.dueDate ? `due ${formatIsoDate(updated.dueDate)} (was ${formatIsoDate(previous.dueDate)})` : '',
      previous.notes !== updated.notes ? 'notes changed' : '',
    ].filter(Boolean);
    setState((p) => ({
      ...p,
      utilities: p.utilities.map((b) => (b.id === updated.id ? updated : b)),
      logs: [...p.logs, makeLog(p.logs, 'Collection', `${updated.type} bill ${updated.id} for stall ${updated.stallId} was edited: ${changes.join('; ') || 'no change'}.`)],
    }));
    showToast(`Bill ${updated.id} updated`);
    setModal({ type: 'view-bill', data: updated });
  };

  const toggleBillStatus = (id: string) => {
    setState((p) => ({ ...p, utilities: p.utilities.map((b) => (b.id === id ? { ...b, status: b.status === 'Paid' ? 'Unpaid' : 'Paid' } : b)) }));
    const bill = state.utilities.find((b) => b.id === id);
    showToast(bill?.status === 'Paid' ? `${id} marked as unpaid` : `${id} marked as paid`);
  };

  /* Rent is settled a month at a time. Marking a month paid stamps the day it
     was collected; unmarking removes the month again, which is how a payment
     entered against the wrong tenant is undone. */
  const setRentPaid = (tenantId: string, period: string, paid: boolean) => {
    const tenant = state.tenants.find((t) => t.id === tenantId);
    if (!tenant || !!rentPaymentFor(tenant, period) === paid) return;
    const label = formatPeriod(period);
    /* Settled today, so the discount is decided against today's date. It is
       fixed onto the payment at this moment and never recomputed — the month
       stays collected at what was actually taken, whatever the rate becomes. */
    const paidOn = todayIso();
    const early = qualifiesForRentDiscount(tenant, period, paidOn);
    const discount = early ? rentDiscountAmount(tenant.rent) : 0;
    const collected = Math.round((tenant.rent - discount) * 100) / 100;

    setState((p) => ({
      ...p,
      tenants: p.tenants.map((t) => {
        if (t.id !== tenantId) return t;
        const next = { ...t.rentPayments };
        if (paid) next[period] = { period, paidOn, amount: collected, discount };
        else delete next[period];
        return { ...t, rentPayments: next };
      }),
      activities: withActivity(
        p.activities,
        paid ? 'payments' : 'undo',
        paid ? 'green' : 'amber',
        tenant.name,
        paid
          ? ` paid ${money(collected)} rent for ${label}${early ? ` — ${EARLY_RENT_DISCOUNT_PCT}% early-payment discount applied.` : '.'}`
          : `'s rent for ${label} was set back to unpaid.`,
      ),
      logs: [...p.logs, makeLog(p.logs, 'Collection', paid
        ? `Rent for ${label} collected from ${tenant.name}${tenant.stallId && tenant.stallId !== '—' ? ` (stall ${tenant.stallId})` : ''}: ${money(collected)}${early ? ` (${money(tenant.rent)} less ${EARLY_RENT_DISCOUNT_PCT}% early-payment discount of ${money(discount)}, settled on or before ${formatIsoDate(rentDueIso(tenant, period))})` : ''}.`
        : `Rent payment for ${label} by ${tenant.name}${tenant.stallId && tenant.stallId !== '—' ? ` (stall ${tenant.stallId})` : ''} was reversed.`)],
    }));
    showToast(paid
      ? (early
        ? `${tenant.name} paid ${money(collected)} for ${label} — ${EARLY_RENT_DISCOUNT_PCT}% early discount`
        : `${tenant.name} marked paid for ${label}`)
      : `${tenant.name} marked unpaid for ${label}`);
  };

  /* A meter number typed into the calculator for a tenant who has none on file
     is kept on the tenant record, where it belongs. A number already on record
     is never overwritten from a bill — that is an edit to the tenant. */
  const recordMeterNumber = (tenantId: string, type: UtilityType, meterNumber: string) => {
    const trimmed = meterNumber.trim();
    if (!tenantId || !trimmed) return;
    const tenant = state.tenants.find((t) => t.id === tenantId);
    if (!tenant || tenant.meters[type]) return;
    setState((p) => ({
      ...p,
      tenants: p.tenants.map((t) => (t.id === tenantId ? { ...t, meters: { ...t.meters, [type]: trimmed } } : t)),
    }));
    showToast(`${type} meter ${trimmed} saved to ${tenant.name}`);
  };

  const updateApplicant = (updated: Applicant, opts: SaveOpts = {}, snapshot?: Applicant, _promptAssign?: boolean) => {
    const { log = true, close = true } = opts;
    // `snapshot` is the record as it stood when the form opened, so a second
    // save in the same session still logs against its true starting point.
    const previous = snapshot ?? state.applicants.find((a) => a.id === updated.id);
    const statusChanged = !!previous && previous.status !== updated.status;
    const permitted = stallGainingPermit(state.stalls, updated);
    const target = approvalTarget(updated, state.stalls, state.tenants);
    const newTenant: Tenant | undefined = target.stall ? {
      id: nextId('TEN', state.tenants.map(t => t.id)), applicantId: updated.id,
      name: updated.name, phone: updated.phone, stallId: target.stall.id,
      section: target.stall.section, rent: rentForStall(target.stall.id, state.stalls) || monthlyRentForSection(target.stall.section, state.stalls),
      status: 'Active', barangay: '', keepers: [], meters: { Electricity: '', Water: '' },
      rentDueDay: DEFAULT_RENT_DUE_DAY, rentPayments: {}, photo: updated.photo ?? '',
    } : undefined;
    /* A new or changed photo follows the applicant onto their tenant record.
       The application's own checklist is left exactly as the form saved it. */
    const photo = updated.photo ?? '';
    const photoChanged = (state.applicants.find((a) => a.id === updated.id)?.photo ?? '') !== photo;
    setState((p) => ({
      ...p,
      applicants: p.applicants.map((a) => (a.id === updated.id ? updated : a)),
      tenants: (newTenant ? [...p.tenants, newTenant] : p.tenants)
        .map((t) => (photoChanged && t.applicantId === updated.id ? { ...t, photo } : t)),
      stalls: applyPermitFromApplicant(p.stalls, updated).map(s => newTenant?.stallId === s.id ? { ...s, tenant: newTenant.name, status: 'Occupied' as StallStatus } : s),
      ...(log
        ? {
            activities: withActivity(p.activities, 'person_add', updated.status === 'Approved' ? 'green' : updated.status === 'Rejected' ? 'red' : 'amber', updated.name, statusChanged ? `'s application was marked ${updated.status}.` : `'s application details were updated.`),
            logs: [
              ...p.logs,
              makeLog(p.logs, 'Announcement', statusChanged && previous ? `Application ${updated.id} (${updated.name}) changed from ${previous.status} to ${updated.status}.` : `Application ${updated.id} (${updated.name}) was updated.`),
              ...(permitted ? [makeLog(p.logs, 'Announcement', `Stall ${permitted.id} recorded as With BP from application ${updated.id} (${updated.name}).`)] : []),
            ],
          }
        : {}),
    }));
    if (log) showToast(permitted ? `${updated.name} updated — stall ${permitted.id} is now With BP` : statusChanged ? `${updated.name} marked as ${updated.status}` : `${updated.name} updated`);
    if (newTenant) showToast(`${updated.name} approved and added as tenant at ${newTenant.stallId}. Map and dashboard updated.`);
    if (target.needsStall) setModal({ type: 'assign-stall', data: updated });
    else if (close) closeModal();
  };

  const addViolation = (v: Violation) => {
    setState((p) => ({
      ...p,
      violations: [v, ...p.violations],
      activities: withActivity(p.activities, 'gavel', 'red', v.tenant, ` was cited for ${v.issue.toLowerCase()}.`),
      logs: [...p.logs, makeLog(p.logs, 'Incident', `Violation ${v.id} recorded against ${v.tenant}: ${issueWithCode(v.issue)}, ${offenceLabel(v.offence).toLowerCase()} (${v.points} point${v.points === 1 ? '' : 's'}).`)],
    }));
    showToast(`Violation ${v.id} recorded against ${v.tenant}`);
    closeModal();
  };

  const updateViolation = (updated: Violation, opts: SaveOpts = {}, snapshot?: Violation) => {
    const { log = true, close = true } = opts;
    const previous = snapshot ?? state.violations.find((v) => v.id === updated.id);
    const statusChanged = !!previous && previous.status !== updated.status;
    setState((p) => ({
      ...p,
      violations: p.violations.map((v) => (v.id === updated.id ? updated : v)),
      ...(log
        ? {
            activities: withActivity(p.activities, 'gavel', updated.status === 'Reprimanded' ? 'green' : 'red', updated.tenant, statusChanged ? `'s violation ${updated.id} was marked ${updated.status}.` : `'s violation ${updated.id} was updated.`),
            logs: [...p.logs, makeLog(p.logs, 'Incident', statusChanged && previous ? `Violation ${updated.id} (${updated.tenant}) changed from ${previous.status} to ${updated.status}.` : `Violation ${updated.id} (${updated.tenant}) was updated.`)],
          }
        : {}),
    }));
    if (log) showToast(statusChanged ? `${updated.id} marked as ${updated.status}` : `Violation ${updated.id} updated`);
    if (close) closeModal();
  };

  const deleteViolation = (violation: Violation) => {
    setState((p) => ({
      ...p,
      violations: p.violations.filter((v) => v.id !== violation.id),
      activities: withActivity(p.activities, 'gavel', 'red', violation.id, ` was removed from the violation register.`),
      logs: [...p.logs, makeLog(p.logs, 'Incident', `Violation ${violation.id} (${violation.tenant} — ${violation.issue}) was deleted.`)],
    }));
    showToast(`Violation ${violation.id} deleted`);
    closeModal();
  };

  const updateTenant = (updated: Tenant, opts: SaveOpts = {}, snapshot?: Tenant, checks?: Partial<StallChecks>) => {
    const { log = true, close = true } = opts;
    setState((p) => {
      const previous = p.tenants.find((t) => t.id === updated.id);
      const oldStallId = previous?.stallId ?? '';
      const movedStall = oldStallId !== updated.stallId;
      const loggedFrom = snapshot ?? previous;
      const loggedMove = !!loggedFrom && loggedFrom.stallId !== updated.stallId;
      /* Rent set here is the stall's rent: a figure apart from the section
         rate becomes the stall's own rate. A tenant moved to another stall
         without a rent typed takes that stall's rent. */
      const rentChanged = !!previous && previous.rent !== updated.rent;
      const newStall = p.stalls.find((s) => s.id === updated.stallId);
      const saved = movedStall && !rentChanged && newStall ? { ...updated, rent: stallRent(p.sectionRents, newStall) } : updated;
      const photoBefore = previous?.photo ?? '';
      const photoAfter = saved.photo ?? '';
      const photoChanged = !!previous && photoBefore !== photoAfter;
      const changes = [
        loggedFrom && loggedFrom.rent !== saved.rent ? `monthly rent ${money(loggedFrom.rent)} → ${money(saved.rent)}` : '',
        newStall && checks ? checksNote(newStall, checks) : '',
        photoChanged ? `2x2 photo ${!photoAfter ? 'removed' : photoBefore ? 'changed' : 'added'}${saved.applicantId ? ` (also on application ${saved.applicantId})` : ''}` : '',
      ].filter(Boolean);
      const tenants = p.tenants.map((t) => (t.id === updated.id ? saved : t));
      /* The same photo shows on the application this tenant came from. */
      const linked = photoChanged && saved.applicantId ? linkPhoto(p.applicants, tenants, saved.applicantId, photoAfter) : { applicants: p.applicants, tenants };
      return {
        ...p,
        tenants: linked.tenants,
        applicants: linked.applicants,
        stalls: p.stalls.map((s) => {
          if (movedStall && s.id === oldStallId) return { ...s, tenant: 'Vacant', status: 'Available' as StallStatus, lca: false };
          if (s.id === updated.stallId) return { ...s, tenant: updated.name, status: 'Occupied' as StallStatus, lastInspection: s.lastInspection === '-' ? todayStr() : s.lastInspection, ...(rentChanged ? { ownRent: ownRentFor(p.sectionRents, s.section, saved.rent) } : {}), ...(checks ?? {}) };
          return s;
        }),
        utilities: previous && previous.name !== updated.name
          ? p.utilities.map((b) => (b.tenantId === updated.id ? { ...b, tenantName: updated.name } : b))
          : p.utilities,
        ...(log
          ? {
              activities: withActivity(p.activities, 'groups', 'blue', updated.name, `'s tenant record was updated.`),
              logs: [...p.logs, makeLog(p.logs, 'Announcement', `Tenant ${updated.name}${updated.stallId && updated.stallId !== '—' && !(loggedMove && loggedFrom) ? ` (stall ${updated.stallId})` : ''} was updated${loggedMove && loggedFrom ? `; stall changed from ${loggedFrom.stallId || '—'} to ${updated.stallId || '—'}` : ''}${changes.length ? `; ${changes.join('; ')}` : ''}.`)],
            }
          : {}),
      };
    });
    if (log) showToast(`Tenant ${updated.name} updated`);
    if (close) closeModal();
  };

  /* `previous` is the stall as the form opened on it. Its ID differs from
     `updated.id` when a change of section renumbered the stall, and then
     everything that names the stall follows it to the new number. */
  const updateStall = (updated: Stall, opts: SaveOpts = {}, previous?: Stall) => {
    const { log = true, close = true } = opts;
    const oldId = previous?.id ?? updated.id;
    const renumbered = oldId !== updated.id;
    setState((p) => {
      const occupant = p.tenants.find((t) => t.stallId === oldId);
      /* Released: the stall is being handed back, so the tenancy on it ends. */
      const released = updated.status === 'Available' && !!occupant;
      /* The next tenant signs a contract of their own, so LCA starts unticked. */
      const stall = released ? { ...updated, tenant: 'Vacant', lca: false } : updated;
      /* The occupant's rent follows the stall: its own rate, or its section's
         when it has none. Only re-worked when one of those changed, so a
         plain status edit never touches the rent on record. */
      const before = p.stalls.find((s) => s.id === oldId);
      const rentMoved = !!before && (before.ownRent !== updated.ownRent || before.section !== updated.section);
      const nextRent = stallRent(p.sectionRents, updated);
      const rentNote = occupant && !released && rentMoved && occupant.rent !== nextRent ? ` ${occupant.name}'s monthly rent is now ${money(nextRent)} (was ${money(occupant.rent)}).` : '';
      const ticks = before && !released ? checksNote(before, updated) : '';
      return {
        ...p,
        stalls: p.stalls.map((s) => (s.id === oldId ? stall : s)),
        tenants: released
          ? p.tenants.filter((t) => t.id !== occupant.id)
          : occupant
            ? p.tenants.map((t) => (t.id === occupant.id ? { ...t, section: updated.section, stallId: updated.id, ...(rentMoved ? { rent: nextRent } : {}) } : t))
            : p.tenants,
        endedTenancies: released ? [...p.endedTenancies, endTenancy(occupant, `Stall ${updated.id} released to Available`)] : p.endedTenancies,
        applicants: renumbered ? p.applicants.map((a) => (a.stallId === oldId ? { ...a, stallId: updated.id } : a)) : p.applicants,
        utilities: renumbered ? p.utilities.map((b) => (b.stallId === oldId ? { ...b, stallId: updated.id, section: updated.section } : b)) : p.utilities,
        ...(log
          ? {
              activities: withActivity(p.activities, 'storefront', released ? 'red' : 'blue', updated.id, released ? ` was released to Available; ${occupant.name} was removed from tenant records.` : renumbered ? ` was renumbered from ${oldId} on moving to ${updated.section}.` : ' was updated in stall management.'),
              logs: [...p.logs, makeLog(p.logs, 'Maintenance', released
                ? `Stall ${updated.id} was released to Available — ${occupant.name}'s tenancy ended; ${paymentsNote(occupant)}.`
                : `Stall ${updated.id} was updated — ${updated.section}, ${updated.status}, tenant: ${updated.tenant}, monthly rent ${money(nextRent)} (${hasOwnRent(updated) ? 'individual rate' : 'section rate'}).${renumbered ? ` Renumbered from ${oldId}; its tenant record, applications and utility bills now name ${updated.id}.` : ''}${ticks ? ` ${ticks.charAt(0).toUpperCase()}${ticks.slice(1)}.` : ''}${rentNote}`)],
            }
          : {}),
      };
    });
    if (log) showToast(renumbered ? `Stall ${oldId} is now ${updated.id}` : `Stall ${updated.id} updated`);
    if (close) closeModal();
  };

  /* New monthly rates for one or more sections. Every stall following its
     section rate has its tenant's rent brought up to the new figure; stalls
     with their own rate keep it. Payments already recorded are untouched. */
  const updateSectionRents = (changes: SectionRent[]) => {
    const real = changes.filter((c) => sectionRate(state.sectionRents, c.id) !== c.rent);
    if (real.length === 0) { closeModal(); return; }
    setState((p) => {
      let rates = p.sectionRents;
      let tenants = p.tenants;
      const logs = [...p.logs];
      for (const change of real) {
        const was = sectionRate(rates, change.id);
        const result = applySectionRate(rates, p.stalls, tenants, change.id, change.rent);
        rates = result.rates;
        tenants = result.tenants;
        logs.push(makeLog(logs, 'Announcement', `Monthly rent for the ${change.id} section changed from ${money(was)} to ${money(change.rent)}. `
          + `${result.changed.length} tenant${result.changed.length === 1 ? '' : 's'} now pay${result.changed.length === 1 ? 's' : ''} the new rate`
          + `${result.kept.length ? `; ${result.kept.length} stall${result.kept.length === 1 ? '' : 's'} with an individual rate (${result.kept.join(', ')}) kept ${result.kept.length === 1 ? 'its' : 'their'} own` : ''}. Payments already recorded are unchanged.`));
      }
      return {
        ...p,
        sectionRents: rates,
        tenants,
        logs,
        activities: withActivity(p.activities, 'payments', 'blue', 'Section rents', ` updated for ${real.map((c) => c.id).join(', ')}.`),
      };
    });
    showToast(real.length === 1 ? `${real[0].id} rent set to ${money(real[0].rent)}` : `Rent updated for ${real.length} sections`);
    closeModal();
  };

  /* New tiered water rates for bills raised from now on. Saved bills keep the
     rates they were billed at. */
  const updateWaterRates = (next: WaterRate[]) => {
    const rates = normalizeWaterRates(next);
    const changed = WATER_TIERS.filter((t) => rates.find((r) => r.id === t.id)!.rate !== state.waterRates.find((r) => r.id === t.id)?.rate);
    if (changed.length === 0) return;
    const describe = (list: WaterRate[]) => WATER_TIERS.map((t) => `${t.label} ${money(list.find((r) => r.id === t.id)!.rate)}`).join(', ');
    setState((p) => ({
      ...p,
      waterRates: rates,
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `Water rates changed from ${describe(p.waterRates)} to ${describe(rates)}. Bills already saved keep the rates they were billed at.`)],
      activities: withActivity(p.activities, 'water_drop', 'blue', 'Water rates', ' updated for new bills.'),
    }));
    showToast('Water rates saved for new bills');
  };

  const deleteStall = (id: string) => {
    setState((p) => ({
      ...p,
      stalls: p.stalls.filter((s) => s.id !== id),
      activities: withActivity(p.activities, 'storefront', 'red', id, ' was removed from stall management.'),
      logs: [...p.logs, makeLog(p.logs, 'Maintenance', `Stall ${id} was removed from the stall registry.`)],
    }));
    showToast(`Stall ${id} deleted`);
    closeModal();
  };

  /* Removing a tenant ends their tenancy rather than erasing it: the record
     and its rent payments move to Ended tenancies. */
  const deleteTenant = (tenant: Tenant) => {
    setState((p) => {
      const current = p.tenants.find((t) => t.id === tenant.id);
      if (!current) return p;
      return {
        ...p,
        tenants: p.tenants.filter((t) => t.id !== current.id),
        endedTenancies: [...p.endedTenancies, endTenancy(current, 'Removed from tenant records')],
        stalls: p.stalls.map((s) => (s.id === current.stallId ? { ...s, tenant: 'Vacant', status: 'Available' as StallStatus, lca: false } : s)),
        activities: withActivity(p.activities, 'groups', 'red', current.name, ` was removed from tenant records.`),
        logs: [...p.logs, makeLog(p.logs, 'Announcement', `Tenant ${current.name} was removed from tenant records${current.stallId && current.stallId !== '—' ? `; stall ${current.stallId} released to Available` : ''}; ${paymentsNote(current)}.`)],
      };
    });
    showToast(`Tenant ${tenant.name} removed — kept under Ended tenancies`);
    closeModal();
  };

  const deleteApplicant = (applicant: Applicant) => {
    setState((p) => ({
      ...p,
      applicants: p.applicants.filter((a) => a.id !== applicant.id),
      activities: withActivity(p.activities, 'person_add', 'red', applicant.name, `'s application was deleted.`),
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `Application ${applicant.id} (${applicant.name}) was deleted.`)],
    }));
    showToast(`Applicant ${applicant.name} deleted`);
    closeModal();
  };

  /* The logbook is the office's record of what happened, so removing an entry
     leaves one in its place saying what was removed, when and by whom. */
  const deleteLog = (log: LogEntry) => {
    if (!isAdmin) { showToast('Only an administrator can delete a logbook entry.'); closeModal(); return; }
    const said = log.details.length > 160 ? `${log.details.slice(0, 157)}…` : log.details;
    setState((p) => ({
      ...p,
      logs: [...p.logs.filter((l) => l.id !== log.id), makeLog(p.logs, 'Incident', `Logbook entry ${log.id} (${log.type}, ${formatIsoDate(log.date) || 'undated'}${log.recordedBy ? `, recorded by ${log.recordedBy}` : ''}) was deleted. It read: “${said}”`)],
    }));
    showToast(`Log entry ${log.id} deleted`);
    closeModal();
  };

  /* A bill is a record of money owed or collected. Only an administrator may
     delete one, and the logbook keeps what it was, so a collection can never
     disappear without a trace. */
  const deleteBill = (id: string) => {
    if (!isAdmin) { showToast('Only an administrator can delete a bill.'); closeModal(); return; }
    setState((p) => {
      const bill = p.utilities.find((b) => b.id === id);
      if (!bill) return p;
      return {
        ...p,
        utilities: p.utilities.filter((b) => b.id !== id),
        activities: withActivity(p.activities, 'receipt_long', 'red', id, ' was deleted from billing records.'),
        logs: [...p.logs, makeLog(p.logs, 'Incident', `Bill ${bill.id} was deleted — ${bill.type}, stall ${bill.stallId}, ${bill.tenantName || 'no tenant named'}, ${formatPeriod(bill.period)}, ${money(bill.amount)}, ${bill.status}.`)],
      };
    });
    showToast(`Bill ${id} deleted`);
    closeModal();
  };

  /* Clears the stored records before the defaults are put back, so nothing from
     the old set can survive in a table the defaults do not mention. */
  const resetData = () => {
    closeModal();
    clearStored()
      .then(() => {
        resetIdCounters();
        datasetRef.current = DIRECTORY_EDITION;
        setState(initialState);
        showToast('Data reset to defaults');
      })
      .catch(() => showToast('Could not reset the records — please try again.'));
  };

  /* ---------- The market office's board ---------- */

  const addOfficer = (officer: Officer) => {
    setState((p) => ({
      ...p,
      officers: linkOfficers([...p.officers, officer]),
      activities: withActivity(p.activities, 'account_tree', 'blue', officer.position, ` was added to Market Officers${officer.name ? ` — ${officer.name}` : ' as a vacant seat'}.`),
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `${officer.position} (${officer.id}) added to Market Officers${officer.name ? `: ${officer.name}` : ' as a vacant seat'}.`)],
    }));
    showToast(officer.name ? `${officer.name} added to Market Officers` : `${officer.position} added as a vacant seat`);
    closeModal();
  };

  const updateOfficer = (updated: Officer) => {
    const previous = state.officers.find((o) => o.id === updated.id);
    setState((p) => ({
      ...p,
      officers: linkOfficers(p.officers.map((o) => (o.id === updated.id ? updated : o))),
      activities: withActivity(p.activities, 'account_tree', 'amber', updated.position, previous && previous.name !== updated.name
        ? ` is now held by ${updated.name || 'nobody — the seat is vacant'}.`
        : `'s details were updated.`),
      logs: [...p.logs, makeLog(p.logs, 'Announcement', previous && previous.name !== updated.name
        ? `${updated.position} (${updated.id}) changed from ${previous.name || 'vacant'} to ${updated.name || 'vacant'}.`
        : `${updated.position} (${updated.id}) was updated in Market Officers.`)],
    }));
    showToast(`${updated.position} updated`);
    closeModal();
  };

  /* Removing a seat must not orphan the seats under it: everyone who reported
     to it is lifted to whoever it reported to, so the board stays one tree
     and nobody quietly disappears off the bottom of it. */
  const deleteOfficer = (officer: Officer) => {
    const reassignTo = officer.reportsTo;
    const reports = state.officers.filter((o) => o.reportsTo === officer.id);
    setState((p) => ({
      ...p,
      officers: linkOfficers(
        p.officers
          .filter((o) => o.id !== officer.id)
          .map((o) => (o.reportsTo === officer.id ? { ...o, reportsTo: reassignTo } : o)),
      ),
      activities: withActivity(p.activities, 'account_tree', 'red', officer.position, ' was removed from Market Officers.'),
      logs: [...p.logs, makeLog(p.logs, 'Announcement', `${officer.position} (${officer.id}${officer.name ? ` — ${officer.name}` : ''}) removed from Market Officers.${reports.length > 0 ? ` ${reports.length} seat${reports.length === 1 ? '' : 's'} reassigned.` : ''}`)],
    }));
    showToast(`${officer.position} removed from Market Officers`);
    closeModal();
  };


  const handleNewEntry = () => setModal({ type: 'add-log' });

  const handleLogout = () => { setMenuOpen(false); setModal({ type: 'confirm-logout' }); };


  if (!user) {
    return (
      <LoginScreen
        accounts={accounts}
        problem={accountsProblem}
        onRetry={retryAccounts}
        onSaveAccount={saveAccount}
        onSignedIn={signIn}
        onAudit={(details) => audit(details, '')}
      />
    );
  }

  return (<>
    {locked && (
      <LoginScreen
        accounts={accounts}
        lockedAccount={user}
        onSwitchAccount={signOut}
        onSaveAccount={saveAccount}
        onSignedIn={signIn}
        onAudit={(details) => audit(details, '')}
      />
    )}
    <div className={`app-shell${locked ? ' locked' : ''}`} ref={shellRef} aria-hidden={locked || undefined}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo"><img src="./logo.jpg" alt="Municipality of Tanauan official seal" /></div>
          <div className="brand-info"><h1>Tanauan Public Market</h1><p>Market Office</p></div>
        </div>
        <nav className="nav-main">
          {navigation.map((item) => (
            <button key={item.key} type="button" aria-current={active === item.key ? 'page' : undefined} className={`nav-item${active === item.key ? ' active' : ''}`} onClick={() => { setActive(item.key); setSearchTerm(''); }}>
              <span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <nav className="nav-bottom">
          <button type="button" aria-current={active === 'settings' ? 'page' : undefined} className={`nav-item${active === 'settings' ? ' active' : ''}`} onClick={() => setActive('settings')}>
            <span className="material-symbols-outlined" aria-hidden="true">settings</span><span>Settings</span>
          </button>
          <button type="button" aria-current={active === 'support' ? 'page' : undefined} className={`nav-item${active === 'support' ? ' active' : ''}`} onClick={() => setActive('support')}>
            <span className="material-symbols-outlined" aria-hidden="true">help</span><span>Support</span>
          </button>
          <button type="button" className="nav-item" onClick={handleLogout}>
            <span className="material-symbols-outlined" aria-hidden="true">logout</span><span>Log Out</span>
          </button>
        </nav>
      </aside>

      <main className="main-content">
        <header className="topbar">
          {searchableModules.includes(active) ? (
            <div className="search-wrapper">
              <span className="material-symbols-outlined">search</span>
              <input className="search-input" type="text" placeholder={searchPlaceholders[active]} value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
              {searchTerm && <button className="search-clear" title="Clear search" onClick={() => setSearchTerm('')}><span className="material-symbols-outlined">close</span></button>}
            </div>
          ) : <div className="topbar-spacer" />}
          <div className="topbar-actions">
            <MarketClock />
            <div className="notif-wrapper">
              <button className="icon-btn" title="Notifications" onClick={() => setNotifOpen((v) => !v)}>
                <span className="material-symbols-outlined">notifications</span>
                {notifications.length > 0 && <span className="notif-dot" />}
              </button>
              {notifOpen && (
                <>
                  <div className="notif-backdrop" onClick={() => setNotifOpen(false)} />
                  <div className="notif-panel">
                    <div className="notif-panel-header">Notifications<span>{notifications.length}</span></div>
                    {notifications.length === 0 && <div className="notif-empty">You're all caught up.</div>}
                    {notifications.map((n) => (
                      <button className="notif-row" key={n.id} onClick={() => { setActive(n.target); setNotifOpen(false); }}>
                        <span className={`material-symbols-outlined ${n.tone}`}>{n.icon}</span>
                        <span><strong>{n.title}</strong><span className="notif-sub">{n.detail}</span></span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="account-menu-wrapper">
              <button type="button" className="account-menu-button" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={`Account menu — signed in as ${user.name}`} title={`Signed in as ${user.name}`} onClick={() => setMenuOpen((v) => !v)}>
                <span className="user-avatar">{initialsOf(user.name)}</span>
              </button>
              {menuOpen && (
                <>
                  <div className="notif-backdrop" onClick={() => setMenuOpen(false)} />
                  <div className="account-menu" role="menu" aria-label="Account" onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false); }}>
                    <div className="account-menu-head"><strong>{user.name}</strong><span>{user.position ? `${user.position} · ` : ''}{user.role}</span></div>
                    <button type="button" role="menuitem" className="account-menu-item" autoFocus onClick={() => { setMenuOpen(false); setActive('settings'); }}><span className="material-symbols-outlined" aria-hidden="true">manage_accounts</span>Account &amp; Password</button>
                    <button type="button" role="menuitem" className="account-menu-item" onClick={() => lockScreen('manual')}><span className="material-symbols-outlined" aria-hidden="true">lock</span>Lock Screen</button>
                    <button type="button" role="menuitem" className="account-menu-item" onClick={handleLogout}><span className="material-symbols-outlined" aria-hidden="true">logout</span>Log Out</button>
                  </div>
                </>
              )}
            </div>
            {active === 'dashboard' && <button className="btn-primary" onClick={handleNewEntry}><span className="material-symbols-outlined">add</span>New Log Entry</button>}
          </div>
        </header>

        <div className="page-content">
          {saveProblem && <SaveProblemBanner problem={saveProblem} lastSaved={lastSaved} onRetry={() => setSaveAttempt((n) => n + 1)} onBackup={() => setActive('support')} />}
          {active === 'dashboard' && <DashboardPage onViewStall={(id) => { const stall = state.stalls.find((s) => s.id === id); if (stall) setModal({ type: 'view-stall', data: stall }); }} state={state} search={searchTerm} occupiedCount={occupiedCount} pendingApplicants={pendingApplicants} outstandingUtilities={outstandingUtilities} unpaidBillCount={unpaidBills.length} onNavigate={setActive} />}
          {active === 'utilities' && <UtilityBillingPage onPrintList={printRegister} waterRates={state.waterRates} onSaveWaterRates={updateWaterRates} bills={state.utilities} tenants={state.tenants} stalls={state.stalls} search={searchTerm} onAdd={addBill} onView={(b) => setModal({ type: 'view-bill', data: b })} onToggleStatus={toggleBillStatus} onDelete={isAdmin ? (b) => setModal({ type: 'confirm-delete-bill', data: b }) : undefined} onPrint={requestPrint} onPrintBatch={requestPrintBatch} onRecordMeter={recordMeterNumber} onExport={() => { downloadCSV(['Bill ID','Type','Stall','Tenant','Section','Meter No.','Period Covered','Period Start','Period End','Previous','Current','Consumption','Unit','Rate','Amount','Surcharge %','Surcharge If Printed Today','Total If Printed Today','Status','Issued','Due'], state.utilities.map((b) => [b.id, b.type, b.stallId, b.tenantName || '—', b.section || '—', b.meterNumber || '—', billPeriodText(b), formatIsoDate(b.periodStart), formatIsoDate(b.periodEnd), String(b.previousReading), String(b.currentReading), String(b.consumption), UTILITY_PRESETS[b.type].unit, billRateText(b), b.amount.toFixed(2), String(SURCHARGE_RATES[b.type]), surchargeAmount(b).toFixed(2), amountWithSurcharge(b).toFixed(2), isOverdue(b) ? 'Overdue' : b.status, formatIsoDate(b.dateIssued), formatIsoDate(b.dueDate)]), 'utility-bills.csv'); showToast('Utility bills exported'); }} />}
          {active === 'stalls' && <StallManagementPage onVerify={(s) => setVerifyRequest({ stall: s })} onPrintList={printRegister} stalls={state.stalls} occupiedCount={occupiedCount} availableCount={availableCount} maintenanceCount={maintenanceCount} search={searchTerm} onAdd={() => setModal({ type: 'add-stall' })} onView={(s) => setModal({ type: 'view-stall', data: s })} onDelete={(s) => setModal({ type: 'confirm-delete-stall', data: s })} onSectionRents={() => setModal({ type: 'section-rents' })} />}
          {active === 'tenants' && <TenantRecordsPage onPrintList={printRegister} tenants={state.tenants} stalls={state.stalls} ended={state.endedTenancies} violations={state.violations} search={searchTerm} onAdd={() => setModal({ type: 'add-tenant' })} onView={(t) => setModal({ type: 'view-tenant', data: t })} onDelete={(t) => setModal({ type: 'confirm-delete-tenant', data: t })} onSetRentPaid={setRentPaid} onPrintCollections={(section) => setCollectionRequest({ section })} />}
          {active === 'applicants' && <ApplicantManagementPage onPrintList={printRegister} applicants={state.applicants} pendingApplicants={pendingApplicants} incompleteApplicants={incompleteApplicants} approvedApplicants={approvedApplicants} search={searchTerm} onAdd={() => setModal({ type: 'add-applicant' })} onView={(a) => setModal({ type: 'view-applicant', data: a })} onEdit={(a) => setModal({ type: 'edit-applicant', data: a })} onDelete={(a) => setModal({ type: 'confirm-delete-applicant', data: a })} />}
          {active === 'violations' && <ViolationsPage onPrintList={printRegister} violations={state.violations} search={searchTerm} onAdd={() => setModal({ type: 'add-violation' })} onView={(v) => setModal({ type: 'view-violation', data: v })} onEdit={(v) => setModal({ type: 'edit-violation', data: v })} onDelete={(v) => setModal({ type: 'confirm-delete-violation', data: v })} onExport={() => { downloadCSV(['Violation ID','Tenant','Code','Violation','Offence','Points','Status','Date Recorded','Date Reprimanded','Notes'], state.violations.map((v) => [v.id, v.tenant, violationCode(v.issue) || '—', v.issue, offenceLabel(v.offence), String(v.points), v.status, v.dateRecorded ? formatIsoDate(v.dateRecorded) : '—', v.dateResolved ? formatIsoDate(v.dateResolved) : '—', v.notes]), 'violations.csv'); showToast('Violations exported'); }} />}
          {active === 'analytics' && <AnalyticsPage state={state} occupiedCount={occupiedCount} availableCount={availableCount} maintenanceCount={maintenanceCount} exporting={!!reportJob} onExport={() => setReportRequest(true)} onNavigate={setActive} onPrintCollections={() => setCollectionRequest({ section: '' })} />}
          {active === 'logbook' && <LogbookPage canDelete={isAdmin} onPrintList={printRegister} logs={state.logs} search={searchTerm} onAdd={() => setModal({ type: 'add-log' })} onDelete={(l) => setModal({ type: 'confirm-delete-log', data: l })} onExport={() => { downloadCSV(['Date','Time','Type','Details','Visitors','Visitor Names','Recorded By'], state.logs.map(l => [l.date ? formatIsoDate(l.date) : '—', l.time, l.type, l.details, l.type === 'Visitation' && l.visitorCount ? String(l.visitorCount) : '—', (l.visitors ?? []).join('; ') || '—', l.recordedBy || '—']), 'logbook.csv'); showToast('Log exported'); }} />}
          {active === 'officers' && <OfficersPage officers={state.officers} search={searchTerm} onAdd={() => setModal({ type: 'add-officer' })} onView={(o) => setModal({ type: 'view-officer', data: o })} onEdit={(o) => setModal({ type: 'edit-officer', data: o })} onDelete={(o) => setModal({ type: 'confirm-delete-officer', data: o })} onPrintList={printRegister} onExport={() => { downloadCSV(['Officer ID', 'Name', 'Position', 'Office', 'Reports To', 'Status', 'Contact', 'Email', 'Appointed'], state.officers.map((o) => [o.id, o.name || 'Vacant', o.position, o.office, reportsToLabel(state.officers, o), o.status, formatPhone(o.phone) || '—', o.email || '—', o.appointed ? formatIsoDate(o.appointed) : '—']), 'market-officers.csv'); showToast('Market Officers exported'); }} />}
          {active === 'settings' && <SettingsPage isAdmin={isAdmin} accountPanel={<AccountSettings accounts={accounts} current={user} idleMinutes={idleMinutes} onIdleMinutes={chooseIdleMinutes} onChange={changeAccounts} />} automaticBackup={automaticBackup} backups={backups} state={state} lastSaved={lastSaved} onReset={() => setModal({ type: 'confirm-reset' })} onExport={() => { downloadJSON(state, `pmrms-backup-${todayIso()}.json`); showToast('Backup downloaded successfully'); }} onImport={(data: AppState) => { setState(data); showToast('Data imported successfully'); }} />}
          {active === 'support' && <SupportPage canRestore={isAdmin} state={state} onRestore={(data: AppState) => { setState(data); showToast('Data restored successfully from backup'); }} onBackup={() => { downloadJSON(state, `pmrms-backup-${new Date().toISOString().slice(0,10)}.json`); showToast('Backup downloaded successfully'); }} />}
        </div>
      </main>

      {modal.type === 'section-rents' && <Modal title="Section Rents" subtitle="The monthly rate each market section charges." wide onClose={closeModal}><SectionRentsForm rates={state.sectionRents} stalls={state.stalls} tenants={state.tenants} onSave={updateSectionRents} onClose={closeModal} /></Modal>}
      {modal.type === 'add-stall' && <Modal title="Add New Stall" onClose={closeModal}><AddStallForm existingIds={state.stalls.map(s => s.id)} onSubmit={addStall} onCancel={closeModal} /></Modal>}
      {modal.type === 'add-applicant' && <Modal title="Add New Applicant" wide onClose={closeModal}><AddApplicantForm existingIds={state.applicants.map(a => a.id)} stalls={state.stalls} tenants={state.tenants} applicants={state.applicants} onSubmit={addApplicant} onCancel={closeModal} /></Modal>}
      {modal.type === 'add-tenant' && <Modal title="Add New Tenant" wide onClose={closeModal}><AddTenantForm existingIds={state.tenants.map(t => t.id)} stalls={state.stalls} tenants={state.tenants} onSubmit={addTenant} onCancel={closeModal} /></Modal>}
      {modal.type === 'assign-stall' && <Modal title="Assign Stall & Create Tenant" wide onClose={closeModal}><AssignStallForm applicant={modal.data as Applicant} stalls={state.stalls} tenants={state.tenants} onSubmit={(t, checks, printContract) => { if (addTenant(t, checks) && printContract) setContractRequest(modal.data as Applicant); }} onSkip={closeModal} /></Modal>}
      {modal.type === 'add-log' && <Modal title="Add Log Entry" onClose={closeModal}><AddLogForm existingIds={state.logs.map(l => l.id)} onSubmit={addLog} onCancel={closeModal} /></Modal>}
      {modal.type === 'add-officer' && <Modal title="Add Officer" subtitle="A seat in Market Officers." wide onClose={closeModal}><OfficerForm officers={state.officers} onSubmit={addOfficer} onCancel={closeModal} /></Modal>}
      {modal.type === 'edit-officer' && <Modal title="Edit Officer" subtitle="Update the seat, who holds it, and where it sits on the board." wide onClose={closeModal}><OfficerForm officers={state.officers} officer={liveOfficer(modal.data as Officer)} onSubmit={updateOfficer} onCancel={closeModal} /></Modal>}
      {modal.type === 'view-officer' && <Modal title="Officer Details" sheet onClose={closeModal}><OfficerDetailView officer={liveOfficer(modal.data as Officer)} officers={state.officers} onEdit={() => setModal({ type: 'edit-officer', data: modal.data })} onClose={closeModal} /></Modal>}
      {modal.type === 'add-violation' && <Modal title="Record a Violation" wide onClose={closeModal}><ViolationForm existingIds={state.violations.map(v => v.id)} violations={state.violations} tenants={state.tenants} onSubmit={addViolation} onCancel={closeModal} /></Modal>}
      {modal.type === 'view-violation' && <Modal title="Violation Details" sheet onClose={closeModal}><ViolationDetailView violation={liveViolation(modal.data as Violation)} onEdit={() => setModal({ type: 'edit-violation', data: modal.data })} onClose={closeModal} /></Modal>}
      {modal.type === 'edit-violation' && <Modal title="Edit Violation" wide onClose={closeModal}><ViolationEditForm violation={modal.data as Violation} current={liveViolation(modal.data as Violation)} tenants={state.tenants} onSave={updateViolation} onClose={closeModal} /></Modal>}
      {modal.type === 'view-stall' && <Modal title="Stall Details" sheet onClose={closeModal}><StallDetailView stall={liveStall(modal.data as Stall)} occupant={state.tenants.find((t) => t.stallId === (modal.data as Stall).id)} bills={state.utilities.filter((b) => b.stallId === (modal.data as Stall).id)} onEdit={() => setModal({ type: 'edit-stall', data: modal.data })} onVerify={() => { const s = liveStall(modal.data as Stall); closeModal(); setVerifyRequest({ stall: s }); }} onClose={closeModal} /></Modal>}
      {modal.type === 'edit-stall' && <Modal title="Edit Stall Details" wide onClose={closeModal}><StallEditForm existingIds={state.stalls.map((s) => s.id)} stall={liveStall(modal.data as Stall)} occupant={state.tenants.find((t) => t.stallId === (modal.data as Stall).id)} bills={state.utilities.filter((b) => b.stallId === (modal.data as Stall).id)} onSave={updateStall} onClose={closeModal} /></Modal>}
      {modal.type === 'view-applicant' && <Modal title="Applicant Details" sheet onClose={closeModal}><ApplicantDetailView applicant={liveApplicant(modal.data as Applicant)} onReview={() => setModal({ type: 'edit-applicant', data: modal.data })} onPrintContract={() => setContractRequest(modal.data as Applicant)} onClose={closeModal} /></Modal>}
      {modal.type === 'edit-applicant' && <Modal title="Review Applicant" wide onClose={closeModal}><ApplicantReviewForm applicant={modal.data as Applicant} current={liveApplicant(modal.data as Applicant)} onSave={updateApplicant} onClose={closeModal} /></Modal>}
      {modal.type === 'view-tenant' && <Modal title="Tenant Details" sheet onClose={closeModal}><TenantDetailView tenant={liveTenant(modal.data as Tenant)} stall={state.stalls.find((s) => s.id === liveTenant(modal.data as Tenant).stallId)} violations={violationsOf(state.violations, liveTenant(modal.data as Tenant).name)} bills={billsOfTenant(state.utilities, liveTenant(modal.data as Tenant))} onEdit={() => setModal({ type: 'edit-tenant', data: modal.data })} onClose={closeModal} /></Modal>}
      {modal.type === 'edit-tenant' && <Modal title="Edit Tenant Details" wide onClose={closeModal}><TenantEditForm tenant={modal.data as Tenant} current={liveTenant(modal.data as Tenant)} tenants={state.tenants} stalls={state.stalls} onSave={updateTenant} onClose={closeModal} /></Modal>}
      {modal.type === 'view-bill' && <Modal title="Utility Bill Details" sheet onClose={closeModal}><BillDetailView bill={liveBill(modal.data as UtilityBill)} onEdit={() => setModal({ type: 'edit-bill', data: modal.data })} onToggleStatus={toggleBillStatus} onPrint={requestPrint} onClose={closeModal} /></Modal>}
      {modal.type === 'edit-bill' && <Modal title="Edit Bill Details" subtitle="Who the bill is made out to, when it falls due, and its notes." onClose={closeModal}><BillEditForm bill={liveBill(modal.data as UtilityBill)} tenants={state.tenants} onSave={updateBill} onClose={() => setModal({ type: 'view-bill', data: modal.data })} /></Modal>}
      {modal.type === 'confirm-logout' && <ConfirmDialog icon="logout" iconStyle="warning" title="Log Out?" description={`${user.name} will be signed out and the sign-in page shown. Every record is already saved on this computer.`} confirmLabel="Log Out" onConfirm={signOut} onCancel={closeModal} />}
      {modal.type === 'confirm-reset' && <ConfirmDialog icon="delete_forever" iconStyle="danger" title="Reset All Data?" description="This will permanently reset all data to factory defaults. This cannot be undone." confirmLabel="Reset Data" confirmDanger onConfirm={resetData} onCancel={closeModal} />}
      {modal.type === 'confirm-delete-stall' && (() => {
        const stall = modal.data as Stall;
        const occupant = state.tenants.find((t) => t.stallId === stall.id);
        const billCount = state.utilities.filter((b) => b.stallId === stall.id).length;
        if (occupant) {
          return <ConfirmDialog icon="block" iconStyle="warning" title="Cannot delete this stall"
            description={`Stall ${stall.id} is currently assigned to ${occupant.name}. Remove or reassign that tenant record first, then delete the stall.`}
            hideConfirm cancelLabel="Close" onConfirm={closeModal} onCancel={closeModal} />;
        }
        return <ConfirmDialog icon="delete_forever" iconStyle="danger" title={`Delete stall ${stall.id}?`}
          description={`${stall.id} will be removed from stall management.${billCount > 0 ? ` Its ${billCount} utility bill${billCount === 1 ? '' : 's'} will be kept as billing history.` : ''} This cannot be undone.`}
          confirmLabel="Delete Stall" confirmDanger onConfirm={() => deleteStall(stall.id)} onCancel={closeModal} />;
      })()}
      {modal.type === 'confirm-delete-tenant' && (() => {
        const tenant = modal.data as Tenant;
        const bills = billsOfTenant(state.utilities, tenant);
        const unpaid = bills.filter((b) => b.status === 'Unpaid');
        const hasStall = tenant.stallId && tenant.stallId !== '—';
        return <ConfirmDialog icon="person_remove" iconStyle="danger" title={`Remove tenant ${tenant.name}?`}
          description={`${tenant.name} will be removed from current tenants. Their record and rent payment history will be kept under Ended tenancies.${hasStall ? ` Stall ${tenant.stallId} will be released and marked Available.` : ''}${bills.length > 0 ? ` Their ${bills.length} utility bill${bills.length === 1 ? '' : 's'} will be kept as billing history${unpaid.length > 0 ? `, including ${money(unpaid.reduce((s, b) => s + b.amount, 0))} still unpaid` : ''}.` : ''} This cannot be undone.`}
          confirmLabel="Remove Tenant" confirmDanger onConfirm={() => deleteTenant(tenant)} onCancel={closeModal} />;
      })()}
      {modal.type === 'confirm-delete-applicant' && (() => {
        const applicant = modal.data as Applicant;
        return <ConfirmDialog icon="person_remove" iconStyle="danger" title={`Delete applicant ${applicant.name}?`}
          description={`Application ${applicant.id} (${applicant.status}) will be permanently removed. This cannot be undone.`}
          confirmLabel="Delete Applicant" confirmDanger onConfirm={() => deleteApplicant(applicant)} onCancel={closeModal} />;
      })()}
      {modal.type === 'confirm-delete-officer' && (() => {
        const officer = modal.data as Officer;
        const reports = state.officers.filter((o) => o.reportsTo === officer.id);
        const superior = state.officers.find((o) => o.id === officer.reportsTo);
        return <ConfirmDialog icon="person_remove" iconStyle="danger" title={`Remove ${officer.name || officer.position} from Market Officers?`}
          description={`${officer.position} (${officer.id}) will be removed from Market Officers.${reports.length > 0 ? ` The ${reports.length} seat${reports.length === 1 ? '' : 's'} reporting to it will be moved ${superior ? `under ${superior.position}` : `to the top, as ${HEAD_OF_OFFICE}`}.` : ''} This cannot be undone.`}
          confirmLabel="Remove Officer" confirmDanger onConfirm={() => deleteOfficer(officer)} onCancel={closeModal} />;
      })()}
      {modal.type === 'confirm-delete-log' && (() => {
        const log = modal.data as LogEntry;
        return <ConfirmDialog icon="delete" iconStyle="danger" title="Delete this log entry?"
          description={`"${log.details}" will be removed from the logbook. The logbook is your operational audit trail, so remove entries only if they were recorded in error. A new entry will record what was removed and who removed it.`}
          confirmLabel="Delete Entry" confirmDanger onConfirm={() => deleteLog(log)} onCancel={closeModal} />;
      })()}
      {modal.type === 'confirm-delete-violation' && (() => {
        const violation = modal.data as Violation;
        return <ConfirmDialog icon="delete_forever" iconStyle="danger" title={`Delete violation ${violation.id}?`}
          description={`The ${violation.status.toLowerCase()} citation against ${violation.tenant} for "${violation.issue}" will be permanently removed from the register.${violation.status === 'Open' ? ' Mark it Reprimanded instead once the offender has been reprimanded — delete only if it was recorded in error.' : ' Delete only if it was recorded in error; reprimanded citations are the register’s history.'} This cannot be undone.`}
          confirmLabel="Delete Violation" confirmDanger onConfirm={() => deleteViolation(violation)} onCancel={closeModal} />;
      })()}
      {printRequest && <PrintPreviewDialog signedIn={user.name} request={printRequest} billsOnRecord={state.utilities} onConfirm={confirmPrint} onCancel={() => setPrintRequest(null)} />}
      {registerRequest && (
        <PaperChoiceDialog
          title={`Print — ${registerRequest.title}`}
          what={`${registerRequest.rows.length} row${registerRequest.rows.length === 1 ? '' : 's'} · ${registerRequest.subtitle}`}
          confirmLabel="Print"
          onConfirm={(paper) => { setRegisterJob({ ...registerRequest, printedAt: manilaStamp(), paper }); setRegisterRequest(null); }}
          onCancel={() => setRegisterRequest(null)}
        />
      )}
      {reportRequest && (
        <ReportExportDialog
          defaults={defaultSignatories({ name: user.name, position: user.position }, marketSupervisor(state.officers))}
          onConfirm={(paper, signatories) => { setReportJob({ at: new Date(), paper, signatories }); setReportRequest(false); }}
          onCancel={() => setReportRequest(false)}
        />
      )}
      {collectionRequest && (
        <CollectionReportDialog
          tenants={state.tenants} ended={state.endedTenancies} section={collectionRequest.section}
          defaults={defaultSignatories({ name: user.name, position: user.position }, marketSupervisor(state.officers))}
          onConfirm={(job) => { setCollectionJob({ ...job, printedAt: manilaStamp() }); setCollectionRequest(null); }}
          onCancel={() => setCollectionRequest(null)}
        />
      )}
      {verifyRequest && (
        <VerificationPrintDialog
          signedIn={user.name}
          stall={verifyRequest.stall}
          tenantName={verifyRequest.stall ? (state.tenants.find((t) => t.stallId === verifyRequest.stall!.id)?.name ?? verifyRequest.stall.tenant) : undefined}
          tenants={state.tenants}
          existingIds={state.verifications.map((v) => v.controlNo)}
          onConfirm={confirmVerification}
          onCancel={() => setVerifyRequest(null)}
        />
      )}
      {contractRequest && (
        <LeaseContractPrintDialog
          applicant={liveApplicant(contractRequest)} tenants={state.tenants} stalls={state.stalls} officers={state.officers}
          onConfirm={confirmContract} onCancel={() => setContractRequest(null)}
        />
      )}

      {modal.type === 'confirm-delete-bill' && <ConfirmDialog icon="delete" iconStyle="danger" title="Delete this bill?" description={`Bill ${(modal.data as UtilityBill).id} for stall ${(modal.data as UtilityBill).stallId} will be removed from the records. This cannot be undone; the logbook will keep a note of the bill and who deleted it.`} confirmLabel="Delete Bill" confirmDanger onConfirm={() => deleteBill((modal.data as UtilityBill).id)} onCancel={closeModal} />}

      {toasts.length > 0 && (
        <div className="toast-container">
          {toasts.map((t) => (
            <div className="toast" key={t.id}>
              <span className="material-symbols-outlined">check_circle</span>
              {t.message}
              <button type="button" className="toast-close" onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
    {/* The sheets being printed sit outside the app shell: the print stylesheet
       hides everything in #root but .print-area, and a sheet inside the shell
       was hidden along with it, so every print came out blank. */}
    {printJob && <div className="print-area"><ReceiptSheets receipts={printJob.receipts} printedBy={printJob.printedBy} printedAt={printJob.printedAt} /></div>}
    {registerJob && <div className="print-area"><RegisterSheet job={registerJob} /></div>}
    {collectionJob && <div className="print-area"><CollectionReportSheet job={collectionJob} /></div>}
    {reportJob && (
      <div className="print-area report-print-area">
        <AnalyticsPage
          state={state} occupiedCount={occupiedCount} availableCount={availableCount} maintenanceCount={maintenanceCount}
          generatedAt={reportJob.at} preparedBy={`${user.name} — ${user.position}`} printable signatories={reportJob.signatories}
          onExport={() => {}} onNavigate={() => {}}
        />
      </div>
    )}
    {verifyJob && <div className="print-area"><VerificationSheets slips={verifyJob.slips} /></div>}
    {contractJob && <div className="print-area"><LeaseContractPages contract={contractJob.contract} pages={contractJob.pages} /></div>}
    <PrintWatermark />
  </>);
}

/* ============================================================
   Dashboard Page
   ============================================================ */

function DashboardPage({ state, search, occupiedCount, pendingApplicants, outstandingUtilities, unpaidBillCount, onNavigate, onViewStall }: { state: AppState; search: string; occupiedCount: number; pendingApplicants: number; outstandingUtilities: number; unpaidBillCount: number; onNavigate: (k: ModuleKey) => void; onViewStall: (id: string) => void }) {
  const occupancyPct = ratio(occupiedCount, state.stalls.length);
  const activeTenants = state.tenants.filter(t => t.status === 'Active').length;

  /* Breakdowns for the caption line under each stat. Every figure is counted
     from live records — the cards used to carry a fabricated sparkline, and a
     real split of the same total is worth more than a decorative curve. */
  const availableCount = state.stalls.filter(s => s.status === 'Available').length;
  const maintenanceCount = state.stalls.filter(s => s.status === 'Maintenance').length;
  const expiringTenants = state.tenants.filter(t => t.status === 'Expiring Soon').length;
  const incompleteApplicants = state.applicants.filter(a => a.status === 'Incomplete').length;
  const overdueBillCount = state.utilities.filter(isOverdue).length;

  const occupancyColumns = useMemo(() => sectionOccupancyColumns(state.stalls), [state.stalls]);

  /* What the market earns. The rent roll is what every tenancy on record is
     contracted to pay in a month; collected is what has actually come in. */
  const rentPeriod = currentPeriod();
  const roll = useMemo(() => rentRollFor(state.tenants, rentPeriod, state.endedTenancies), [state.tenants, rentPeriod, state.endedTenancies]);
  /* Ended tenancies' payments count too: that money was collected. */
  const rentToDate = useMemo(() => rentCollectedToDate([...state.tenants, ...state.endedTenancies]), [state.tenants, state.endedTenancies]);
  const utilitiesCollected = useMemo(
    () => state.utilities.filter((b) => b.status === 'Paid').reduce((s, b) => s + b.amount, 0),
    [state.utilities],
  );
  const collectionPct = ratio(roll.collected, roll.due);

  /* Global search. The dashboard has no table of its own, so the topbar
     search looks across every record set and offers a jump to the module
     that owns the match. */
  const q = search.trim().toLowerCase();
  const hits = useMemo(() => {
    if (!q) return [];
    const has = (...vals: (string | undefined)[]) => vals.some((v) => (v || '').toLowerCase().includes(q));
    const out: { key: string; module: ModuleKey; icon: string; label: string; detail: string; kind: string }[] = [];
    state.tenants.filter((t) => has(t.name, t.stallId, ...t.keepers.map((k) => k.name))).forEach((t) =>
      out.push({ key: `t${t.id}`, module: 'tenants', icon: 'groups', label: t.name, detail: `Stall ${t.stallId} \u00b7 ${t.section}`, kind: 'Tenant' }));
    state.stalls.filter((st) => has(st.id, st.tenant, st.section)).forEach((st) =>
      out.push({ key: `s${st.id}`, module: 'stalls', icon: 'storefront', label: `Stall ${st.id}`, detail: `${st.section} \u00b7 ${st.tenant}`, kind: 'Stall' }));
    state.applicants.filter((a) => has(a.name, a.id, a.phone, a.stallId ?? '')).forEach((a) =>
      out.push({ key: `a${a.id}`, module: 'applicants', icon: 'assignment_ind', label: a.name, detail: `${a.id}${a.stallId ? ` \u00b7 ${a.stallId}` : ''}`, kind: 'Applicant' }));
    state.utilities.filter((b) => has(b.id, b.stallId, b.tenantName)).forEach((b) =>
      out.push({ key: `b${b.id}`, module: 'utilities', icon: 'receipt_long', label: `${b.type} \u2014 Stall ${b.stallId}`, detail: `${b.id} \u00b7 ${billPeriodText(b)} \u00b7 ${money(b.amount)}`, kind: 'Bill' }));
    state.violations.filter((v) => has(v.id, v.tenant, v.issue)).forEach((v) =>
      out.push({ key: `v${v.id}`, module: 'violations', icon: 'gavel', label: v.issue, detail: `${v.id} \u00b7 ${v.tenant}`, kind: 'Violation' }));
    state.officers.filter((o) => has(o.id, o.name, o.position, o.office)).forEach((o) =>
      out.push({ key: `o${o.id}`, module: 'officers', icon: 'account_tree', label: o.name || `${o.position} (vacant)`, detail: `${o.id} · ${o.position}${o.office ? ` · ${o.office}` : ''}`, kind: 'Officer' }));
    return out.slice(0, 24);
  }, [q, state]);

  if (q) {
    return (
      <>
        <div className="page-header">
          <div>
            <h2 className="page-title">Search Results</h2>
            <p className="page-subtitle">{hits.length === 0 ? `Nothing on record matches "${search.trim()}".` : `${hits.length} record${hits.length === 1 ? '' : 's'} matching "${search.trim()}".`}</p>
          </div>
        </div>
        <div className="panel">
          {hits.length === 0 ? (
            <div className="empty-state"><span className="material-symbols-outlined">search_off</span>Try a name, record ID, or stall number.</div>
          ) : (
            <div className="search-results">
              {hits.map((h) => (
                <button className="search-result" key={h.key} onClick={() => onNavigate(h.module)}>
                  <span className="material-symbols-outlined">{h.icon}</span>
                  <span className="search-result-text">
                    <span className="search-result-label">{h.label}</span>
                    <span className="search-result-detail">{h.detail}</span>
                  </span>
                  <span className="search-result-kind">{h.kind}</span>
                  <span className="material-symbols-outlined search-result-go">chevron_right</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <MarketMap existingStalls={state.stalls} tenants={state.tenants} onViewStall={onViewStall} />

      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Stalls</span><span className="material-symbols-outlined stat-icon">grid_view</span></div>
          <div className="stat-value">{state.stalls.length}</div>
          <div className="stat-caption">{occupiedCount} Occupied, {availableCount} Available{countStatus(state.stalls, 'Temporarily Closed') > 0 ? `, ${countStatus(state.stalls, 'Temporarily Closed')} Temp. Closed` : ''}{countStatus(state.stalls, 'Closed') > 0 ? `, ${countStatus(state.stalls, 'Closed')} Closed` : ''}{countStatus(state.stalls, 'Abandoned') > 0 ? `, ${countStatus(state.stalls, 'Abandoned')} Abandoned` : ''}{maintenanceCount > 0 ? `, ${maintenanceCount} Maintenance` : ''}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Occupancy</span><span className="material-symbols-outlined stat-icon primary">check_circle</span></div>
          <div className="stat-value">{occupiedCount}<span className="stat-fraction">/ {state.stalls.length}</span></div>
          <div className="stat-caption">{percent(occupancyPct)} of stalls in use</div>
          <div className="stat-progress"><div className="stat-progress-fill" style={{ width: `${occupancyPct}%` }} /></div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Active Tenants</span><span className="material-symbols-outlined stat-icon primary">groups</span></div>
          <div className="stat-value">{activeTenants}</div>
          <div className="stat-caption">{state.tenants.length} on record, {expiringTenants} Expiring</div>
          <button type="button" className="stat-link" onClick={() => onNavigate('tenants')}>View Tenants</button>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Pending Applicants</span><span className="material-symbols-outlined stat-icon warning">pending_actions</span></div>
          <div className="stat-value">{pendingApplicants}</div>
          <div className="stat-caption">{incompleteApplicants} Incomplete, {state.applicants.length} Total</div>
          <button type="button" className="stat-link" onClick={() => onNavigate('applicants')}>Review Now</button>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Unpaid Utilities</span><span className="material-symbols-outlined stat-icon danger">bolt</span></div>
          <div className="stat-value danger">{moneyShort(outstandingUtilities)}</div>
          <div className="stat-caption">{unpaidBillCount} Unpaid, {overdueBillCount} Overdue</div>
          <button type="button" className="stat-link" onClick={() => onNavigate('utilities')}>{unpaidBillCount} bill{unpaidBillCount === 1 ? '' : 's'} outstanding</button>
        </div>
      </div>

      <div className="panel earnings-panel">
        <div className="panel-header">
          <div className="panel-heading">
            <h3 className="panel-title">Market Earnings</h3>
            <span className="panel-caption">Rent income for {formatPeriod(rentPeriod)} · {state.tenants.length} tenanc{state.tenants.length === 1 ? 'y' : 'ies'} on the rent roll</span>
          </div>
          <button className="btn-outline-sm" onClick={() => onNavigate('tenants')}>Open Rent Register</button>
        </div>
        <div className="earnings-body">
          <div className="earnings-headline">
            <span className="earnings-label">Rent Collected — {formatPeriod(rentPeriod)}</span>
            <strong className="earnings-value">{money(roll.collected)}</strong>
            <span className="earnings-basis">of {money(roll.due)} contracted for the month</span>
            <div className="earnings-meter">
              <div className={`earnings-meter-fill${roll.overdueCount > 0 ? ' danger' : ''}`} style={{ width: `${collectionPct}%` }} />
            </div>
            <span className="earnings-basis">
              {percent(collectionPct)} collected · {roll.paidCount} of {state.tenants.length} tenants paid
              {roll.discounted > 0 && ` · ${money(roll.discounted)} given as early-payment discounts`}
            </span>
          </div>
          <div className="earnings-grid">
            <EarningsFigure label="Monthly Rent Roll" value={money(roll.due)} basis="Contracted rent from every tenancy on record" />
            <EarningsFigure label="Rent Outstanding" value={money(roll.outstanding)} tone={roll.outstanding > 0 ? 'danger' : 'success'} basis={`${roll.unpaidCount} unpaid · ${roll.overdueCount} past due`} />
            {roll.discounted > 0
              ? <EarningsFigure label={`Early-Payment Discounts (${EARLY_RENT_DISCOUNT_PCT}%)`} value={money(roll.discounted)} basis={`Taken off for settling on or before the due date — why collected sits below the roll`} />
              : <EarningsFigure label="Rent Collected to Date" value={money(rentToDate)} tone="success" basis="Every month recorded as settled" />}
            <EarningsFigure label="Utilities Collected" value={money(utilitiesCollected)} basis={`${money(outstandingUtilities)} still outstanding`} />
          </div>
          <div className="earnings-total">
            <span>Total Market Earnings to Date</span>
            <strong>{money(rentToDate + utilitiesCollected)}</strong>
          </div>
        </div>
      </div>

      <div className="dashboard-grid">
        <div className="panel">
          <div className="panel-header">
            <div className="panel-heading">
              <h3 className="panel-title">Stall Occupancy Analytics</h3>
              <span className="panel-caption">Stalls by section and current status · {percent(occupancyPct)} occupied overall</span>
            </div>
            <button className="btn-outline-sm" onClick={() => onNavigate('analytics')}>Full Report</button>
          </div>
          <StackedBarGraph columns={occupancyColumns} series={STALL_STATUS_SERIES} emptyText="No stalls are on record yet." />
        </div>
        <div className="panel">
          <div className="panel-header">
            <div className="panel-heading">
              <h3 className="panel-title">Recent Activity</h3>
              <span className="panel-caption">{state.activities.length} entr{state.activities.length === 1 ? 'y' : 'ies'} on record</span>
            </div>
          </div>
          <div className="activity-list">
            {state.activities.length === 0 && (
              <div className="activity-empty"><span className="material-symbols-outlined">history</span>No activity recorded yet.</div>
            )}
            {state.activities.map((act) => (
              <div className="activity-item" key={act.id}>
                <div className={`activity-icon ${act.iconColor}`}><span className="material-symbols-outlined">{act.icon}</span></div>
                <div><p className="activity-text"><strong>{act.highlight}</strong>{act.text}</p><span className="activity-time">{act.time}</span></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/* ============================================================
   Stall Management Page
   ============================================================ */

function StallManagementPage({ stalls, occupiedCount, availableCount, maintenanceCount, search, onAdd, onView, onDelete, onPrintList, onVerify, onSectionRents }: { stalls: Stall[]; occupiedCount: number; availableCount: number; maintenanceCount: number; search: string; onAdd: () => void; onView: (s: Stall) => void; onDelete: (s: Stall) => void; onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void; onVerify: (s?: Stall) => void; onSectionRents: () => void; }) {
  /* Prints every row the filters are showing, not the page of them on screen. */
  const printList = () => onPrintList(
    sectionFilter || 'All Sections',
    `${statusFilter || 'All statuses'}${search ? ` · matching “${search}”` : ''}`,
    ['Stall ID', 'Section', 'Tenant', 'Status', 'LCA', 'BP', 'Monthly Rent'],
    filtered.map((s) => [s.id, s.section, registerName(s.tenant), s.status, s.lca ? '✓' : '—', s.permit === 'With BP' ? '✓' : '—', `${money(stallRent(activeSectionRents, s))}${hasOwnRent(s) ? ' *' : ''}`]),
  );
  const [sectionFilter, setSectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => {
    return stalls.filter((s) => {
      if (sectionFilter && s.section !== sectionFilter) return false;
      if (statusFilter && s.status !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        if (!s.id.toLowerCase().includes(q) && !s.tenant.toLowerCase().includes(q) && !registerName(s.tenant).toLowerCase().includes(q) && !s.section.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [stalls, sectionFilter, statusFilter, search]);

  const paged = paginate(filtered, page);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Stall Management</h2><p className="page-subtitle">Monitor occupancy, status, and tenant details.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={() => { setSectionFilter(''); setStatusFilter(''); }}><span className="material-symbols-outlined">tune</span>Clear Filters</button>
          <button className="btn-outline" disabled={filtered.length === 0} title={filtered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button>
          <button className="btn-outline" onClick={() => onVerify()}><span className="material-symbols-outlined">fact_check</span>Stall / Space Verification</button>
          <button className="btn-outline" onClick={onSectionRents}><span className="material-symbols-outlined">payments</span>Section Rents</button>
          <button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>New Stall</button>
        </div>
      </div>
      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Stalls</span><span className="material-symbols-outlined stat-icon">grid_view</span></div>
          <div className="stat-value">{stalls.length}</div>
          <div className="stat-caption">{occupiedCount} Occupied, {availableCount} Available{countStatus(stalls, 'Closed') > 0 ? `, ${countStatus(stalls, 'Closed')} Closed` : ''}{countStatus(stalls, 'Abandoned') > 0 ? `, ${countStatus(stalls, 'Abandoned')} Abandoned` : ''}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Occupied</span><span className="material-symbols-outlined stat-icon primary">check_circle</span></div>
          <div className="stat-value primary">{occupiedCount}</div>
          <div className="stat-caption">{percent(ratio(occupiedCount, stalls.length))} of {stalls.length} stalls</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Available</span><span className="material-symbols-outlined stat-icon">inventory_2</span></div>
          <div className="stat-value">{availableCount}</div>
          <div className="stat-caption">{percent(ratio(availableCount, stalls.length))} of {stalls.length} stalls</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Maintenance</span><span className="material-symbols-outlined stat-icon danger">build</span></div>
          <div className="stat-value danger">{maintenanceCount}</div>
          <div className="stat-caption">{maintenanceCount === 0 ? 'None out of service' : `${maintenanceCount} out of service`}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Temporarily Closed</span><span className="material-symbols-outlined stat-icon">pause_circle</span></div>
          <div className="stat-value">{countStatus(stalls, 'Temporarily Closed')}</div>
          <div className="stat-caption">Held by a tenant, not trading</div>
        </div>
      </div>
      <div className="panel">
        <div className="filter-row">
          <select className="filter-select" value={sectionFilter} onChange={(e) => { setSectionFilter(e.target.value); setPage(1); }}><option value="">All Sections</option>{sectionsIn(stalls).map(s => <option key={s} value={s}>{s}</option>)}</select>
          <select className="filter-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}><option value="">All Statuses</option>{STALL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
          <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total} stalls</span>
        </div>
        <div className="table-wrap">
          <table className="data-table"><thead><tr><th>Stall ID</th><th>Section</th><th>Tenant</th><th>Status</th><th className="check-col">LCA</th><th className="check-col">BP</th><th>Monthly Rent</th><th>Last Inspection</th><th>Action</th></tr></thead>
            <tbody>
              {paged.items.map((s) => (<tr key={s.id}><td><strong>{s.id}</strong></td><td>{s.section}</td><td className={s.status === 'Available' ? 'tenant-cell' : ''}>{registerName(s.tenant)}</td><td><StatusBadge status={s.status} /></td><td className="check-col"><Tick on={s.lca} /></td><td className="check-col"><Tick on={s.permit === 'With BP'} unknown={s.permit === 'Not Recorded'} /></td><td className="no-wrap" title={rentBasis(s)}>{money(stallRent(activeSectionRents, s))}{hasOwnRent(s) && <span className="rent-own-tag">individual</span>}</td><td>{s.lastInspection}</td><td><div className="row-actions"><button type="button" className="row-icon-btn" title="View details" aria-label="View details" onClick={() => onView(s)}><span className="material-symbols-outlined">visibility</span></button><button type="button" className="row-icon-btn" title="Issue verification slip" aria-label="Issue verification slip" onClick={() => onVerify(s)}><span className="material-symbols-outlined">fact_check</span></button><button type="button" className="row-icon-btn danger" title="Delete stall" aria-label="Delete stall" onClick={() => onDelete(s)}><span className="material-symbols-outlined">delete</span></button></div></td></tr>))}
              {paged.items.length === 0 && <tr><td colSpan={9}><div className="empty-state"><span className="material-symbols-outlined">storefront</span>No stalls match the current filters.</div></td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
    </>
  );
}

/* ============================================================
   Applicant Management Page
   ============================================================ */

function ApplicantManagementPage({ applicants, pendingApplicants, incompleteApplicants, approvedApplicants, search, onAdd, onView, onEdit, onDelete, onPrintList }: { applicants: Applicant[]; pendingApplicants: number; incompleteApplicants: number; approvedApplicants: number; search: string; onAdd: () => void; onView: (a: Applicant) => void; onEdit: (a: Applicant) => void; onDelete: (a: Applicant) => void; onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void; }) {
  const printList = () => onPrintList(
    'Applicants',
    `${statusFilter || 'All statuses'}${search ? ` · matching “${search}”` : ''}`,
    ['Applicant ID', 'Name', 'Stall', 'Status', 'Requirements'],
    filtered.map((a) => [a.id, a.name, a.stallId || '—', a.status, `${a.requirements.length} of ${REQUIREMENTS.length}`]),
  );
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => applicants.filter((a) => {
    if (statusFilter && a.status !== statusFilter) return false;
    if (search) { const q = search.toLowerCase(); if (!a.name.toLowerCase().includes(q) && !a.phone.includes(q) && !(a.stallId ?? '').toLowerCase().includes(q)) return false; }
    return true;
  }), [applicants, statusFilter, search]);

  const paged = paginate(filtered, page);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Applicant Management</h2><p className="page-subtitle">Review stall applications and verify requirement submissions.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={() => setStatusFilter('')}><span className="material-symbols-outlined">tune</span>Clear Filter</button>
          <button className="btn-outline" disabled={filtered.length === 0} title={filtered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button>
          <button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>New Applicant</button>
        </div>
      </div>
      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Applicants</span></div>
          <div className="stat-value">{applicants.length}</div>
          <div className="stat-caption">{pendingApplicants} Pending, {approvedApplicants} Approved</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Pending Review</span></div>
          <div className="stat-value">{pendingApplicants}</div>
          <div className="stat-caption">{percent(ratio(pendingApplicants, applicants.length))} of all applicants</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Incomplete Docs</span></div>
          <div className="stat-value">{incompleteApplicants}</div>
          <div className="stat-caption">{incompleteApplicants === 0 ? 'None at this stage' : 'Awaiting requirements'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">No Business Permit</span></div>
          <div className="stat-value danger">{applicants.filter((a) => a.status === 'No BP').length}</div>
          <div className="stat-caption">Trading without a permit on file</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Approved (This Mo.)</span></div>
          <div className="stat-value">{approvedApplicants}</div>
          <div className="stat-caption">{applicants.filter(a => a.status === 'Rejected').length} Rejected, {applicants.length} Total</div>
        </div>
      </div>
      <div className="panel">
        <div className="filter-row">
          <select className="filter-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}><option value="">All Statuses</option><option value="Pending Review">Pending Review</option><option value="Incomplete">Incomplete</option><option value="No BP">No BP</option><option value="Approved">Approved</option><option value="Rejected">Rejected</option></select>
          <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total}</span>
        </div>
        <div className="table-wrap">
          <table className="data-table"><thead><tr><th>Applicant Name</th><th>Stall</th><th>Date Applied</th><th>Requirements</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {paged.items.map((a, i) => {
                const done = submittedCount(a);
                return (
                  <tr key={a.id}>
                    <td><div className="applicant-cell"><div className={`avatar-initials ${getAvatarColor(i)}${a.photo ? ' has-photo' : ''}`}>{a.photo ? <img src={a.photo} alt="" /> : getInitials(a.name)}</div><div className="applicant-info"><div className="name">{a.name}</div><div className="phone">{formatPhone(a.phone)}</div></div></div></td><td className="no-wrap">{a.stallId || '—'}</td>
                    <td>{a.dateApplied}</td>
                    <td>
                      <div className="req-marks" title={REQUIREMENTS.map((r) => `${a.requirements.includes(r) ? '✓' : '✗'} ${r}`).join('\n')}>
                        {REQUIREMENTS.map((r) => (
                          <span key={r} className={`material-symbols-outlined req-mark ${a.requirements.includes(r) ? 'done' : 'missing'}`}>
                            {a.requirements.includes(r) ? 'check_circle' : 'radio_button_unchecked'}
                          </span>
                        ))}
                        <span className={`req-text${done === REQUIREMENTS.length ? ' complete' : ''}`}>{done}/{REQUIREMENTS.length}</span>
                      </div>
                    </td>
                    <td><StatusBadge status={a.status} /></td>
                    <td><div className="row-actions"><button type="button" className="row-icon-btn" title="View details" aria-label="View details" onClick={() => onView(a)}><span className="material-symbols-outlined">visibility</span></button><button type="button" className="row-icon-btn edit" title="Review applicant" aria-label="Review applicant" onClick={() => onEdit(a)}><span className="material-symbols-outlined">edit</span></button><button type="button" className="row-icon-btn danger" title="Delete applicant" aria-label="Delete applicant" onClick={() => onDelete(a)}><span className="material-symbols-outlined">delete</span></button></div></td>
                  </tr>
                );
              })}
              {paged.items.length === 0 && <tr><td colSpan={6}><div className="empty-state"><span className="material-symbols-outlined">person_search</span>No applicants match the current filters.</div></td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
    </>
  );
}

function EarningsFigure({ label, value, basis, tone }: { label: string; value: string; basis: string; tone?: string }) {
  return (
    <div className="earnings-figure">
      <span className="earnings-figure-label">{label}</span>
      <strong className={`earnings-figure-value${tone ? ` ${tone}` : ''}`}>{value}</strong>
      <span className="earnings-figure-basis">{basis}</span>
    </div>
  );
}

/* ============================================================
   Tenant Records Page
   ============================================================ */

export function TenantRecordsPage({ tenants, stalls, ended, violations, search, onAdd, onView, onDelete, onSetRentPaid, onPrintList, onPrintCollections }: { tenants: Tenant[]; stalls: Stall[]; ended: EndedTenancy[]; violations: Violation[]; search: string; onAdd: () => void; onView: (t: Tenant) => void; onDelete: (t: Tenant) => void; onSetRentPaid: (tenantId: string, period: string, paid: boolean) => void; onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void; onPrintCollections?: (section: string) => void; }) {
  /* Open violations per person, flagged beside the name so they are seen
     without opening the record. */
  const openViolations = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of violations) if (v.status === 'Open') { const key = partyKey(v.tenant); if (key) counts.set(key, (counts.get(key) ?? 0) + 1); }
    return counts;
  }, [violations]);
  const printList = () => onPrintList(
    sectionFilter || 'All Sections',
    `Tenant register · rent for ${formatPeriodShort(period)}${search ? ` · matching “${search}”` : ''}`,
    ['Name', 'Stall ID', 'Section', 'Monthly Rent', `Rent ${formatPeriodShort(period)}`, 'Collected', 'Discount', 'LCA', 'BP'],
    filtered.map((t) => {
      const payment = rentPaymentFor(t, period);
      return [
        registerName(t.name), t.stallId, t.section, money(t.rent), rentStatusOf(t, period),
        payment ? money(payment.amount) : '—',
        payment && payment.discount > 0 ? `−${money(payment.discount)}` : '—',
        stallOf(t)?.lca ? '✓' : '—',
        stallOf(t)?.permit === 'With BP' ? '✓' : '—',
      ];
    }),
  );
  const [sectionFilter, setSectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [rentFilter, setRentFilter] = useState('');
  const [checkFilter, setCheckFilter] = useState('');
  const stallById = useMemo(() => new Map(stalls.map((s) => [s.id, s])), [stalls]);
  const stallOf = (t: Tenant) => stallById.get(t.stallId);
  /* Rent is recorded a month at a time. The register opens on the current
     month; the picker is how a payment is entered against an earlier one. */
  const [period, setPeriod] = useState(currentPeriod);
  const [page, setPage] = useState(1);

  const activeCount = tenants.filter(t => t.status === 'Active').length;
  const expiringCount = tenants.filter(t => t.status === 'Expiring Soon').length;
  /* How many tenants' stalls have the LCA and the BP ticked. */
  const lcaCount = tenants.filter((t) => stallById.get(t.stallId)?.lca).length;
  const bpCount = tenants.filter((t) => stallById.get(t.stallId)?.permit === 'With BP').length;
  const monthlyRent = tenants.reduce((s, t) => s + t.rent, 0);
  const roll = useMemo(() => rentRollFor(tenants, period), [tenants, period]);

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => tenants.filter((t) => {
    if (sectionFilter && t.section !== sectionFilter) return false;
    if (statusFilter && t.status !== statusFilter) return false;
    if (checkFilter) {
      const st = stallById.get(t.stallId);
      if (checkFilter === 'lca' && !st?.lca) return false;
      if (checkFilter === 'no-lca' && st?.lca) return false;
      if (checkFilter === 'bp' && st?.permit !== 'With BP') return false;
      if (checkFilter === 'no-bp' && st?.permit === 'With BP') return false;
    }
    if (rentFilter) {
      const rent = rentStatusOf(t, period);
      // "Unpaid" covers everything not settled, overdue months included.
      if (rentFilter === 'Paid' && rent !== 'Paid') return false;
      if (rentFilter === 'Unpaid' && rent !== 'Unpaid' && rent !== 'Overdue') return false;
      if (rentFilter === 'Overdue' && rent !== 'Overdue') return false;
    }
    if (search) { const q = search.toLowerCase(); if (!t.name.toLowerCase().includes(q) && !registerName(t.name).toLowerCase().includes(q) && !t.stallId.toLowerCase().includes(q) && !t.section.toLowerCase().includes(q) && !t.keepers.some((k) => k.name.toLowerCase().includes(q))) return false; }
    return true;
    /* In the directory's numbering, whenever a tenant was added. */
  }).sort((a, b) => compareStallNumbers(a.stallId, b.stallId)), [tenants, sectionFilter, statusFilter, checkFilter, rentFilter, period, search, stallById]);

  const paged = paginate(filtered, page);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Tenant Records</h2><p className="page-subtitle">View and manage all tenant information and lease details.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={() => { setSectionFilter(''); setStatusFilter(''); setRentFilter(''); setCheckFilter(''); }}><span className="material-symbols-outlined">tune</span>Clear Filters</button>
          <button className="btn-outline" disabled={filtered.length === 0} title={filtered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button>
          {onPrintCollections && <button className="btn-outline" title="Print the rent collected between two dates: each tenant, the month paid, the date paid and the total, with signatories" onClick={() => onPrintCollections(sectionFilter)}><span className="material-symbols-outlined">receipt_long</span>Collection Report</button>}
          <button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>New Tenant</button>
        </div>
      </div>
      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Tenants</span><span className="material-symbols-outlined stat-icon primary">groups</span></div>
          <div className="stat-value">{tenants.length}</div>
          <div className="stat-caption">{activeCount} Active, {expiringCount} Expiring</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Active</span><span className="material-symbols-outlined stat-icon success">check_circle</span></div>
          <div className="stat-value success">{activeCount}</div>
          <div className="stat-caption">{percent(ratio(activeCount, tenants.length))} of all tenants</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">LCA · BP</span><span className="material-symbols-outlined stat-icon primary">check_box</span></div>
          <div className="stat-value">{lcaCount}</div>
          <div className="stat-caption">{lcaCount} of {tenants.length} with LCA signed · {bpCount} with BP</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Monthly Revenue</span><span className="material-symbols-outlined stat-icon primary">payments</span></div>
          <div className="stat-value">{moneyShort(monthlyRent)}</div>
          <div className="stat-caption">{money(Math.round(monthlyRent / Math.max(tenants.length, 1)))} average rent</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Rent Collected</span><span className={`material-symbols-outlined stat-icon ${roll.overdueCount > 0 ? 'danger' : 'success'}`}>account_balance_wallet</span></div>
          <div className={`stat-value${roll.overdueCount > 0 ? ' danger' : ''}`}>{moneyShort(roll.collected)}</div>
          <div className="stat-caption">{formatPeriodShort(period)} · {roll.paidCount} paid, {roll.overdueCount} overdue</div>
          <div className="stat-progress"><div className="stat-progress-fill" style={{ width: `${ratio(roll.collected, roll.due)}%` }} /></div>
        </div>
      </div>
      <div className="panel">
        <div className="filter-row">
          <select className="filter-select" value={sectionFilter} onChange={(e) => { setSectionFilter(e.target.value); setPage(1); }}><option value="">All Sections</option>{sectionsIn(tenants).map(s => <option key={s} value={s}>{s}</option>)}</select>
          <select className="filter-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}><option value="">All Statuses</option><option value="Active">Active</option><option value="Expiring Soon">Expiring Soon</option></select>
          <select className="filter-select" value={checkFilter} onChange={(e) => { setCheckFilter(e.target.value); setPage(1); }}><option value="">All LCA &amp; BP</option><option value="lca">With LCA</option><option value="no-lca">No LCA</option><option value="bp">With BP</option><option value="no-bp">No BP</option></select>
          <select className="filter-select" value={rentFilter} onChange={(e) => { setRentFilter(e.target.value); setPage(1); }}><option value="">All Rent</option><option value="Paid">Rent Paid</option><option value="Unpaid">Rent Unpaid</option><option value="Overdue">Rent Overdue</option></select>
          <label className="filter-month">
            <span>Rent month</span>
            <input type="month" value={period} onChange={(e) => { setPeriod(e.target.value || currentPeriod()); setPage(1); }} />
          </label>
          <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total} tenants</span>
        </div>
        <div className="table-wrap">
          <table className="data-table"><thead><tr><th>Name</th><th>Stall ID</th><th>Section</th><th>Monthly Rent</th><th>Rent — {formatPeriodShort(period)}</th><th className="check-col">LCA</th><th className="check-col">BP</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              {paged.items.map((t) => {
                const rentStatus = rentStatusOf(t, period);
                const paid = rentStatus === 'Paid';
                const payment = rentPaymentFor(t, period);
                const late = rentDaysLate(t, period);
                const quote = rentQuoteToday(t, period);
                const noRent = rentStatus === 'No Rent Set';
                const rentTitle = noRent ? `No monthly rent is set for ${t.stallId} — set one on the tenant record to start billing`
                  : paid
                  ? `Paid ${payment?.paidOn ? formatIsoDate(payment.paidOn) : 'on an unrecorded date'}${payment && payment.discount > 0 ? ` — ${money(payment.amount)} after a ${money(payment.discount)} early-payment discount` : ''} — tick to undo`
                  : `Falls due ${formatIsoDate(rentDueIso(t, period))}${late > 0 ? ` · ${late} day${late === 1 ? '' : 's'} past due` : ''}${quote.early ? ` · pays ${money(quote.payable)} today with the ${EARLY_RENT_DISCOUNT_PCT}% early discount` : ''} — tick once collected`;
                const openCount = openViolations.get(partyKey(t.name)) ?? 0;
                return (
                  <tr key={t.id}>
                    <td className="no-wrap">
                      <strong>{registerName(t.name)}</strong>
                      {openCount > 0 && (
                        <span className="violation-flag" title={`${openCount} open violation${openCount === 1 ? '' : 's'} — open the record to see ${openCount === 1 ? 'it' : 'them'}`}>
                          <span className="material-symbols-outlined" aria-hidden="true">gavel</span>{openCount} open
                        </span>
                      )}
                    </td>
                    <td className="no-wrap">{t.stallId}</td>
                    <td className="no-wrap">{t.section}</td>
                    <td>{money(t.rent)}</td>
                    <td>
                      <label className="rent-toggle" title={rentTitle}>
                        <input type="checkbox" checked={paid} disabled={noRent} onChange={(e) => onSetRentPaid(t.id, period, e.target.checked)} aria-label={`Rent paid for ${formatPeriod(period)} by ${t.name}`} />
                        <RentStatusBadge status={rentStatus} />
                      </label>
                      {paid && payment && payment.discount > 0 && (
                        <span className="rent-discount-tag" title={`${money(t.rent)} less ${EARLY_RENT_DISCOUNT_PCT}% for paying on or before the due date`}>
                          −{money(payment.discount)} early
                        </span>
                      )}
                      {!paid && quote.early && quote.discount > 0 && (
                        <span className="rent-discount-tag muted" title={`Settled on or before ${formatIsoDate(rentDueIso(t, period))}, this month costs ${money(quote.payable)}`}>
                          {money(quote.payable)} if paid today
                        </span>
                      )}
                    </td>
                    <td className="check-col">{stallOf(t) ? <Tick on={!!stallOf(t)?.lca} /> : '—'}</td>
                    <td className="check-col">{stallOf(t) ? <Tick on={stallOf(t)?.permit === 'With BP'} unknown={stallOf(t)?.permit === 'Not Recorded'} /> : '—'}</td>
                    <td><TenantStatusBadge status={t.status} /></td>
                    <td><div className="row-actions"><button type="button" className="row-icon-btn" title="View details" aria-label="View details" onClick={() => onView(t)}><span className="material-symbols-outlined">visibility</span></button><button type="button" className="row-icon-btn danger" title="Remove tenant" aria-label="Remove tenant" onClick={() => onDelete(t)}><span className="material-symbols-outlined">delete</span></button></div></td>
                  </tr>
                );
              })}
              {paged.items.length === 0 && <tr><td colSpan={9}><div className="empty-state"><span className="material-symbols-outlined">groups</span>No tenants match the current filters.</div></td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
      {ended.length > 0 && (
        <details className="panel ended-tenancies">
          <summary>
            <span className="material-symbols-outlined" aria-hidden="true">history</span>
            <span>Ended tenancies <b>{ended.length}</b></span>
            <small>Tenants removed or whose stall was released, kept with their rent payments so past collections never change.</small>
          </summary>
          <div className="table-wrap">
            <table className="data-table"><thead><tr><th>Name</th><th>Stall ID</th><th>Section</th><th>Ended</th><th>Reason</th><th>Ended by</th><th>Months paid</th><th>Rent collected</th></tr></thead>
              <tbody>
                {[...ended].reverse().map((t) => (
                  <tr key={t.id}>
                    <td className="no-wrap"><strong>{registerName(t.name)}</strong></td>
                    <td className="no-wrap">{t.stallId}</td>
                    <td className="no-wrap">{t.section}</td>
                    <td className="no-wrap">{t.endedOn ? formatIsoDate(t.endedOn) : '—'}</td>
                    <td>{t.endReason || '—'}</td>
                    <td className="no-wrap">{t.endedBy || '—'}</td>
                    <td>{Object.keys(t.rentPayments).length}</td>
                    <td>{money(rentTotalPaid(t))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}

/* ============================================================
   Utility Billing Page — electricity & water calculator + records
   ============================================================ */

function UtilityBillingPage({ bills, tenants, stalls, search, waterRates, onSaveWaterRates, onAdd, onView, onToggleStatus, onDelete, onPrint, onPrintBatch, onRecordMeter, onExport, onPrintList }: {
  bills: UtilityBill[]; tenants: Tenant[]; stalls: Stall[]; search: string;
  waterRates: WaterRate[]; onSaveWaterRates: (rates: WaterRate[]) => void;
  onAdd: (b: UtilityBill) => void; onView: (b: UtilityBill) => void;
  /* Left out for staff: only an administrator may delete a bill. */
  onToggleStatus: (id: string) => void; onDelete?: (b: UtilityBill) => void;
  onPrint: (b: UtilityBill) => void;
  onPrintBatch: (bills: UtilityBill[]) => void;
  onRecordMeter: (tenantId: string, type: UtilityType, meterNumber: string) => void;
  onExport: () => void;
  onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void;
}) {
  const printList = () => onPrintList(
    'Utility Billing',
    `${typeFilter || 'Electricity and water'} · ${statusFilter || 'All statuses'}${search ? ` · matching “${search}”` : ''}`,
    ['Bill ID', 'Type', 'Stall', 'Tenant', 'Amount', 'Due', 'Status'],
    filtered.map((b) => [b.id, b.type, b.stallId, b.tenantName || '—', money(b.amount), formatIsoDate(b.dueDate), isOverdue(b) ? 'Overdue' : b.status]),
  );
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => bills.filter((b) => {
    if (typeFilter && b.type !== typeFilter) return false;
    if (statusFilter === 'Overdue') { if (!isOverdue(b)) return false; }
    else if (statusFilter && b.status !== statusFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!b.id.toLowerCase().includes(q) && !b.stallId.toLowerCase().includes(q) && !b.tenantName.toLowerCase().includes(q) && !billPeriodText(b).toLowerCase().includes(q)) return false;
    }
    return true;
  }), [bills, typeFilter, statusFilter, search]);

  const paged = paginate(filtered, page);

  /* Bills ticked for a batch print, held by id so the set survives paging and
     refiltering. Ids that fall out of the records entirely are dropped when
     the batch is built, so a deleted bill can never reach the printer. */
  const [selected, setSelected] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedBills = useMemo(
    () => selected.map((id) => bills.find((b) => b.id === id)).filter((b): b is UtilityBill => !!b),
    [selected, bills],
  );

  const toggleOne = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /* The header box acts on the rows in view, which is what the officer can
     actually see — not the whole filtered set behind the pagination. */
  const pageIds = paged.items.map((b) => b.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedSet.has(id));
  const togglePage = () =>
    setSelected((prev) => (allOnPageSelected
      ? prev.filter((id) => !pageIds.includes(id))
      : [...prev, ...pageIds.filter((id) => !prev.includes(id))]));

  const totals = useMemo(() => {
    const period = currentPeriod();
    return {
      billed: bills.reduce((s, b) => s + b.amount, 0),
      thisMonth: bills.filter((b) => b.period === period).reduce((s, b) => s + b.amount, 0),
      electricity: bills.filter((b) => b.type === 'Electricity').reduce((s, b) => s + b.amount, 0),
      water: bills.filter((b) => b.type === 'Water').reduce((s, b) => s + b.amount, 0),
      unpaid: bills.filter((b) => b.status === 'Unpaid').reduce((s, b) => s + b.amount, 0),
      unpaidCount: bills.filter((b) => b.status === 'Unpaid').length,
      paidCount: bills.filter((b) => b.status === 'Paid').length,
      overdueCount: bills.filter(isOverdue).length,
      kwh: bills.filter((b) => b.type === 'Electricity').reduce((s, b) => s + b.consumption, 0),
      cubic: bills.filter((b) => b.type === 'Water').reduce((s, b) => s + b.consumption, 0),
    };
  }, [bills]);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Utility Billing</h2><p className="page-subtitle">Compute electricity and water charges and post them to a stall or tenant record.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={() => { setTypeFilter(''); setStatusFilter(''); }}><span className="material-symbols-outlined">tune</span>Clear Filters</button>
          <button className="btn-outline" disabled={filtered.length === 0} title={filtered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button>
          <button className="btn-outline" onClick={onExport}><span className="material-symbols-outlined">download</span>Export CSV</button>
        </div>
      </div>

      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Billed</span><span className="material-symbols-outlined stat-icon primary">receipt_long</span></div>
          <div className="stat-value">{moneyShort(totals.billed)}</div>
          <div className="stat-caption">{bills.length} bill{bills.length === 1 ? '' : 's'} on record, {totals.paidCount} Paid</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Electricity</span><span className="material-symbols-outlined stat-icon warning">bolt</span></div>
          <div className="stat-value">{moneyShort(totals.electricity)}</div>
          <div className="stat-caption">{totals.kwh.toLocaleString()} {UTILITY_PRESETS.Electricity.unit} billed</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Water</span><span className="material-symbols-outlined stat-icon primary">water_drop</span></div>
          <div className="stat-value">{moneyShort(totals.water)}</div>
          <div className="stat-caption">{totals.cubic.toLocaleString()} {UTILITY_PRESETS.Water.unit} billed</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Outstanding</span><span className="material-symbols-outlined stat-icon danger">payments</span></div>
          <div className="stat-value danger">{moneyShort(totals.unpaid)}</div>
          <div className="stat-caption">{totals.unpaidCount} Unpaid, {totals.overdueCount} Overdue</div>
        </div>
      </div>

      <BillCalculator bills={bills} tenants={tenants} stalls={stalls} waterRates={waterRates} onSaveWaterRates={onSaveWaterRates} onAdd={onAdd} onPrint={onPrint} onRecordMeter={onRecordMeter} />

      <div className="panel" style={{ marginTop: '20px' }}>
        <div className="panel-header"><h3 className="panel-title">Billing Records</h3></div>
        <div className="filter-row">
          <select className="filter-select" value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}><option value="">All Utilities</option>{UTILITY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
          <select className="filter-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}><option value="">All Statuses</option><option value="Unpaid">Unpaid</option><option value="Paid">Paid</option><option value="Overdue">Overdue</option></select>
          <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total} bills</span>
        </div>

        {/* Only appears once something is ticked, so the table is unchanged
            for the ordinary one-bill-at-a-time way of working. */}
        {selectedBills.length > 0 && (
          <div className="batch-bar">
            <span className="batch-count">
              <span className="material-symbols-outlined">checklist</span>
              {selectedBills.length} bill{selectedBills.length === 1 ? '' : 's'} selected
              <span className="batch-sheets">· {Math.ceil(selectedBills.length / RECEIPTS_PER_SHEET)} A4 sheet{Math.ceil(selectedBills.length / RECEIPTS_PER_SHEET) === 1 ? '' : 's'}, {RECEIPTS_PER_SHEET} receipts to a sheet</span>
            </span>
            <div className="batch-actions">
              <button type="button" className="btn-outline" onClick={() => setSelected([])}>Clear Selection</button>
              <button type="button" className="btn-primary" onClick={() => onPrintBatch(selectedBills)}>
                <span className="material-symbols-outlined">print</span>Print {selectedBills.length} Receipt{selectedBills.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        )}

        <div className="table-wrap">
          <table className="data-table">
            <thead><tr>
              <th className="check-col">
                <input
                  type="checkbox"
                  aria-label={allOnPageSelected ? 'Clear selection on this page' : 'Select every bill on this page'}
                  checked={allOnPageSelected}
                  disabled={pageIds.length === 0}
                  onChange={togglePage}
                />
              </th>
              <th>Bill ID</th><th>Utility</th><th>Stall No.</th><th>Meter No.</th><th>Tenant</th><th>Period</th><th>Consumption</th><th>Amount</th><th>Status</th><th>Action</th>
            </tr></thead>
            <tbody>
              {paged.items.map((b) => (
                <tr key={b.id} className={selectedSet.has(b.id) ? 'row-selected' : undefined}>
                  <td className="check-col">
                    <input
                      type="checkbox"
                      aria-label={`Select bill ${b.id} for printing`}
                      checked={selectedSet.has(b.id)}
                      onChange={() => toggleOne(b.id)}
                    />
                  </td>
                  <td><strong>{b.id}</strong></td>
                  <td><span className={`utility-tag ${b.type.toLowerCase()}`}><span className="material-symbols-outlined">{UTILITY_PRESETS[b.type].icon}</span>{b.type}</span></td>
                  <td><strong>{b.stallId}</strong></td>
                  <td className={b.meterNumber ? '' : 'tenant-cell'}>{b.meterNumber || 'Not on record'}</td>
                  <td className={b.tenantName ? '' : 'tenant-cell'}>{b.tenantName || 'Unassigned'}</td>
                  <td>{billPeriodText(b)}</td>
                  <td>{b.consumption.toLocaleString()} {UTILITY_PRESETS[b.type].unit}</td>
                  <td><strong>{money(b.amount)}</strong></td>
                  <td><BillStatusBadge bill={b} /></td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="row-icon-btn" title="View bill" aria-label="View bill" onClick={() => onView(b)}><span className="material-symbols-outlined">visibility</span></button>
                      <button type="button" className="row-icon-btn" title={b.status === 'Paid' ? 'Mark unpaid' : 'Mark paid'} aria-label={b.status === 'Paid' ? 'Mark unpaid' : 'Mark paid'} onClick={() => onToggleStatus(b.id)}><span className="material-symbols-outlined">{b.status === 'Paid' ? 'undo' : 'check_circle'}</span></button>
                      <button type="button" className="row-icon-btn" title="Print receipt" aria-label="Print receipt" onClick={() => onPrint(b)}><span className="material-symbols-outlined">print</span></button>
                      {onDelete && <button type="button" className="row-icon-btn danger" title="Delete bill" aria-label="Delete bill" onClick={() => onDelete(b)}><span className="material-symbols-outlined">delete</span></button>}
                    </div>
                  </td>
                </tr>
              ))}
              {paged.items.length === 0 && <tr><td colSpan={11}><div className="empty-state"><span className="material-symbols-outlined">receipt_long</span>No utility bills match the current filters.</div></td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
    </>
  );
}

function BillCalculator({ bills, tenants, stalls, waterRates, onSaveWaterRates, onAdd, onPrint, onRecordMeter }: {
  bills: UtilityBill[]; tenants: Tenant[]; stalls: Stall[];
  waterRates: WaterRate[]; onSaveWaterRates: (rates: WaterRate[]) => void;
  onAdd: (b: UtilityBill) => void; onPrint: (b: UtilityBill) => void;
  onRecordMeter: (tenantId: string, type: UtilityType, meterNumber: string) => void;
}) {
  const [type, setType] = useState<UtilityType>('Electricity');
  const [stallId, setStallId] = useState('');
  const [tenantId, setTenantId] = useState('');
  /* Filled with the stall's tenant on choosing the stall, and free to change
     after — the bill may be made out to a stallkeeper or to a new name before
     the tenant record catches up. The bill still belongs to the stall's
     tenancy (`tenantId`); this is only the name it is made out to. */
  const [billedTo, setBilledTo] = useState('');
  const [meterNumber, setMeterNumber] = useState('');
  /* The period is read to the day. It still belongs to the month its end date
     falls in, which is what groups and de-duplicates bills. */
  const [periodStart, setPeriodStart] = useState(() => monthStartIso(currentPeriod()));
  const [periodEnd, setPeriodEnd] = useState(() => monthEndIso(currentPeriod()));
  const period = periodOf(periodEnd);

  const applyPeriodEnd = (next: string) => {
    setPeriodEnd(next);
    if (!dueTouched && next) setDueDate(isoPlusDays(next, 15));
    setError('');
  };
  const [previous, setPrevious] = useState('');
  const [current, setCurrent] = useState('');
  const [rate, setRate] = useState(String(UTILITY_PRESETS.Electricity.rate));
  /* The water tiers as typed, starting from the rates on file. Editing them
     changes this bill; "Keep these rates" files them for every bill after. */
  const ratesOnFile = useMemo(() => Object.fromEntries(waterRates.map((r) => [r.id, String(r.rate)])) as Record<WaterRateId, string>, [waterRates]);
  const [tierInput, setTierInput] = useState<Record<WaterRateId, string>>(ratesOnFile);
  useEffect(() => { setTierInput(ratesOnFile); }, [ratesOnFile]);
  /* The bill falls due after the period it covers. Moving the period end drags
     the due date with it, until the officer sets one of their own. */
  const [dueDate, setDueDate] = useState(() => isoPlusDays(monthEndIso(currentPeriod()), 15));
  const [dueTouched, setDueTouched] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [duplicatePrompt, setDuplicatePrompt] = useState<UtilityBill | null>(null);

  const preset = UTILITY_PRESETS[type];

  const stallOptions = useMemo(() => {
    const ids = new Set<string>();
    stalls.forEach((s) => ids.add(s.id));
    tenants.forEach((t) => { if (t.stallId && t.stallId !== '—') ids.add(t.stallId); });
    return Array.from(ids).sort(compareStallNumbers);
  }, [stalls, tenants]);

  const tenantForStall = useCallback((sid: string) => tenants.find((t) => t.stallId === sid), [tenants]);
  const stallChoices = useMemo(() => stallOptions.map((sid) => {
    const t = tenantForStall(sid);
    return { value: sid, label: `${sid} — ${t ? t.name : 'vacant'}`, hint: stalls.find((st) => st.id === sid)?.section };
  }), [stallOptions, tenantForStall, stalls]);

  const selectedTenant = tenants.find((t) => t.id === tenantId);
  const section = useMemo(() => {
    if (selectedTenant) return selectedTenant.section;
    return stalls.find((s) => s.id === stallId)?.section ?? '';
  }, [selectedTenant, stalls, stallId]);

  /* Picking a stall, a tenant or a utility refills the two things that are
     already on record for them: the meter serving that tenancy, and the closing
     reading of their last bill of the same utility. Both stay editable. */
  const fillFromRecords = (sid: string, tenant: Tenant | undefined, nextType: UtilityType) => {
    const last = sid ? lastReadingFor(bills, sid, nextType) : null;
    setPrevious(last !== null ? String(last) : '');
    // `||`, not `??`: a tenant with no meter on file holds '', and an empty
    // string has to fall through to the number the last bill was raised against.
    setMeterNumber(tenant?.meters[nextType] || lastMeterFor(bills, sid, nextType));
  };

  const applyType = (next: UtilityType) => {
    setType(next);
    setRate(String(UTILITY_PRESETS[next].rate));
    fillFromRecords(stallId, tenants.find((t) => t.id === tenantId), next);
    setError('');
  };

  const applyStall = (sid: string) => {
    setStallId(sid);
    const t = tenantForStall(sid);
    setTenantId(t ? t.id : '');
    setBilledTo(t ? t.name : '');
    fillFromRecords(sid, t, type);
    setError('');
  };


  /* Where the meter number in the box came from, so nobody has to guess whether
     it was filled in for them or is about to be recorded for the first time. */

  const prevNum = toAmount(previous);
  const currNum = toAmount(current);
  const isWater = type === 'Water';
  const tierRates: WaterRate[] = WATER_TIERS.map((t) => ({ id: t.id, rate: Math.round(toAmount(tierInput[t.id] ?? '') * 100) / 100 }));
  const tiersEdited = tierRates.some((r) => r.rate !== waterRates.find((w) => w.id === r.id)?.rate);
  const tierProblem = WATER_TIERS.some((t) => (tierInput[t.id] ?? '').trim() === '' || isNegative(tierInput[t.id])) ? 'Enter every water rate, zero or more.' : '';
  const flat = computeBill(prevNum, currNum, toAmount(rate));
  const consumption = flat.consumption;
  const water = waterCharge(consumption, tierRates);
  const rateNum = isWater ? tierRates[0].rate : toAmount(rate);
  const amount = isWater ? water.amount : flat.amount;
  const readingsInverted = current !== '' && currNum < prevNum;
  /* A live heads-up, not an enforced figure — the bill is not on record yet,
     so nothing here is what actually prints; it just warns the officer before
     they save or print that the due date they picked has already passed. */
  const wouldBeOverdue = !!dueDate && dueDate < todayIso();
  /* What the surcharge would come to. Worked out whether or not the bill has
     gone late, so the officer can tell the tenant what waits for them; it is
     added to the total only once the due date has actually passed. */
  const previewSurcharge = Math.round(amount * (SURCHARGE_RATES[type] / 100) * 100) / 100;

  const resetForm = () => {
    setCurrent(''); setNotes(''); setError('');
  };

  /* Everything both Save and Print insist on before a bill is worth issuing. */
  const validate = () => {
    if (!stallId) return 'Select the stall number this bill belongs to.';
    if (current === '') return 'Enter the current meter reading.';
    if (isNegative(previous) || isNegative(current)) return 'Meter readings cannot be negative.';
    if (readingsInverted) return 'Current reading cannot be lower than the previous reading.';
    if (isWater && tierProblem) return tierProblem;
    if (!isWater && rateNum <= 0) return 'Rate per unit must be greater than zero.';
    if (!periodStart || !periodEnd) return 'Set the days this billing period covers.';
    if (periodEnd < periodStart) return 'The billing period cannot end before it starts.';
    if (!dueDate) return 'Set the date this bill falls due.';
    return '';
  };

  /* The bill as the form currently reads it, with no ID — it has no number
     until it is on record. */
  const draftBill = (): UtilityBill => {
    const tenant = tenants.find((t) => t.id === tenantId);
    return {
      id: '',
      type,
      stallId,
      tenantId: tenant?.id ?? '',
      tenantName: billedTo.trim() || tenant?.name || '',
      section,
      meterNumber: meterNumber.trim(),
      period,
      periodStart,
      periodEnd,
      previousReading: prevNum,
      currentReading: currNum,
      consumption,
      rate: rateNum,
      amount,
      ...(isWater ? { waterRates: tierRates } : {}),
      status: 'Unpaid',
      dateIssued: todayIso(),
      dueDate,
      notes: notes.trim(),
    };
  };

  const handleSave = () => {
    const problem = validate();
    if (problem) { setError(problem); return; }
    const duplicate = bills.find((b) => b.stallId === stallId && b.type === type && b.period === period);
    if (duplicate) { setDuplicatePrompt(duplicate); return; }
    commitBill();
  };

  const commitBill = () => {
    setDuplicatePrompt(null);
    onAdd({ ...draftBill(), id: nextId('UTL', bills.map((b) => b.id)) });
    // A meter typed in for a tenant who had none on file belongs on the tenant.
    onRecordMeter(tenantId, type, meterNumber);

    setPrevious(String(currNum));
    resetForm();
  };

  /* A receipt carries a bill number only when this exact bill is already on
     record — matched on the stall, utility and month that identify a bill here,
     and on the figures, so an edited form never prints under an old number. */
  const handlePrint = () => {
    const problem = validate();
    if (problem) { setError(problem); return; }
    const onRecord = bills.find((b) =>
      b.stallId === stallId && b.type === type && b.period === period
      && b.previousReading === prevNum && b.currentReading === currNum && b.amount === amount);
    onPrint(onRecord ?? draftBill());
  };

  return (
    <div className="panel calc-panel">
      <div className="panel-header">
        <h3 className="panel-title">Utility Bill Calculator</h3>
        <div className="utility-toggle">
          {UTILITY_TYPES.map((t) => (
            <button key={t} className={`utility-toggle-btn ${t.toLowerCase()}${type === t ? ' active' : ''}`} onClick={() => applyType(t)}>
              <span className="material-symbols-outlined">{UTILITY_PRESETS[t].icon}</span>{t}
            </button>
          ))}
        </div>
      </div>

      <div className="calc-grid">
        <div className="calc-form">
          {/* The stall is the only thing asked for: it already names its tenant,
              and carries the meter and the last reading with it. A separate
              tenant field only invited the two to disagree. */}
          <div className="form-group">
            <label className="form-label" htmlFor="bill-stall">Stall Number *</label>
            <SearchSelect id="bill-stall" value={stallId} options={stallChoices} onChange={applyStall} placeholder="Type a stall number or tenant name" />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="bill-billed-to">Billed To</label>
            <input id="bill-billed-to" className="form-input" list="bill-tenant-names" value={billedTo} disabled={!stallId} placeholder={stallId ? 'Name the bill is made out to' : 'Choose the stall first'} onChange={(e) => { setBilledTo(e.target.value); setError(''); }} aria-describedby="bill-billed-to-hint" />
            <datalist id="bill-tenant-names">{tenants.map((t) => <option key={t.id} value={t.name}>{t.stallId}</option>)}</datalist>
            {stallId && <span id="bill-billed-to-hint" className="form-hint">{selectedTenant && billedTo.trim() && billedTo.trim() !== selectedTenant.name ? `Made out to ${billedTo.trim()}; the bill stays on ${selectedTenant.name}'s record for stall ${stallId}.` : 'Filled in from the stall. Change it if the bill is made out to someone else.'}</span>}
          </div>

          <div className="form-group">
            <label className="form-label">{type} Meter Number</label>
            <input className="form-input" list={type === 'Electricity' ? 'bill-electric-meters' : undefined} value={meterNumber} onChange={(e) => { setMeterNumber(e.target.value); setError(''); }} placeholder={type === 'Electricity' ? 'Serial number on the meter' : 'e.g. WM-2301'} />
            {type === 'Electricity' && <ElectricMeterOptions id="bill-electric-meters" />}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Period Covered — From *</label>
              <input className="form-input" type="date" value={periodStart} onChange={(e) => { setPeriodStart(e.target.value); setError(''); }} />
            </div>
            <div className="form-group">
              <label className="form-label">Period Covered — To *</label>
              <input className="form-input" type="date" min={periodStart} value={periodEnd} onChange={(e) => applyPeriodEnd(e.target.value)} />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label" htmlFor="bill-due-date">Due Date</label>
              <input id="bill-due-date" className="form-input" type="date" value={dueDate} onChange={(e) => { setDueTouched(true); setDueDate(e.target.value); setError(''); }} />
              {dueDate && dueDate < periodEnd && <span className="form-hint">This is before the period ends ({formatIsoDate(periodEnd)}). Keep it if that is intended.</span>}
            </div>
            <div className="form-group">
              <label className="form-label">Whole Month</label>
              <button
                className="btn-outline"
                type="button"
                onClick={() => {
                  setPeriodStart(monthStartIso(period));
                  applyPeriodEnd(monthEndIso(period));
                }}
              >
                <span className="material-symbols-outlined">event_repeat</span>Cover all of {formatPeriod(period)}
              </button>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Previous Reading ({preset.unit})</label>
              <input className="form-input" type="number" min="0" step="any" value={previous} onChange={(e) => { setPrevious(e.target.value); setError(''); }} placeholder="0" />
            </div>
            <div className="form-group">
              <label className="form-label">Current Reading ({preset.unit}) *</label>
              <input className="form-input" type="number" min="0" step="any" value={current} onChange={(e) => { setCurrent(e.target.value); setError(''); }} placeholder="0" />
              {readingsInverted && <span className="form-hint error">Must be at least {prevNum.toLocaleString()}.</span>}
            </div>
          </div>

          {isWater ? (
            <fieldset className="form-group water-tiers">
              <legend className="form-label">Water Rates (₱)</legend>
              <div className="form-row">
                {WATER_TIERS.map((t) => (
                  <div className="form-group" key={t.id}>
                    <label className="form-label" htmlFor={`water-rate-${t.id}`}>{t.flat ? `${t.label} minimum` : `${t.label}, per cu.m`}</label>
                    <input id={`water-rate-${t.id}`} className="form-input" type="number" min="0" step="0.01" value={tierInput[t.id] ?? ''} onChange={(e) => { setTierInput((p) => ({ ...p, [t.id]: e.target.value })); setError(''); }} />
                  </div>
                ))}
              </div>
              <span className="form-hint">
                {tiersEdited
                  ? <>These differ from the rates on file and apply to this bill. <button type="button" className="link-btn" disabled={!!tierProblem} onClick={() => onSaveWaterRates(tierRates)}>Keep these rates for every new water bill</button> · <button type="button" className="link-btn" onClick={() => setTierInput(ratesOnFile)}>Go back to the rates on file</button></>
                  : 'The rates on file. Change any of them here; bills already saved keep the rates they were billed at.'}
              </span>
            </fieldset>
          ) : (
            <div className="form-group">
              <label className="form-label">Rate per {preset.unit} (₱)</label>
              <input className="form-input" type="number" min="0" step="0.01" value={rate} onChange={(e) => { setRate(e.target.value); setError(''); }} />
            </div>
          )}

          <div className="form-group">
            <label className="form-label">Notes</label>
            <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional remarks for this billing period" />
          </div>
        </div>

        <div className="calc-summary">
          <div className={`calc-summary-head ${type.toLowerCase()}`}>
            <span className="material-symbols-outlined">{preset.icon}</span>
            <div>
              <strong>{type} Bill</strong>
              <span>{stallId ? `Stall ${stallId}` : 'No stall selected'}{billedTo.trim() ? ` · ${billedTo.trim()}` : selectedTenant ? ` · ${selectedTenant.name}` : ''}</span>
            </div>
          </div>
          <div className="calc-row"><span>Meter number</span><strong>{meterNumber.trim() || 'Not on record'}</strong></div>
          <div className="calc-row"><span>Period covered</span><strong>{formatPeriodRange(periodStart, periodEnd)}</strong></div>
          <div className="calc-row"><span>Previous reading</span><strong>{prevNum.toLocaleString()} {preset.unit}</strong></div>
          <div className="calc-row"><span>Current reading</span><strong>{currNum.toLocaleString()} {preset.unit}</strong></div>
          <div className="calc-row highlight"><span>Consumption</span><strong>{consumption.toLocaleString()} {preset.unit}</strong></div>
          {isWater ? (
            water.lines.length
              ? water.lines.map((l) => <div className="calc-row" key={l.id}><span>{waterLineText(l)}</span><strong>{money(l.subtotal)}</strong></div>)
              : <div className="calc-row"><span>Same reading — no water used</span><strong>{money(0)}</strong></div>
          ) : (<>
            <div className="calc-row"><span>Rate per {preset.unit}</span><strong>{money(rateNum)}</strong></div>
            <div className="calc-row"><span>{consumption.toLocaleString()} {preset.unit} × {money(rateNum)}</span><strong>{money(amount)}</strong></div>
          </>)}
          {/* The surcharge is always shown, so the tenant can be told what
              lateness costs before it costs it. It joins the total only after
              the due date, and never joins the amount saved to records. */}
          <div className={`calc-row${wouldBeOverdue ? ' warning' : ' muted'}`}>
            <span>Late Surcharge ({SURCHARGE_RATES[type]}%){wouldBeOverdue ? ' — due date already passed' : ` — only if unpaid after ${formatIsoDate(dueDate)}`}</span>
            <strong>{wouldBeOverdue ? '+' : ''}{money(previewSurcharge)}</strong>
          </div>
          <div className="calc-total"><span>{wouldBeOverdue ? 'Total if Printed Today' : 'Total Amount Due'}</span><strong>{money(wouldBeOverdue ? amount + previewSurcharge : amount)}</strong></div>
          <p className="calc-surcharge-note">
            {wouldBeOverdue
              ? `This due date has already passed, so a receipt printed today carries the surcharge automatically. The amount saved to records stays ${money(amount)} — the surcharge applies only to what prints.`
              : `Not applied yet. If this bill is still unpaid after ${formatIsoDate(dueDate)}, a receipt printed from then on carries ${money(previewSurcharge)} on top, bringing it to ${money(amount + previewSurcharge)}. The amount on record stays ${money(amount)}.`}
          </p>
          <div className="calc-row"><span>Due date</span><strong>{formatIsoDate(dueDate)}</strong></div>
          {error && <div className="calc-error"><span className="material-symbols-outlined">error</span>{error}</div>}
          <div className="calc-actions">
            <button className="btn-outline" onClick={() => { setStallId(''); setTenantId(''); setBilledTo(''); setMeterNumber(''); setPrevious(''); setCurrent(''); setNotes(''); setError(''); }}>Clear</button>
            <button className="btn-outline" onClick={handlePrint}><span className="material-symbols-outlined">print</span>Print Receipt</button>
            <button className="btn-primary" onClick={handleSave}><span className="material-symbols-outlined">save</span>Save to Records</button>
          </div>
        </div>
      </div>

      {duplicatePrompt && (
        <ConfirmDialog
          icon="content_copy" iconStyle="warning"
          title="A bill already exists for this period"
          description={`Stall ${stallId} already has ${type === 'Electricity' ? 'an' : 'a'} ${type.toLowerCase()} bill for ${formatPeriod(period)} (${duplicatePrompt.id}, ${money(duplicatePrompt.amount)}). Issue another one anyway?`}
          confirmLabel="Issue Anyway"
          onConfirm={commitBill}
          onCancel={() => setDuplicatePrompt(null)}
        />
      )}
    </div>
  );
}

/* ============================================================
   Violations Page — the register of citations issued to tenants
   ============================================================ */

function ViolationsPage({ violations, search, onAdd, onView, onEdit, onDelete, onExport, onPrintList }: {
  violations: Violation[]; search: string;
  onAdd: () => void; onView: (v: Violation) => void; onEdit: (v: Violation) => void;
  onDelete: (v: Violation) => void; onExport: () => void;
  onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void;
}) {
  const printList = () => onPrintList(
    'Violations',
    `${statusFilter || 'All statuses'}${search ? ` · matching “${search}”` : ''}`,
    ['Violation ID', 'Tenant', 'Violation', 'Offence', 'Points', 'Status', 'Recorded'],
    ordered.map((v) => [v.id, v.tenant, issueWithCode(v.issue), offenceLabel(v.offence), String(v.points), v.status, v.dateRecorded ? formatIsoDate(v.dateRecorded) : '—']),
  );
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => violations.filter((v) => {
    if (statusFilter && v.status !== statusFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!v.id.toLowerCase().includes(q) && !v.tenant.toLowerCase().includes(q) && !issueWithCode(v.issue).toLowerCase().includes(q) && !v.notes.toLowerCase().includes(q)) return false;
    }
    return true;
  }), [violations, statusFilter, search]);

  const ordered = useMemo(
    () => [...filtered].sort((a, b) =>
      (a.status === b.status ? 0 : a.status === 'Open' ? -1 : 1)
      || (b.dateRecorded || '').localeCompare(a.dateRecorded || '')
      || b.id.localeCompare(a.id)),
    [filtered],
  );

  const paged = paginate(ordered, page);

  const openList = useMemo(() => violations.filter((v) => v.status === 'Open'), [violations]);
  const openPoints = useMemo(() => openList.reduce((s, v) => s + v.points, 0), [openList]);

  const repeatOffenders = useMemo(() => {
    const map = new Map<string, { count: number; points: number }>();
    openList.forEach((v) => {
      const entry = map.get(v.tenant) ?? { count: 0, points: 0 };
      map.set(v.tenant, { count: entry.count + 1, points: entry.points + v.points });
    });
    return [...map.entries()].sort((a, b) => b[1].points - a[1].points || b[1].count - a[1].count).slice(0, 6);
  }, [openList]);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Violations</h2><p className="page-subtitle">Record citations issued to tenants, count the offence, and track each one until the offender is reprimanded.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={() => setStatusFilter('')}><span className="material-symbols-outlined">tune</span>Clear Filter</button>
          <button className="btn-outline" onClick={onExport}><span className="material-symbols-outlined">download</span>Export CSV</button>
          <button className="btn-outline" disabled={ordered.length === 0} title={ordered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button>
          <button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>Record Violation</button>
        </div>
      </div>

      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Total Violations</span><span className="material-symbols-outlined stat-icon">gavel</span></div>
          <div className="stat-value">{violations.length}</div>
          <div className="stat-caption">{openList.length} Open, {violations.length - openList.length} Reprimanded</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Open</span><span className="material-symbols-outlined stat-icon danger">error</span></div>
          <div className="stat-value danger">{openList.length}</div>
          <div className="stat-caption">{percent(ratio(openList.length, violations.length))} of all cases</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Reprimanded</span><span className="material-symbols-outlined stat-icon success">check_circle</span></div>
          <div className="stat-value success">{violations.length - openList.length}</div>
          <div className="stat-caption">{percent(ratio(violations.length - openList.length, violations.length))} of all cases</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Open Demerit Points</span><span className="material-symbols-outlined stat-icon warning">warning</span></div>
          <div className="stat-value">{openPoints}</div>
          <div className="stat-caption">Across {openList.length} open case{openList.length === 1 ? '' : 's'}</div>
        </div>
      </div>

      {repeatOffenders.length > 0 && (
        <div className="panel" style={{ marginBottom: '20px' }}>
          <div className="panel-header"><h3 className="panel-title">Open Points by Tenant</h3></div>
          <div className="analytics-stats">
            {repeatOffenders.map(([tenant, s]) => (
              <div className="stat-pill" key={tenant}><span>{tenant} · {s.count} open</span><strong>{s.points} pt{s.points === 1 ? '' : 's'}</strong></div>
            ))}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="filter-row">
          <select className="filter-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}><option value="">All Statuses</option><option value="Open">Open</option><option value="Reprimanded">Reprimanded</option></select>
          <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total} violations</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Violation ID</th><th>Tenant</th><th>Violation</th><th>Offence</th><th>Points</th><th>Recorded</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {paged.items.map((v) => (
                <tr key={v.id}>
                  <td><strong>{v.id}</strong></td>
                  <td>{v.tenant}</td>
                  <td><ViolationIssue issue={v.issue} /></td>
                  <td className="no-wrap"><span className={`offence-tag offence-${clampOffence(v.offence)}`}>{offenceLabel(v.offence)}</span></td>
                  <td><strong>{v.points}</strong></td>
                  <td>{v.dateRecorded ? formatIsoDate(v.dateRecorded) : '—'}</td>
                  <td><StatusBadge status={v.status} /></td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="row-icon-btn" title="View violation" aria-label="View violation" onClick={() => onView(v)}><span className="material-symbols-outlined">visibility</span></button>
                      <button type="button" className="row-icon-btn edit" title="Edit violation — mark it reprimanded or reopen it here" aria-label="Edit violation" onClick={() => onEdit(v)}><span className="material-symbols-outlined">edit</span></button>
                      <button type="button" className="row-icon-btn danger" title="Delete violation" aria-label="Delete violation" onClick={() => onDelete(v)}><span className="material-symbols-outlined">delete</span></button>
                    </div>
                  </td>
                </tr>
              ))}
              {paged.items.length === 0 && <tr><td colSpan={8}><div className="empty-state"><span className="material-symbols-outlined">gavel</span>{violations.length === 0 ? 'No violations recorded. Use "Record Violation" to cite a tenant.' : 'No violations match the current filters.'}</div></td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
    </>
  );
}

/* The offence picker: the ordinance's list, grouped the way the office prints
   it, with a way out for anything the list does not name. `keepLabel` turns
   the first choice into "— Keep …" for the edit form, where blank keeps. */
function ViolationIssuePicker({ id, value, onChange, keepLabel }: { id: string; value: string; onChange: (v: string) => void; keepLabel?: string }) {
  const [typing, setTyping] = useState(() => !!value && !VIOLATION_CODES.has(value));
  return (<>
    <select
      id={id}
      className="form-select"
      value={typing ? OTHER_OFFENCE : value}
      onChange={(e) => {
        const picked = e.target.value;
        setTyping(picked === OTHER_OFFENCE);
        onChange(picked === OTHER_OFFENCE ? '' : picked);
      }}
    >
      <option value="">{keepLabel ?? '— Choose the violation'}</option>
      {VIOLATION_GROUPS.map((group) => (
        <optgroup key={group.title} label={group.title}>
          {group.items.map((item) => <option key={item.code} value={item.label}>{item.code} · {item.label}</option>)}
        </optgroup>
      ))}
      <option value={OTHER_OFFENCE}>Not on this list — describe it</option>
    </select>
    {typing && (
      <input className="form-input" aria-label="Describe the violation" placeholder={keepLabel ? 'Describe the offence — leave blank to keep the one on record' : 'Describe the offence'} value={value} onChange={(e) => onChange(e.target.value)} autoFocus />
    )}
  </>);
}

/* A citation's offence with its ordinance code in front, when it has one. */
function ViolationIssue({ issue }: { issue: string }) {
  const code = violationCode(issue);
  return <span className="violation-issue">{code && <span className="violation-code">{code}</span>}{issue}</span>;
}

/** Where in the ordinance an offence comes from, in words. */
function violationReference(issue: string) {
  const code = violationCode(issue);
  if (!code) return 'Not on the Section 22/23 list — described by the officer';
  if (code === 'Other') return 'Other (outside Sections 22 and 23)';
  const [section, item] = code.split('-');
  return `Section ${section}, item (${item}) — ${section === '22' ? 'prohibited acts' : 'duties of stallholders'}`;
}

/**
 * One form for both recording and editing a citation — the fields are identical,
 * so splitting them would only duplicate the validation.
 */
function ViolationForm({ violation, existingIds, tenants, violations, onSubmit, onCancel }: {
  violation?: Violation; existingIds: string[]; tenants: Tenant[]; violations: Violation[];
  onSubmit: (v: Violation) => void; onCancel: () => void;
}) {
  const [tenant, setTenant] = useState(violation?.tenant ?? '');
  const [issue, setIssue] = useState(violation?.issue ?? '');
  /* Counted from the register — the party's earlier citations for the same
     offence — until the officer picks one by hand. */
  const [offenceChoice, setOffenceChoice] = useState(violation ? String(violation.offence) : '');
  const counted = nextOffence(violations, tenant, issue, violation?.id);
  const offence = offenceChoice ? Number(offenceChoice) : counted;
  const [points, setPoints] = useState(violation?.points ?? 1);
  const [status, setStatus] = useState<ViolationStatus>(violation?.status ?? 'Open');
  const [dateRecorded, setDateRecorded] = useState(violation?.dateRecorded || todayIso());
  const [dateResolved, setDateResolved] = useState(violation?.dateResolved ?? '');
  const [notes, setNotes] = useState(violation?.notes ?? '');
  const [error, setError] = useState('');

  const applyStatus = (next: ViolationStatus) => {
    setStatus(next);
    setDateResolved(next === 'Reprimanded' ? (dateResolved || todayIso()) : '');
    setError('');
  };

  const handleSubmit = () => {
    if (!tenant.trim()) { setError('Enter the tenant or party being cited.'); return; }
    if (!issue.trim()) { setError('Choose the violation from the list, or pick "Not on this list" and describe it.'); return; }
    if (dateResolved && dateRecorded && dateResolved < dateRecorded) { setError('The reprimand date cannot be earlier than the date recorded.'); return; }
    onSubmit({
      ...(violation ?? {}),
      id: violation?.id ?? nextId('VIO', existingIds),
      tenant: tenant.trim(),
      issue: issue.trim(),
      points,
      status,
      dateRecorded,
      dateResolved: status === 'Reprimanded' ? (dateResolved || todayIso()) : '',
      offence,
      notes: notes.trim(),
    });
  };

  return (
    <div className="form-grid">
      {violation && (
        <div className="form-row">
          <div className="form-group"><label className="form-label">Violation ID</label><input className="form-input" value={violation.id} disabled /></div>
          <div className="form-group"><label className="form-label">Current Status</label><div style={{ paddingTop: '8px' }}><StatusBadge status={violation.status} /></div></div>
        </div>
      )}
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Tenant / Party Cited *</label>
          <input className="form-input" list="violation-tenant-options" placeholder="Choose a tenant or type the name" value={tenant} onChange={(e) => { setTenant(e.target.value); setError(''); }} />
          <datalist id="violation-tenant-options">{tenants.map((t) => <option key={t.id} value={t.name}>{t.stallId}</option>)}</datalist>
        </div>
        <div className="form-group">
          <label className="form-label">Demerit Points</label>
          <input className="form-input" type="number" min="0" step="1" value={points} onChange={(e) => setPoints(toAmount(e.target.value))} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="violation-issue">Violation *</label>
        <ViolationIssuePicker id="violation-issue" value={issue} onChange={(v) => { setIssue(v); setError(''); }} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="violation-offence">Offence</label>
        {/* One option per offence, the counted one marked. Choosing it goes
            back to following the register, so a change of party or violation
            recounts; choosing another holds that offence. */}
        <select id="violation-offence" className="form-select" value={String(offence)} onChange={(e) => setOffenceChoice(Number(e.target.value) === counted ? '' : e.target.value)} aria-describedby="violation-offence-hint">
          {OFFENCES.map((n) => <option key={n} value={n}>{offenceLabel(n)}{n === counted ? ' — counted from the register' : ''}</option>)}
        </select>
        <span id="violation-offence-hint" className="form-hint">
          {tenant.trim() && issue
            ? counted > 1 ? `${tenant.trim()} has ${counted - 1} earlier citation${counted === 2 ? '' : 's'} for this offence on record.` : `No earlier citation of ${tenant.trim()} for this offence is on record.`
            : 'Choose the party and the violation, and the offence is counted for you.'}
        </span>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Status</label>
          <select className="form-select" value={status} onChange={(e) => applyStatus(e.target.value as ViolationStatus)}><option value="Open">Open</option><option value="Reprimanded">Reprimanded</option></select>
        </div>
        <div className="form-group">
          <label className="form-label">Date Recorded</label>
          <input className="form-input" type="date" value={dateRecorded} onChange={(e) => { setDateRecorded(e.target.value); setError(''); }} />
        </div>
      </div>
      {status === 'Reprimanded' && (
        <div className="form-group">
          <label className="form-label">Date Reprimanded</label>
          <input className="form-input" type="date" value={dateResolved} onChange={(e) => { setDateResolved(e.target.value); setError(''); }} />
        </div>
      )}
      <div className="form-group">
        <label className="form-label">Notes</label>
        <textarea className="form-textarea" placeholder="What was observed, what action was taken..." value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={handleSubmit}>{violation ? 'Save Changes' : 'Record Violation'}</button>
      </div>
    </div>
  );
}

function ViolationEditForm({ violation, current, tenants, onSave, onClose }: {
  violation: Violation; current: Violation; tenants: Tenant[];
  onSave: (v: Violation, opts?: SaveOpts, previous?: Violation) => void; onClose: () => void;
}) {
  // Blank draft — anything left blank keeps what the citation already has.
  const [tenant, setTenant] = useState('');
  const [issue, setIssue] = useState('');
  const [points, setPoints] = useState('');
  const [status, setStatus] = useState<'' | ViolationStatus>('');
  const [dateRecorded, setDateRecorded] = useState('');
  const [dateResolved, setDateResolved] = useState('');
  const [notes, setNotes] = useState('');

  const effectiveStatus: ViolationStatus = status || current.status;
  const [offence, setOffence] = useState('');
  const dirty = !!(tenant.trim() || issue.trim() || points.trim() || status || dateRecorded || dateResolved || offence || notes.trim());

  const merged = (): Violation => {
    const reprimandedOn = dateResolved || current.dateResolved || todayIso();
    return {
      ...current,
      tenant: keepText(tenant, current.tenant),
      issue: keepText(issue, current.issue),
      points: points.trim() ? toAmount(points) : current.points,
      status: effectiveStatus,
      dateRecorded: dateRecorded || current.dateRecorded,
      dateResolved: effectiveStatus === 'Reprimanded' ? reprimandedOn : '',
      offence: offence ? Number(offence) : current.offence,
      notes: keepText(notes, current.notes ?? ''),
    };
  };

  const commit = () => {
    const next = merged();
    if (next.dateResolved && next.dateRecorded && next.dateResolved < next.dateRecorded) {
      return 'The reprimand date cannot be earlier than the date recorded.';
    }
    onSave(next, {}, violation);
    return '';
  };

  const form = useSaveChanges(dirty, commit);
  const edit = <T,>(set: (v: T) => void) => (value: T) => { form.clearError(); set(value); };

  return (
    <div className="form-grid">
      <SaveNote error={form.error} />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Violation ID</label><input className="form-input" value={current.id} disabled /></div>
        <div className="form-group">
          <label className="form-label">Status</label>
          <select className="form-select" value={status} onChange={(e) => edit(setStatus)(e.target.value as ViolationStatus)}>
            <option value="">— Keep {current.status}</option>
            <option value="Open">Open</option><option value="Reprimanded">Reprimanded</option>
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Tenant / Party Cited</label>
          <input className="form-input" list="violation-edit-tenant-options" placeholder={keepHint(current.tenant)} value={tenant} onChange={(e) => edit(setTenant)(e.target.value)} />
          <datalist id="violation-edit-tenant-options">{tenants.map((t) => <option key={t.id} value={t.name}>{t.stallId}</option>)}</datalist>
        </div>
        <div className="form-group">
          <label className="form-label">Demerit Points</label>
          <input className="form-input" type="number" min="0" step="1" placeholder={keepHint(String(current.points))} value={points} onChange={(e) => edit(setPoints)(e.target.value)} />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="violation-edit-issue">Violation</label>
        <ViolationIssuePicker id="violation-edit-issue" value={issue} keepLabel={`— Keep ${issueWithCode(current.issue)}`} onChange={(v) => edit(setIssue)(v)} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="violation-edit-offence">Offence</label>
        <select id="violation-edit-offence" className="form-select" value={offence} onChange={(e) => edit(setOffence)(e.target.value)}>
          <option value="">— Keep {offenceLabel(current.offence)}</option>
          {OFFENCES.map((n) => <option key={n} value={n}>{offenceLabel(n)}</option>)}
        </select>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Date Recorded</label>
          <input className="form-input" type="date" value={dateRecorded} onChange={(e) => edit(setDateRecorded)(e.target.value)} />
        </div>
        {effectiveStatus === 'Reprimanded' && (
          <div className="form-group">
            <label className="form-label">Date Reprimanded</label>
            <input className="form-input" type="date" value={dateResolved} onChange={(e) => edit(setDateResolved)(e.target.value)} />
          </div>
        )}
      </div>
      <div className="form-group">
        <label className="form-label">Notes</label>
        <textarea className="form-textarea" placeholder={keepHint(current.notes)} value={notes} onChange={(e) => edit(setNotes)(e.target.value)} />
      </div>
      <EditActions dirty={dirty} onSave={form.save} onCancel={onClose} />
    </div>
  );
}

/* ============================================================
   Analytics Page
   ============================================================ */

/* The analytics module is presented as an official operations report: a
   masthead, numbered sections, and figures set in tables rather than in
   decorative cards, so it can be read — or printed — as a document. */

function ReportSection({ index, title, summary, action, children }: {
  index: string; title: string; summary: string; action?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="report-section">
      <header className="report-section-head">
        <span className="report-index">{index}</span>
        <div className="report-section-title">
          <h3>{title}</h3>
          <p>{summary}</p>
        </div>
        {action && <div className="report-section-action">{action}</div>}
      </header>
      {children}
    </section>
  );
}

function ReportFigure({ label, value, basis, tone, meter }: {
  label: string; value: string; basis: string; tone?: string; meter?: number;
}) {
  return (
    <div className="report-figure">
      <span className="report-figure-label">{label}</span>
      <strong className={`report-figure-value${tone ? ` ${tone}` : ''}`}>{value}</strong>
      <span className="report-figure-basis">{basis}</span>
      {typeof meter === 'number' && (
        <div className="report-meter">
          <div className={`report-meter-fill${tone ? ` ${tone}` : ''}`} style={{ width: `${Math.min(100, Math.max(0, meter))}%` }} />
        </div>
      )}
    </div>
  );
}

/* Proportion cell — the rule carries the comparison, the figure carries the
   precision, so a column of them can be scanned or quoted. */
function ReportShare({ value, tone }: { value: number; tone?: string }) {
  return (
    <div className="report-share">
      <div className="report-share-track">
        <div className={`report-share-fill${tone ? ` ${tone}` : ''}`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </div>
      <span>{percent(value)}</span>
    </div>
  );
}

function AnalyticsPage({ state, occupiedCount, availableCount, maintenanceCount, onExport, onNavigate, onPrintCollections, exporting, printable, preparedBy, signatories, generatedAt: exportedAt }: {
  state: AppState; occupiedCount: number; availableCount: number; maintenanceCount: number; onExport: () => void; onNavigate: (k: ModuleKey) => void;
  onPrintCollections?: () => void;
  /* Who signs the last page of the exported report. */
  signatories?: Signatory[];
  /* Set while a PDF of this report is being made. */
  exporting?: boolean;
  /* The copy laid out for the PDF: no buttons, who prepared it, and when. */
  printable?: boolean; preparedBy?: string; generatedAt?: Date;
}) {
  /* Stamped once when the report is opened (or exported) — every figure below
     is read from the records as they stood at that moment. */
  const [generatedAt] = useState(() => exportedAt ?? new Date());
  const totalStalls = state.stalls.length;

  const sections = useMemo(
    () => Array.from(new Set([...state.stalls.map((s) => s.section), ...state.tenants.map((t) => t.section)])),
    [state.stalls, state.tenants],
  );

  const activeTenants = useMemo(() => state.tenants.filter((t) => t.status === 'Active').length, [state.tenants]);
  const expiringTenants = useMemo(() => state.tenants.filter((t) => t.status === 'Expiring Soon').length, [state.tenants]);
  const monthlyRent = useMemo(() => state.tenants.reduce((s, t) => s + t.rent, 0), [state.tenants]);

  const applicantRows = useMemo(() => {
    const statuses: ApplicantStatus[] = ['Pending Review', 'Incomplete', 'No BP', 'Approved', 'Rejected'];
    return statuses.map((status) => ({ status, count: state.applicants.filter((a) => a.status === status).length }));
  }, [state.applicants]);
  const pendingApplicants = applicantRows[0].count;
  const incompleteApplicants = applicantRows[1].count;
  const approvedApplicants = applicantRows[2].count;

  const openViolations = useMemo(() => state.violations.filter((v) => v.status === 'Open').length, [state.violations]);
  const resolvedViolations = state.violations.length - openViolations;
  const demeritPoints = useMemo(() => state.violations.reduce((s, v) => s + v.points, 0), [state.violations]);
  const recentViolations = useMemo(
    () => [...state.violations].sort((a, b) => (b.dateRecorded || '').localeCompare(a.dateRecorded || '')).slice(0, 5),
    [state.violations],
  );

  const occupancyColumns = useMemo(() => sectionOccupancyColumns(state.stalls), [state.stalls]);

  const tenancyRows = useMemo(() => sections.map((section) => {
    const stalls = state.stalls.filter((s) => s.section === section);
    const tenants = state.tenants.filter((t) => t.section === section);
    return {
      section,
      stalls: stalls.length,
      occupied: stalls.filter((s) => s.status === 'Occupied').length,
      tenants: tenants.length,
      rent: tenants.reduce((s, t) => s + t.rent, 0),
    };
  }), [sections, state.stalls, state.tenants]);

  const utilityRows = useMemo(() => UTILITY_TYPES.map((type) => {
    const list = state.utilities.filter((b) => b.type === type);
    const billed = list.reduce((s, b) => s + b.amount, 0);
    const collected = list.filter((b) => b.status === 'Paid').reduce((s, b) => s + b.amount, 0);
    return {
      type,
      count: list.length,
      consumption: list.reduce((s, b) => s + b.consumption, 0),
      unit: UTILITY_PRESETS[type].unit,
      billed,
      collected,
      outstanding: billed - collected,
    };
  }), [state.utilities]);

  const billedTotal = utilityRows.reduce((s, r) => s + r.billed, 0);
  const collectedTotal = utilityRows.reduce((s, r) => s + r.collected, 0);
  const outstandingTotal = billedTotal - collectedTotal;
  const overdueCount = useMemo(() => state.utilities.filter(isOverdue).length, [state.utilities]);

  const utilityColumns = useMemo<GraphColumn[]>(() => {
    const keys = Array.from(new Set(state.utilities.map((b) => b.section || 'Unassigned')));
    return keys.map((section) => {
      const inSection = state.utilities.filter((b) => (b.section || 'Unassigned') === section);
      return {
        label: shortSection(section),
        caption: `${inSection.length} bill${inSection.length === 1 ? '' : 's'}`,
        values: {
          Electricity: inSection.filter((b) => b.type === 'Electricity').reduce((s, b) => s + b.amount, 0),
          Water: inSection.filter((b) => b.type === 'Water').reduce((s, b) => s + b.amount, 0),
        },
      };
    });
  }, [state.utilities]);

  /* Income over the last twelve months, ending with the month the report is
     read in. */
  const income = useMemo<MonthlyIncome[]>(
    () => monthlyIncome(state.tenants, state.endedTenancies, state.utilities, monthsEnding(currentPeriod(), 12)),
    [state.tenants, state.endedTenancies, state.utilities],
  );
  const incomeColumns = useMemo<GraphColumn[]>(() => income.map((m) => ({
    label: new Date(Number(m.period.slice(0, 4)), Number(m.period.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', { month: 'short' }),
    caption: m.period.slice(0, 4),
    values: { rent: m.rent, electricity: m.electricity, water: m.water },
  })), [income]);
  const incomeTotal = income.reduce((s, m) => s + m.total, 0);
  const incomeRent = income.reduce((s, m) => s + m.rent, 0);
  const incomeUtilities = incomeTotal - incomeRent;
  const bestMonth = income.reduce<MonthlyIncome | null>((best, m) => (m.total > 0 && (!best || m.total > best.total) ? m : best), null);
  const thisMonth = income[income.length - 1];

  const logRows = useMemo(
    () => LOG_TYPES.map((type) => ({ type, count: state.logs.filter((l) => l.type === type).length })),
    [state.logs],
  );
  const visits = useMemo(() => state.logs.filter((l) => l.type === 'Visitation'), [state.logs]);
  const visitorTotal = visits.reduce((s, l) => s + (l.visitorCount ?? 0), 0);

  const occupancyRate = ratio(occupiedCount, totalStalls);
  const collectionRate = ratio(collectedTotal, billedTotal);
  const stallRows: Array<{ label: string; count: number; tone: string }> = [
    { label: 'Occupied', count: occupiedCount, tone: 'occupied' },
    { label: 'Available', count: availableCount, tone: 'available' },
    { label: 'Maintenance', count: maintenanceCount, tone: 'maintenance' },
    { label: 'Temporarily Closed', count: countStatus(state.stalls, 'Temporarily Closed'), tone: 'closed' },
    { label: 'Closed', count: countStatus(state.stalls, 'Closed'), tone: 'shut' },
    { label: 'Abandoned', count: countStatus(state.stalls, 'Abandoned'), tone: 'abandoned' },
  ];

  const reference = `PMRMS-AR-${isoDate(generatedAt).replace(/-/g, '')}`;
  const stamp = manilaStamp(generatedAt);

  return (
    <div className="report">
      <header className="report-masthead">
        <div className="report-seal"><img src="./logo.jpg" alt="" aria-hidden="true" /></div>
        <div className="report-identity">
          <span className="report-office">Municipality of Tanauan, Leyte &middot; Market Office</span>
          <h2 className="report-title">Market Operations Analytics Report</h2>
          <span className="report-meta">Reference {reference} &middot; Compiled from live records as of {stamp}</span>
          {preparedBy && <span className="report-meta">Prepared by {preparedBy}</span>}
        </div>
        {!printable && (
          <div className="report-actions">
            <button className="btn-primary" onClick={onExport} disabled={exporting}>
              <span className="material-symbols-outlined">{exporting ? 'hourglass_top' : 'picture_as_pdf'}</span>{exporting ? 'Preparing PDF…' : 'Export as PDF'}
            </button>
          </div>
        )}
      </header>

      <ReportSection index="I" title="Executive Summary" summary="Headline indicators for the market as currently recorded.">
        <div className="report-figures">
          <ReportFigure label="Stall Occupancy" value={percent(occupancyRate)} basis={`${occupiedCount} of ${totalStalls} stalls occupied`} meter={occupancyRate} />
          <ReportFigure label="Active Tenancies" value={String(activeTenants)} basis={`${state.tenants.length} on record · ${expiringTenants} expiring`} tone="success" />
          <ReportFigure label="Applications Pending" value={String(pendingApplicants)} basis={`${incompleteApplicants} incomplete · ${state.applicants.length} filed`} tone="warning" />
          <ReportFigure label="Collection Efficiency" value={billedTotal > 0 ? percent(collectionRate) : '—'} basis={`${money(outstandingTotal)} outstanding`} meter={billedTotal > 0 ? collectionRate : undefined} tone={collectionRate >= 75 || billedTotal === 0 ? 'success' : 'danger'} />
          <ReportFigure label="Open Violations" value={String(openViolations)} basis={`${demeritPoints} demerit point${demeritPoints === 1 ? '' : 's'} on register`} tone={openViolations > 0 ? 'danger' : 'success'} />
        </div>
      </ReportSection>

      <ReportSection index="II" title="Stall Utilization" summary="Distribution of stalls across market sections and their present condition.">
        <div className="report-split">
          <div className="report-panel">
            <div className="report-panel-head">Stalls by section and status</div>
            <StackedBarGraph columns={occupancyColumns} series={STALL_STATUS_SERIES} emptyText="No stalls are on record yet." />
          </div>
          <div className="report-panel">
            <div className="report-panel-head">Status summary</div>
            <div className="report-table-wrap">
              <table className="report-table">
              <thead><tr><th>Status</th><th className="num">Stalls</th><th className="share">Share</th></tr></thead>
              <tbody>
                {stallRows.map((row) => (
                  <tr key={row.label}>
                    <td>{row.label}</td>
                    <td className="num">{row.count}</td>
                    <td className="share"><ReportShare value={ratio(row.count, totalStalls)} tone={row.tone} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td>Total stalls</td><td className="num">{totalStalls}</td><td className="share">{totalStalls > 0 ? '100.0%' : '—'}</td></tr></tfoot>
              </table>
            </div>
          </div>
        </div>
      </ReportSection>

      <ReportSection index="III" title="Applicant Processing" summary="Standing of every application filed with the market office." action={<button className="btn-outline-sm" onClick={() => onNavigate('applicants')}>Open Applicants</button>}>
        <div className="report-table-wrap">
          <table className="report-table">
          <thead><tr><th>Application Status</th><th className="num">Applications</th><th className="share">Share of filings</th></tr></thead>
          <tbody>
            {applicantRows.map((row) => (
              <tr key={row.status}>
                <td>{row.status}</td>
                <td className="num">{row.count}</td>
                <td className="share"><ReportShare value={ratio(row.count, state.applicants.length)} /></td>
              </tr>
            ))}
            {state.applicants.length === 0 && <tr><td colSpan={3} className="report-empty">No applications have been filed yet.</td></tr>}
          </tbody>
          <tfoot><tr><td>Total filed</td><td className="num">{state.applicants.length}</td><td className="share">{approvedApplicants} approved to date</td></tr></tfoot>
          </table>
        </div>
      </ReportSection>

      <ReportSection index="IV" title="Tenancy and Rental Coverage" summary="Tenants and contracted monthly rent by market section.">
        <div className="report-table-wrap">
          <table className="report-table">
          <thead><tr><th>Section</th><th className="num">Stalls</th><th className="num">Occupied</th><th className="num">Tenants</th><th className="num">Monthly Rent</th><th className="share">Occupancy</th></tr></thead>
          <tbody>
            {tenancyRows.map((row) => (
              <tr key={row.section}>
                <td>{row.section}</td>
                <td className="num">{row.stalls}</td>
                <td className="num">{row.occupied}</td>
                <td className="num">{row.tenants}</td>
                <td className="num">{money(row.rent)}</td>
                <td className="share"><ReportShare value={ratio(row.occupied, row.stalls)} tone="occupied" /></td>
              </tr>
            ))}
            {tenancyRows.length === 0 && <tr><td colSpan={6} className="report-empty">No sections are on record yet.</td></tr>}
          </tbody>
          <tfoot>
            <tr>
              <td>All sections</td>
              <td className="num">{totalStalls}</td>
              <td className="num">{occupiedCount}</td>
              <td className="num">{state.tenants.length}</td>
              <td className="num">{money(monthlyRent)}</td>
              <td className="share">{percent(occupancyRate)}</td>
            </tr>
          </tfoot>
          </table>
        </div>
      </ReportSection>

      <ReportSection index="V" title="Income and Collections" summary="Money the market has taken in over the last twelve months: rent by the month it was paid, and utility bills marked paid by the month they cover." action={onPrintCollections && <button className="btn-outline-sm" onClick={onPrintCollections}><span className="material-symbols-outlined">print</span>Print Collection Report</button>}>
        <div className="report-figures compact">
          <ReportFigure label="Collected, 12 months" value={money(incomeTotal)} basis={`${money(incomeRent)} rent · ${money(incomeUtilities)} utilities`} tone="success" />
          <ReportFigure label={`Collected, ${formatPeriodShort(thisMonth.period)}`} value={money(thisMonth.total)} basis={`${money(thisMonth.rent)} rent so far this month`} />
          <ReportFigure label="Best month" value={bestMonth ? money(bestMonth.total) : '—'} basis={bestMonth ? formatPeriod(bestMonth.period) : 'Nothing collected yet'} />
        </div>
        <div className="report-stack">
          <div className="report-panel income-graph">
            <div className="report-panel-head">Total income by month</div>
            <StackedBarGraph columns={incomeColumns} series={INCOME_SERIES} format={(n) => (n >= 1000 ? `₱${(n / 1000).toFixed(1)}K` : `₱${Math.round(n)}`)} emptyText="No rent or utility payment has been recorded in the last twelve months." />
          </div>
          <div className="report-panel">
            <div className="report-panel-head">Monthly totals</div>
            <div className="report-table-wrap">
              <table className="report-table">
              <thead><tr><th>Month</th><th className="num">Rent</th><th className="num">Utilities</th><th className="num">Total</th></tr></thead>
              <tbody>
                {[...income].reverse().map((m) => (
                  <tr key={m.period}>
                    <td>{formatPeriodShort(m.period)}</td>
                    <td className="num">{money(m.rent)}</td>
                    <td className="num">{money(m.electricity + m.water)}</td>
                    <td className="num"><strong>{money(m.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td>12 months</td><td className="num">{money(incomeRent)}</td><td className="num">{money(incomeUtilities)}</td><td className="num">{money(incomeTotal)}</td></tr></tfoot>
              </table>
            </div>
            <p className="report-note">Utility bills record no date paid, so a paid bill is counted in the month it covers.</p>
          </div>
        </div>
      </ReportSection>

      <ReportSection index="VI" title="Utility Billing and Collection" summary="Electricity and water charged to stalls, and how much of it has been settled." action={<button className="btn-outline-sm" onClick={() => onNavigate('utilities')}>Open Billing</button>}>
        <div className="report-split table-wide">
          <div className="report-panel">
            <div className="report-panel-head">Amount billed by section</div>
            <StackedBarGraph columns={utilityColumns} series={UTILITY_SERIES} format={(n) => (n >= 1000 ? `₱${(n / 1000).toFixed(1)}K` : `₱${Math.round(n)}`)} emptyText="No utility bills have been issued yet." />
          </div>
          <div className="report-panel">
            <div className="report-panel-head">Collection standing</div>
            <div className="report-table-wrap">
              <table className="report-table">
              <thead><tr><th>Utility</th><th className="num">Consumption</th><th className="num">Billed</th><th className="num">Collected</th><th className="num">Outstanding</th></tr></thead>
              <tbody>
                {utilityRows.map((row) => (
                  <tr key={row.type}>
                    <td>{row.type}<small>{row.count} bill{row.count === 1 ? '' : 's'}</small></td>
                    <td className="num">{row.consumption.toLocaleString()} {row.unit}</td>
                    <td className="num">{money(row.billed)}</td>
                    <td className="num">{money(row.collected)}</td>
                    <td className={`num${row.outstanding > 0 ? ' danger' : ''}`}>{money(row.outstanding)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>All utilities</td>
                  <td className="num">{state.utilities.length} bill{state.utilities.length === 1 ? '' : 's'}</td>
                  <td className="num">{money(billedTotal)}</td>
                  <td className="num">{money(collectedTotal)}</td>
                  <td className={`num${outstandingTotal > 0 ? ' danger' : ''}`}>{money(outstandingTotal)}</td>
                </tr>
              </tfoot>
              </table>
            </div>
            <p className="report-note">{overdueCount > 0 ? `${overdueCount} bill${overdueCount === 1 ? ' is' : 's are'} past the due date and should be served a demand notice.` : 'No bill is past its due date.'}</p>
          </div>
        </div>
      </ReportSection>

      <ReportSection index="VII" title="Compliance and Violations" summary="Citations issued against tenants and their present standing." action={<button className="btn-outline-sm" onClick={() => onNavigate('violations')}>Open Register</button>}>
        <div className="report-figures compact">
          <ReportFigure label="Open Citations" value={String(openViolations)} basis="Awaiting compliance" tone={openViolations > 0 ? 'danger' : 'success'} />
          <ReportFigure label="Reprimanded" value={String(resolvedViolations)} basis={`${percent(ratio(resolvedViolations, state.violations.length))} of the register`} tone="success" />
          <ReportFigure label="Demerit Points" value={String(demeritPoints)} basis={`Across ${state.violations.length} citation${state.violations.length === 1 ? '' : 's'}`} />
        </div>
        <div className="report-table-wrap">
          <table className="report-table">
          <thead><tr><th>Reference</th><th>Party Cited</th><th>Violation</th><th className="num">Points</th><th>Recorded</th><th>Status</th></tr></thead>
          <tbody>
            {recentViolations.map((v) => (
              <tr key={v.id}>
                <td>{v.id}</td>
                <td>{v.tenant}</td>
                <td>{v.issue}</td>
                <td className="num">{v.points}</td>
                <td>{v.dateRecorded ? formatIsoDate(v.dateRecorded) : '—'}</td>
                <td><StatusBadge status={v.status} /></td>
              </tr>
            ))}
            {recentViolations.length === 0 && <tr><td colSpan={6} className="report-empty">No violations have been recorded.</td></tr>}
          </tbody>
          </table>
        </div>
      </ReportSection>

      <ReportSection index="VIII" title="Logbook Activity" summary="Entries recorded in the market office logbook, by type." action={<button className="btn-outline-sm" onClick={() => onNavigate('logbook')}>Open Logbook</button>}>
        <div className="report-table-wrap">
          <table className="report-table">
          <thead><tr><th>Entry Type</th><th className="num">Entries</th><th className="share">Share of logbook</th></tr></thead>
          <tbody>
            {logRows.map((row) => (
              <tr key={row.type}>
                <td>{row.type}</td>
                <td className="num">{row.count}</td>
                <td className="share"><ReportShare value={ratio(row.count, state.logs.length)} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td>Total entries</td><td className="num">{state.logs.length}</td><td className="share">{state.logs.length > 0 ? '100.0%' : '—'}</td></tr></tfoot>
          </table>
        </div>
        <p className="report-note">{visits.length === 0
          ? 'No visitation has been logged.'
          : `${visitorTotal} visitor${visitorTotal === 1 ? '' : 's'} came to the office across ${visits.length} visitation entr${visits.length === 1 ? 'y' : 'ies'}.`}</p>
      </ReportSection>

      <footer className="report-footer">
        <span className="material-symbols-outlined">verified</span>
        <p>
          {printable
            ? `This report was compiled automatically from the records held on this workstation on ${stamp}. It is valid only when signed below.`
            : 'This report is compiled automatically from the records held on this workstation. Export it as a PDF for filing or presenting; the exported copy ends with lines for the signatories you choose.'}
        </p>
      </footer>
      {printable && signatories && <SignatoryBlock signatories={signatories} />}
    </div>
  );
}

/* ============================================================
   Logbook Page
   ============================================================ */

function LogbookPage({ logs, search, onAdd, onDelete, onExport, onPrintList, canDelete }: { logs: LogEntry[]; search: string; onAdd: () => void; onDelete: (l: LogEntry) => void; onExport: () => void; onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void; canDelete: boolean; }) {
  const printList = () => onPrintList(
    'Logbook',
    `${typeFilter || 'All entry types'}${dayFilter ? ` · ${formatIsoDate(dayFilter)}` : ''}${search ? ` · matching “${search}”` : ''}`,
    ['Date', 'Time', 'Type', 'Details', 'Visitors', 'Recorded By'],
    ordered.map((l) => [l.date ? formatIsoDate(l.date) : '—', l.time, l.type, l.details, visitorSummary(l) || '—', l.recordedBy || '—']),
  );
  const [typeFilter, setTypeFilter] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search]);

  const days = useMemo(
    () => Array.from(new Set(logs.map((l) => l.date).filter(Boolean))).sort((a, b) => b.localeCompare(a)),
    [logs],
  );

  const filtered = useMemo(() => logs.filter((l) => {
    if (typeFilter && l.type !== typeFilter) return false;
    if (dayFilter && l.date !== dayFilter) return false;
    if (search) { const q = search.toLowerCase(); if (!l.details.toLowerCase().includes(q) && !l.type.toLowerCase().includes(q) && !(l.visitors ?? []).some((n) => n.toLowerCase().includes(q))) return false; }
    return true;
  }), [logs, typeFilter, dayFilter, search]);

  const ordered = useMemo(
    () => [...filtered].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id)),
    [filtered],
  );

  const paged = paginate(ordered, page);

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Logbook</h2><p className="page-subtitle">Operational history and daily activity logs.</p></div>
        <div className="page-actions"><button className="btn-outline" onClick={onExport}><span className="material-symbols-outlined">download</span>Export Log</button><button className="btn-outline" disabled={ordered.length === 0} title={ordered.length === 0 ? 'No records match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print List</button><button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>New Entry</button></div>
      </div>
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Activity Log</h3>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <select className="filter-select" value={dayFilter} onChange={(e) => { setDayFilter(e.target.value); setPage(1); }}>
              <option value="">All Dates</option>
              {days.map((d) => <option key={d} value={d}>{formatIsoDate(d)}</option>)}
            </select>
            <select className="filter-select" value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}><option value="">All Types</option>{LOG_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select>
            <span className="table-info">{ordered.length} entries</span>
          </div>
        </div>
        <div className="log-list">
          {paged.items.map((log) => (
            <div className="log-item" key={log.id}>
              <span className="log-date">{log.date ? formatIsoDate(log.date) : '—'}</span>
              <span className="log-time">{log.time}</span>
              <span className="log-type">{log.type}</span>
              <span className="log-details">
                {log.details}
                {visitorSummary(log) && <span className="log-visitors"><span className="material-symbols-outlined" aria-hidden="true">groups</span>{visitorSummary(log)}</span>}
                {log.recordedBy && <span className="log-by">Recorded by {log.recordedBy}</span>}
              </span>
              {/* The logbook is the audit trail, so only an administrator may strike an entry from it. */}
              {canDelete
                ? <button type="button" className="row-icon-btn danger" title="Delete log entry" aria-label="Delete log entry" onClick={() => onDelete(log)}><span className="material-symbols-outlined">delete</span></button>
                : <span className="log-locked material-symbols-outlined" title="Only an administrator can delete logbook entries" aria-hidden="true">lock</span>}
            </div>
          ))}
          {paged.items.length === 0 && <div className="empty-state"><span className="material-symbols-outlined">menu_book</span>No log entries found.</div>}
        </div>
        <PaginationBar paged={paged} onPage={setPage} />
      </div>
    </>
  );
}

/* ============================================================
   Settings Page
   ============================================================ */

/* Reads a backup file and hands back the state it holds. Shared by the Settings
   import and the Support restore so both accept exactly the same files. */
function useBackupFile(onLoaded: (data: AppState, file: File) => void) {
  const [problem, setProblem] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const choose = () => { setProblem(''); inputRef.current?.click(); };

  const complain = (message: string) => {
    setProblem(message);
    setTimeout(() => setProblem(''), 6000);
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so choosing the same file twice still fires
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => complain('That file could not be read. Try downloading the backup again.');
    reader.onload = (evt) => {
      try {
        const parsed = JSON.parse(evt.target?.result as string);
        onLoaded(mergeState(backupRecords(parsed)), file);
      } catch (error) {
        complain(error instanceof SyntaxError
          ? 'That file is not valid JSON. Select a .json backup exported from this system.'
          : error instanceof Error ? error.message : 'The backup could not be read. No records were changed.');
      }
    };
    reader.readAsText(file);
  };

  const field = <input ref={inputRef} type="file" accept="application/json,.json" onChange={onFile} style={{ display: 'none' }} />;

  return { choose, problem, field };
}

type Appearance = { dark: boolean; fontSize: number };

function readAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem('market-appearance') ?? '{}');
    return { dark: saved.dark === true, fontSize: [90, 100, 110, 120, 130].includes(saved.fontSize) ? saved.fontSize : 100 };
  } catch { return { dark: false, fontSize: 100 }; }
}

function applyAppearance(value: Appearance) {
  document.documentElement.dataset.theme = value.dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--font-scale', String(value.fontSize / 100));
}

function AppearanceSettings() {
  const [appearance, setAppearance] = useState(readAppearance);
  useEffect(() => {
    applyAppearance(appearance);
    try { localStorage.setItem('market-appearance', JSON.stringify(appearance)); } catch { /* Preferences still apply when storage is unavailable. */ }
  }, [appearance]);

  return (
    <section className="settings-section full appearance-settings" aria-labelledby="appearance-heading">
      <div className="settings-section-header" id="appearance-heading">Appearance</div>
      <div className="settings-section-body appearance-controls">
        <div className="appearance-control">
          <label className="form-label" htmlFor="dark-mode">Dark mode</label>
          <button id="dark-mode" type="button" className="theme-toggle" role="switch" aria-checked={appearance.dark}
            onClick={() => setAppearance((value) => ({ ...value, dark: !value.dark }))}>
            <span className="material-symbols-outlined" aria-hidden="true">{appearance.dark ? 'dark_mode' : 'light_mode'}</span>
            <span>{appearance.dark ? 'On' : 'Off'}</span>
            <span className="theme-toggle-track" aria-hidden="true"><span /></span>
          </button>
        </div>
        <div className="appearance-control">
          <label className="form-label" htmlFor="font-size">Font size</label>
          <select id="font-size" className="form-select" value={appearance.fontSize}
            onChange={(event) => setAppearance((value) => ({ ...value, fontSize: Number(event.target.value) }))}>
            <option value={90}>Small — 90%</option>
            <option value={100}>Default — 100%</option>
            <option value={110}>Large — 110%</option>
            <option value={120}>Larger — 120%</option>
            <option value={130}>Largest — 130%</option>
          </select>
        </div>
      </div>
    </section>
  );
}
function SettingsPage({ state, lastSaved, onReset, onExport, onImport, automaticBackup, backups, accountPanel, isAdmin }: { automaticBackup: ReturnType<typeof useAutomaticBackup>; backups: ReturnType<typeof useBackupStatus>; state: AppState; lastSaved: string; onReset: () => void; onExport: () => void; onImport: (data: AppState) => void; accountPanel: ReactNode; isAdmin: boolean }) {
  /* An import replaces every record on this workstation, so the file is read
     first and its contents shown before anything is overwritten. */
  const [pending, setPending] = useState<{ data: AppState; fileName: string } | null>(null);
  const backup = useBackupFile((data, file) => setPending({ data, fileName: file.name }));

  const countOf = (data: AppState) =>
    data.stalls.length + data.tenants.length + data.endedTenancies.length + data.applicants.length + data.logs.length + data.violations.length + data.utilities.length + data.officers.length;

  /* Read straight from the database rather than counted off the screen, so the
     figures shown are the ones actually on disk. Re-read after every save. */
  const [dbInfo, setDbInfo] = useState<DatabaseStats | null>(null);
  const [dbCheck, setDbCheck] = useState('');
  useEffect(() => { databaseStats().then(setDbInfo); }, [lastSaved]);

  const runIntegrityCheck = () => {
    setDbCheck('Checking…');
    checkIntegrity()
      .then((result) => setDbCheck(result?.ok ? 'No problems found — the records file is intact.' : `Reported: ${result?.result ?? 'unknown'}`))
      .catch((error: unknown) => setDbCheck(error instanceof Error ? error.message : 'The check could not be run.'));
  };

  const saveDatabaseCopy = () => {
    setDbCheck('');
    backupDatabase()
      .then((result) => {
        if (!result || result.canceled) return;
        setDbCheck(result.sameDrive
          ? `Copy saved to ${result.filePath}. That is the same drive as the records, so it would be lost with them — save the next one to a USB drive or another computer.`
          : `Copy saved to ${result.filePath}.`);
        backups.refresh();
      })
      .catch((error: unknown) => setDbCheck(error instanceof Error ? error.message : 'The copy could not be saved.'));
  };
  const copyDue = copyElsewhereDue(backups.status);

  return (
    <>
      <div className="page-header"><div><h2 className="page-title">Settings</h2><p className="page-subtitle">System configuration and data management.</p></div></div>
      <div className="settings-grid">
        {accountPanel}
        <AppearanceSettings />
        <AutomaticBackupSettings backup={automaticBackup} />
        <div className="settings-section">
          <div className="settings-section-header">System Information</div>
          <div className="settings-section-body">
            <div className="settings-item"><span className="settings-item-label">Application</span><span className="settings-item-value">Tanauan Public Market v1.0</span></div>
            <div className="settings-item"><span className="settings-item-label">Storage</span><span className="settings-item-value">{backendName()}</span></div>
            <div className="settings-item"><span className="settings-item-label">Total Records</span><span className="settings-item-value">{state.stalls.length + state.tenants.length + state.applicants.length + state.logs.length + state.violations.length + state.utilities.length + state.officers.length}</span></div>
            <div className="settings-item"><span className="settings-item-label">Last Saved</span><span className="settings-item-value">{lastSaved ? new Date(lastSaved).toLocaleString() : 'Not yet saved'}</span></div>
          </div>
        </div>
        <details className="settings-section full market-rates">
          <summary className="settings-section-header">Section 43 — Market Stall Rates</summary>
          <div className="settings-section-body">
            <p className="settings-note">The schedule the market charges by. A stall picked on a new tenancy starts on the rate for its kind.</p>
            <div className="table-wrap">
              <table className="mini-table">
                <thead><tr><th>Description</th><th className="num">Stalls</th><th>Area per stall</th><th className="num">Per sq. m</th><th className="num">Monthly</th></tr></thead>
                <tbody>
                  {STALL_RATE_SCHEDULE.map((r) => (
                    <tr key={r.description}>
                      <td>{r.description}</td>
                      <td className="num">{r.stalls ?? '—'}</td>
                      <td>{r.area || '—'}</td>
                      <td className="num">{r.perSqM === null ? '—' : money(r.perSqM)}</td>
                      <td className="num">
                        <strong>{r.monthly === null ? `${money(r.perMarketDay ?? 0)} / market day` : money(r.monthly)}</strong>
                        {r.note && <span className="rate-note">{r.note}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </details>
        {/* Only shown in the installed application — a browser has no file to
            report on, and none of these actions would do anything there. */}
        {dbInfo && (
          <div className="settings-section full">
            <div className="settings-section-header">Records Database</div>
            <div className="settings-section-body">
              <p className="settings-lead">
                Every record is kept in one SQLite database file on this computer. The system never connects to the internet, and copying this file copies the whole system.
              </p>
              <div className="settings-item"><span className="settings-item-label">Database file</span><span className="settings-item-value" style={{ wordBreak: 'break-all' }}>{dbInfo.file}</span></div>
              <div className="settings-item"><span className="settings-item-label">File size</span><span className="settings-item-value">{formatBytes(dbInfo.bytes)}</span></div>
              <div className="settings-item"><span className="settings-item-label">Schema version</span><span className="settings-item-value">{dbInfo.schemaVersion}</span></div>
              <div className="settings-item"><span className="settings-item-label">Rows stored</span><span className="settings-item-value">
                {`${Object.values(dbInfo.counts).reduce((sum, n) => sum + n, 0)} — ${dbInfo.counts.tenants ?? 0} tenants, ${dbInfo.counts.stalls ?? 0} stalls, ${dbInfo.counts.applicants ?? 0} applicants, ${dbInfo.counts.utilities ?? 0} bills`}
              </span></div>
              {backups.status && (
                <>
                  <div className="settings-item"><span className="settings-item-label">Daily copies on this computer</span><span className="settings-item-value">
                    {backups.status.dailyCount > 0
                      ? `${backups.status.dailyCount} kept (the last ${backups.status.keepDays} days) · latest ${formatIsoDate(backups.status.latestDaily)}`
                      : 'None yet — the first is made when the system opens'}
                  </span></div>
                  <div className="settings-item"><span className="settings-item-label">Last copy saved elsewhere</span><span className="settings-item-value" style={{ wordBreak: 'break-all' }}>
                    {backups.status.lastCopyElsewhere ? `${formatIsoDate(backups.status.lastCopyElsewhere.date)} · ${backups.status.lastCopyElsewhere.path}` : 'Never'}
                  </span></div>
                  {backups.status.dailyError && (
                    <div className="form-error" role="alert">Today's automatic copy failed: {backups.status.dailyError}. Save a copy with the button below.</div>
                  )}
                  {copyDue && (
                    <p className="settings-note">
                      <span className="material-symbols-outlined">warning</span>
                      {copyDue} The daily copies stay on this computer, so a failed drive or a stolen computer takes them too. Plug in a USB drive and use Save a Copy of the Database at least once a month.
                    </p>
                  )}
                </>
              )}
              <div className="settings-actions">
                <button className="btn-primary" onClick={saveDatabaseCopy}><span className="material-symbols-outlined">save</span>Save a Copy of the Database</button>
                <button className="btn-outline" onClick={() => { void revealDataFolder(); }}><span className="material-symbols-outlined">folder_open</span>Open Data Folder</button>
                <button className="btn-outline" onClick={runIntegrityCheck}><span className="material-symbols-outlined">health_and_safety</span>Check for Damage</button>
              </div>
              {dbCheck && (
                <p className="settings-note">
                  <span className="material-symbols-outlined">info</span>
                  {dbCheck}
                </p>
              )}
            </div>
          </div>
        )}
        <div className="settings-section full">
          <div className="settings-section-header">Data Management</div>
          <div className="settings-section-body">
            <p className="settings-lead">Export the records held on this workstation, import them onto another, or reset the system to factory defaults. Everything stays on this computer.</p>
            <div className="settings-actions">
              <button className="btn-primary" onClick={onExport}><span className="material-symbols-outlined">download</span>Export All Data</button>
              {/* Both replace every record, so only an administrator may use them. */}
              {isAdmin && <button className="btn-outline" onClick={backup.choose}><span className="material-symbols-outlined">upload</span>Import Data</button>}
              {/* Held apart from the two routine actions: it destroys the record. */}
              {isAdmin && <button className="btn-outline-danger" onClick={onReset}><span className="material-symbols-outlined">delete_forever</span>Reset to Defaults</button>}
            </div>
            {!isAdmin && (
              <p className="settings-note">
                <span className="material-symbols-outlined">lock</span>
                Importing data and resetting to defaults replace every record, so they are kept to administrator accounts.
              </p>
            )}
            {backup.field}
            <p className="settings-note">
              <span className="material-symbols-outlined">info</span>
              Importing reads a file exported from this system and replaces every record currently held. Export the present data first if it has not been filed elsewhere.
            </p>
            {backup.problem && <div className="form-error" style={{ marginTop: '12px' }}><span className="material-symbols-outlined">error</span>{backup.problem}</div>}
          </div>
        </div>
      </div>

      {pending && (
        <ConfirmDialog
          icon="upload_file"
          iconStyle="warning"
          title="Import and replace all records?"
          description={`"${pending.fileName}" holds ${countOf(pending.data)} records — ${pending.data.tenants.length} tenants, ${pending.data.stalls.length} stalls, ${pending.data.applicants.length} applicants, ${pending.data.utilities.length} utility bills, ${pending.data.violations.length} violations, ${pending.data.logs.length} logbook entries, and ${pending.data.officers.length} seats in Market Officers. Importing replaces the ${countOf(state)} records on this workstation. This cannot be undone.`}
          confirmLabel="Import and Replace"
          onConfirm={() => { onImport(pending.data); setPending(null); }}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  );
}

/* ============================================================
   Support Page
   ============================================================ */

const faqs = [
  { q: 'How do I add a new stall?', a: 'Navigate to Stall Management and click the "+ New Stall" button. Fill in the stall ID, section, and status, then click "Add Stall".' },
  { q: 'How do I manage applicants?', a: 'Go to the Applicants page to see all applicant records. Click "Review" on any row to edit their details, tick off the requirements they have submitted, and approve or reject the application. You can also filter by status and add new applicants.' },
  { q: 'How are requirements recorded?', a: 'Requirements are a simple checklist — tick the box for each document the applicant has physically handed in. Nothing is uploaded or stored as a file. While an application is still in progress the status follows the checklist automatically (Incomplete until all boxes are ticked, then Pending Review). Once you approve or reject it, that decision stays put and ticking boxes will not change it.' },
  { q: 'How do I compute an electricity or water bill?', a: 'Open Utility Billing, pick Electricity or Water, then choose the stall number or the tenant — selecting one fills in the other. Enter the previous and current meter readings (the previous reading is carried over automatically from the last bill for that stall), adjust the rate or fixed charge if needed, and the total is computed live. Click "Save to Records" to post the bill.' },
  { q: 'Where do saved utility bills appear?', a: 'Every saved bill is listed under Utility Billing → Billing Records, attached to the stall and tenant you selected. It also shows up in that tenant\'s and stall\'s detail modal, in the Analytics utility panel, in the Logbook as a Collection entry, and in exports and backups.' },
  { q: 'How do I record a violation and mark it reprimanded?', a: 'Open the Violations page and click "Record Violation". Enter the tenant (pick one on record or type any other party), choose the violation from the Section 22/23 list, and set the demerit points. The offence — 1st, 2nd or 3rd — is counted for you from the party\'s earlier citations for the same violation, and can be changed. Every citation starts Open. Once the offender has been reprimanded, open the citation\'s edit form and set its status to Reprimanded — the date is stamped automatically, and setting it back to Open clears it. Open points are totalled per tenant at the top of the page so repeat offenders are easy to spot.' },
  { q: 'Where can I view analytics?', a: 'The Analytics page provides a comprehensive view of stall occupancy, applicant pipeline, tenant distribution, violations summary, utility consumption and billing, and logbook activity.' },
  { q: 'Where is my data stored?', a: 'In a SQLite database file on this computer, kept in the application data folder — open it from Settings → Records Database, or Help → Open Data Folder. Nothing is sent anywhere: the system works with no internet connection at all. Copying that one file copies every record.' },
  { q: 'How do I export reports?', a: 'You can export data from the Analytics page or Settings. Reports are available as JSON files. The Logbook page also offers CSV export.' },
  { q: 'How do I move records to another computer?', a: 'On the computer holding the records, open Settings → Data Management and click "Export All Data" to download a JSON file. Carry that file to the other computer, open Settings there, and click "Import Data". You will be shown what the file holds and what it will replace before anything is overwritten — nothing changes until you confirm. Importing replaces every record on that workstation, so export its current data first if it has not been filed elsewhere.' },
  { q: 'How do I backup and restore data?', a: 'Use the "Download Full Backup" button on this Support page to download all system data as a JSON file. To restore on another computer, click "Upload Backup" and select the previously downloaded file. The system will load all data from the backup.' },
];

const contactList = [
  { name: 'Jon Jon Albao', email: 'jonjonalbao65@gmail.com', phone: '+639198451397', avatar: 'JA', color: 'blue' },
  { name: 'Kyra Joyce Tondo', email: 'kyrajoycet@gmail.com', phone: '+639164258038', avatar: 'KT', color: 'teal' },
  { name: 'Shila Mae Marteja', email: 'shilamaemarteja18@gmail.com', phone: '+639854528964', avatar: 'SM', color: 'purple' },
];

function SupportPage({ state, onRestore, onBackup, canRestore }: { state: AppState; onRestore: (data: AppState) => void; onBackup: () => void; canRestore: boolean }) {
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  /* Same reader as the Settings import, so both accept the same files. */
  const [restored, setRestored] = useState(false);
  const backup = useBackupFile((data) => {
    onRestore(data);
    setRestored(true);
    setTimeout(() => setRestored(false), 5000);
  });
  return (
    <>
      <div className="page-header"><div><h2 className="page-title">Support</h2><p className="page-subtitle">Help center, contacts, and data backup.</p></div></div>
      <div className="support-grid">
        <div className="support-card"><span className="material-symbols-outlined">menu_book</span><h4>User Guide</h4><p>Step-by-step instructions for using all features of Tanauan Public Market.</p></div>
        <div className="support-card"><span className="material-symbols-outlined">mail</span><h4>Contact Support</h4><p>Reach out to our team for technical issues or system concerns.</p></div>
        <div className="support-card"><span className="material-symbols-outlined">update</span><h4>System Updates</h4><p>Current version: v1.0. All systems running normally.</p></div>
        <div className="support-card"><span className="material-symbols-outlined">shield</span><h4>Data Privacy</h4><p>All data is stored locally. No information is transmitted to external servers.</p></div>
      </div>

      <div className="panel" style={{ marginTop: '20px' }}>
        <div className="panel-header"><h3 className="panel-title">Contact Information</h3></div>
        <div className="contact-list">
          {contactList.map((c) => (
            <div className="contact-card" key={c.email}>
              <div className={`contact-avatar ${c.color}`}>{c.avatar}</div>
              <div className="contact-info">
                <div className="contact-name">{c.name}</div>
                <div className="contact-detail"><span className="material-symbols-outlined">mail</span><a href={`mailto:${c.email}`}>{c.email}</a></div>
                <div className="contact-detail"><span className="material-symbols-outlined">phone</span><a href={`tel:${c.phone}`}>{c.phone}</a></div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="panel" style={{ marginTop: '20px' }}>
        <div className="panel-header"><h3 className="panel-title">Backup & Restore</h3></div>
        <div className="backup-section">
          <div className="backup-info">
            <div className="backup-info-row">
              <span className="material-symbols-outlined backup-icon download">cloud_download</span>
              <div>
                <h4>Download Full Backup</h4>
                <p>Export all system data (stalls, tenants, applicants, logs, settings) as a single JSON file. Use this to transfer data to another computer running this system.</p>
                <p className="backup-meta">Current records: {state.stalls.length} stalls · {state.tenants.length} tenants · {state.applicants.length} applicants · {state.utilities.length} utility bills · {state.violations.length} violations · {state.logs.length} logs · {state.officers.length} office seats</p>
              </div>
            </div>
            <button className="btn-primary" onClick={onBackup}><span className="material-symbols-outlined">download</span>Download Full Backup</button>
          </div>
          <div className="backup-divider" />
          <div className="backup-info">
            <div className="backup-info-row">
              <span className="material-symbols-outlined backup-icon upload">cloud_upload</span>
              <div>
                <h4>Upload Backup</h4>
                <p>Restore data from a previously downloaded backup file. This will <strong>replace all current data</strong> with the contents of the backup file.</p>
              </div>
            </div>
            {canRestore ? (
              <button className="btn-outline upload-btn" onClick={backup.choose}>
                <span className="material-symbols-outlined">upload_file</span>Upload Backup File
              </button>
            ) : (
              <p className="settings-note"><span className="material-symbols-outlined">lock</span>Restoring replaces every record, so it is kept to administrator accounts.</p>
            )}
            {backup.field}
          </div>
          {(backup.problem || restored) && (
            <div className={`restore-status ${backup.problem ? 'error' : 'success'}`}>
              <span className="material-symbols-outlined">{backup.problem ? 'error' : 'check_circle'}</span>
              {backup.problem || 'Data restored successfully.'}
            </div>
          )}
        </div>
      </div>

      <div className="panel" style={{ marginTop: '20px' }}>
        <div className="panel-header"><h3 className="panel-title">Frequently Asked Questions</h3></div>
        <div className="faq-list">
          {faqs.map((f, i) => (
            <div className="faq-item" key={i}>
              <button type="button" className="faq-question" aria-expanded={openFaq === i} onClick={() => setOpenFaq(openFaq === i ? null : i)}>
                <span>{f.q}</span><span className="material-symbols-outlined">{openFaq === i ? 'expand_less' : 'expand_more'}</span>
              </button>
              {openFaq === i && <p className="faq-answer">{f.a}</p>}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/* ============================================================
   Saving edits — shared by every edit form
   ============================================================

   Edit forms open with their inputs blank. A blank field means
   "keep whatever is on record", so the form only ever carries the
   changes the officer is making right now. Nothing is written until
   Save Changes is pressed: until then the record on file is
   untouched and closing the form discards the draft. Closing and
   reopening remounts the form, so the inputs are blank again.       */

/* Every record update goes through these options. `log` writes the
   activity feed and logbook entry; `close` dismisses the modal. Both
   default to true, which is what every caller wants. */
type SaveOpts = { log?: boolean; close?: boolean };

/**
 * Wires up a form's Save Changes button. `commit()` returns '' when it
 * saved, or the reason the draft cannot be saved yet — which is shown
 * above the form until the officer fixes it.
 */
function useSaveChanges(dirty: boolean, commit: () => string) {
  const [error, setError] = useState('');

  const save = () => {
    if (!dirty) return;
    const problem = commit();
    setError(problem);
  };

  // A fresh keystroke clears a stale complaint about the previous attempt.
  const clearError = () => setError('');

  return { error, save, clearError, showError: setError };
}

function SaveNote({ error }: { error: string }) {
  if (error) {
    return <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>;
  }
  return (
    <div className="save-note">
      <span className="material-symbols-outlined">edit_note</span>
      <span>Fill in only what you are changing — every blank field keeps the value on record. Nothing is saved until you press <strong>Save Changes</strong>.</span>
    </div>
  );
}

/* The footer every edit form closes with. Save Changes stays disabled
   until something has actually been changed. */
function EditActions({ dirty, onSave, onCancel, saveLabel = 'Save Changes' }: {
  dirty: boolean; onSave: () => void; onCancel: () => void; saveLabel?: string;
}) {
  return (
    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onCancel}>Cancel</button>
      <button className="btn-primary" onClick={onSave} disabled={!dirty} title={dirty ? undefined : 'Change a field first'}>
        <span className="material-symbols-outlined">save</span>{saveLabel}
      </button>
    </div>
  );
}

/* Placeholder text that tells the officer what the blank field currently holds. */
function keepHint(current?: string) {
  const shown = current && current !== '—' && current !== '-' ? current : '';
  return shown ? `On record: ${shown} — leave blank to keep` : 'Leave blank if none';
}

/* A blank draft field keeps the recorded value. */
function keepText(draft: string, current: string) {
  return draft.trim() || current;
}

/* ============================================================
   Modal Component
   ============================================================ */

/* `stacked` is for a dialog opened from inside another one: it sits on a higher
   layer and swallows Escape before the form underneath sees it, so closing the
   sub-dialog never dismisses the record being edited. */
export function Modal({ title, subtitle, onClose, wide, narrow, stacked, sheet, children }: {
  title: string; subtitle?: string; onClose: () => void; wide?: boolean; narrow?: boolean; stacked?: boolean; sheet?: boolean; children: ReactNode;
}) {
  useEffect(() => {
    if (!stacked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || screenLocked) return;
      /* Escape in a box whose list of suggestions is open closes that list only. */
      const target = e.target as HTMLElement | null;
      if (target?.getAttribute?.('role') === 'combobox' && target.getAttribute('aria-expanded') === 'true') return;
      /* stopImmediatePropagation, not just stopPropagation: the form beneath
         listens on window too, and a plain stop would leave it to fire. */
      e.stopImmediatePropagation();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true); // capture: ahead of the form below
    return () => window.removeEventListener('keydown', onKey, true);
  }, [stacked, onClose]);

  return (
    <div className={`modal-overlay${stacked ? ' stacked' : ''}`} onClick={onClose}>
      <div className={`modal-card${wide ? ' wide' : ''}${sheet ? ' sheet' : ''}${narrow ? ' narrow' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-heading">
            <h3>{title}</h3>
            {subtitle && <p className="modal-subtitle">{subtitle}</p>}
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close"><span className="material-symbols-outlined">close</span></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

function ConfirmDialog({ icon, iconStyle, title, description, confirmLabel, confirmDanger, hideConfirm, cancelLabel = 'Cancel', onConfirm, onCancel }: { icon: string; iconStyle: string; title: string; description: string; confirmLabel?: string; confirmDanger?: boolean; hideConfirm?: boolean; cancelLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className={`confirm-card ${iconStyle}`} onClick={(e) => e.stopPropagation()}>
        <div className="confirm-head">
          <span className={`confirm-icon ${iconStyle}`}><span className="material-symbols-outlined">{icon}</span></span>
          <h4 className="confirm-title">{title}</h4>
        </div>
        <div className="confirm-body">
          <p>{description}</p>
        </div>
        <div className="confirm-actions">
          <button className="btn-outline" onClick={onCancel}>{cancelLabel}</button>
          {!hideConfirm && <button className={confirmDanger ? 'btn-danger' : 'btn-primary'} onClick={onConfirm}>{confirmLabel}</button>}
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   Add Forms
   ============================================================ */

/* A new stall goes on the register empty: Available, nobody on it, LCA and BP
   blank. Its tenant, LCA and BP are recorded when a tenant is added to it
   (Tenant Records › Add Tenant), so the stall and the tenant record cannot
   disagree about who holds it. */
export function AddStallForm({ existingIds, onSubmit, onCancel }: { existingIds: string[]; onSubmit: (s: Stall) => void; onCancel: () => void }) {
  const [id, setId] = useState('');
  const [section, setSection] = useState(SECTIONS[0]);
  const [error, setError] = useState('');

  /* A new stall takes its section's code and the next number on the layout,
     unless the officer types the number painted on it. */
  const code = sectionInfo(section)?.code ?? 'ST';
  const suggestedId = stallIdFor(code, nextStallNumber(existingIds, sectionInfo(section)?.floor ?? 1));

  const handleSubmit = () => {
    const parsed = id.trim() ? parseStallId(id, section) : { id: suggestedId };
    if ('error' in parsed) { setError(parsed.error); return; }
    const stallId = parsed.id;
    if (existingIds.some((existing) => existing.toLowerCase() === stallId.toLowerCase())) {
      setError(`Stall ${stallId} already exists. Use a different stall number.`);
      return;
    }
    onSubmit({ id: stallId, section, tenant: 'Vacant', status: 'Available', permit: 'Not Recorded', lastInspection: '-', note: '', ownRent: 0, lca: false });
  };

  return (
    <div className="form-grid">
      <div className="form-row">
        <div className="form-group"><label className="form-label">Section</label><select className="form-select" value={section} onChange={(e) => { setSection(e.target.value); setError(''); }}>{SECTIONS.map(s => <option key={s} value={s}>{s} ({sectionInfo(s)?.code})</option>)}</select></div>
        <div className="form-group">
          <label className="form-label" htmlFor="add-stall-id">Stall ID</label>
          <input id="add-stall-id" className="form-input" placeholder={`${suggestedId} if left blank`} value={id} onChange={(e) => { setId(e.target.value); setError(''); }} aria-describedby="add-stall-id-hint" />
          <span id="add-stall-id-hint" className="form-hint">Type the stall number on the layout — it takes the {code}- prefix of the section.</span>
        </div>
      </div>
      <p className="form-hint">The stall is added as vacant. Its tenant, LCA and BP are recorded when a tenant is added to it under Tenant Records.</p>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'flex-end' }}><button className="btn-outline" onClick={onCancel}>Cancel</button><button className="btn-primary" onClick={handleSubmit}>Add Stall</button></div>
    </div>
  );
}

/* The documentary requirements, presented as the ruled register the office
   actually keeps: one document per line, each carrying its own standing. */
function RequirementsChecklist({ selected, onChange }: { selected: string[]; onChange: (next: string[]) => void }) {
  const toggle = (req: string) => {
    onChange(selected.includes(req) ? selected.filter((r) => r !== req) : [...selected, req]);
  };
  const done = REQUIREMENTS.filter((r) => selected.includes(r)).length;
  const complete = done === REQUIREMENTS.length;

  return (
    <section className="form-section req-section">
      <header className="form-section-head">
        <div className="form-section-title">
          <h4>Documentary Requirements</h4>
          <span className="form-section-note">Tick each document as it is handed in over the counter.</span>
        </div>
        <span className={`req-tally${complete ? ' complete' : ''}`}>{done} of {REQUIREMENTS.length} submitted</span>
      </header>

      <ul className="req-register">
        {REQUIREMENTS.map((req) => {
          const checked = selected.includes(req);
          return (
            <li key={req}>
              <label className={`req-row${checked ? ' done' : ''}`}>
                <input type="checkbox" checked={checked} onChange={() => toggle(req)} />
                <span className="material-symbols-outlined req-mark">{checked ? 'check_box' : 'check_box_outline_blank'}</span>
                <span className="req-name">{req}</span>
                <span className="req-state">{checked ? 'Submitted' : 'Not submitted'}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AddApplicantForm({ existingIds, stalls, tenants, applicants, onSubmit, onCancel }: { existingIds: string[]; stalls: Stall[]; tenants: Tenant[]; applicants: Applicant[]; onSubmit: (a: Applicant) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [section, setSection] = useState(SECTIONS[0]);
  const [stallId, setStallId] = useState('');
  const [requirements, setRequirements] = useState<string[]>([]);
  const [photo, setPhoto] = useState('');
  const [error, setError] = useState('');

  /* Uploading the photo is handing in the 2x2 requirement, so it ticks it. */
  const choosePhoto = (next: string) => {
    setError('');
    setPhoto(next);
    if (next) setRequirements((r) => (r.includes(ID_PHOTO_REQUIREMENT) ? r : [...r, ID_PHOTO_REQUIREMENT]));
  };

  /* Offerable means the office marked it Available and no tenant record holds
     it. An existing application naming the stall does not withhold it — the
     applicant list is a queue of requests, not a set of reservations. */
  const takenByTenant = useMemo(() => new Set(tenants.map((t) => t.stallId)), [tenants]);
  const openStalls = useMemo(
    () => stalls.filter((st) => st.section === section && st.status === 'Available' && !takenByTenant.has(st.id)),
    [stalls, section, takenByTenant],
  );
  /* The rent this application would be signed at. A named stall settles it
     outright; with none chosen yet the section rate stands in, which is the
     figure the office quotes at the counter. */
  const scheduledRent = useMemo(
    () => (stallId ? monthlyRentForStall(stallId) : 0) || monthlyRentForSection(section, stalls),
    [stallId, section, stalls],
  );

  /* Who already asked for each stall, so the clerk is told rather than blocked. */
  const requestedBy = useMemo(() => {
    const map = new Map<string, string>();
    applicants.forEach((a) => { if (a.stallId && !map.has(a.stallId)) map.set(a.stallId, a.name); });
    return map;
  }, [applicants]);

  const handleSubmit = () => {
    if (!name.trim()) { setError('Full name is required.'); return; }
    const badPhone = phoneProblem(phone);
    if (badPhone) { setError(badPhone); return; }
    onSubmit({
      id: nextId('APP', existingIds),
      name: name.trim(),
      phone: phone.trim() || '—',
      stallId: stallId || undefined,
      status: deriveStatus('Incomplete', requirements),
      dateApplied: todayStr(),
      requirements,
      photo,
    });
  };

  return (
    <div className="form-grid">
      <IdPhotoField photo={photo} name={name.trim() || 'the applicant'} onChange={choosePhoto} />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Full Name *</label><input className="form-input" placeholder="Surname, Given names" value={name} onChange={(e) => { setName(e.target.value); setError(''); }} /></div>
        <div className="form-group">
          <label className="form-label">Mobile Number</label>
          <PhoneInput value={phone} onChange={(v) => { setPhone(v); setError(''); }} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Section</label>
          <select className="form-select" value={section} onChange={(e) => { setSection(e.target.value); setStallId(''); setError(''); }}>
            {SECTIONS.map((sec) => <option key={sec} value={sec}>{sec}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Preferred Stall</label>
          <select className="form-select" value={stallId} disabled={openStalls.length === 0} onChange={(e) => { setStallId(e.target.value); setError(''); }}>
            <option value="">{openStalls.length === 0 ? '— None free in this section' : '— Decide later'}</option>
            {openStalls.map((st) => <option key={st.id} value={st.id}>{st.id}{requestedBy.has(st.id) ? ` · also asked for by ${requestedBy.get(st.id)}` : ''}</option>)}
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Monthly Rent (₱)</label>
          <input className="form-input" value={scheduledRent > 0 ? scheduledRent.toLocaleString('en-PH') : '—'} readOnly />
        </div>
        <div className="form-group" />
      </div>
      <RequirementsChecklist selected={requirements} onChange={setRequirements} />
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'flex-end' }}><button className="btn-outline" onClick={onCancel}>Cancel</button><button className="btn-primary" onClick={handleSubmit}>Add Applicant</button></div>
    </div>
  );
}

function AssignStallForm({ applicant, stalls, tenants, onSubmit, onSkip }: { applicant: Applicant; stalls: Stall[]; tenants: Tenant[]; onSubmit: (t: Tenant, checks?: Partial<StallChecks>, printContract?: boolean) => void; onSkip: () => void }) {
  const takenStalls = useMemo(() => new Set(tenants.map((t) => t.stallId)), [tenants]);
  const vacantStalls = useMemo(
    () => stalls.filter((s) => s.status === 'Available' && !takenStalls.has(s.id)),
    [stalls, takenStalls],
  );

  /* Open on the stall the applicant asked for, as long as it is still free. */
  const requested = useMemo(
    () => (applicant.stallId ? vacantStalls.find((v) => v.id === applicant.stallId) : undefined),
    [applicant.stallId, vacantStalls],
  );
  const opening = requested ?? vacantStalls[0];
  const [stallId, setStallId] = useState(opening?.id ?? '');
  const [name, setName] = useState(applicant.name);
  const [phone, setPhone] = useState(() => digitsOnly(applicant.phone));
  const [section, setSection] = useState(() => opening?.section ?? SECTIONS[0]);
  const [rent, setRent] = useState(() => (opening ? rentForStall(opening.id, stalls) : 0));
  const [status, setStatus] = useState('Active');
  /* LCA and BP for the stall being assigned; null until ticked or unticked. */
  const [lca, setLca] = useState<boolean | null>(null);
  const [bp, setBp] = useState<boolean | null>(null);
  /* The application's 2x2 photo carries over; one added here goes back onto it. */
  const [photo, setPhoto] = useState(applicant.photo ?? '');
  const [error, setError] = useState('');

  const duplicate = tenants.find((t) => t.name.trim().toLowerCase() === name.trim().toLowerCase());

  const applyStall = (id: string) => {
    setStallId(id);
    setError('');
    const match = stalls.find((s) => s.id === id);
    if (match && SECTIONS.includes(match.section)) setSection(match.section);
    /* The stall's own rate, or its section's; the officer can still change
       it, but that is the starting figure. */
    const scheduled = rentForStall(id, stalls);
    if (scheduled > 0) setRent(scheduled);
  };

  /* Picking the section by hand re-quotes the rent from the schedule too, so
     the figure never lags behind the section it is meant to belong to. */
  const applySection = (value: string) => {
    setSection(value);
    setError('');
    const scheduled = monthlyRentForSection(value, stalls);
    if (scheduled > 0) setRent(scheduled);
  };

  /* With `printContract`, the tenant record is made and the Contract of Lease
     opens to print, for the stall and rent just settled here. */
  const handleSubmit = (printContract = false) => {
    if (!name.trim()) { setError('Tenant name is required.'); return; }
    if (!stallId) { setError('Select a stall to assign, or skip for now.'); return; }
    const badPhone = phoneProblem(phone);
    if (badPhone) { setError(badPhone); return; }
    onSubmit({
      id: nextId('TEN', tenants.map((t) => t.id)),
      keepers: [],
      barangay: '',
      name: name.trim(),
      phone: phone.trim() || '—',
      stallId,
      section,
      rent,
      status,
      applicantId: applicant.id,
      photo,
      /* Meters are read off the stall later; rent starts unpaid for the month. */
      meters: { Electricity: '', Water: '' },
      rentDueDay: DEFAULT_RENT_DUE_DAY,
      rentPayments: {},
    }, checksFor(stalls.find((s) => s.id === stallId), lca, bp), printContract);
  };
  const chosen = stalls.find((s) => s.id === stallId);

  return (
    <div className="form-grid">
      <div className="approved-banner">
        <span className="material-symbols-outlined">check_circle</span>
        <div>
          <strong>{applicant.name}'s application is approved</strong>
          <span>Assign a stall and confirm the tenancy details to create their tenant record.</span>
        </div>
      </div>

      {vacantStalls.length === 0 ? (
        <div className="form-error">
          <span className="material-symbols-outlined">error</span>
          No vacant stalls are available. Add a stall or free one up, then create this tenant from Tenant Records.
        </div>
      ) : (
        <>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Assign Stall *</label>
              <select className="form-select" value={stallId} onChange={(e) => applyStall(e.target.value)}>
                {vacantStalls.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.section}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Section</label>
              <select className="form-select" value={section} onChange={(e) => applySection(e.target.value)}>{SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}</select>
            </div>
          </div>

          <IdPhotoField
            photo={photo}
            name={name}
            removable={false}
            onChange={(p) => { setPhoto(p); setError(''); }}
          />

          <div className="form-row">
            <div className="form-group"><label className="form-label">Tenant Name *</label><input className="form-input" value={name} onChange={(e) => { setName(e.target.value); setError(''); }} /></div>
            <div className="form-group"><label className="form-label">Mobile Number</label><PhoneInput value={phone} onChange={(v) => { setPhone(v); setError(''); }} /></div>
          </div>

          <div className="form-row">
            <div className="form-group"><label className="form-label">Monthly Rent (₱)</label><input className="form-input" type="number" min="0" step="500" value={rent} onChange={(e) => setRent(toAmount(e.target.value))} /></div>
            <div className="form-group"><label className="form-label">Tenant Status</label><select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="Active">Active</option><option value="Expiring Soon">Expiring Soon</option></select></div>
          </div>

          <div className="form-row">
            <ChecksField lca={lca ?? chosen?.lca ?? false} bp={bp ?? chosen?.permit === 'With BP'} bpUnset={bp === null && chosen?.permit === 'Not Recorded'} onLca={setLca} onBp={setBp} />
            <div className="form-group" />
          </div>

          {duplicate && <span className="form-hint error">A tenant named "{duplicate.name}"{duplicate.stallId && duplicate.stallId !== '—' ? ` (stall ${duplicate.stallId})` : ''} already exists — check this is not a duplicate.</span>}
        </>
      )}

      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}

      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'space-between' }}>
        <button className="btn-outline" onClick={onSkip}>Skip for now</button>
        {vacantStalls.length > 0 && (
          <div className="modal-footer-group">
            <button className="btn-outline" onClick={() => handleSubmit(true)}><span className="material-symbols-outlined">contract</span>Create &amp; Print Contract</button>
            <button className="btn-primary" onClick={() => handleSubmit()}><span className="material-symbols-outlined">how_to_reg</span>Create Tenant Record</button>
          </div>
        )}
      </div>
    </div>
  );
}

function AddTenantForm({ existingIds, stalls, tenants, onSubmit, onCancel }: { existingIds: string[]; stalls: Stall[]; tenants: Tenant[]; onSubmit: (t: Tenant, checks?: Partial<StallChecks>) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [stallId, setStallId] = useState('');
  const [section, setSection] = useState(SECTIONS[0]);
  const [rent, setRent] = useState(() => monthlyRentForSection(SECTIONS[0], stalls));
  const [rentDueDay, setRentDueDay] = useState(DEFAULT_RENT_DUE_DAY);
  const [status, setStatus] = useState('Active');
  const [barangay, setBarangay] = useState('');
  const [electricMeter, setElectricMeter] = useState('');
  const [waterMeter, setWaterMeter] = useState('');
  const [keeperDrafts, setKeeperDrafts] = useState<KeeperDraft[]>([]);
  const [lca, setLca] = useState<boolean | null>(null);
  const [bp, setBp] = useState<boolean | null>(null);
  const [photo, setPhoto] = useState('');
  const [error, setError] = useState('');

  /* The section and the rent follow the stall, as Section 43 sets the rent
     by the kind of stall; the officer can still change either. */
  const applySection = (value: string) => {
    setSection(value);
    const scheduled = monthlyRentForSection(value, stalls);
    if (scheduled > 0) setRent(scheduled);
  };
  const applyStall = (value: string) => {
    setStallId(value);
    setError('');
    const match = stalls.find((s) => s.id.toLowerCase() === value.trim().toLowerCase());
    if (match && SECTIONS.includes(match.section)) applySection(match.section);
    /* A stall with its own rate quotes that instead of its section's. */
    if (match && hasOwnRent(match)) setRent(match.ownRent);
  };

  const handleSubmit = () => {
    if (!name.trim()) { setError('Tenant name is required.'); return; }
    const trimmedStall = stalls.find((s) => s.id.toLowerCase() === stallId.trim().toLowerCase())?.id ?? stallId.trim();
    if (trimmedStall) {
      const occupant = tenants.find((t) => t.stallId.toLowerCase() === trimmedStall.toLowerCase());
      if (occupant) { setError(`Stall ${trimmedStall} is already assigned to ${occupant.name}.`); return; }
    }
    const problem = phoneProblem(phone) || keeperDraftsProblem(keeperDrafts);
    if (problem) { setError(problem); return; }
    onSubmit({
      id: nextId('TEN', existingIds), name: name.trim(), phone: phone.trim() || '—', barangay: barangay.trim(),
      stallId: trimmedStall || '—', section, rent, status, photo,
      keepers: resolveKeepers(keeperDrafts),
      meters: { Electricity: electricMeter.trim(), Water: waterMeter.trim() },
      rentDueDay: clampDueDay(rentDueDay),
      rentPayments: {},
    }, checksFor(stalls.find((s) => s.id === trimmedStall), lca, bp));
  };
  const chosen = stalls.find((s) => s.id.toLowerCase() === stallId.trim().toLowerCase());

  return (
    <div className="form-grid">
      <IdPhotoField photo={photo} name={name.trim() ? registerName(name) : 'the new tenant'} onChange={(p) => { setPhoto(p); setError(''); }} />
      <div className="form-row">
        <div className="form-group"><label className="form-label" htmlFor="tenant-name">Tenant Name *</label><input id="tenant-name" className="form-input" placeholder="Surname, Given names" value={name} onChange={(e) => { setName(e.target.value); setError(''); }} aria-describedby="tenant-name-hint" /><span id="tenant-name-hint" className="form-hint">{name.trim() ? `Tenant Records will list this as ${registerName(name)}.` : 'Write the surname first, then a comma — e.g. Redona, Narcisa.'}</span></div>
        <div className="form-group">
          <label className="form-label">Mobile Number</label>
          <PhoneInput value={phone} onChange={(v) => { setPhone(v); setError(''); }} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Barangay</label>
          <input className="form-input" placeholder="e.g. Barangay Poblacion" value={barangay} onChange={(e) => { setBarangay(e.target.value); setError(''); }} />
        </div>
        <div className="form-group">
          <label className="form-label">Stall ID</label>
          <input className="form-input" placeholder="e.g. KS-74" list="stall-id-options" value={stallId} onChange={(e) => applyStall(e.target.value)} />
          <datalist id="stall-id-options">{stalls.filter((s) => s.status === 'Available').map((s) => <option key={s.id} value={s.id}>{s.section}</option>)}</datalist>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group"><label className="form-label">Section</label><select className="form-select" value={section} onChange={(e) => applySection(e.target.value)}>{SECTIONS.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
        <div className="form-group"><label className="form-label">Monthly Rent (₱)</label><input className="form-input" type="number" min="0" step="500" value={rent} onChange={(e) => setRent(toAmount(e.target.value))} /></div>
      </div>
      <div className="form-row">
        <div className="form-group"><label className="form-label">Status</label><select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="Active">Active</option><option value="Expiring Soon">Expiring Soon</option></select></div>
        <div className="form-group">
          <label className="form-label">Rent Due Day</label>
          <RentDueDaySelect value={String(rentDueDay)} onChange={(v) => setRentDueDay(clampDueDay(v))} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Electricity Meter Number</label>
          <input className="form-input" list="add-tenant-electric-meters" placeholder="Serial number on the meter" value={electricMeter} onChange={(e) => setElectricMeter(e.target.value)} />
          <ElectricMeterOptions id="add-tenant-electric-meters" />
        </div>
        <div className="form-group">
          <label className="form-label">Water Meter Number</label>
          <input className="form-input" placeholder="e.g. WM-2301" value={waterMeter} onChange={(e) => setWaterMeter(e.target.value)} />
        </div>
      </div>
      <div className="form-row">
        <ChecksField lca={lca ?? chosen?.lca ?? false} bp={bp ?? chosen?.permit === 'With BP'} bpUnset={bp === null && (!chosen || chosen.permit === 'Not Recorded')} onLca={setLca} onBp={setBp} />
        <div className="form-group" />
      </div>
      <StallkeeperEditor drafts={keeperDrafts} onChange={(next) => { setKeeperDrafts(next); setError(''); }} />
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'flex-end' }}><button className="btn-outline" onClick={onCancel}>Cancel</button><button className="btn-primary" onClick={handleSubmit}>Add Tenant</button></div>
    </div>
  );
}

function AddLogForm({ existingIds, onSubmit, onCancel }: { existingIds: string[]; onSubmit: (l: LogEntry) => void; onCancel: () => void }) {
  const [type, setType] = useState(LOG_TYPES[0]);
  const [details, setDetails] = useState('');
  const [error, setError] = useState('');
  /* A visitation: how many came, and a name box for each. Names typed into
     boxes beyond a count that is then lowered are kept, in case it goes back up. */
  const [visitorCount, setVisitorCount] = useState('1');
  const [names, setNames] = useState<string[]>([]);
  const visitation = type === 'Visitation';
  const count = Number(visitorCount);
  const countOk = Number.isInteger(count) && count >= 1 && count <= MAX_VISITORS;
  const nameRows = Array.from({ length: countOk ? count : Math.min(Math.max(1, Math.floor(count) || 1), MAX_VISITORS) }, (_, i) => names[i] ?? '');
  const setName = (i: number, value: string) => setNames((prev) => {
    const next = [...prev];
    while (next.length <= i) next.push('');
    next[i] = value;
    return next;
  });

  const handleSubmit = () => {
    if (visitation && !countOk) { setError(`Enter how many people visited — a whole number from 1 to ${MAX_VISITORS}.`); return; }
    if (!details.trim()) { setError(visitation ? 'Enter who visited and why — the office or organisation and the purpose of the visit.' : 'Enter the details of this log entry.'); return; }
    onSubmit({
      id: nextId('LOG', existingIds), date: todayIso(), time: nowTimeStr(), type, details: details.trim(),
      visitorCount: visitation ? count : 0,
      visitors: visitation ? nameRows.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean) : [],
    });
  };

  return (
    <div className="form-grid">
      <div className="form-group"><label className="form-label" htmlFor="log-type">Entry Type</label><select id="log-type" className="form-select" value={type} onChange={(e) => { setType(e.target.value); setError(''); }}>{LOG_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
      {visitation && (
        <>
          <div className="form-group">
            <label className="form-label" htmlFor="log-visitor-count">Number of Visitors *</label>
            <input id="log-visitor-count" className="form-input" type="number" inputMode="numeric" min={1} max={MAX_VISITORS} step={1} value={visitorCount}
              onChange={(e) => { setVisitorCount(e.target.value); setError(''); }} aria-describedby="log-visitor-count-hint" />
            <span id="log-visitor-count-hint" className="form-hint">How many people came to the office, from 1 to {MAX_VISITORS}. A name box appears for each.</span>
          </div>
          <fieldset className="form-group visitor-names">
            <legend className="form-label">Names of Visitors</legend>
            <div className="visitor-name-list">
              {nameRows.map((name, i) => (
                <input key={i} className="form-input" value={name} placeholder={`Visitor ${i + 1}`} aria-label={`Name of visitor ${i + 1}`}
                  onChange={(e) => { setName(i, e.target.value); setError(''); }} />
              ))}
            </div>
            <span className="form-hint">Write each as Surname, Given names. Leave a box blank if that visitor gave no name; the entry still counts them.</span>
          </fieldset>
        </>
      )}
      <div className="form-group"><label className="form-label" htmlFor="log-details">{visitation ? 'Purpose of the Visit *' : 'Details *'}</label><textarea id="log-details" className="form-textarea" placeholder={visitation ? 'Office or organisation, and what the visit was about…' : 'Describe the event or activity...'} value={details} onChange={(e) => { setDetails(e.target.value); setError(''); }} /></div>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      <div className="modal-footer" style={{ padding: 0, borderTop: 'none', justifyContent: 'flex-end' }}><button className="btn-outline" onClick={onCancel}>Cancel</button><button className="btn-primary" onClick={handleSubmit}>Add Entry</button></div>
    </div>
  );
}

/* ============================================================
   Detail Views
   ============================================================ */

function StallDetailView({ stall, occupant, bills, onEdit, onClose, onVerify }: { stall: Stall; occupant?: Tenant; bills: UtilityBill[]; onEdit: () => void; onClose: () => void; onVerify: () => void }) {
  const billed = bills.reduce((sum, b) => sum + b.amount, 0);
  const unpaid = bills.filter((b) => b.status === 'Unpaid').reduce((sum, b) => sum + b.amount, 0);

  return (<>
    <RecordSheet
      title={`Stall ${stall.id}`}
      subtitle={`${stall.section} \u00b7 Last inspected ${stall.lastInspection && stall.lastInspection !== '-' ? stall.lastInspection : 'not yet recorded'}`}
      badge={<StatusBadge status={stall.status} />}
    >
      <RecordSection title="Stall Particulars" icon="storefront">
        <div className="record-grid">
          <RecordRow label="Stall Number" value={stall.id} />
          <RecordRow label="Market Section" value={stall.section} />
          <RecordRow label="Occupancy Status" node={<StatusBadge status={stall.status} />} />
          <RecordRow label="Last Inspection" value={stall.lastInspection === '-' ? '' : stall.lastInspection} />
          <ChecksRecord stall={stall} />
          <RecordRow label="Sheet Note" value={stall.note} />
          <RecordRow label="Monthly Rent" value={money(stallRent(activeSectionRents, stall))} />
          <RecordRow label="Rent Basis" value={rentBasis(stall)} />
        </div>
      </RecordSection>

      <RecordSection title="Assigned Tenant" icon="person">
        {occupant ? (
          <div className="record-grid">
            <RecordRow label="Tenant Name" value={occupant.name} />
            <RecordRow label="Contact Number" value={formatPhone(occupant.phone)} />
            <RecordRow label="Monthly Rent Charged" value={money(occupant.rent)} />
          </div>
        ) : <RecordNote>This stall has no tenant record assigned to it.</RecordNote>}
      </RecordSection>

      <RecordSection title={(occupant?.keepers.length ?? 0) > 1 ? `Stallkeepers (${occupant?.keepers.length})` : 'Stallkeeper Information'} icon="storefront">
        <StallkeeperRecord
          keepers={occupant?.keepers ?? []}
          emptyText={occupant ? 'No stallkeeper has been registered for this tenant.' : 'No stallkeeper on record — the stall is unassigned.'}
        />
      </RecordSection>

      <RecordSection title="Utility Summary" icon="bolt">
        <div className="record-grid">
          <RecordRow label="Total Billed" value={money(billed)} />
          <RecordRow label="Bills Issued" value={String(bills.length)} />
        </div>
        <RecordTotal label="Outstanding Balance" value={money(unpaid)} />
      </RecordSection>
    </RecordSheet>

    <BillHistory bills={bills} emptyText={`No electricity or water bills have been issued for stall ${stall.id} yet.`} />
    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-outline" onClick={onVerify}><span className="material-symbols-outlined">fact_check</span>Stall / Space Verification</button>
      <button className="btn-primary" onClick={onEdit}><span className="material-symbols-outlined">edit</span>Edit Details</button>
    </div>
  </>);
}

export function StallEditForm({ stall, occupant, bills, existingIds, onSave, onClose }: { stall: Stall; occupant?: Tenant; bills: UtilityBill[]; existingIds: string[]; onSave: (s: Stall, opts?: SaveOpts, previous?: Stall) => void; onClose: () => void }) {
  // Blank draft — anything left blank keeps what the stall already has.
  const [section, setSection] = useState('');
  const [tenant, setTenant] = useState('');
  const [status, setStatus] = useState<'' | StallStatus>('');
  const [permit, setPermit] = useState<'' | PermitStatus>('');
  const [lastInspection, setLastInspection] = useState('');
  /* Rent: keep as it is, follow the section rate, or an individual rate. */
  const [rentMode, setRentMode] = useState<'' | 'section' | 'own'>('');
  const [ownRent, setOwnRent] = useState('');
  const [lca, setLca] = useState<boolean | null>(null);

  const locked = !!occupant;
  const recordedTenant = stall.tenant === 'Vacant' ? '' : stall.tenant;
  const dirty = !!(section || tenant.trim() || status || (permit && permit !== stall.permit) || lastInspection.trim() || rentMode === 'section' || (rentMode === 'own' && ownRent.trim()) || (lca !== null && lca !== stall.lca));
  /* A tenant record holds the stall, but it does not mean the stall is trading —
     a temporarily closed or abandoned one keeps that state through an edit. */
  const heldFallback: StallStatus = HELD_STATUSES.includes(stall.status) ? stall.status : 'Occupied';
  const effectiveStatus: StallStatus = locked ? (status || heldFallback) : (status || stall.status);
  /* Choosing Available on a held stall ends the tenancy — flagged in the form
     before it is saved, because the tenant record does not come back. */
  const releasing = locked && effectiveStatus === 'Available';
  /* The stall ID carries its section's code, so a stall moved to another
     section keeps its number under the new code: KS-74 becomes FS-74. */
  const movedTo = section && section !== stall.section ? section : '';
  const renumbered = movedTo ? renumberForSection(stall.id, movedTo) : stall.id;

  const merged = (): Stall => {
    const nextTenant = effectiveStatus === 'Available'
      ? 'Vacant'
      : locked ? occupant.name : (keepText(tenant, recordedTenant) || 'Vacant');
    return {
      ...stall,
      id: renumbered,
      section: section || stall.section,
      tenant: nextTenant,
      status: effectiveStatus,
      permit: permit || stall.permit,
      lastInspection: keepText(lastInspection, stall.lastInspection) || '-',
      ownRent: rentMode === 'section' ? 0 : rentMode === 'own' && ownRent.trim() ? toAmount(ownRent) : stall.ownRent,
      lca: lca ?? stall.lca,
    };
  };

  const nextSection = section || stall.section;
  const sectionFigure = sectionRate(activeSectionRents, nextSection);

  const commit = () => {
    const next = merged();
    if (rentMode === 'own' && ownRent.trim() && isNegative(ownRent)) return 'The monthly rent cannot be negative.';
    if (rentMode === 'own' && ownRent.trim() && toAmount(ownRent) === 0) return 'Enter the individual monthly rate, or choose to follow the section rate.';
    if (!locked && HELD_STATUSES.includes(next.status) && next.tenant === 'Vacant') {
      return 'Enter the tenant holding this stall, or set the status back to Available.';
    }
    if (next.id !== stall.id && existingIds.includes(next.id)) {
      return `Stall ${next.id} already exists, so this stall cannot take that number in ${next.section}. Renumber or remove ${next.id} first.`;
    }
    onSave(next, {}, stall);
    return '';
  };

  const form = useSaveChanges(dirty, commit);
  const edit = <T,>(set: (v: T) => void) => (value: T) => { form.clearError(); set(value); };

  return (<>
    <div className="form-grid">
      <SaveNote error={form.error} />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Stall ID</label><input className="form-input" value={stall.id} disabled /></div>
        <div className="form-group">
          <label className="form-label">Section</label>
          <select className="form-select" value={section} onChange={(e) => edit(setSection)(e.target.value)}>
            <option value="">— Keep {stall.section}</option>
            {[...new Set([stall.section, ...SECTIONS])].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          {movedTo && renumbered !== stall.id && (
            <span className="form-hint">
              Saving renumbers this stall {renumbered}.{occupant ? ' Its tenant record' : ''}{occupant && bills.length > 0 ? ',' : ''}{bills.length > 0 ? ' its utility bills' : ''}{occupant || bills.length > 0 ? ' and any application naming it move with it.' : ' Any application naming it moves with it.'}
            </span>
          )}
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Tenant</label>
          <input className="form-input" value={locked ? occupant.name : tenant} disabled={locked} placeholder={locked ? '' : keepHint(recordedTenant || 'Vacant')} onChange={(e) => edit(setTenant)(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Status</label>
          <select className="form-select" value={status} onChange={(e) => edit(setStatus)(e.target.value as StallStatus)}>
            <option value="">— Keep {stall.status}</option>
            {STALL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          {releasing && (
            <span className="form-hint error">
              Saving will remove {occupant.name} from tenant records and leave {stall.id} vacant. Their utility bills are kept as billing history. This cannot be undone.
            </span>
          )}
        </div>
        <ChecksField
          lca={lca ?? stall.lca}
          bp={(permit || stall.permit) === 'With BP'}
          bpUnset={!permit && stall.permit === 'Not Recorded'}
          onLca={(v) => edit(setLca)(v)}
          onBp={(v) => edit(setPermit)(v ? 'With BP' : 'No BP')}
        />
      </div>
      <div className="form-group">
        <label className="form-label">Last Inspection</label>
        {/* The form's own column spacing, so the box and button line up with the fields above. */}
        <div className="form-row">
          <input className="form-input" value={lastInspection} placeholder={keepHint(stall.lastInspection)} onChange={(e) => edit(setLastInspection)(e.target.value)} />
          <button className="btn-outline" type="button" onClick={() => edit(setLastInspection)(todayStr())}>Inspected Today</button>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Monthly Rent</label>
          <select className="form-select" value={rentMode} onChange={(e) => edit(setRentMode)(e.target.value as '' | 'section' | 'own')}>
            <option value="">— Keep {money(stallRent(activeSectionRents, stall))} ({hasOwnRent(stall) ? 'individual rate' : 'section rate'})</option>
            <option value="section">Follow the {nextSection} section rate ({money(sectionFigure)})</option>
            <option value="own">Individual rate for this stall</option>
          </select>
          <span className="form-hint">
            {rentMode === 'section'
              ? `This stall will pay the section rate and follow it when the section rate changes.`
              : rentMode === 'own'
                ? 'An individual rate stays put when the section rate changes.'
                : 'Section rates are set under Stall Management › Section Rents.'}
            {occupant ? ` ${occupant.name}'s rent follows the stall.` : ''}
          </span>
        </div>
        <div className="form-group">
          <label className="form-label">Individual Rate (₱)</label>
          <input className="form-input" type="number" min="0" step="50" disabled={rentMode !== 'own'} placeholder={rentMode === 'own' ? (hasOwnRent(stall) ? `On record: ${money(stall.ownRent)}` : 'e.g. 1200') : 'Choose “Individual rate” first'} value={ownRent} onChange={(e) => edit(setOwnRent)(e.target.value)} />
        </div>
      </div>
      {occupant && (
        <div className="detail-grid">
          <div className="detail-field">
            <span className="detail-label">Stallkeeper{occupant.keepers.length > 1 ? 's' : ''}</span>
            <span className={`detail-value${occupant.keepers.length ? '' : ' muted'}`}>{keeperSummary(occupant.keepers) || 'None registered'}</span>
          </div>
          <div className="detail-field">
            <span className="detail-label">Contact Number{occupant.keepers.length > 1 ? 's' : ''}</span>
            <span className={`detail-value${occupant.keepers.some((k) => k.phone) ? '' : ' muted'}`}>
              {occupant.keepers.filter((k) => k.phone).map((k) => formatPhone(k.phone)).join(', ') || '—'}
            </span>
          </div>
          <div className="detail-field">
            <span className="detail-label">Managed From</span>
            <span className={`detail-value${occupant.keepers.some((k) => k.barangay) ? '' : ' muted'}`}>
              {[...new Set(occupant.keepers.map((k) => k.barangay).filter(Boolean))].join(', ') || '—'}
            </span>
          </div>
        </div>
      )}
    </div>
    <BillHistory bills={bills} emptyText={`No electricity or water bills have been issued for stall ${stall.id} yet.`} />
    <EditActions dirty={dirty} onSave={form.save} onCancel={onClose} />
  </>);
}

function ApplicantDetailView({ applicant, onReview, onPrintContract, onClose }: { applicant: Applicant; onReview: () => void; onPrintContract: () => void; onClose: () => void }) {
  const missing = REQUIREMENTS.filter((r) => !applicant.requirements.includes(r));

  return (<>
    <RecordSheet
      title={applicant.name}
      subtitle={`Application ${applicant.id} \u00b7 Filed ${applicant.dateApplied || 'date not recorded'}`}
      badge={<StatusBadge status={applicant.status} />}
    >
      <RecordSection title="Applicant Particulars" icon="badge">
        <div className="record-photo">
          <IdPhotoFrame photo={applicant.photo} name={applicant.name} />
        </div>
        <div className="record-grid">
          <RecordRow label="Full Name" value={applicant.name} />
          <RecordRow label="Contact Number" value={formatPhone(applicant.phone)} />
          <RecordRow label="Date Applied" value={applicant.dateApplied} />
        </div>
      </RecordSection>

      <RecordSection title="Documentary Requirements" icon="fact_check">
        <div className="record-checklist">
          {REQUIREMENTS.map((r) => {
            const submitted = applicant.requirements.includes(r);
            return (
              <div className={`record-check${submitted ? ' done' : ''}`} key={r}>
                <span className="material-symbols-outlined">{submitted ? 'check_circle' : 'radio_button_unchecked'}</span>
                <span className="record-check-label">{r}</span>
                <span className="record-check-state">{submitted ? 'Submitted' : 'Not submitted'}</span>
              </div>
            );
          })}
        </div>
        <RecordTotal label="Requirements Complete" value={`${applicant.requirements.length} of ${REQUIREMENTS.length}`} />
        {missing.length > 0 && <RecordNote>Still outstanding: {missing.join(', ')}.</RecordNote>}
      </RecordSection>
    </RecordSheet>

    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-outline" onClick={onPrintContract}><span className="material-symbols-outlined">contract</span>Print Contract</button>
      <button className="btn-primary" onClick={onReview}><span className="material-symbols-outlined">fact_check</span>Review Application</button>
    </div>
  </>);
}

function ApplicantReviewForm({ applicant, current, onSave, onClose }: { applicant: Applicant; current: Applicant; onSave: (a: Applicant, opts?: SaveOpts, previous?: Applicant, promptAssign?: boolean) => void; onClose: () => void }) {
  // Blank draft — anything left blank keeps what the application already has.
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [status, setStatus] = useState<'' | ApplicantStatus>('');

  /* The checklist is ticked in the draft like every other field, so a document
     can be ticked and un-ticked freely before any of it is committed. */
  const [requirements, setRequirements] = useState<string[]>(() => [...current.requirements]);
  const reqsChanged = REQUIREMENTS.some((r) => requirements.includes(r) !== current.requirements.includes(r));
  const [photo, setPhoto] = useState(current.photo ?? '');
  const photoChanged = photo !== (current.photo ?? '');
  const dirty = !!(name.trim() || phone.trim() || status || reqsChanged || photoChanged);

  /* A photo uploaded here is the 2x2 requirement handed in, so it ticks the
     box in the draft, where it can still be unticked before saving. */
  const choosePhoto = (next: string) => {
    form.clearError();
    setPhoto(next);
    if (next) setRequirements((r) => (r.includes(ID_PHOTO_REQUIREMENT) ? r : [...r, ID_PHOTO_REQUIREMENT]));
  };

  const merged = (overrideStatus?: ApplicantStatus): Applicant => {
    const base = status || current.status;
    return {
      ...current,
      name: keepText(name, current.name),
      phone: keepText(phone, current.phone) || '—',
      requirements,
      photo,
      /* A tick that completes or breaks the checklist moves the standing with
         it, unless the officer chose a status explicitly. */
      status: overrideStatus ?? (reqsChanged && !status ? deriveStatus(base, requirements) : base),
    };
  };

  const commit = () => {
    const badPhone = phoneProblem(phone);
    if (badPhone) return badPhone;
    onSave(merged(), {}, applicant);
    return '';
  };

  const form = useSaveChanges(dirty, commit);
  const edit = <T,>(set: (v: T) => void) => (value: T) => { form.clearError(); set(value); };

  /* Approving or rejecting is a decision in its own right: it saves the draft
     along with it, so there is no separate Save Changes step to remember. */
  const decide = (nextStatus: ApplicantStatus) => {
    const badPhone = phoneProblem(phone);
    if (badPhone) { form.showError(badPhone); return; }
    onSave(merged(nextStatus), { close: true }, applicant, nextStatus === 'Approved' && applicant.status !== 'Approved');
  };

  return (<>
    <div className="form-grid">
      <SaveNote error={form.error} />
      <IdPhotoField
        photo={photo}
        name={current.name}
        onChange={choosePhoto}
      />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Applicant ID</label><input className="form-input" value={current.id} disabled /></div>
        <div className="form-group"><label className="form-label">Date Applied</label><input className="form-input" value={current.dateApplied} disabled /></div>
      </div>
      <div className="form-row">
        <div className="form-group"><label className="form-label">Full Name</label><input className="form-input" value={name} placeholder={keepHint(current.name)} onChange={(e) => edit(setName)(e.target.value)} /></div>
        <div className="form-group"><label className="form-label">Mobile Number</label><PhoneInput value={phone} placeholder={keepHint(formatPhone(current.phone))} onChange={edit(setPhone)} /></div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Status</label>
          <select className="form-select" value={status} onChange={(e) => edit(setStatus)(e.target.value as ApplicantStatus)}>
            <option value="">— Keep {current.status}</option>
            <option value="Pending Review">Pending Review</option>
            <option value="Incomplete">Incomplete</option>
            <option value="No BP">No BP</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
          </select>
        </div>
      </div>

      <RequirementsChecklist selected={requirements} onChange={edit(setRequirements)} />

      <div className="applicant-decision">
        <div className="applicant-decision-left">
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={form.save} disabled={!dirty} title={dirty ? undefined : 'Change a field first'}>
            <span className="material-symbols-outlined">save</span>Save Changes
          </button>
        </div>
        <div className="applicant-decision-right">
          {current.status !== 'Rejected' && <button className="btn-outline-danger" onClick={() => decide('Rejected')}>Reject</button>}
          {current.status !== 'Approved' && <button className="btn-outline-success" onClick={() => decide('Approved')}>Approve</button>}
        </div>
      </div>
    </div>
  </>);
}

/* ============================================================
   Record Sheet — shared formal read-only detail presentation
   ============================================================ */

function RecordSheet({ title, subtitle, badge, children }: { title: string; subtitle: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <div className="record-sheet">
      <header className="record-header">
        <div>
          <h3 className="record-title">{title}</h3>
          <p className="record-subtitle">{subtitle}</p>
        </div>
        {badge}
      </header>
      {children}
    </div>
  );
}

function RecordSection({ title, icon, children }: { title: string; icon?: string; children: ReactNode }) {
  return (
    <section className="record-section">
      <h4 className="record-section-title">
        {icon && <span className="material-symbols-outlined">{icon}</span>}
        {title}
      </h4>
      {children}
    </section>
  );
}

function RecordRow({ label, value, node }: { label: string; value?: string; node?: ReactNode }) {
  const text = value && value.trim() && value.trim() !== '\u2014' ? value.trim() : '';
  return (
    <div className="record-row">
      <span className="record-label">{label}</span>
      {node ? <span className="record-value">{node}</span>
            : <span className={`record-value${text ? '' : ' empty'}`}>{text || 'Not on record'}</span>}
    </div>
  );
}

function RecordTotal({ label, value }: { label: string; value: string }) {
  return (
    <div className="record-total">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function RecordNote({ children }: { children: ReactNode }) {
  return <p className="record-note">{children}</p>;
}

/* ============================================================
   Tenant Details — the formal tenant record
   ============================================================

   A document, not a form. Everything the office keeps on one tenancy sits on
   one sheet, in the order it is read across the counter, and nothing on it can
   be changed: every change goes through Edit Details, and rent is marked paid
   from the Tenant Records register. */

type RecordField = { label: string; value?: string; node?: ReactNode; wide?: boolean };

/* Boxed fields, as on a printed form: the label small at the top of its box,
   the entry beneath it. A blank entry says so rather than leaving a gap. */
function TenantRecordFields({ fields }: { fields: RecordField[] }) {
  return (
    <dl className="tr-fields">
      {fields.map((f) => {
        const text = f.value && f.value.trim() && f.value.trim() !== '\u2014' ? f.value.trim() : '';
        return (
          <div className={`tr-field${f.wide ? ' wide' : ''}`} key={f.label}>
            <dt>{f.label}</dt>
            <dd className={f.node || text ? undefined : 'empty'}>{f.node ?? (text || 'Not on record')}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function TenantRecordSection({ no, title, aside, tone, children }: { no: number; title: string; aside?: string; tone?: 'good' | 'bad'; children: ReactNode }) {
  return (
    <section className="tr-section" aria-labelledby={`tr-section-${no}`}>
      <header className="tr-section-head">
        <h4 id={`tr-section-${no}`}><span className="tr-section-no">{no}</span>{title}</h4>
        {aside && <span className={`tr-section-aside${tone ? ` ${tone}` : ''}`}>{aside}</span>}
      </header>
      {children}
    </section>
  );
}

/* A history table on the record, or a line saying there is nothing to list.
   Columns named in `num` hold figures and are set flush right. */
function TenantRecordTable({ head, num = [], empty, children, foot }: { head: string[]; num?: string[]; empty: string; children: ReactNode[]; foot?: ReactNode }) {
  if (children.length === 0) return <p className="tr-empty">{empty}</p>;
  return (
    <div className="tr-table-wrap">
      <table className="tr-table">
        <thead><tr>{head.map((h) => <th key={h} scope="col" className={num.includes(h) ? 'num' : undefined}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
    </div>
  );
}

const RECORD_ROWS_SHOWN = 12;

export function TenantDetailView({ tenant, stall, bills, violations, onEdit, onClose }: { tenant: Tenant; stall?: Stall; bills: UtilityBill[]; violations: Violation[]; onEdit: () => void; onClose: () => void }) {
  const name = registerName(tenant.name);
  const hasStall = !!tenant.stallId && tenant.stallId !== '\u2014';
  const period = currentPeriod();
  const rentStatus = rentStatusOf(tenant, period);
  const paid = rentStatus === 'Paid';
  const payment = rentPaymentFor(tenant, period);
  const late = rentDaysLate(tenant, period);
  const quote = rentQuoteToday(tenant, period);
  const collected = rentTotalPaid(tenant);
  const payments = rentPaymentHistory(tenant);

  const sortedBills = [...bills].sort((a, b) => b.period.localeCompare(a.period) || b.id.localeCompare(a.id));
  const unpaidUtilities = sortedBills.filter((b) => b.status === 'Unpaid').reduce((s, b) => s + b.amount, 0);
  const sortedViolations = [...violations].sort((a, b) =>
    (a.status === 'Open' ? 0 : 1) - (b.status === 'Open' ? 0 : 1) || b.dateRecorded.localeCompare(a.dateRecorded) || b.id.localeCompare(a.id));
  const openViolations = sortedViolations.filter((v) => v.status === 'Open');
  const openPoints = openViolations.reduce((s, v) => s + v.points, 0);

  const yesNo = (on: boolean, yes: string, no: string, unknown?: boolean) => (
    <span className="tr-check">{unknown ? <><Tick on={false} unknown /> Not recorded</> : <><Tick on={on} /> {on ? yes : no}</>}</span>
  );

  return (<>
    <article className="tenant-record" aria-label={`Tenant record of ${name}`}>
      <header className="tr-masthead">
        <img className="tr-seal" src="./logo.jpg" alt="" />
        <div className="tr-office">
          <span className="tr-office-lgu">Municipality of Tanauan, Leyte</span>
          <span className="tr-office-name">Public Market Office</span>
          <span className="tr-office-doc">Tenant Record</span>
        </div>
        <div className="tr-number">
          <span>Tenant No.</span>
          <strong>{tenant.id}</strong>
        </div>
      </header>

      <section className="tr-identity" aria-label="Tenant">
        <IdPhotoFrame photo={tenant.photo} name={name} />
        <div className="tr-identity-main">
          <h3 className="tr-name">{name}</h3>
          <p className="tr-post">{hasStall ? `Stall ${tenant.stallId} \u00b7 ${tenant.section} Section` : `No stall assigned \u00b7 ${tenant.section} Section`}</p>
          <ul className="tr-identity-meta">
            <li><span className="material-symbols-outlined" aria-hidden="true">call</span>{tenant.phone && tenant.phone !== '\u2014' ? formatPhone(tenant.phone) : 'No contact number'}</li>
            <li><span className="material-symbols-outlined" aria-hidden="true">location_on</span>{tenant.barangay || 'Barangay not recorded'}</li>
            <li><span className="material-symbols-outlined" aria-hidden="true">description</span>{tenant.applicantId ? `From Application ${tenant.applicantId}` : 'Added directly, no application'}</li>
          </ul>
        </div>
        <div className="tr-standing">
          <span>Tenancy Status</span>
          <TenantStatusBadge status={tenant.status} />
        </div>
      </section>

      <div className="tr-figures">
        <div className="tr-figure"><span>Monthly Rent</span><strong>{money(tenant.rent)}</strong></div>
        <div className="tr-figure"><span>{formatPeriod(period)}</span><strong><RentStatusBadge status={rentStatus} /></strong></div>
        <div className="tr-figure"><span>Rent Collected</span><strong>{money(collected)}</strong></div>
        <div className="tr-figure"><span>Unpaid Utilities</span><strong className={unpaidUtilities > 0 ? 'bad' : undefined}>{money(unpaidUtilities)}</strong></div>
        <div className="tr-figure"><span>Open Violations</span><strong className={openViolations.length > 0 ? 'bad' : undefined}>{openViolations.length}</strong></div>
      </div>

      <TenantRecordSection no={1} title="Personal Information">
        <TenantRecordFields fields={[
          { label: 'Full Name', value: name },
          { label: 'Contact Number', value: formatPhone(tenant.phone) },
          { label: 'Barangay', value: tenant.barangay },
          { label: 'Tenant No.', value: tenant.id },
          { label: 'Application No.', value: tenant.applicantId ?? 'None \u2014 added directly' },
          { label: 'Tenancy Status', value: tenant.status },
        ]} />
      </TenantRecordSection>

      <TenantRecordSection no={2} title="Stall Assignment">
        <TenantRecordFields fields={[
          { label: 'Stall No.', value: hasStall ? tenant.stallId : '' },
          { label: 'Market Section', value: tenant.section },
          { label: 'Lease of Contract Agreement (LCA)', node: stall ? yesNo(stall.lca, 'Signed', 'Not signed') : undefined },
          { label: 'Business Permit (BP)', node: stall ? yesNo(stall.permit === 'With BP', 'On file', 'Not on file', stall.permit === 'Not Recorded') : undefined },
        ]} />
      </TenantRecordSection>

      <TenantRecordSection no={3} title="Rent Account">
        <TenantRecordFields fields={[
          { label: 'Monthly Rent', value: money(tenant.rent) },
          { label: 'Rent Basis', value: stall ? rentBasis(stall) : '' },
          { label: 'Falls Due', value: `Day ${clampDueDay(tenant.rentDueDay)} of each month` },
          { label: `${formatPeriod(period)} Rent`, node: <RentStatusBadge status={rentStatus} /> },
          paid
            ? { label: 'Date Paid', value: payment?.paidOn ? formatIsoDate(payment.paidOn) : '' }
            : { label: 'Due Date', value: formatIsoDate(rentDueIso(tenant, period)) },
          paid && payment && payment.discount > 0
            ? { label: 'Amount Collected', value: `${money(payment.amount)} (less ${money(payment.discount)} early-payment discount)` }
            : { label: 'Rent Collected to Date', value: money(collected) },
        ]} />
        {paid && payment && payment.discount > 0 && (
          <p className="tr-note">Settled on {formatIsoDate(payment.paidOn)}, on or before the due date, so {EARLY_RENT_DISCOUNT_PCT}% of the {money(tenant.rent)} monthly rent was taken off.</p>
        )}
        {!paid && quote.early && (
          <p className="tr-note">Settled today, this month qualifies for the {EARLY_RENT_DISCOUNT_PCT}% early-payment discount: {money(quote.payable)} instead of {money(tenant.rent)}. The discount is lost after {formatIsoDate(rentDueIso(tenant, period))}.</p>
        )}
        {rentStatus === 'Overdue' && (
          <p className="tr-note bad">Rent for {formatPeriod(period)} fell due on {formatIsoDate(rentDueIso(tenant, period))} and is {late} day{late === 1 ? '' : 's'} past due.</p>
        )}
      </TenantRecordSection>

      <TenantRecordSection no={4} title="Utility Meters">
        <TenantRecordFields fields={[
          { label: 'Electricity Meter No.', value: tenant.meters.Electricity },
          { label: 'Water Meter No.', value: tenant.meters.Water },
        ]} />
      </TenantRecordSection>

      <TenantRecordSection no={5} title="Stallkeepers" aside={tenant.keepers.length ? `${tenant.keepers.length} registered` : undefined}>
        <TenantRecordTable head={['Name', 'Relationship to Tenant', 'Contact Number', 'Barangay']} empty="No stallkeeper has been registered for this tenant.">
          {tenant.keepers.map((k) => (
            <tr key={k.id}>
              <td><strong>{k.name}</strong></td>
              <td>{k.relation || '\u2014'}</td>
              <td className="num">{formatPhone(k.phone) || '\u2014'}</td>
              <td>{k.barangay || '\u2014'}</td>
            </tr>
          ))}
        </TenantRecordTable>
      </TenantRecordSection>

      <TenantRecordSection
        no={6}
        title="Rent Payment Records"
        aside={payments.length ? `${payments.length} month${payments.length === 1 ? '' : 's'} paid` : 'No rent recorded as paid'}
        tone={payments.length ? undefined : 'bad'}
      >
        <TenantRecordTable
          head={['Month', 'Date Paid', 'Discount', 'Amount Collected']}
          num={['Discount', 'Amount Collected']}
          empty={`No month has been marked paid for ${name} yet.`}
          foot={payments.length > 0 ? <tr><th scope="row" colSpan={3}>Total Collected{payments.length > RECORD_ROWS_SHOWN ? ` (all ${payments.length} months)` : ''}</th><td className="num"><strong>{money(collected)}</strong></td></tr> : undefined}
        >
          {payments.slice(0, RECORD_ROWS_SHOWN).map((p) => (
            <tr key={p.period}>
              <td>{formatPeriod(p.period)}</td>
              <td>{p.paidOn ? formatIsoDate(p.paidOn) : '\u2014'}</td>
              <td className="num">{p.discount > 0 ? `\u2212${money(p.discount)}` : '\u2014'}</td>
              <td className="num"><strong>{money(p.amount)}</strong></td>
            </tr>
          ))}
        </TenantRecordTable>
        {payments.length > RECORD_ROWS_SHOWN && <p className="tr-more">Showing the latest {RECORD_ROWS_SHOWN} of {payments.length} months.</p>}
      </TenantRecordSection>

      <TenantRecordSection
        no={7}
        title="Utility Billing Records"
        aside={unpaidUtilities > 0 ? `${money(unpaidUtilities)} outstanding` : sortedBills.length ? 'No outstanding balance' : undefined}
        tone={unpaidUtilities > 0 ? 'bad' : sortedBills.length ? 'good' : undefined}
      >
        <TenantRecordTable head={['Bill No.', 'Utility', 'Billing Period', 'Usage', 'Amount', 'Status']} num={['Usage', 'Amount']} empty={`No electricity or water bills have been issued to ${name} yet.`}>
          {sortedBills.slice(0, RECORD_ROWS_SHOWN).map((b) => (
            <tr key={b.id}>
              <td>{b.id}</td>
              <td><span className={`utility-tag ${b.type.toLowerCase()}`}><span className="material-symbols-outlined">{UTILITY_PRESETS[b.type].icon}</span>{b.type}</span></td>
              <td>{billPeriodText(b)}</td>
              <td className="num">{b.consumption.toLocaleString()} {UTILITY_PRESETS[b.type].unit}</td>
              <td className="num"><strong>{money(b.amount)}</strong></td>
              <td><BillStatusBadge bill={b} /></td>
            </tr>
          ))}
        </TenantRecordTable>
        {sortedBills.length > RECORD_ROWS_SHOWN && <p className="tr-more">Showing the latest {RECORD_ROWS_SHOWN} of {sortedBills.length} bills. Utility Billing lists them all.</p>}
      </TenantRecordSection>

      <TenantRecordSection
        no={8}
        title="Violations"
        aside={openViolations.length ? `${openViolations.length} open \u00b7 ${openPoints} demerit point${openPoints === 1 ? '' : 's'}` : sortedViolations.length ? 'None open' : undefined}
        tone={openViolations.length ? 'bad' : sortedViolations.length ? 'good' : undefined}
      >
        <TenantRecordTable head={['Citation', 'Recorded', 'Violation', 'Offence', 'Points', 'Status']} num={['Points']} empty={`No violations have been recorded against ${name}.`}>
          {sortedViolations.map((v) => (
            <tr key={v.id} title={v.notes || undefined}>
              <td>{v.id}</td>
              <td>{v.dateRecorded ? formatIsoDate(v.dateRecorded) : '\u2014'}</td>
              <td>{issueWithCode(v.issue)}</td>
              <td>{offenceLabel(v.offence)}</td>
              <td className="num">{v.points}</td>
              <td><StatusBadge status={v.status} />{v.status === 'Reprimanded' && v.dateResolved ? <small className="violation-history-date">{formatIsoDate(v.dateResolved)}</small> : null}</td>
            </tr>
          ))}
        </TenantRecordTable>
      </TenantRecordSection>

      <footer className="tr-foot">
        <span>Record as of {formatIsoDate(todayIso())}</span>
        <span><span className="material-symbols-outlined" aria-hidden="true">visibility</span>View only. Use Edit Details to change this record.</span>
      </footer>
    </article>

    <div className="modal-footer tr-actions">
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-primary" onClick={onEdit}><span className="material-symbols-outlined">edit</span>Edit Details</button>
    </div>
  </>);
}

function TenantEditForm({ tenant, current, tenants, stalls, onSave, onClose }: { tenant: Tenant; current: Tenant; tenants: Tenant[]; stalls: Stall[]; onSave: (t: Tenant, opts?: SaveOpts, previous?: Tenant, checks?: Partial<StallChecks>) => void; onClose: () => void }) {
  // Blank draft — anything left blank keeps what the tenant record already has.
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [stallId, setStallId] = useState('');
  const [section, setSection] = useState('');
  const [rent, setRent] = useState('');
  const [rentDueDay, setRentDueDay] = useState('');
  const [status, setStatus] = useState('');
  const [barangay, setBarangay] = useState('');
  const [electricMeter, setElectricMeter] = useState('');
  const [waterMeter, setWaterMeter] = useState('');
  /* The photo opens on the one on file; changing it is part of the draft. */
  const [photo, setPhoto] = useState(current.photo ?? '');
  const photoChanged = photo !== (current.photo ?? '');

  /* One row per stallkeeper on record, each opening blank like every other
     field. Adding a row registers someone new; removing one takes them off the
     record — both only once the form is saved. */
  const [keeperDrafts, setKeeperDrafts] = useState<KeeperDraft[]>(() => keeperDraftsFrom(current.keepers));
  /* LCA and BP belong to the stall; null means left as it is. */
  const [lca, setLca] = useState<boolean | null>(null);
  const [bp, setBp] = useState<boolean | null>(null);

  const recordedPhone = current.phone === '—' ? '' : current.phone;
  const keepersChanged = JSON.stringify(resolveKeepers(keeperDrafts)) !== JSON.stringify(current.keepers)
    || keeperDraftsTouched(keeperDrafts);
  const heldStall = stalls.find((s) => s.id === (stallId || current.stallId));
  const checks = checksFor(heldStall, lca, bp);
  const dirty = !!(name.trim() || phone.trim() || stallId || section || rent.trim() || rentDueDay || status || barangay.trim() || electricMeter.trim() || waterMeter.trim() || keepersChanged || checks || photoChanged);

  const merged = (): Tenant => ({
    ...current,
    name: keepText(name, current.name),
    phone: keepText(phone, recordedPhone) || '—',
    barangay: keepText(barangay, current.barangay),
    stallId: stallId || current.stallId,
    section: section || current.section,
    rent: rent.trim() ? toAmount(rent) : current.rent,
    rentDueDay: rentDueDay ? clampDueDay(rentDueDay) : clampDueDay(current.rentDueDay),
    status: status || current.status,
    photo,
    keepers: resolveKeepers(keeperDrafts),
    meters: {
      Electricity: keepText(electricMeter, current.meters.Electricity),
      Water: keepText(waterMeter, current.meters.Water),
    },
  });

  const commit = () => {
    const next = merged();
    const clash = tenants.find((t) => t.id !== current.id && t.stallId === next.stallId && next.stallId !== '—');
    if (clash) return `Stall ${next.stallId} is already assigned to ${clash.name}.`;
    if (rent.trim() && isNegative(rent)) return 'The monthly rent cannot be negative.';
    const problem = phoneProblem(phone) || keeperDraftsProblem(keeperDrafts);
    if (problem) return problem;
    onSave(next, {}, tenant, checks);
    return '';
  };

  const form = useSaveChanges(dirty, commit);
  const edit = <T,>(set: (v: T) => void) => (value: T) => { form.clearError(); set(value); };

  const stallOptions = useMemo(() => {
    const taken = new Set(tenants.filter((t) => t.id !== current.id).map((t) => t.stallId));
    const ids = stalls.filter((s) => !taken.has(s.id) && (s.id === current.stallId || s.status === 'Available')).map((s) => s.id);
    if (current.stallId && current.stallId !== '—' && !ids.includes(current.stallId)) ids.unshift(current.stallId);
    return ids;
  }, [stalls, tenants, current]);

  /* Picking a stall pulls its section across with it. */
  const applyStall = (value: string) => {
    form.clearError();
    setStallId(value);
    const match = stalls.find((s) => s.id === value);
    if (match && SECTIONS.includes(match.section)) setSection(match.section);
  };

  return (<>
    <div className="form-grid">
      <SaveNote error={form.error} />
      <IdPhotoField
        photo={photo}
        name={registerName(current.name)}
        onChange={edit(setPhoto)}
      />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Name</label><input className="form-input" value={name} placeholder={keepHint(current.name)} onChange={(e) => edit(setName)(e.target.value)} /></div>
        <div className="form-group"><label className="form-label">Mobile Number</label><PhoneInput value={phone} placeholder={keepHint(formatPhone(recordedPhone))} onChange={edit(setPhone)} /></div>
      </div>
      <div className="form-group"><label className="form-label">Barangay</label><input className="form-input" value={barangay} placeholder={keepHint(current.barangay)} onChange={(e) => edit(setBarangay)(e.target.value)} /></div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Stall ID</label>
          <select className="form-select" value={stallId} onChange={(e) => applyStall(e.target.value)}>
            <option value="">— Keep {current.stallId && current.stallId !== '—' ? current.stallId : 'no stall'}</option>
            <option value="—">Release the stall — no stall assigned</option>
            {stallOptions.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Section</label>
          <select className="form-select" value={section} onChange={(e) => edit(setSection)(e.target.value)}>
            <option value="">— Keep {current.section}</option>
            {[...new Set([current.section, ...SECTIONS])].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Monthly Rent (₱)</label>
          <input className="form-input" type="number" min="0" step="50" placeholder={keepHint(money(current.rent))} value={rent} onChange={(e) => edit(setRent)(e.target.value)} />
          <span className="form-hint">
            {rent.trim() && current.stallId && current.stallId !== '—'
              ? toAmount(rent) === sectionRate(activeSectionRents, section || current.section)
                ? `Same as the ${section || current.section} section rate, so stall ${stallId || current.stallId} will follow the section rate.`
                : `Becomes stall ${stallId || current.stallId}'s individual rate; section rate changes will not touch it.`
              : 'Leave blank to keep. A figure here becomes the stall\'s rent.'}
          </span>
        </div>
        <div className="form-group">
          <label className="form-label">Status</label>
          <select className="form-select" value={status} onChange={(e) => edit(setStatus)(e.target.value)}>
            <option value="">— Keep {current.status}</option>
            <option value="Active">Active</option><option value="Expiring Soon">Expiring Soon</option>
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Rent Due Day</label>
          <RentDueDaySelect value={rentDueDay} keepLabel={`— Keep day ${clampDueDay(current.rentDueDay)}`} onChange={(v) => edit(setRentDueDay)(v)} />
        </div>
        <div className="form-group">
          <label className="form-label">Electricity Meter Number</label>
          <input className="form-input" list="edit-tenant-electric-meters" value={electricMeter} placeholder={keepHint(current.meters.Electricity)} onChange={(e) => edit(setElectricMeter)(e.target.value)} />
          <ElectricMeterOptions id="edit-tenant-electric-meters" />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label">Water Meter Number</label>
        <input className="form-input" value={waterMeter} placeholder={keepHint(current.meters.Water)} onChange={(e) => edit(setWaterMeter)(e.target.value)} />
      </div>
      {heldStall && (
        <div className="form-row">
          <ChecksField lca={lca ?? heldStall.lca} bp={bp ?? heldStall.permit === 'With BP'} bpUnset={bp === null && heldStall.permit === 'Not Recorded'} onLca={(v) => edit(setLca)(v)} onBp={(v) => edit(setBp)(v)} hint={`For stall ${heldStall.id}. LCA: Lease of Contract Agreement signed. BP: business permit on file.`} />
          <div className="form-group" />
        </div>
      )}
      <StallkeeperEditor drafts={keeperDrafts} onChange={(next) => { form.clearError(); setKeeperDrafts(next); }} />
    </div>
    <EditActions dirty={dirty} onSave={form.save} onCancel={onClose} />
  </>);
}

/* ============================================================
   Shared Components
   ============================================================ */

/* Contact number field. Non-digits never reach state: they are blocked at the
   keystroke and stripped again on change, which also covers pasting. A blocked
   character is not silently swallowed — it says why nothing appeared. */
function PhoneInput({ value, onChange, placeholder = 'e.g. 09171234567', disabled }: {
  value: string; onChange: (next: string) => void; placeholder?: string; disabled?: boolean;
}) {
  const [notice, setNotice] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const say = (message: string) => {
    setNotice(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(''), 4000);
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <>
      <input
        className={`form-input${notice ? ' invalid' : ''}`}
        type="tel"
        inputMode="numeric"
        autoComplete="tel"
        maxLength={PHONE_LENGTH}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        aria-describedby={notice ? 'phone-notice' : undefined}
        onKeyDown={(e) => {
          if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !/[0-9]/.test(e.key)) {
            e.preventDefault();
            say(e.key === ' '
              ? 'Please put a number here — spaces are not allowed in a mobile number.'
              : `"${e.key}" is not a number. Please put a number here — digits 0 to 9 only.`);
          }
        }}
        onChange={(e) => {
          const typed = e.target.value;
          const digits = typed.replace(/\D/g, '');
          if (digits !== typed) say('Please put a number here — letters and symbols are not allowed in a mobile number.');
          else if (digits.length > PHONE_LENGTH) say(`A mobile number is ${PHONE_LENGTH} digits long.`);
          else if (notice) { clearTimeout(timer.current); setNotice(''); }
          onChange(digits.slice(0, PHONE_LENGTH));
        }}
      />
      {notice && <span className="form-hint error" id="phone-notice" role="alert">{notice}</span>}
    </>
  );
}

/* The roster of people tending a stall. The list itself stays a compact table
   in the tenant form; entering or amending someone happens in a dialog over it,
   so the form underneath keeps its height no matter how many are registered.
   The dialog only stages into the draft — nothing reaches the record until the
   tenant form's own Save Changes is pressed. */
function StallkeeperEditor({ drafts, onChange }: { drafts: KeeperDraft[]; onChange: (next: KeeperDraft[]) => void }) {
  /* `row` is the roster line being worked on, or null for someone new. */
  const [dialog, setDialog] = useState<{ row: number | null } | null>(null);

  const roster = drafts.map(resolveKeeperDraft);
  const subject = dialog && dialog.row !== null ? roster[dialog.row] : undefined;

  const stage = (row: number | null, typed: { name: string; phone: string; relation: string; barangay: string }) => {
    onChange(row === null
      ? [...drafts, { ...blankKeeperDraft(), ...typed }]
      : drafts.map((d, i) => (i === row
          ? { ...d, name: typed.name || d.name, phone: typed.phone || d.phone, relation: typed.relation || d.relation, barangay: typed.barangay || d.barangay }
          : d)));
    setDialog(null);
  };

  /* Checks the staged roster before the dialog closes, so a clash is reported
     while the officer is still looking at the entry that caused it. */
  const validate = (row: number | null, typed: { name: string; phone: string; relation: string; barangay: string }) => {
    const next = row === null
      ? [...drafts, { ...blankKeeperDraft(), ...typed }]
      : drafts.map((d, i) => (i === row
          ? { ...d, name: typed.name || d.name, phone: typed.phone || d.phone, relation: typed.relation || d.relation, barangay: typed.barangay || d.barangay }
          : d));
    return keeperDraftsProblem(next);
  };

  return (
    <section className="form-section keeper-section">
      <header className="form-section-head">
        <div className="form-section-title">
          <h4>Stallkeeper Information</h4>
          <span className="form-section-note">
            The people actually tending the stall day to day.
            {roster.length > 0 ? ` ${roster.length} registered.` : ' None registered.'}
          </span>
        </div>
        <button type="button" className="btn-outline-sm" onClick={() => setDialog({ row: null })}>
          <span className="material-symbols-outlined">add</span>Add Stallkeeper
        </button>
      </header>

      {roster.length === 0 ? (
        <p className="keeper-empty">No stallkeeper is registered for this tenant.</p>
      ) : (
        <div className="keeper-table-wrap">
          <table className="keeper-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Relationship</th>
                <th>Contact Number</th>
                <th>Barangay</th>
                <th className="keeper-table-actions"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {roster.map((k, i) => (
                <tr key={drafts[i].key}>
                  <td><strong>{k.name}</strong></td>
                  <td>{k.relation || <span className="muted-cell">Not specified</span>}</td>
                  <td>{formatPhone(k.phone) || <span className="muted-cell">—</span>}</td>
                  <td>{k.barangay || <span className="muted-cell">—</span>}</td>
                  <td className="keeper-table-actions">
                    <div className="row-actions">
                      <button type="button" className="row-icon-btn edit" title={`Amend ${k.name}`} aria-label={`Amend ${k.name}`} onClick={() => setDialog({ row: i })}>
                        <span className="material-symbols-outlined">edit</span>
                      </button>
                      <button type="button" className="row-icon-btn danger" title={`Remove ${k.name}`} aria-label={`Remove ${k.name}`} onClick={() => onChange(drafts.filter((_, x) => x !== i))}>
                        <span className="material-symbols-outlined">delete</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog && (
        <Modal
          stacked
          narrow
          title={subject ? 'Amend Stallkeeper' : 'Add Stallkeeper'}
          subtitle={subject
            ? `${subject.name} — complete only the particulars being changed.`
            : 'The name is required; the rest may be filed later.'}
          onClose={() => setDialog(null)}
        >
          <StallkeeperDialogForm
            subject={subject}
            onValidate={(typed) => validate(dialog.row, typed)}
            onConfirm={(typed) => stage(dialog.row, typed)}
            onCancel={() => setDialog(null)}
          />
        </Modal>
      )}
    </section>
  );
}

/* The dialog's own fields. Kept separate so it remounts blank each time it is
   opened, and so its draft never touches the roster until Confirm is pressed. */
function StallkeeperDialogForm({ subject, onValidate, onConfirm, onCancel }: {
  subject?: Stallkeeper;
  onValidate: (typed: { name: string; phone: string; relation: string; barangay: string }) => string;
  onConfirm: (typed: { name: string; phone: string; relation: string; barangay: string }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [relation, setRelation] = useState('');
  const [barangay, setBarangay] = useState('');
  const [error, setError] = useState('');

  const typed = () => ({ name: name.trim(), phone: phone.trim(), relation, barangay: barangay.trim() });
  const touched = !!(name.trim() || phone.trim() || relation || barangay.trim());

  const confirm = () => {
    const entry = typed();
    if (!subject && !entry.name) { setError('Enter the stallkeeper’s name.'); return; }
    const problem = onValidate(entry);
    if (problem) { setError(problem); return; }
    onConfirm(entry);
  };

  const edit = <T,>(set: (v: T) => void) => (value: T) => { setError(''); set(value); };

  return (
    <div className="form-grid">
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Name{subject ? '' : ' *'}</label>
          <input
            className="form-input"
            autoFocus
            placeholder={subject ? keepHint(subject.name) : 'e.g. Luz M. Maderazo'}
            value={name}
            onChange={(e) => edit(setName)(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label className="form-label">Contact Number</label>
          <PhoneInput
            value={phone}
            placeholder={subject ? keepHint(formatPhone(subject.phone)) : 'e.g. 09171234567'}
            onChange={edit(setPhone)}
          />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Relationship to Tenant</label>
          <select className="form-select" value={relation} onChange={(e) => edit(setRelation)(e.target.value)}>
            <option value="">{subject ? `— Keep ${subject.relation || 'not specified'}` : '— Not specified'}</option>
            {[...new Set([...(subject?.relation ? [subject.relation] : []), ...KEEPER_RELATIONS])].map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Barangay</label>
          <input
            className="form-input"
            placeholder={subject ? keepHint(subject.barangay) : 'e.g. Barangay Poblacion'}
            value={barangay}
            onChange={(e) => edit(setBarangay)(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}

      <p className="dialog-note">
        <span className="material-symbols-outlined">info</span>
        This only adds the entry to the roster. The tenant record is written when you press <strong>Save Changes</strong> on the form.
      </p>

      <div className="modal-footer" style={{ padding: '4px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button type="button" className="btn-outline" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-primary" onClick={confirm} disabled={!!subject && !touched} title={subject && !touched ? 'Change a particular first' : undefined}>
          {subject ? 'Apply Amendment' : 'Add to List'}
        </button>
      </div>
    </div>
  );
}

/* Read-only list of a tenant's stallkeepers, used by the detail sheets. Each
   person is set off by a rule rather than a number, matching the editor. */
function StallkeeperRecord({ keepers, emptyText }: { keepers: Stallkeeper[]; emptyText: string }) {
  if (keepers.length === 0) return <RecordNote>{emptyText}</RecordNote>;
  return (<>
    {keepers.map((k, i) => (
      <div className={`record-grid${i > 0 ? ' record-grid-next' : ''}`} key={k.id}>
        <RecordRow label="Stallkeeper Name" value={k.name} />
        <RecordRow label="Relationship to Tenant" value={k.relation} />
        <RecordRow label="Contact Number" value={formatPhone(k.phone)} />
        <RecordRow label="Barangay" value={k.barangay} />
      </div>
    ))}
  </>);
}

/* ------------------------------------------------------------------
   Stacked bar graph — shared by the dashboard overview and the analytics
   report. Laid out with flexbox rather than SVG so a column stretches to
   whatever height the panel gives it, and the axis stays legible at any size.
   ------------------------------------------------------------------ */

type GraphSeries = { key: string; label: string; tone: string };
type GraphColumn = { label: string; caption?: string; values: Record<string, number> };

/* A round tick interval — 1, 2, 5 or 10 times a power of ten — so the scale
   reads in whole stalls or whole pesos rather than arbitrary fractions. */
function niceStep(peak: number, targetTicks = 4) {
  const rough = Math.max(peak, 1) / targetTicks;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
  const normalized = rough / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function StackedBarGraph({ columns, series, format = (n: number) => String(Math.round(n)), emptyText }: {
  columns: GraphColumn[]; series: GraphSeries[]; format?: (n: number) => string; emptyText: string;
}) {
  const totals = columns.map((c) => series.reduce((sum, s) => sum + Math.max(0, c.values[s.key] || 0), 0));
  const peak = Math.max(0, ...totals);

  if (columns.length === 0 || peak <= 0) {
    return <div className="graph-empty"><span className="material-symbols-outlined">bar_chart</span>{emptyText}</div>;
  }

  const step = niceStep(peak);
  const ceiling = Math.max(step, Math.ceil(peak / step) * step);
  const ticks: number[] = [];
  for (let v = ceiling; v > -step / 2; v -= step) ticks.push(Math.max(0, v));

  return (
    <div className="graph">
      <div className="graph-body">
        <div className="graph-scale">
          {ticks.map((t, i) => <span key={i} style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}>{format(t)}</span>)}
        </div>
        <div className="graph-plot">
          {ticks.map((_, i) => <div className="graph-gridline" key={i} style={{ top: `${(i / (ticks.length - 1)) * 100}%` }} />)}
          <div className="graph-columns">
            {columns.map((col, i) => (
              <div className="graph-column" key={i} title={`${col.label}\n${series.map((s) => `${s.label}: ${format(col.values[s.key] || 0)}`).join('\n')}`}>
                <div className="graph-bar" style={{ height: `${(totals[i] / ceiling) * 100}%` }}>
                  <span className="graph-total">{format(totals[i])}</span>
                  <div className="graph-stack">
                    {series.map((s) => {
                      const value = Math.max(0, col.values[s.key] || 0);
                      if (value <= 0) return null;
                      return <div className={`graph-segment ${s.tone}`} key={s.key} style={{ height: `${(value / totals[i]) * 100}%` }} />;
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="graph-footer">
        <div className="graph-axis">
          {columns.map((col, i) => (
            <div className="graph-axis-label" key={i}>
              <span>{col.label}</span>
              {col.caption && <small>{col.caption}</small>}
            </div>
          ))}
        </div>
      </div>
      <div className="graph-legend">
        {series.map((s) => <span className="graph-key" key={s.key}><i className={s.tone} />{s.label}</span>)}
      </div>
    </div>
  );
}

/* `compact` drops the numbered buttons for a plain "Page 3 of 40" between
   Previous and Next — a register that grows without limit, like the logbook,
   would otherwise put a growing row of page numbers under every screen. */
type SearchOption = { value: string; label: string; hint?: string };

/* Text reduced to what a search compares: no accents, case or punctuation. */
const searchKey = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/* A long list that can be typed into instead of scrolled. The box shows what
   is chosen; typing narrows the list to the entries in which every word typed
   starts a word — "ks 2", "KS-2", "narcisa" and "redona" all find
   "KS-2 — Narcisa Redona" — with an entry typed in full put first. Arrow keys
   move through the matches and Enter takes one; Escape, or leaving the box,
   puts back what was chosen. */
function SearchSelect({ id, value, options, onChange, placeholder }: {
  id?: string; value: string; options: SearchOption[]; onChange: (value: string) => void; placeholder?: string;
}) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const chosen = options.find((o) => o.value === value);

  const matches = useMemo(() => {
    const typed = searchKey(query);
    if (!typed) return options;
    const words = typed.split(' ');
    const found = options.filter((o) => {
      const keyWords = searchKey(`${o.label} ${o.hint ?? ''}`).split(' ');
      return words.every((w) => keyWords.some((k) => k.startsWith(w)));
    });
    return [...found.filter((o) => searchKey(o.value) === typed), ...found.filter((o) => searchKey(o.value) !== typed)];
  }, [options, query]);

  useEffect(() => {
    if (open) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    if (open) return;
    setQuery('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = () => { setOpen(false); setQuery(''); };
  const pick = (option: SearchOption) => { onChange(option.value); close(); };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); return; }
      setActive((i) => Math.max(0, Math.min(matches.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open && matches[active]) {
      e.preventDefault();
      pick(matches[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation(); // closes the list, not the form it sits in
      close();
    }
  };

  return (
    <div className="search-select">
      <span className="material-symbols-outlined search-select-icon" aria-hidden="true">search</span>
      <input
        id={id} className="form-input search-select-input" role="combobox" aria-expanded={open} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false}
        value={open ? query : chosen?.label ?? ''} placeholder={chosen?.label ?? placeholder}
        onFocus={show} onClick={show} onBlur={close} onKeyDown={onKeyDown}
        onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
      />
      <span className="material-symbols-outlined search-select-caret" aria-hidden="true">expand_more</span>
      {open && (matches.length > 0 ? (
        <ul id={listId} ref={listRef} role="listbox" className="search-select-list">
          {matches.map((o, i) => (
            <li
              key={o.value} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={o.value === value}
              className={`search-select-option${i === active ? ' active' : ''}${o.value === value ? ' chosen' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}
            >
              <span>{o.label}</span>{o.hint && <span className="search-select-hint">{o.hint}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <div id={listId} className="search-select-list search-select-empty" role="status">Nothing matches “{query.trim()}”.</div>
      ))}
    </div>
  );
}

type PageInfo = { page: number; totalPages: number; total: number; start: number; end: number; perPage: number };

function PaginationBar({ paged, onPage }: { paged: PageInfo; onPage: (p: number) => void }) {
  const { page, totalPages } = paged;
  const arrow = (icon: string, label: string, target: number, disabled: boolean) => (
    <button type="button" className="page-btn page-btn-arrow" title={label} aria-label={label} disabled={disabled} onClick={() => onPage(target)}>
      <span className="material-symbols-outlined" aria-hidden="true">{icon}</span>
    </button>
  );
  return (
    <div className="pagination">
      <span className="pagination-info">Showing {paged.start}-{paged.end} of {paged.total}</span>
      <nav className="page-nav" aria-label="Pages">
        {arrow('first_page', 'First page', 1, page <= 1)}
        {arrow('chevron_left', 'Previous page', page - 1, page <= 1)}
        {arrow('chevron_right', 'Next page', page + 1, page >= totalPages)}
        {arrow('last_page', 'Last page', totalPages, page >= totalPages)}
      </nav>
    </div>
  );
}

/* The printed register. Deliberately plain — a column of running numbers, the
   same headings as the screen, and a footer that says how many records were on
   the sheet so a printout can be checked against the system later. */
/* Lists and the analytics report have no preview of their own, so they ask
   here which bond paper is in the printer before anything is laid out. */
function PaperChoiceDialog({ title, what, confirmLabel, onConfirm, onCancel }: { title: string; what: string; confirmLabel: string; onConfirm: (paper: PaperSize) => void; onCancel: () => void }) {
  const [paper, setPaper] = useState<PaperSize | ''>('');
  const [missing, setMissing] = useState(false);
  const go = () => { if (!paper) { setMissing(true); return; } onConfirm(paper); };
  return (
    <Modal title={title} subtitle={what} narrow onClose={onCancel}>
      <div className="form-group">
        <label className="form-label">Bond paper in the printer *</label>
        <PaperSizePicker value={paper} onChange={(p) => { setPaper(p); setMissing(false); }} invalid={missing} />
        {missing && <div className="form-error"><span className="material-symbols-outlined">error</span>Choose the bond paper loaded in the printer.</div>}
        <p className="paper-size-note">Choose the same paper size in the printer's own window when it opens.</p>
      </div>
      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={go}><span className="material-symbols-outlined">print</span>{confirmLabel}</button>
      </div>
    </Modal>
  );
}

function RegisterSheet({ job }: { job: RegisterJob }) {
  return (
    <div className="register-sheet">
      <div className="register-head">
        <img className="register-seal" src="./logo.jpg" alt="" />
        <div className="register-headings">
          <div className="register-title">2026 Status of Market Occupancy</div>
          <div className="register-org">Tanauan, Leyte · Market Office</div>
        </div>
        <div className="register-meta">
          <div className="register-scope">{job.title}</div>
          <div>{job.subtitle}</div>
          <div>Printed {job.printedAt}</div>
        </div>
      </div>
      <table className="register-table">
        <thead>
          <tr><th className="num">No.</th>{job.columns.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {job.rows.map((row, i) => (
            <tr key={i}><td className="num">{i + 1}</td>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <div className="register-foot">
        <span>{job.rows.length} record{job.rows.length === 1 ? '' : 's'}</span>
        <span>Checked by ______________________</span>
      </div>
    </div>
  );
}

/* ---------- Signatories on printed reports ----------

   A report that leaves the office is signed on its last page. The officer
   printing it is asked who signs: the names typed are kept on this computer,
   so the next report already carries them. */
const signatoriesKey = 'pmrms-report-signatories';

/* The Market Supervisor's seat on the officers board, if it is filled. */
function marketSupervisor(officers: Officer[]) {
  const head = officers.find((o) => o.name && nameKey(o.name) === nameKey(SUPERVISOR.name))
    ?? officers.find((o) => o.name && o.position === SUPERVISOR.position);
  return head ? { name: head.name, position: head.position } : undefined;
}

function useSignatories(defaults: Signatory[]) {
  const [signatories, setSignatories] = useState<Signatory[]>(() => {
    try {
      const saved = localStorage.getItem(signatoriesKey);
      if (!saved) return defaults;
      const kept = cleanSignatories(JSON.parse(saved), defaults);
      /* The preparer is whoever is printing now, unless they typed someone else. */
      return kept.map((s, i) => (i === 0 && !s.name.trim() ? defaults[0] : s));
    } catch { return defaults; }
  });
  const remember = (list: Signatory[]) => {
    try { localStorage.setItem(signatoriesKey, JSON.stringify(list)); } catch { /* kept for this print only */ }
  };
  const update = (index: number, field: 'name' | 'position', value: string) =>
    setSignatories((list) => list.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  return { signatories, update, remember };
}

function SignatoryFields({ signatories, onChange }: { signatories: Signatory[]; onChange: (index: number, field: 'name' | 'position', value: string) => void }) {
  return (
    <div className="form-group">
      <label className="form-label">Signatories on the last page</label>
      <div className="signatory-fields">
        {signatories.map((s, i) => (
          <div className="signatory-field" key={s.role}>
            <span className="signatory-field-role">{s.role}</span>
            <input className="form-input" placeholder="Name (blank prints a line)" value={s.name} onChange={(e) => onChange(i, 'name', e.target.value)} aria-label={`${s.role} — name`} />
            <input className="form-input" placeholder="Position" value={s.position} onChange={(e) => onChange(i, 'position', e.target.value)} aria-label={`${s.role} — position`} />
          </div>
        ))}
      </div>
      <p className="paper-size-note">Kept on this computer for the next report.</p>
    </div>
  );
}

/* The signature lines, kept together at the foot of the last page. */
function SignatoryBlock({ signatories }: { signatories: Signatory[] }) {
  return (
    <div className="signatory-block">
      {signatories.map((s) => (
        <div className="signatory" key={s.role}>
          <div className="signatory-role">{s.role}:</div>
          <div className="signatory-line">{s.name.trim() ? s.name.trim().toUpperCase() : '\u00a0'}</div>
          <div className="signatory-position">{s.position.trim() || 'Signature over printed name'}</div>
          <div className="signatory-date">Date: ____________________</div>
        </div>
      ))}
    </div>
  );
}

/* Paper and signatories for the analytics report PDF. */
function ReportExportDialog({ defaults, onConfirm, onCancel }: { defaults: Signatory[]; onConfirm: (paper: PaperSize, signatories: Signatory[]) => void; onCancel: () => void }) {
  const [paper, setPaper] = useState<PaperSize | ''>('');
  const [missing, setMissing] = useState(false);
  const { signatories, update, remember } = useSignatories(defaults);
  const go = () => {
    if (!paper) { setMissing(true); return; }
    remember(signatories);
    onConfirm(paper, signatories);
  };
  return (
    <Modal title="Export the analytics report" subtitle="Laid out as a PDF on the paper you choose, signed on its last page" narrow onClose={onCancel}>
      <SignatoryFields signatories={signatories} onChange={update} />
      <div className="form-group">
        <label className="form-label">Bond paper *</label>
        <PaperSizePicker value={paper} onChange={(p) => { setPaper(p); setMissing(false); }} invalid={missing} />
        {missing && <div className="form-error"><span className="material-symbols-outlined">error</span>Choose the bond paper the report is laid out on.</div>}
      </div>
      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={go}><span className="material-symbols-outlined">picture_as_pdf</span>Save as PDF</button>
      </div>
    </Modal>
  );
}

/* The rent collection report: who paid, for which month, on what day, and the
   total, for the dates chosen. Opens on the current month to date. */
function CollectionReportDialog({ tenants, ended, section: startSection, defaults, onConfirm, onCancel }: {
  tenants: Tenant[]; ended: EndedTenancy[]; section: string; defaults: Signatory[];
  onConfirm: (job: Omit<CollectionJob, 'printedAt'>) => void; onCancel: () => void;
}) {
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [section, setSection] = useState(startSection);
  const [paper, setPaper] = useState<PaperSize | ''>('');
  const [missing, setMissing] = useState(false);
  const { signatories, update, remember } = useSignatories(defaults);
  const rangeOk = !!from && !!to && from <= to;
  const rows = useMemo(() => (rangeOk ? collectionRows(tenants, ended, { from, to, section }) : []), [tenants, ended, from, to, section, rangeOk]);
  const totals = collectionTotals(rows);
  const quick = (start: string, end: string) => { setFrom(start); setTo(end); };
  const period = today.slice(0, 7);
  const lastMonth = monthsEnding(period, 2)[0];
  const go = () => {
    if (!rangeOk || rows.length === 0) return;
    if (!paper) { setMissing(true); return; }
    remember(signatories);
    onConfirm({ from, to, section, rows, signatories, paper });
  };
  return (
    <Modal title="Print — Rent Collection Report" subtitle="Each tenant, the month paid, the date paid and the total collected, signed on the last page" onClose={onCancel}>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label" htmlFor="collection-from">Paid from *</label>
          <input id="collection-from" className="form-input" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="collection-to">Paid to *</label>
          <input id="collection-to" className="form-input" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      <div className="collection-quick">
        <button type="button" className="btn-outline-sm" onClick={() => quick(today, today)}>Today</button>
        <button type="button" className="btn-outline-sm" onClick={() => quick(`${period}-01`, today)}>This month</button>
        <button type="button" className="btn-outline-sm" onClick={() => quick(monthStartIso(lastMonth), monthEndIso(lastMonth))}>Last month</button>
        <button type="button" className="btn-outline-sm" onClick={() => quick(`${today.slice(0, 4)}-01-01`, today)}>This year</button>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="collection-section">Section</label>
        <select id="collection-section" className="form-input" value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="">All sections</option>
          {sectionsIn([...tenants, ...ended]).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div className={`collection-summary${rows.length === 0 ? ' empty' : ''}`} role="status">
        {!rangeOk ? 'The “to” date must be on or after the “from” date.'
          : rows.length === 0 ? 'No rent was recorded as paid in these dates.'
          : <><strong>{money(totals.collected)}</strong> collected · {totals.count} payment{totals.count === 1 ? '' : 's'} from {totals.tenants} tenant{totals.tenants === 1 ? '' : 's'}{totals.discount > 0 ? ` · ${money(totals.discount)} early-payment discount` : ''}</>}
      </div>
      <SignatoryFields signatories={signatories} onChange={update} />
      <div className="form-group">
        <label className="form-label">Bond paper in the printer *</label>
        <PaperSizePicker value={paper} onChange={(p) => { setPaper(p); setMissing(false); }} invalid={missing} />
        {missing && <div className="form-error"><span className="material-symbols-outlined">error</span>Choose the bond paper loaded in the printer.</div>}
        <p className="paper-size-note">Choose the same paper size in the printer's own window when it opens.</p>
      </div>
      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" disabled={!rangeOk || rows.length === 0} onClick={go}><span className="material-symbols-outlined">print</span>Print Report</button>
      </div>
    </Modal>
  );
}

function CollectionReportSheet({ job }: { job: CollectionJob }) {
  const totals = collectionTotals(job.rows);
  const bySection = collectionsBySection(job.rows);
  const range = job.from === job.to ? formatIsoDate(job.from) : `${formatIsoDate(job.from)} to ${formatIsoDate(job.to)}`;
  return (
    <div className="register-sheet collection-sheet">
      <div className="register-head">
        <img className="register-seal" src="./logo.jpg" alt="" />
        <div className="register-headings">
          <div className="register-title">Report of Rent Collections</div>
          <div className="register-org">Tanauan Public Market · Market Office, Tanauan, Leyte</div>
        </div>
        <div className="register-meta">
          <div className="register-scope">{job.section || 'All Sections'}</div>
          <div>Paid {range}</div>
          <div>Printed {job.printedAt}</div>
        </div>
      </div>
      <table className="register-table">
        <thead>
          <tr><th className="num">No.</th><th>Date Paid</th><th>Tenant</th><th>Stall</th><th>Section</th><th>Month Paid</th><th className="amount">Rent</th><th className="amount">Discount</th><th className="amount">Amount Paid</th></tr>
        </thead>
        <tbody>
          {job.rows.map((r, i) => (
            <tr key={`${r.tenantId}-${r.period}`}>
              <td className="num">{i + 1}</td>
              <td className="nowrap">{r.paidOn ? formatIsoDate(r.paidOn) : 'Not recorded'}</td>
              <td>{registerName(r.name)}{r.ended ? ' (ended)' : ''}</td>
              <td className="nowrap">{r.stallId}</td>
              <td>{r.section}</td>
              <td className="nowrap">{formatPeriodShort(r.period)}</td>
              <td className="amount">{money(r.rent)}</td>
              <td className="amount">{r.discount > 0 ? `−${money(r.discount)}` : '—'}</td>
              <td className="amount">{money(r.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={6}>Total — {totals.count} payment{totals.count === 1 ? '' : 's'} from {totals.tenants} tenant{totals.tenants === 1 ? '' : 's'}</td>
            <td className="amount">{money(totals.rent)}</td>
            <td className="amount">{totals.discount > 0 ? `−${money(totals.discount)}` : '—'}</td>
            <td className="amount">{money(totals.collected)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="collection-close">
        {bySection.length > 1 && (
          <table className="register-table collection-by-section">
            <thead><tr><th>Section</th><th className="amount">Payments</th><th className="amount">Collected</th></tr></thead>
            <tbody>{bySection.map((s) => <tr key={s.section}><td>{s.section}</td><td className="amount">{s.count}</td><td className="amount">{money(s.collected)}</td></tr>)}</tbody>
          </table>
        )}
        <div className="collection-grand-total">
          <span>Total collections</span>
          <strong>{money(totals.collected)}</strong>
        </div>
        <p className="collection-certify">I hereby certify that the foregoing is a true and correct report of the rent collected by the Market Office for the dates stated.</p>
        <SignatoryBlock signatories={job.signatories} />
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    'Occupied': 'badge badge-occupied', 'Available': 'badge badge-available', 'Maintenance': 'badge badge-maintenance',
    'Temporarily Closed': 'badge badge-closed', 'Closed': 'badge badge-shut', 'Abandoned': 'badge badge-abandoned',
    'Pending Review': 'badge badge-pending', 'Incomplete': 'badge badge-incomplete', 'Approved': 'badge badge-approved', 'Rejected': 'badge badge-rejected',
    'No BP': 'badge badge-nobp',
    'Active': 'badge badge-active', 'Expiring Soon': 'badge badge-expiring', 'Open': 'badge badge-open', 'Reprimanded': 'badge badge-resolved', 'Resolved': 'badge badge-resolved',
  };
  return <span className={map[status] || 'badge'}>{status}</span>;
}

function BillStatusBadge({ bill }: { bill: UtilityBill }) {
  if (isOverdue(bill)) return <span className="badge badge-overdue">Overdue</span>;
  return <span className={`badge ${bill.status === 'Paid' ? 'badge-paid' : 'badge-unpaid'}`}>{bill.status}</span>;
}

function BillHistory({ bills, emptyText }: { bills: UtilityBill[]; emptyText: string }) {
  const sorted = [...bills].sort((a, b) => b.period.localeCompare(a.period) || b.id.localeCompare(a.id));
  const outstanding = sorted.filter((b) => b.status === 'Unpaid').reduce((s, b) => s + b.amount, 0);
  return (
    <div className="bill-history">
      <div className="bill-history-head">
        <h4>Utility Billing Records</h4>
        <span className={outstanding > 0 ? 'outstanding' : ''}>{outstanding > 0 ? `${money(outstanding)} outstanding` : 'No outstanding balance'}</span>
      </div>
      {sorted.length === 0 && <p className="bill-history-empty">{emptyText}</p>}
      {sorted.length > 0 && (
        <table className="mini-table">
          <thead><tr><th>Bill</th><th>Utility</th><th>Period</th><th>Usage</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>
            {sorted.slice(0, 8).map((b) => (
              <tr key={b.id}>
                <td>{b.id}</td>
                <td><span className={`utility-tag ${b.type.toLowerCase()}`}><span className="material-symbols-outlined">{UTILITY_PRESETS[b.type].icon}</span>{b.type}</span></td>
                <td>{billPeriodText(b)}</td>
                <td>{b.consumption.toLocaleString()} {UTILITY_PRESETS[b.type].unit}</td>
                <td><strong>{money(b.amount)}</strong></td>
                <td><BillStatusBadge bill={b} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ViolationDetailView({ violation, onEdit, onClose }: { violation: Violation; onEdit: () => void; onClose: () => void }) {
  return (<>
    <RecordSheet
      title={violation.issue}
      subtitle={`Citation ${violation.id} \u00b7 Issued to ${violation.tenant || 'unnamed party'}`}
      badge={<StatusBadge status={violation.status} />}
    >
      <RecordSection title="Citation Particulars" icon="gavel">
        <div className="record-grid">
          <RecordRow label="Party Cited" value={violation.tenant} />
          <RecordRow label="Offence" value={violation.issue} />
          <RecordRow label="Ordinance Reference" value={violationReference(violation.issue)} />
          <RecordRow label="Date Recorded" value={violation.dateRecorded ? formatIsoDate(violation.dateRecorded) : ''} />
          <RecordRow label="Offence" value={offenceLabel(violation.offence)} />
          <RecordRow label="Date Reprimanded" value={violation.dateResolved ? formatIsoDate(violation.dateResolved) : ''} />
        </div>
        <RecordTotal label="Demerit Points" value={String(violation.points)} />
      </RecordSection>

      <RecordSection title="Officer's Notes" icon="sticky_note_2">
        {violation.notes ? <RecordNote>{violation.notes}</RecordNote> : <RecordNote>No notes were recorded for this citation.</RecordNote>}
      </RecordSection>
    </RecordSheet>

    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-primary" onClick={onEdit}><span className="material-symbols-outlined">edit</span>Edit Citation</button>
    </div>
  </>);
}

function BillDetailView({ bill, onToggleStatus, onPrint, onEdit, onClose }: { bill: UtilityBill; onToggleStatus: (id: string) => void; onPrint: (b: UtilityBill) => void; onEdit: () => void; onClose: () => void }) {
  const preset = UTILITY_PRESETS[bill.type];
  return (<>
    <RecordSheet
      title={`${bill.type} Bill \u2014 Stall ${bill.stallId}`}
      subtitle={`Bill ${bill.id} \u00b7 ${billPeriodText(bill)}`}
      badge={<BillStatusBadge bill={bill} />}
    >
      <RecordSection title="Billing Particulars" icon="receipt_long">
        <div className="record-grid">
          <RecordRow label="Stall Number" value={bill.stallId} />
          <RecordRow label="Tenant" value={bill.tenantName || 'Unassigned (charged to stall)'} />
          <RecordRow label="Market Section" value={bill.section} />
          <RecordRow label={`${bill.type} Meter No.`} value={bill.meterNumber} />
          <RecordRow label="Period Covered" value={`${billPeriodText(bill)} (${periodDays(bill.periodStart, bill.periodEnd)} days)`} />
          <RecordRow label="Date Issued" value={formatIsoDate(bill.dateIssued)} />
          <RecordRow label="Due Date" value={formatIsoDate(bill.dueDate)} />
        </div>
      </RecordSection>

      <RecordSection title="Meter Readings" icon="speed">
        <div className="record-grid">
          <RecordRow label="Previous Reading" value={`${bill.previousReading.toLocaleString()} ${preset.unit}`} />
          <RecordRow label="Current Reading" value={`${bill.currentReading.toLocaleString()} ${preset.unit}`} />
          <RecordRow label="Consumption" value={`${bill.consumption.toLocaleString()} ${preset.unit}`} />
          {!isTieredWater(bill) && <RecordRow label="Rate" value={`${money(bill.rate)} / ${preset.unit}`} />}
        </div>
      </RecordSection>

      <RecordSection title="Charges" icon="payments">
        <div className="record-grid">
          {isTieredWater(bill)
            ? waterCharge(bill.consumption, bill.waterRates!).lines.map((l) => <RecordRow key={l.id} label={waterLineText(l)} value={money(l.subtotal)} />)
            : <RecordRow label="Rate" value={`${money(bill.rate)} / ${preset.unit}`} />}
          <RecordRow label="Usage Charge" value={money(bill.amount)} />
        </div>
        {isOverdue(bill) && (
          <>
            <RecordRow label={`Late Surcharge (${SURCHARGE_RATES[bill.type]}%)`} value={`+${money(surchargeAmount(bill))}`} />
            <RecordNote>Past due since {formatIsoDate(bill.dueDate)} — a receipt printed now carries the surcharge automatically. This does not change the amount on record; it applies only to what actually prints.</RecordNote>
          </>
        )}
        <RecordTotal label={isOverdue(bill) ? 'Total if Printed Today' : 'Total Amount Due'} value={money(isOverdue(bill) ? amountWithSurcharge(bill) : bill.amount)} />
      </RecordSection>

      {bill.notes && <RecordSection title="Notes" icon="sticky_note_2"><RecordNote>{bill.notes}</RecordNote></RecordSection>}
    </RecordSheet>

    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-outline" onClick={onEdit}><span className="material-symbols-outlined">edit</span>Edit Details</button>
      <button className="btn-outline" onClick={() => onPrint(bill)}><span className="material-symbols-outlined">print</span>Print Receipt</button>
      <button className="btn-primary" onClick={() => { onToggleStatus(bill.id); onClose(); }}>{bill.status === 'Paid' ? 'Mark as Unpaid' : 'Mark as Paid'}</button>
    </div>
  </>);
}

/* What can be changed on a bill once it is on record: who it is made out to,
   when it falls due, and the notes. The readings and the amount are what was
   billed and stay as they are — a wrong reading is a new bill, not an edit.
   Blank keeps what is on record, as on every other edit form. */
function BillEditForm({ bill, tenants, onSave, onClose }: { bill: UtilityBill; tenants: Tenant[]; onSave: (b: UtilityBill) => void; onClose: () => void }) {
  const [billedTo, setBilledTo] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const dirty = !!(billedTo.trim() || dueDate || notes.trim());

  const commit = () => {
    const next: UtilityBill = {
      ...bill,
      tenantName: keepText(billedTo, bill.tenantName),
      dueDate: dueDate || bill.dueDate,
      notes: keepText(notes, bill.notes),
    };
    if (!next.dueDate) return 'Set the date this bill falls due.';
    onSave(next);
    return '';
  };

  const form = useSaveChanges(dirty, commit);
  const edit = <T,>(set: (v: T) => void) => (value: T) => { form.clearError(); set(value); };
  const effectiveDue = dueDate || bill.dueDate;

  return (<>
    <div className="form-grid">
      <SaveNote error={form.error} />
      <div className="form-row">
        <div className="form-group"><label className="form-label">Bill</label><input className="form-input" value={`${bill.id} · ${bill.type} · Stall ${bill.stallId}`} disabled /></div>
        <div className="form-group"><label className="form-label">Amount on Record</label><input className="form-input" value={money(bill.amount)} disabled /></div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="edit-bill-billed-to">Billed To</label>
        <input id="edit-bill-billed-to" className="form-input" list="edit-bill-tenant-names" value={billedTo} placeholder={keepHint(bill.tenantName || 'Unassigned')} onChange={(e) => edit(setBilledTo)(e.target.value)} />
        <datalist id="edit-bill-tenant-names">{tenants.map((t) => <option key={t.id} value={t.name}>{t.stallId}</option>)}</datalist>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="edit-bill-due">Due Date</label>
        <input id="edit-bill-due" className="form-input" type="date" value={dueDate} onChange={(e) => edit(setDueDate)(e.target.value)} />
        <span className="form-hint">
          On record: {formatIsoDate(bill.dueDate)}.{effectiveDue < todayIso() && bill.status === 'Unpaid' ? ` Unpaid past ${formatIsoDate(effectiveDue)}, a printed receipt carries the ${SURCHARGE_RATES[bill.type]}% late surcharge.` : ''}
        </span>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="edit-bill-notes">Notes</label>
        <input id="edit-bill-notes" className="form-input" value={notes} placeholder={keepHint(bill.notes)} onChange={(e) => edit(setNotes)(e.target.value)} />
      </div>
    </div>
    <EditActions dirty={dirty} onSave={form.save} onCancel={onClose} />
  </>);
}


/* ---------- LCA and BP ---------- */

/* Two ticks the office keeps for every stall, side by side as on its own
   sheets: LCA, the signed Lease of Contract Agreement, and BP, the business
   permit. BP keeps the occupancy sheet's three answers underneath (With BP,
   No BP, Not Recorded), so a stall nobody has checked yet is not mistaken for
   one known to have no permit. */
type StallChecks = { lca: boolean; permit: PermitStatus };

/* What a form's LCA and BP boxes change on a stall: only a box the officer
   actually ticked or unticked (null means left as it was). */
function checksFor(stall: Stall | undefined, lca: boolean | null, bp: boolean | null): Partial<StallChecks> | undefined {
  if (!stall) return undefined;
  const out: Partial<StallChecks> = {};
  if (lca !== null && lca !== stall.lca) out.lca = lca;
  if (bp !== null && (bp ? 'With BP' : 'No BP') !== stall.permit) out.permit = bp ? 'With BP' : 'No BP';
  return Object.keys(out).length ? out : undefined;
}

/* How a change of LCA or BP reads in the logbook. */
function checksNote(before: StallChecks, after: Partial<StallChecks>): string {
  return [
    after.lca !== undefined && after.lca !== before.lca ? `LCA ${after.lca ? 'ticked' : 'unticked'}` : '',
    after.permit !== undefined && after.permit !== before.permit ? `BP ${after.permit === 'With BP' ? 'ticked' : 'unticked'}` : '',
  ].filter(Boolean).join(', ');
}

function Tick({ on, unknown }: { on: boolean; unknown?: boolean }) {
  if (unknown) return <span className="tick tick-unknown" title="Not recorded yet">—</span>;
  return (
    <span className={`tick${on ? ' on' : ''}`} title={on ? 'Yes' : 'No'}>
      <span className="material-symbols-outlined" aria-hidden="true">{on ? 'check_box' : 'check_box_outline_blank'}</span>
      <span className="sr-only">{on ? 'Yes' : 'No'}</span>
    </span>
  );
}

/* "LCA ☑  BP ☐" as one record row. */
function ChecksRecord({ stall }: { stall?: StallChecks }) {
  if (!stall) return <RecordRow label="LCA · BP" value="" />;
  return (
    <RecordRow label="LCA · BP" node={
      <span className="checks-pair">
        <span className="checks-item"><Tick on={stall.lca} /> LCA</span>
        <span className="checks-item"><Tick on={stall.permit === 'With BP'} unknown={stall.permit === 'Not Recorded'} /> BP</span>
      </span>
    } />
  );
}

/* The two checkboxes as a form field. `bpUnset` shows that BP has not been
   recorded yet; ticking or unticking it records an answer. */
function ChecksField({ lca, bp, bpUnset, onLca, onBp, hint }: { lca: boolean; bp: boolean; bpUnset?: boolean; onLca: (v: boolean) => void; onBp: (v: boolean) => void; hint?: string }) {
  return (
    <div className="form-group">
      <span className="form-label">LCA · BP</span>
      <div className="checks-field">
        <label className="form-check" title="Lease of Contract Agreement signed">
          <input type="checkbox" checked={lca} onChange={(e) => onLca(e.target.checked)} />
          <span>LCA</span>
        </label>
        <label className="form-check" title="Business permit on file">
          <input type="checkbox" checked={bp} onChange={(e) => onBp(e.target.checked)} />
          <span>BP</span>
        </label>
      </div>
      <span className="form-hint">{hint ?? `LCA: Lease of Contract Agreement signed. BP: business permit on file.${bpUnset ? ' BP is not recorded yet.' : ''}`}</span>
    </div>
  );
}

/* ---------- Monthly rent, by section and by stall ---------- */

/* Where a stall's rent comes from, for the record and the forms. */
function rentBasis(stall: Stall) {
  return hasOwnRent(stall)
    ? `Individual rate (${stall.section} section rate is ${money(sectionRate(activeSectionRents, stall.section))})`
    : `${stall.section} section rate`;
}

/* Every section's monthly rate on one form. A changed rate reaches every
   stall following its section; stalls with their own rate keep it. */
function SectionRentsForm({ rates, stalls, tenants, onSave, onClose }: { rates: SectionRent[]; stalls: Stall[]; tenants: Tenant[]; onSave: (changes: SectionRent[]) => void; onClose: () => void }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const sections = [...new Set([...rates.map((r) => r.id), ...stalls.map((s) => s.section)])];
  const occupied = new Set(tenants.map((t) => t.stallId));
  const changes = sections
    .filter((id) => (drafts[id] ?? '').trim() !== '')
    .map((id) => ({ id, rent: toAmount(drafts[id]) }))
    .filter((c) => c.rent !== sectionRate(rates, c.id));

  const save = () => {
    const bad = sections.find((id) => (drafts[id] ?? '').trim() !== '' && isNegative(drafts[id]));
    if (bad) { setError(`The rent for ${bad} cannot be negative.`); return; }
    onSave(changes);
  };

  return (<>
    <div className="form-grid">
      <div className="save-note">
        <span className="material-symbols-outlined">edit_note</span>
        <span>Type a new monthly rate only for the sections that change. Every stall following its section rate moves to the new figure, and its tenant's rent with it. Stalls with an <strong>individual rate</strong> keep their own — change those from the stall's Edit Details. Payments already recorded are never changed.</span>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>Section</th><th>Stalls</th><th>Individual Rates</th><th>Current Rate</th><th>New Monthly Rate (₱)</th></tr></thead>
          <tbody>
            {sections.map((id) => {
              const inSection = stalls.filter((s) => s.section === id);
              const own = inSection.filter((s) => hasOwnRent(s));
              const following = inSection.filter((s) => !hasOwnRent(s) && occupied.has(s.id)).length;
              const draft = drafts[id] ?? '';
              const next = draft.trim() ? toAmount(draft) : null;
              return (
                <tr key={id}>
                  <td className="no-wrap"><strong>{id}</strong></td>
                  <td>{inSection.length}</td>
                  <td title={own.map((s) => `${s.id}: ${money(s.ownRent)}`).join('\n') || undefined}>{own.length ? `${own.length} (${own.slice(0, 3).map((s) => s.id).join(', ')}${own.length > 3 ? '…' : ''})` : '—'}</td>
                  <td className="no-wrap">{money(sectionRate(rates, id))}</td>
                  <td>
                    <input className="form-input" type="number" min="0" step="50" aria-label={`New monthly rate for ${id}`} placeholder={String(sectionRate(rates, id))} value={draft} onChange={(e) => { setError(''); setDrafts((d) => ({ ...d, [id]: e.target.value })); }} />
                    {next !== null && next !== sectionRate(rates, id) && <span className="form-hint">{following} tenant{following === 1 ? '' : 's'} will pay {money(next)}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
    </div>
    <EditActions dirty={changes.length > 0} onSave={save} onCancel={onClose} saveLabel="Save Section Rents" />
  </>);
}

function TenantStatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    'Active': 'badge badge-active', 'Expiring Soon': 'badge badge-expiring',
  };
  return <span className={map[status] || 'badge'}>{status}</span>;
}

/* The market office clock. It ticks every second, which is also what keeps the
   register honest: rent falling due is a string comparison against today's
   date, and re-rendering each second means a row turns red the moment midnight
   passes in Tanauan, on a machine nobody has touched since yesterday. */
function MarketClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  return (
    <div className="market-clock" title={`Philippine Standard Time (${MARKET_TIME_ZONE})`}>
      <span className="material-symbols-outlined" aria-hidden="true">schedule</span>
      <span className="market-clock-text">
        <span className="market-clock-time">{clockTimeFmt.format(now)}<abbr>PHT</abbr></span>
        <span className="market-clock-date">{clockDateFmt.format(now)}</span>
      </span>
    </div>
  );
}

function RentStatusBadge({ status }: { status: RentStatus }) {
  const cls = status === 'Paid' ? 'badge-paid' : status === 'Overdue' ? 'badge-overdue' : status === 'No Rent Set' ? 'badge-abandoned' : 'badge-unpaid';
  return <span className={`badge ${cls}`}>{status}</span>;
}

/* Days 1–28 only: a due day past the 28th would have to slip in February. */
function RentDueDaySelect({ value, keepLabel, onChange }: { value: string; keepLabel?: string; onChange: (v: string) => void }) {
  return (
    <select className="form-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {keepLabel && <option value="">{keepLabel}</option>}
      {Array.from({ length: MAX_RENT_DUE_DAY }, (_, i) => i + 1).map((d) => (
        <option key={d} value={d}>Day {d} of the month</option>
      ))}
    </select>
  );
}


/* ============================================================
   Officers — the Market Officers board
   ============================================================ */

/* How an officer reads anywhere they are named as somebody else's superior
   or in an export. A vacant seat is named by its post, because the post is
   what exists even when nobody holds it. */
function officerLabel(officer?: Officer) {
  if (!officer) return '—';
  return officer.name ? `${officer.name} — ${officer.position}` : `${officer.position} (vacant)`;
}

/* What a seat with nobody above it is called wherever "Reports To" is shown. */
const HEAD_OF_OFFICE = 'Head of the Office';

function reportsToLabel(officers: Officer[], officer: Officer) {
  return officer.reportsTo ? officerLabel(officers.find((x) => x.id === officer.reportsTo)) : HEAD_OF_OFFICE;
}

/* Every seat that reports to `parentId`, in the order the board holds them.
   '' asks for the seats at the head of the board. */
function reportsOf(officers: Officer[], parentId: string) {
  return officers.filter((o) => o.reportsTo === parentId);
}

/* Everyone under an officer, however far down. Used to stop a seat being
   moved beneath one of its own reports, which would close a loop in the
   board. `linkOfficers` would break such a loop on the next load, but by then
   the office has already lost the arrangement it meant to save. */
function descendantsOf(officers: Officer[], id: string): Set<string> {
  const out = new Set<string>();
  const walk = (parentId: string) => {
    for (const child of reportsOf(officers, parentId)) {
      if (out.has(child.id)) continue;
      out.add(child.id);
      walk(child.id);
    }
  };
  walk(id);
  return out;
}

/* How deep a seat sits, so the "Reports To" picker can indent the board
   instead of offering a flat list of every post in the office. */
function officerDepth(officers: Officer[], officer: Officer) {
  let depth = 0;
  let cursor = officer;
  const seen = new Set<string>([officer.id]);
  while (cursor.reportsTo) {
    const parent = officers.find((o) => o.id === cursor.reportsTo);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    cursor = parent;
    depth += 1;
  }
  return depth;
}

/* The board flattened top-down, so a printed list reads in the same order the
   chart does rather than in whatever order the seats happened to be added. */
function officersInBoardOrder(officers: Officer[]): Officer[] {
  const out: Officer[] = [];
  const placed = new Set<string>();
  const walk = (parentId: string) => {
    for (const officer of reportsOf(officers, parentId)) {
      if (placed.has(officer.id)) continue;
      placed.add(officer.id);
      out.push(officer);
      walk(officer.id);
    }
  };
  walk('');
  // Anything the walk could not reach still belongs on the list.
  for (const officer of officers) if (!placed.has(officer.id)) out.push(officer);
  return out;
}

function OfficersPage({ officers, search, onAdd, onView, onEdit, onDelete, onPrintList, onExport }: {
  officers: Officer[]; search: string;
  onAdd: () => void; onView: (o: Officer) => void; onEdit: (o: Officer) => void; onDelete: (o: Officer) => void;
  onPrintList: (title: string, subtitle: string, columns: string[], rows: string[][]) => void;
  onExport: () => void;
}) {
  const [view, setView] = useState<'board' | 'directory'>('board');
  const [officeFilter, setOfficeFilter] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => { setPage(1); }, [search, officeFilter]);
  /* A search is a search of the whole office, so it opens the directory — the
     chart cannot show a match without also showing the seats above it. */
  useEffect(() => { if (search) setView('directory'); }, [search]);

  const filled = officers.filter((o) => o.name && o.status !== 'Vacant');
  const vacant = officers.filter((o) => !o.name || o.status === 'Vacant');
  const onLeave = officers.filter((o) => o.status === 'On Leave');
  const offices = useMemo(() => Array.from(new Set(officers.map((o) => o.office).filter(Boolean))).sort(), [officers]);

  const ordered = useMemo(() => officersInBoardOrder(officers), [officers]);

  const filtered = useMemo(() => ordered.filter((o) => {
    if (officeFilter && o.office !== officeFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!o.name.toLowerCase().includes(q) && !o.position.toLowerCase().includes(q) && !o.office.toLowerCase().includes(q) && !o.id.toLowerCase().includes(q)) return false;
    }
    return true;
  }), [ordered, officeFilter, search]);

  const paged = paginate(filtered, page);

  const printList = () => onPrintList(
    officeFilter ? `Market Officers — ${officeFilter}` : 'Market Officers',
    `Tanauan Public Market${search ? ` · matching “${search}”` : ''} · ${filled.length} of ${officers.length} seat${officers.length === 1 ? '' : 's'} filled`,
    ['Officer ID', 'Position', 'Name', 'Office', 'Reports To', 'Status', 'Contact'],
    filtered.map((o) => [o.id, o.position, o.name || 'Vacant', o.office || '—', reportsToLabel(officers, o), o.status, formatPhone(o.phone) || '—']),
  );

  return (
    <>
      <div className="page-header">
        <div><h2 className="page-title">Market Office</h2><p className="page-subtitle">Who holds which post, who reports to whom, and which seats are still to be filled.</p></div>
        <div className="page-actions">
          <button className="btn-outline" onClick={onExport}><span className="material-symbols-outlined">download</span>Export CSV</button>
          <button className="btn-outline" disabled={filtered.length === 0} title={filtered.length === 0 ? 'No seats match the current filters' : undefined} onClick={printList}><span className="material-symbols-outlined">print</span>Print Board</button>
          <button className="btn-primary" onClick={onAdd}><span className="material-symbols-outlined">add</span>Add Officer</button>
        </div>
      </div>

      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Seats on the Board</span><span className="material-symbols-outlined stat-icon primary">account_tree</span></div>
          <div className="stat-value">{officers.length}</div>
          <div className="stat-caption">{filled.length} filled, {vacant.length} vacant</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Officers in Post</span></div>
          <div className="stat-value">{filled.length}</div>
          <div className="stat-caption">{percent(ratio(filled.length, officers.length))} of the board</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">On Leave</span></div>
          <div className="stat-value">{onLeave.length}</div>
          <div className="stat-caption">{onLeave.length === 0 ? 'Everyone in post is at work' : onLeave.map((o) => o.position).join(', ')}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Vacant Seats</span></div>
          <div className={`stat-value${vacant.length > 0 ? ' danger' : ''}`}>{vacant.length}</div>
          <div className="stat-caption">{vacant.length === 0 ? 'Every post is held' : 'Awaiting appointment'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-header"><span className="stat-label">Offices Represented</span><span className="material-symbols-outlined stat-icon primary">corporate_fare</span></div>
          <div className="stat-value">{offices.length}</div>
          <div className="stat-caption">{offices.length === 0 ? 'No office recorded on any seat' : offices.slice(0, 2).join(', ')}{offices.length > 2 ? ` +${offices.length - 2} more` : ''}</div>
        </div>
      </div>

      <div className="panel">
        <div className="filter-row">
          <div className="view-toggle" role="tablist" aria-label="How to show the board">
            <button type="button" role="tab" aria-selected={view === 'board'} className={`view-toggle-btn${view === 'board' ? ' active' : ''}`} onClick={() => setView('board')}>
              <span className="material-symbols-outlined">account_tree</span>Market Officers
            </button>
            <button type="button" role="tab" aria-selected={view === 'directory'} className={`view-toggle-btn${view === 'directory' ? ' active' : ''}`} onClick={() => setView('directory')}>
              <span className="material-symbols-outlined">grid_view</span>Directory
            </button>
          </div>
          {view === 'directory' && (
            <>
              <select className="filter-select" value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)}>
                <option value="">All Offices</option>
                {offices.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              <span className="table-info">Showing {paged.start}-{paged.end} of {paged.total}</span>
            </>
          )}
        </div>

        {view === 'board' ? (
          <OrgBoard officers={officers} onView={onView} onEdit={onEdit} />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Officer</th><th>Office</th><th>Reports To</th><th>Contact</th><th>Appointed</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  {paged.items.map((o, i) => (
                    <tr key={o.id}>
                      <td>
                        <div className="applicant-cell">
                          <OfficerAvatar officer={o} color={getAvatarColor(i)} />
                          <div className="applicant-info">
                            <div className="name">{o.name || <span className="seat-vacant">Vacant seat</span>}</div>
                            <div className="phone">{o.position}</div>
                          </div>
                        </div>
                      </td>
                      <td>{o.office || '—'}</td>
                      <td>{o.reportsTo ? reportsToLabel(officers, o) : <span className="seat-vacant">{HEAD_OF_OFFICE}</span>}</td>
                      <td className="no-wrap">{formatPhone(o.phone) || '—'}</td>
                      <td className="no-wrap">{o.appointed ? formatIsoDate(o.appointed) : '—'}</td>
                      <td><OfficerStatusBadge officer={o} /></td>
                      <td>
                        <div className="row-actions">
                          <button type="button" className="row-icon-btn" title="View officer" aria-label="View officer" onClick={() => onView(o)}><span className="material-symbols-outlined">visibility</span></button>
                          <button type="button" className="row-icon-btn edit" title="Edit officer" aria-label="Edit officer" onClick={() => onEdit(o)}><span className="material-symbols-outlined">edit</span></button>
                          <button type="button" className="row-icon-btn danger" title="Remove from board" aria-label="Remove from board" onClick={() => onDelete(o)}><span className="material-symbols-outlined">delete</span></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {paged.items.length === 0 && <tr><td colSpan={7}><div className="empty-state"><span className="material-symbols-outlined">person_search</span>No seats match the current filters.</div></td></tr>}
                </tbody>
              </table>
            </div>
            <PaginationBar paged={paged} onPage={setPage} />
          </>
        )}
      </div>
    </>
  );
}

function OfficerStatusBadge({ officer }: { officer: Officer }) {
  if (!officer.name || officer.status === 'Vacant') return <span className="badge badge-abandoned">Vacant</span>;
  if (officer.status === 'On Leave') return <span className="badge badge-expiring">On Leave</span>;
  return <span className="badge badge-active">Active</span>;
}

/* ---------- Photos ----------

   A chosen picture is cropped square and redrawn as a small JPEG before it is
   kept, so a phone photo of several megabytes becomes a few kilobytes the
   records can carry. `top` places the crop on a tall picture: 0.5 keeps the
   middle, a smaller figure keeps more of the top, where a face usually is. */
const PHOTO_UNREADABLE = 'This photo could not be opened. Please choose another image.';
const ID_PHOTO_PIXELS = 240;

async function squarePhoto(file: File, size: number, top = 0.5): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPG, PNG, or WebP photo.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose a photo smaller than 5 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { throw new Error(PHOTO_UNREADABLE); }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(PHOTO_UNREADABLE);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    ctx.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) * top, side, side, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

/* A 2x2 photo in its square frame, or an empty frame when none is on file. */
function IdPhotoFrame({ photo, name }: { photo?: string; name: string }) {
  return (
    <span className={`id-photo-frame${photo ? '' : ' empty'}`}>
      {photo
        ? <img src={photo} alt={`2x2 ID photo of ${name || 'this person'}`} />
        : <><span className="material-symbols-outlined" aria-hidden="true">person</span><span className="id-photo-size">2x2</span></>}
    </span>
  );
}

/* Uploading, changing or taking off a 2x2 photo. `onChange` gets the prepared
   photo, or '' to take it off. */
function IdPhotoField({ photo, name, onChange, removable = true }: { photo: string; name: string; onChange: (photo: string) => void; removable?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = async (file?: File) => {
    if (!file) return;
    setError('');
    setBusy(true);
    try { onChange(await squarePhoto(file, ID_PHOTO_PIXELS, 0.3)); }
    catch (e) { setError(e instanceof Error ? e.message : PHOTO_UNREADABLE); }
    finally { setBusy(false); }
  };
  return (
    <div className="id-photo-field">
      <IdPhotoFrame photo={photo} name={name} />
      <div className="id-photo-body">
        <strong>2x2 ID Photo</strong>
        <div className="id-photo-actions">
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label="2x2 ID photo" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
          <button type="button" className="btn-outline" disabled={busy} onClick={() => input.current?.click()}>
            <span className="material-symbols-outlined">add_a_photo</span>{busy ? 'Preparing photo…' : photo ? 'Change photo' : 'Upload 2x2 photo'}
          </button>
          {removable && photo && <button type="button" className="btn-outline" disabled={busy} onClick={() => { setError(''); onChange(''); }}>Remove photo</button>}
        </div>
        {error && <span className="form-hint error">{error}</span>}
      </div>
    </div>
  );
}

function OfficerAvatar({ officer, color = '' }: { officer: Pick<Officer, 'name' | 'photo'>; color?: string }) {
  return <span className={`avatar-initials officer-avatar ${color}`}>
    {officer.photo ? <img src={officer.photo} alt={`${officer.name || 'Officer'} profile`} /> : officer.name ? getInitials(officer.name) : '—'}
  </span>;
}

/* The chart itself. Drawn from `reportsTo` rather than from any fixed idea of
   what a market office looks like, so an office running three collectors
   under one supervisor gets three boxes under one box. */
function OrgBoard({ officers, onView, onEdit }: { officers: Officer[]; onView: (o: Officer) => void; onEdit: (o: Officer) => void }) {
  const heads = reportsOf(officers, '');

  if (officers.length === 0) {
    return <div className="empty-state"><span className="material-symbols-outlined">account_tree</span>No seats on the board yet. Add the first one to start the chart.</div>;
  }

  return (
    <div className="org-board">
      <div className="org-board-heading">
        <div><span className="org-eyebrow">TANAUAN PUBLIC MARKET</span><h3>Our market office</h3><p>The people serving our market, connected by their reporting roles.</p></div>
        <span className="org-board-count"><span className="material-symbols-outlined" aria-hidden="true">groups</span>{officers.length} office seats</span>
      </div>
      <div className="org-board-scroll" tabIndex={0} role="region" aria-label="Organizational chart. Scroll to explore all reporting branches.">
        <ul className="org-level org-level-root">
          {heads.map((officer) => (
            <OrgNode key={officer.id} officer={officer} officers={officers} onView={onView} onEdit={onEdit} seen={new Set()} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/* One box and everything under it. `seen` is carried down the recursion so a
   board that somehow still holds a loop draws each seat once and stops,
   rather than recursing until the tab dies. */
function OrgNode({ officer, officers, onView, onEdit, seen }: { officer: Officer; officers: Officer[]; onView: (o: Officer) => void; onEdit: (o: Officer) => void; seen: Set<string> }) {
  if (seen.has(officer.id)) return null;
  const below = new Set(seen);
  below.add(officer.id);
  const reports = reportsOf(officers, officer.id).filter((o) => !below.has(o.id));
  const vacant = !officer.name || officer.status === 'Vacant';
  const head = seen.size === 0;
  const leafReports = reports.length > 0 && reports.every((o) => reportsOf(officers, o.id).length === 0);

  return (
    <li className="org-node">
      <div className={`org-card${head ? ' org-card-head' : ''}${vacant ? ' vacant' : ''}`}>
        {head && <div className="org-head-label"><span className="material-symbols-outlined" aria-hidden="true">account_balance</span>{HEAD_OF_OFFICE}</div>}
        <button type="button" className="org-card-main" onClick={() => onView(officer)} title={`View ${officer.position}`}>
          <OfficerAvatar officer={officer} color={vacant ? 'vacant' : getAvatarColor(officer.position.length)} />
          <span className="org-card-text">
            <span className="org-card-name">{officer.name || 'Vacant seat'}</span>
            <span className="org-card-position">{officer.position}</span>
            {officer.office && <span className="org-card-office">{officer.office}</span>}
          </span>
        </button>
        <div className="org-card-foot">
          <OfficerStatusBadge officer={officer} />
          {reports.length > 0 && <span className="org-reports-count">{reports.length} direct {reports.length === 1 ? 'report' : 'reports'}</span>}
          <button type="button" className="row-icon-btn edit org-card-edit" title={`Edit ${officer.position}`} aria-label={`Edit ${officer.position}`} onClick={() => onEdit(officer)}>
            <span className="material-symbols-outlined">edit</span>
          </button>
        </div>
      </div>
      {reports.length > 0 && (
        <ul className={`org-level${leafReports ? ' org-level-team' : ''}`} aria-label={`Direct reports to ${officer.name || officer.position}`}>
          {reports.map((child) => (
            <OrgNode key={child.id} officer={child} officers={officers} onView={onView} onEdit={onEdit} seen={below} />
          ))}
        </ul>
      )}
    </li>
  );
}

function OfficerDetailView({ officer, officers, onEdit, onClose }: { officer: Officer; officers: Officer[]; onEdit: () => void; onClose: () => void }) {
  const superior = officers.find((o) => o.id === officer.reportsTo);
  const reports = reportsOf(officers, officer.id);

  return (<>
    <RecordSheet
      title={officer.name || 'Vacant seat'}
      subtitle={`${officer.position}${officer.office ? ` · ${officer.office}` : ''} · ${officer.id}`}
      badge={<OfficerStatusBadge officer={officer} />}
    >
      <div className="officer-profile-photo"><OfficerAvatar officer={officer} /><button className="btn-outline" onClick={onEdit}>{officer.photo ? 'Change photo' : 'Add photo'}</button></div>
      <RecordSection title="The Seat" icon="badge">
        <div className="record-grid">
          <RecordRow label="Position" value={officer.position} />
          <RecordRow label="Office" value={officer.office} />
          <RecordRow label="Held By" value={officer.name} />
          <RecordRow label="Appointed" value={officer.appointed ? formatIsoDate(officer.appointed) : ''} />
        </div>
      </RecordSection>

      <RecordSection title="Contact" icon="phone">
        <div className="record-grid">
          <RecordRow label="Mobile Number" value={formatPhone(officer.phone)} />
          <RecordRow label="Email" value={officer.email} />
        </div>
      </RecordSection>

      <RecordSection title="Place on the Board" icon="account_tree">
        <div className="record-grid">
          <RecordRow label="Reports To" value={superior ? officerLabel(superior) : HEAD_OF_OFFICE} />
          <RecordRow label="Seats Reporting In" value={reports.length > 0 ? String(reports.length) : ''} />
        </div>
        {reports.length > 0 && (
          <ul className="record-list">
            {reports.map((r) => <li key={r.id}>{officerLabel(r)}</li>)}
          </ul>
        )}
      </RecordSection>

    </RecordSheet>

    <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
      <button className="btn-outline" onClick={onClose}>Close</button>
      <button className="btn-primary" onClick={onEdit}><span className="material-symbols-outlined">edit</span>Edit Officer</button>
    </div>
  </>);
}

/* Add and edit are one form. Unlike the tenant and applicant editors this one
   opens on the values already filed rather than blank: a seat has only a
   handful of fields, and an officer correcting a spelling should not have to
   retype the rest of the post. */
function OfficerForm({ officers, officer, onSubmit, onCancel }: { officers: Officer[]; officer?: Officer; onSubmit: (o: Officer) => void; onCancel: () => void }) {
  const editing = Boolean(officer);
  const [name, setName] = useState(officer?.name ?? '');
  const [position, setPosition] = useState(officer?.position ?? '');
  const [office, setOffice] = useState(officer?.office ?? OFFICE_UNITS[1]);
  const [reportsTo, setReportsTo] = useState(officer?.reportsTo ?? '');
  const [phone, setPhone] = useState(officer?.phone ?? '');
  const [email, setEmail] = useState(officer?.email ?? '');
  const [status, setStatus] = useState<OfficerStatus>(officer?.status ?? 'Active');
  const [appointed, setAppointed] = useState(officer?.appointed ?? '');
  const [photo, setPhoto] = useState(officer?.photo ?? '');
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');

  const uploadPhoto = async (file?: File) => {
    if (!file) return;
    setError('');
    setPhotoBusy(true);
    try { setPhoto(await squarePhoto(file, 256)); }
    catch (e) { setError(e instanceof Error ? e.message : PHOTO_UNREADABLE); }
    finally { setPhotoBusy(false); }
  };

  /* Vacancy is a property of the seat, not a state the holder is in: naming
     somebody fills the seat, clearing the name empties it again. A seat that
     was vacant opens on Active the moment a name is typed into it. */
  const held = Boolean(name.trim());
  const heldStatus: OfficerStatus = status === 'Vacant' ? 'Active' : status;

  /* A seat cannot be moved under itself or under one of its own reports —
     that closes a loop and the board stops being a tree. */
  const forbidden = useMemo(() => {
    if (!officer) return new Set<string>();
    const set = descendantsOf(officers, officer.id);
    set.add(officer.id);
    return set;
  }, [officers, officer]);

  const superiors = officersInBoardOrder(officers).filter((o) => !forbidden.has(o.id));

  const submit = () => {
    const trimmedPosition = position.trim();
    if (!trimmedPosition) { setError('Enter the position — a seat on the board is a post, even before anybody holds it.'); return; }
    const phoneError = phoneProblem(phone);
    if (phoneError) { setError(phoneError); return; }
    const trimmedEmail = email.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) { setError('Enter a valid email address, or leave it blank.'); return; }
    const trimmedName = name.trim();

    onSubmit({
      id: officer?.id ?? nextId('OFC', officers.map((o) => o.id)),
      name: trimmedName,
      position: trimmedPosition,
      office: office.trim(),
      reportsTo,
      phone: phone.trim(),
      email: trimmedEmail,
      /* A seat with nobody in it is vacant whatever the picker says. */
      status: trimmedName ? heldStatus : 'Vacant',
      appointed,
      photo: trimmedName ? photo : '',
    });
  };

  return (
    <>
      <div className="officer-photo-editor">
        <OfficerAvatar officer={{ name, photo }} />
        <div><strong>Profile photo</strong><p>JPG, PNG, or WebP, up to 5 MB. Photos are cropped to a square.</p>
          <div className="officer-photo-actions">
            <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Officer profile photo" hidden onChange={(e) => { void uploadPhoto(e.target.files?.[0]); e.target.value = ''; }} />
            <button type="button" className="btn-outline" disabled={photoBusy} onClick={() => photoInput.current?.click()}>{photoBusy ? 'Preparing photo…' : photo ? 'Change photo' : 'Upload photo'}</button>
            {photo && <button type="button" className="btn-outline" disabled={photoBusy} onClick={() => setPhoto('')}>Remove photo</button>}
          </div>
          <p>Saved when you {editing ? 'save changes' : 'add the officer'}.</p>
        </div>
      </div>
      <div className="form-grid">
        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Position *</label>
            <input className="form-input" autoFocus value={position} placeholder="e.g. Market Supervisor" onChange={(e) => { setPosition(e.target.value); setError(''); }} />
          </div>
          <div className="form-group">
            <label className="form-label">Office</label>
            <input className="form-input" list="office-units" value={office} placeholder="e.g. Market Office" onChange={(e) => setOffice(e.target.value)} />
            <datalist id="office-units">{OFFICE_UNITS.map((u) => <option key={u} value={u} />)}</datalist>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Held By</label>
            <input className="form-input" value={name} placeholder="e.g. Luz M. Maderazo" onChange={(e) => { setName(e.target.value); setError(''); }} />
          </div>
          <div className="form-group">
            <label className="form-label">Status</label>
            <select className="form-select" value={held ? heldStatus : 'Vacant'} disabled={!held} onChange={(e) => setStatus(e.target.value as OfficerStatus)}>
              {held
                ? OFFICER_STATUSES.filter((st) => st !== 'Vacant').map((st) => <option key={st} value={st}>{st}</option>)
                : <option value="Vacant">Vacant</option>}
            </select>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Reports To</label>
            <select className="form-select" value={reportsTo} onChange={(e) => setReportsTo(e.target.value)}>
              <option value="">{`— ${HEAD_OF_OFFICE} —`}</option>
              {superiors.map((o) => <option key={o.id} value={o.id}>{' '.repeat(officerDepth(officers, o) * 3)}{officerLabel(o)}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Date Appointed</label>
            <input className="form-input" type="date" value={appointed} max={todayIso()} onChange={(e) => setAppointed(e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Mobile Number</label>
            <PhoneInput value={phone} onChange={(v) => { setPhone(v); setError(''); }} />
          </div>
          <div className="form-group">
            <label className="form-label">Email</label>
            <input className="form-input" type="email" value={email} placeholder="e.g. marketoffice@tanauan.gov.ph" onChange={(e) => { setEmail(e.target.value); setError(''); }} />
          </div>
        </div>

        {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}
      </div>

      <div className="modal-footer">
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" disabled={photoBusy} onClick={submit}><span className="material-symbols-outlined">save</span>{editing ? 'Save Changes' : 'Add Officer'}</button>
      </div>
    </>
  );
}

/* ============================================================
   Printing — billing receipts, four to an A4 sheet
   ============================================================ */

/* Four receipts fill a sheet. The last sheet is padded with blank quarters so
   its rules still line up when it is cut. */
function chunkIntoSheets(receipts: PrintReceipt[]): PrintReceipt[][] {
  const sheets: PrintReceipt[][] = [];
  for (let i = 0; i < receipts.length; i += RECEIPTS_PER_SHEET) {
    sheets.push(receipts.slice(i, i + RECEIPTS_PER_SHEET));
  }
  return sheets.length > 0 ? sheets : [[]];
}

/* ---------- Numbering a sheet's bills ----------

   A receipt handed to a tenant is the office's word that the charge exists, so
   printing one puts the bill on record rather than leaving a numbered slip of
   paper with nothing behind it.

   Which bills that means, in the order they first appear on the sheet. The
   same bill printed in four copies is one entry, so it is numbered once and
   every copy carries that one number; four different bills are four entries.
   Bills already on record are left alone — reprinting never re-files them. */
function unsavedBills(bills: UtilityBill[]): UtilityBill[] {
  const seen = new Set<UtilityBill>();
  const pending: UtilityBill[] = [];
  for (const bill of bills) {
    if (bill.id || seen.has(bill)) continue;
    seen.add(bill);
    pending.push(bill);
  }
  return pending;
}

/* Pairs each unsaved bill with the copy of it that carries its new number.
   The preview and the print run this over the same bills, so the number the
   officer is shown is the number that ends up on the record. */
function numberBills(bills: UtilityBill[], ids: string[]): Map<UtilityBill, UtilityBill> {
  const numbered = new Map<UtilityBill, UtilityBill>();
  unsavedBills(bills).forEach((bill, i) => {
    if (ids[i]) numbered.set(bill, { ...bill, id: ids[i] });
  });
  return numbered;
}

/* A bill the office already has for that stall, utility and month. Saving asks
   before adding a second one; printing cannot ask, so the preview says so. */
function billsClashing(pending: UtilityBill[], onRecord: UtilityBill[]): UtilityBill[] {
  return pending.filter((p) => onRecord.some((b) => b.stallId === p.stallId && b.type === p.type && b.period === p.period));
}

/* What goes on paper, and what the preview shows — the same component both
   times, so the preview cannot drift from the print. */
export function ReceiptSheets({ receipts, printedBy, printedAt }: { receipts: PrintReceipt[]; printedBy: string; printedAt: string }) {
  return (<>
    {chunkIntoSheets(receipts).map((sheet, sheetIndex) => (
      <div className="receipt-sheet" key={sheetIndex}>
        {sheet.map((r, i) => (
          <BillReceipt key={`${r.bill.id || 'draft'}-${sheetIndex}-${i}`} bill={r.bill} label={r.label} printedBy={printedBy} printedAt={printedAt} />
        ))}
        {Array.from({ length: RECEIPTS_PER_SHEET - sheet.length }, (_, i) => (
          <div className="receipt receipt-blank" key={`blank-${i}`} />
        ))}
      </div>
    ))}
  </>);
}

/* A receipt has to say who issued it. It starts on whoever is signed in, and
   stays editable for a receipt printed on someone else's behalf.
   Nothing reaches the printer until the officer has seen the sheet. */
function PrintPreviewDialog({ request, billsOnRecord, signedIn, onConfirm, onCancel }: { request: PrintRequest; billsOnRecord: UtilityBill[]; signedIn: string; onConfirm: (receipts: PrintReceipt[], printedBy: string, paper: PaperSize) => void; onCancel: () => void }) {
  const [name, setName] = useState(() => { if (signedIn) return signedIn; try { return localStorage.getItem(printedByKey) ?? ''; } catch { return ''; } });
  const [copies, setCopies] = useState(2);
  const [error, setError] = useState('');
  /* Which bond paper is in the printer — chosen every time, never assumed. */
  const [paperSize, setPaperSize] = useState<PaperSize | ''>('');
  const [paperMissing, setPaperMissing] = useState(false);
  const paperName = paperSize ? `${PAPER[paperSize].name} ` : '';
  /* Other tenants' bills the officer has added to this sheet. A sheet takes
     four, so a collector walking a row can print the row rather than one
     tenant at a time. */
  const [added, setAdded] = useState<UtilityBill[]>([]);

  /* One bill goes out in labelled copies, unless others have been added — then
     the sheet is a run of different tenants and copy labels make no sense. */
  const receipts: PrintReceipt[] = request.single && added.length === 0
    ? Array.from({ length: copies }, (_, i) => ({ bill: request.bills[0], label: RECEIPT_COPY_LABELS[i] ?? '' }))
    : [...request.bills, ...added].map((bill) => ({ bill, label: '' }));

  /* What may still be added: anything on record that is not already on the
     sheet, newest first, while there is room on it. */
  const onSheet = new Set([...request.bills, ...added].map((b) => b.id).filter(Boolean));
  const room = RECEIPTS_PER_SHEET - receipts.length;
  const addable = billsOnRecord.filter((b) => b.id && !onSheet.has(b.id));

  const sheets = Math.ceil(Math.max(receipts.length, 1) / RECEIPTS_PER_SHEET);

  /* Printing files any draft on the sheet, so the preview shows the number it
     will be filed under rather than "not yet on record". Only peeked here —
     the number is claimed when the officer actually prints, so backing out of
     this dialog leaves the bill numbers where they were. */
  const pending = unsavedBills(receipts.map((r) => r.bill));
  const numbered = numberBills(receipts.map((r) => r.bill), peekIds('UTL', billsOnRecord.map((b) => b.id), pending.length));
  const previewReceipts = receipts.map((r) => ({ ...r, bill: numbered.get(r.bill) ?? r.bill }));
  const willFile = [...numbered.values()];
  const clashing = billsClashing(pending, billsOnRecord);
  const overdueCount = receipts.filter((r) => isOverdue(r.bill)).length;

  /* Zoom is a plain scale on the same sheet the printer gets, so magnifying it
     cannot change what prints. Fullscreen is an in-page mode rather than the
     Fullscreen API: the dialog is already inside an Electron window, and a
     real fullscreen request would hide the window chrome the officer needs. */
  const paper = usePaperZoom(paperSize);
  const [full, setFull] = useState(false);

  /* Esc backs out of fullscreen before it closes the dialog, so the first press
     never loses a half-filled form. Capture phase beats Modal's own handler.
     While Match screen is open, Esc is its own. */
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || screenLocked || document.querySelector('.paper-calibration')) return;
      e.stopImmediatePropagation();
      e.stopPropagation();
      setFull(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [full]);

  const submit = () => {
    if (!paperSize) { setPaperMissing(true); setFull(false); setError('Choose the bond paper loaded in the printer.'); return; }
    if (!name.trim()) { setError('Enter the name of the person printing these receipts.'); return; }
    if (receipts.length === 0) { setError('There is nothing to print.'); return; }
    onConfirm(receipts, name.trim(), paperSize);
  };

  const preview = (
    <div className={`print-preview${full ? ' fullscreen' : ''}`} aria-label="Preview of the sheets that will print">
      <div className="print-preview-toolbar">
        <span className="print-preview-count">{sheets} {paperName}sheet{sheets === 1 ? '' : 's'} · {receipts.length} receipt{receipts.length === 1 ? '' : 's'}{paperSize ? '' : ' · shown on A4 until you choose the paper'}</span>
        <div className="print-preview-zoom">
          {paper.controls}
          <button type="button" className="row-icon-btn" title={full ? 'Exit fullscreen' : 'Fullscreen'} aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => setFull((v) => !v)}>
            <span className="material-symbols-outlined">{full ? 'fullscreen_exit' : 'fullscreen'}</span>
          </button>
        </div>
      </div>
      <div className="print-preview-viewport" ref={paper.viewportRef}>
        {/* `zoom`, not `transform: scale` — zoom reflows, so the scroll area
            sizes itself to the magnified sheet. A transform would leave the
            container at its unscaled size and the sheet would be clipped at
            anything above 100%. Chromium-only, which is all this app runs on. */}
        <div className="print-preview-scale zoomable" style={paper.style}>
          <ReceiptSheets
            receipts={previewReceipts}
            printedBy={name.trim() || '—'}
            printedAt={manilaStamp()}
          />
        </div>
      </div>
      {paper.calibration}
    </div>
  );

  if (full) {
    return (
      <div className="print-fullscreen" role="dialog" aria-modal="true" aria-label="Print preview, fullscreen">
        <div className="print-fullscreen-bar">
          <div className="print-fullscreen-title">
            <span className="material-symbols-outlined">print</span>
            <div>
              <strong>Print Preview</strong>
              <span>{receipts.length} receipt{receipts.length === 1 ? '' : 's'} · {sheets} {paperName}sheet{sheets === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div className="print-fullscreen-actions">
            <button className="btn-outline" onClick={() => setFull(false)}><span className="material-symbols-outlined">fullscreen_exit</span>Exit Fullscreen</button>
            <button className="btn-primary" onClick={submit}><span className="material-symbols-outlined">print</span>Print {sheets} Sheet{sheets === 1 ? '' : 's'}</button>
          </div>
        </div>
        {error && <div className="form-error" style={{ margin: '0 20px' }}><span className="material-symbols-outlined">error</span>{error}</div>}
        {preview}
      </div>
    );
  }

  return (
    <Modal
      title="Print Preview — Billing Receipt"
      subtitle={`${receipts.length} receipt${receipts.length === 1 ? '' : 's'} · ${sheets} ${paperName}sheet${sheets === 1 ? '' : 's'} · four to a sheet`}
      stacked wide onClose={onCancel}
    >
      <div className="form-group">
        <label className="form-label">Bond Paper in the Printer *</label>
        <PaperSizePicker value={paperSize} onChange={(p) => { setPaperSize(p); setPaperMissing(false); setError(''); }} invalid={paperMissing} />
        <p className="paper-size-note">Choose the same paper size in the printer's own window when it opens.</p>
      </div>
      <div className="print-setup">
        <div className="form-group">
          <label className="form-label">Printed By *</label>
          <input
            className="form-input" autoFocus value={name} placeholder="e.g. Luz M. Maderazo"
            onChange={(e) => { setName(e.target.value); setError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          />
        </div>
        {request.single && (
          <div className="form-group">
            <label className="form-label">Copies on the Sheet</label>
            <select className="form-select" value={copies} disabled={added.length > 0} onChange={(e) => setCopies(Number(e.target.value))}>
              <option value={1}>1 — {RECEIPT_COPY_LABELS[0]}</option>
              <option value={2}>2 — tenant and market office</option>
              <option value={4}>4 — fill the sheet</option>
            </select>
          </div>
        )}
      </div>

      {/* A sheet holds four receipts. Rather than print one tenant at a time,
          the officer can fill the rest of the sheet with other bills. */}
      <div className="form-group">
        <label className="form-label">Other Tenants on This Sheet</label>
        {added.length > 0 && (
          <ul className="sheet-added">
            {added.map((b) => (
              <li key={b.id}>
                <span>{b.stallId} — {b.tenantName || 'Unassigned'} · {b.type} · {money(b.amount)}</span>
                <button type="button" className="row-icon-btn danger" title="Take off the sheet" aria-label="Take off the sheet" onClick={() => setAdded((prev) => prev.filter((x) => x.id !== b.id))}>
                  <span className="material-symbols-outlined">close</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <select
          className="form-select"
          value=""
          disabled={room <= 0 || addable.length === 0}
          onChange={(e) => {
            const bill = addable.find((b) => b.id === e.target.value);
            if (bill) setAdded((prev) => [...prev, bill]);
          }}
        >
          <option value="">
            {room <= 0 ? 'The sheet is full' : addable.length === 0 ? 'No other bills on record' : `Add another tenant's bill… (room for ${room} more)`}
          </option>
          {room > 0 && addable.map((b) => (
            <option key={b.id} value={b.id}>{b.stallId} — {b.tenantName || 'Unassigned'} · {b.type} · {money(b.amount)}</option>
          ))}
        </select>
      </div>

      {willFile.length > 0 && (
        <div className="dialog-note">
          <span className="material-symbols-outlined">info</span>
          <span>
            {willFile.length === 1
              ? `This bill is not on record yet — printing files it as ${willFile[0].id}.`
              : `${willFile.length} of these bills are not on record yet — printing files them as ${willFile[0].id}–${willFile[willFile.length - 1].id}.`}
            {' '}The {willFile.length === 1 ? 'number is' : 'numbers are'} claimed only when this prints.
          </span>
        </div>
      )}
      {clashing.length > 0 && (
        <div className="dialog-note warning">
          <span className="material-symbols-outlined">warning</span>
          <span>
            {clashing.length === 1
              ? `Stall ${clashing[0].stallId} already has ${/^[aeiou]/i.test(clashing[0].type) ? 'an' : 'a'} ${clashing[0].type.toLowerCase()} bill on record for ${formatPeriod(clashing[0].period)}`
              : `${clashing.length} of these stalls already have a bill on record for the same utility and month`}
            , so printing files a second one. Check the reading before you print if this is meant to be a correction.
          </span>
        </div>
      )}
      {overdueCount > 0 && (
        <div className="dialog-note warning">
          <span className="material-symbols-outlined">running_with_errors</span>
          <span>{overdueCount === receipts.length ? (receipts.length === 1 ? 'This bill is' : 'These bills are') : `${overdueCount} of these receipts are`} past the due date, so the late surcharge is added automatically on the printed copy. The amount held on record is unchanged.</span>
        </div>
      )}
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}

      {preview}

      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={submit}><span className="material-symbols-outlined">print</span>Print {sheets} Sheet{sheets === 1 ? '' : 's'}</button>
      </div>
    </Modal>
  );
}

/* One quarter of an A4 sheet. Everything that identifies the charge as this
   tenant's — stall, name, section, meter — sits in its own block above the
   figures, so a quarter cut out on its own still says who owes what. */
function BillReceipt({ bill, label, printedBy, printedAt }: { bill: UtilityBill; label: string; printedBy: string; printedAt: string }) {
  const preset = UTILITY_PRESETS[bill.type];
  /* The surcharge is decided right here, at the moment this receipt is laid
     out — not carried on the bill. Printing the same overdue bill again next
     week recomputes it against next week's date, same as `isOverdue` always
     has for the OVERDUE badge everywhere else. */
  const overdue = isOverdue(bill);
  const surcharge = surchargeAmount(bill);
  return (
    <div className="receipt">
      <header className="receipt-masthead">
        <img className="receipt-seal" src="./logo.jpg" alt="" aria-hidden="true" />
        <div className="receipt-identity">
          <span>Republic of the Philippines</span>
          <span>Municipality of Tanauan, Leyte</span>
          <strong>Public Market</strong>
        </div>
        {label && <span className="receipt-copy">{label}</span>}
      </header>

      <h1 className="receipt-title">{bill.type} Billing Receipt</h1>

      <div className="receipt-ref">
        <span>Bill No. <strong>{bill.id || 'Not yet on record'}</strong></span>
        <span>Issued <strong>{formatIsoDate(bill.dateIssued)}</strong></span>
      </div>

      <div className="receipt-party">
        <div className="receipt-party-row"><span>Stall No.</span><strong>{bill.stallId || '—'}</strong></div>
        <div className="receipt-party-row"><span>Tenant</span><strong>{bill.tenantName || 'Unassigned — charged to the stall'}</strong></div>
        <div className="receipt-party-row"><span>Section</span><strong>{bill.section || '—'}</strong></div>
        <div className="receipt-party-row"><span>{bill.type} Meter No.</span><strong>{bill.meterNumber || 'Not on record'}</strong></div>
      </div>

      <section className="receipt-block">
        <div className="receipt-line"><span>Period Covered</span><strong>{billPeriodText(bill)}</strong></div>
        <div className="receipt-line"><span>Due Date</span><strong>{formatIsoDate(bill.dueDate)}</strong></div>
        <div className="receipt-line"><span>Previous Reading</span><strong>{bill.previousReading.toLocaleString()} {preset.unit}</strong></div>
        <div className="receipt-line"><span>Current Reading</span><strong>{bill.currentReading.toLocaleString()} {preset.unit}</strong></div>
        <div className="receipt-line"><span>Consumption</span><strong>{bill.consumption.toLocaleString()} {preset.unit}</strong></div>
        {isTieredWater(bill) ? (
          waterCharge(bill.consumption, bill.waterRates!).lines.map((l) => <div className="receipt-line" key={l.id}><span>{waterLineText(l)}</span><strong>{money(l.subtotal)}</strong></div>)
        ) : (<>
          <div className="receipt-line"><span>Rate per {preset.unit}</span><strong>{money(bill.rate)}</strong></div>
          <div className="receipt-line"><span>{bill.consumption.toLocaleString()} {preset.unit} × {money(bill.rate)}</span><strong>{money(bill.amount)}</strong></div>
        </>)}
        {/* Always on the bill. Until it applies it reads as what a late
            payment would add; a paid bill shows nothing owed. */}
        <div className={`receipt-line${overdue ? ' surcharge' : ''}`}>
          <span>Late Surcharge ({SURCHARGE_RATES[bill.type]}%){overdue ? '' : bill.status === 'Paid' ? ' — not applied' : ' — if paid late'}</span>
          <strong>{overdue ? `+${money(surcharge)}` : money(bill.status === 'Paid' ? 0 : potentialSurcharge(bill))}</strong>
        </div>
      </section>

      <div className="receipt-total"><span>Total Due</span><strong>{money(overdue ? amountWithSurcharge(bill) : bill.amount)}</strong></div>
      <div className="receipt-status">Status at printing: <strong>{(overdue ? 'Overdue' : bill.status).toUpperCase()}</strong></div>
      {overdue ? (
        <p className="receipt-surcharge-note">
          Past due since {formatIsoDate(bill.dueDate)}. A {SURCHARGE_RATES[bill.type]}% surcharge of {money(surcharge)} has been added to the billed amount of {money(bill.amount)}.
        </p>
      ) : bill.status !== 'Paid' && (
        <p className="receipt-surcharge-note">
          {bill.dueDate ? `If unpaid after ${formatIsoDate(bill.dueDate)}, a` : 'If paid late, a'} {SURCHARGE_RATES[bill.type]}% surcharge of {money(potentialSurcharge(bill))} is added, for a total of {money(Math.round((bill.amount + potentialSurcharge(bill)) * 100) / 100)}.
        </p>
      )}

      {bill.notes && <p className="receipt-notes"><span>Notes:</span> {bill.notes}</p>}

      <div className="receipt-signatures">
        <div className="receipt-sign">
          <span className="receipt-sign-name">{printedBy}</span>
          <span className="receipt-sign-rule" />
          <span className="receipt-sign-role">Market Office</span>
        </div>
        <div className="receipt-sign">
          <span className="receipt-sign-name">&nbsp;</span>
          <span className="receipt-sign-rule" />
          <span className="receipt-sign-role">Received by (Tenant)</span>
        </div>
      </div>

      <footer className="receipt-foot">
        <span>Printed by <strong>{printedBy}</strong> · {printedAt}</span>
      </footer>
    </div>
  );
}

/* ============================================================
   Printing — stall / space verification slips, four to an A4 sheet
   ============================================================ */

/* Same quartering as the receipts, so the office cuts both sheets the same way
   and the last sheet is padded out rather than leaving three ragged edges. */
function chunkSlips(slips: VerificationSlip[]): VerificationSlip[][] {
  const sheets: VerificationSlip[][] = [];
  for (let i = 0; i < slips.length; i += SLIPS_PER_SHEET) {
    sheets.push(slips.slice(i, i + SLIPS_PER_SHEET));
  }
  return sheets.length > 0 ? sheets : [[]];
}

export function VerificationSheets({ slips }: { slips: VerificationSlip[] }) {
  return (<>
    {chunkSlips(slips).map((sheet, sheetIndex) => (
      <div className="slip-sheet" key={sheetIndex}>
        {sheet.map((slip) => <VerificationSlipCard key={slip.controlNo} slip={slip} />)}
        {Array.from({ length: SLIPS_PER_SHEET - sheet.length }, (_, i) => (
          <div className="slip slip-blank" key={`blank-${i}`} />
        ))}
      </div>
    ))}
  </>);
}

/* A field left empty prints as a ruled line rather than a dash, because a slip
   is often run off blank and filled in at the counter by hand — that is what
   the paper pad was. Anything typed in beforehand prints instead of the rule. */
function SlipField({ label, value }: { label: string; value: string }) {
  return (
    <div className="slip-field">
      <span className="slip-field-label">{label}</span>
      <span className={`slip-field-value${value ? '' : ' blank'}`}>{value}</span>
    </div>
  );
}

/* One quarter of the sheet. The control number, the date it was issued and the
   date it lapses are the three things a licensing clerk checks first, so they
   sit together at the top where a slip folded in a wallet still shows them. */
function VerificationSlipCard({ slip }: { slip: VerificationSlip }) {
  return (
    <div className="slip">
      <header className="slip-masthead">
        <img className="slip-seal" src="./logo.jpg" alt="" aria-hidden="true" />
        <div className="slip-identity">
          <span>Republic of the Philippines</span>
          <span>Municipality of Tanauan, Leyte</span>
          <strong>Tanauan Public Market</strong>
          <span>Market Office</span>
        </div>
      </header>

      <div className="slip-control">
        <span className="slip-control-label">Control No.</span>
        <span className="slip-control-no">{slip.controlNo}</span>
      </div>

      <h1 className="slip-title">Stall / Space Verification</h1>
      <p className="slip-subtitle">(For Business Permit {slip.purpose})</p>

      <div className="slip-dates">
        <div className="slip-date"><span>Date Issued</span><strong>{formatIsoDate(slip.dateIssued)}</strong></div>
        <div className="slip-date"><span>Valid Until</span><strong>{formatIsoDate(slip.validUntil)}</strong></div>
      </div>

      <div className="slip-party">
        <SlipField label="Issued To" value={slip.issuedTo} />
        <SlipField label="Section" value={slip.section} />
        <SlipField label="Stall No." value={slip.stallNo} />
      </div>

      <ul className="slip-checklist">
        {VERIFICATION_CHECKLIST.map((item) => (
          <li key={item}>
            <span className={`slip-box${slip.checked.includes(item) ? ' ticked' : ''}`} aria-hidden="true" />
            <span className="slip-item">{item}</span>
          </li>
        ))}
        <li>
          <span className={`slip-box${slip.others ? ' ticked' : ''}`} aria-hidden="true" />
          <span className="slip-item">Others <span className={`slip-others${slip.others ? '' : ' blank'}`}>{slip.others}</span></span>
        </li>
      </ul>

      <p className="slip-validity">
        Valid for {VERIFICATION_VALID_DAYS} days only, until <strong>{formatIsoDate(slip.validUntil)}</strong>.
      </p>

      <footer className="slip-foot">
        <div className="slip-sign">
          <span className="slip-sign-name">{slip.issuedBy}</span>
          <span className="slip-sign-rule" />
          <span className="slip-sign-role">Market Supervisor</span>
        </div>
      </footer>
    </div>
  );
}

/* Nothing reaches the printer until the officer has seen the sheet, the same
   rule the receipts follow. The control numbers on the preview are the ones
   that will print — they are only claimed when Print is pressed. */
/* Who one slip on the sheet is for. A sheet carries up to four, and each may be
   a different tenant — or left blank to be written in at the counter. */
type SlipFor = {
  issuedTo: string;
  section: string;
  stallNo: string;
  /* Each slip carries its own requirements, since each tenant brings their own. */
  checked: string[];
  others: string;
};

/* How close a typed name is to a tenant's name: 0 is no match. Every word typed
   that starts a word of the name counts most, then a word found inside one, then
   a near spelling (one or two letters off), so "lerio", "noridan" and a typo
   like "lerois" all bring up LERIOS, NORIDAN. */
function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}
function nameCloseness(typed: string, name: string): number {
  const words = searchKey(typed).split(' ').filter(Boolean);
  const nameWords = searchKey(name).split(' ').filter(Boolean);
  if (words.length === 0 || nameWords.length === 0) return 0;
  let score = 0;
  for (const w of words) {
    if (nameWords.some((k) => k.startsWith(w))) score += 3;
    else if (nameWords.some((k) => k.includes(w))) score += 2;
    else if (w.length >= 4 && nameWords.some((k) => editDistance(w, k.slice(0, w.length + 1)) <= (w.length >= 6 ? 2 : 1))) score += 1;
    else return 0;
  }
  return score;
}

/* "Issued to" on a verification slip: a box to type the name in, which lists
   the closest tenants on record as you type. Picking one fills in its section
   and stall no.; a name not on the list (a new lessee) is kept as typed; left
   empty, the slip prints a line to write the name in by hand. */
function IssuedToInput({ value, tenants, label, onType, onPick }: {
  value: string; tenants: Tenant[]; label: string;
  onType: (name: string) => void; onPick: (tenant: Tenant) => void;
}) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /* Opening the box (or its arrow) drops down every tenant; typing narrows it. */
  const [typed, setTyped] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => {
    if (!typed || !searchKey(value)) return tenants;
    return tenants
      .map((t) => ({ t, score: nameCloseness(value, t.name) }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name))
      .slice(0, 8)
      .map((m) => m.t);
  }, [tenants, value, typed]);

  useEffect(() => {
    if (open) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    if (open) return;
    setTyped(false);
    setActive(Math.max(0, tenants.findIndex((t) => t.name === value)));
    setOpen(true);
  };
  const pick = (t: Tenant) => { onPick(t); setOpen(false); };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { show(); return; }
      setActive((i) => Math.max(0, Math.min(matches.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open && matches[active]) {
      e.preventDefault();
      pick(matches[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation(); // closes the list, not the dialog
      setOpen(false);
    }
  };
  const stall = (t: Tenant) => (t.stallId && t.stallId !== '—' ? t.stallId : '');

  return (
    <div className="search-select">
      <span className="material-symbols-outlined search-select-icon" aria-hidden="true">person_search</span>
      <input
        ref={inputRef} className="form-input search-select-input" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false}
        value={value} placeholder="Issued to — type a name, or blank to write in by hand"
        onFocus={show} onClick={show} onBlur={() => setOpen(false)} onKeyDown={onKeyDown}
        onChange={(e) => { onType(e.target.value); setTyped(true); setActive(0); setOpen(true); }}
      />
      <button
        type="button" tabIndex={-1} className="issued-to-toggle" aria-label={open ? 'Close the list of tenants' : 'Show every tenant'}
        onMouseDown={(e) => { e.preventDefault(); if (open) setOpen(false); else { inputRef.current?.focus(); show(); } }}
      >
        <span className="material-symbols-outlined" aria-hidden="true">{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && matches.length > 0 && (
        <ul id={listId} ref={listRef} role="listbox" className="search-select-list">
          {matches.map((t, i) => (
            <li
              key={t.id} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={t.name === value}
              className={`search-select-option${i === active ? ' active' : ''}${t.name === value ? ' chosen' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(t); }} onMouseEnter={() => setActive(i)}
            >
              <span>{t.name}</span><span className="search-select-hint">{[stall(t), t.section].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
      {open && matches.length === 0 && value.trim() && (
        <div id={listId} className="search-select-list search-select-empty" role="status">No tenant on record is close to “{value.trim()}”. It will print as typed.</div>
      )}
    </div>
  );
}

export function VerificationPrintDialog({ stall, tenantName, tenants, existingIds, signedIn, onConfirm, onCancel }: {
  stall?: Stall; tenantName?: string; tenants: Tenant[]; existingIds: string[]; signedIn: string;
  onConfirm: (slips: Omit<VerificationSlip, 'controlNo'>[], paper: PaperSize) => void;
  onCancel: () => void;
}) {
  const [purpose, setPurpose] = useState<VerificationPurpose>('Renewal');
  const [rows, setRows] = useState<SlipFor[]>(() => [{
    issuedTo: tenantName && tenantName !== 'Vacant' ? tenantName : '',
    section: stall?.section ?? '',
    stallNo: stall?.id ?? '',
    checked: VERIFICATION_DEFAULTS.Renewal,
    others: '',
  }]);
  const [issuedBy, setIssuedBy] = useState(() => { if (signedIn) return signedIn; try { return localStorage.getItem(verifiedByKey) ?? ''; } catch { return ''; } });
  const [error, setError] = useState('');
  /* Which bond paper is in the printer — chosen every time, never assumed. */
  const [paperSize, setPaperSize] = useState<PaperSize | ''>('');
  const [paperMissing, setPaperMissing] = useState(false);
  const paperName = paperSize ? `${PAPER[paperSize].name} ` : '';
  const paper = usePaperZoom(paperSize);
  const [full, setFull] = useState(false);
  const count = rows.length;
  const room = SLIPS_PER_SHEET - count;

  const editRow = (index: number, patch: Partial<SlipFor>) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  /* Tenants offered under "Issued to", by name. One person can hold more than
     one stall, so each stall they hold is its own entry. */
  const lessees = useMemo(
    () => tenants
      .filter((t) => t.name.trim())
      .sort((a, b) => a.name.localeCompare(b.name) || compareStallNumbers(a.stallId, b.stallId)),
    [tenants],
  );
  const pickLessee = (index: number, t: Tenant) => {
    const hasStall = t.stallId && t.stallId !== '—';
    editRow(index, { issuedTo: t.name, section: t.section || '', stallNo: hasStall ? t.stallId : '' });
  };
  /* Tenants not already on the sheet, in stall order, to add with one choice. */
  const onSheet = new Set(rows.map((r) => r.stallNo.trim().toUpperCase()).filter(Boolean));
  const addableTenants = tenants
    .filter((t) => t.stallId && t.stallId !== '—' && !onSheet.has(t.stallId.toUpperCase()))
    .sort((a, b) => compareStallNumbers(a.stallId, b.stallId));
  /* A slip added to the sheet starts with the usual ticks for the purpose. */
  const newSlip = (patch: Partial<SlipFor> = {}): SlipFor => ({ issuedTo: '', section: '', stallNo: '', checked: VERIFICATION_DEFAULTS[purpose], others: '', ...patch });
  const addTenant = (id: string) => {
    const t = tenants.find((x) => x.id === id);
    if (t && room > 0) setRows((prev) => [...prev, newSlip({ issuedTo: t.name, section: t.section, stallNo: t.stallId })]);
  };

  /* Shown in the note under the preview. The slip itself re-reads the date as
     it is built, so what prints is the day it printed. */
  const dateIssued = todayIso();
  const validUntil = isoPlusDays(dateIssued, VERIFICATION_VALID_DAYS);

  /* Switching the errand re-ticks every slip's checklist for it. The officer can
     still change any box afterwards — the defaults are the usual case, not a rule. */
  const choosePurpose = (next: VerificationPurpose) => {
    setPurpose(next);
    setRows((prev) => prev.map((r) => ({ ...r, checked: VERIFICATION_DEFAULTS[next] })));
  };

  const toggle = (index: number, item: string) => setRows((prev) => prev.map((r, i) => (i !== index ? r : {
    ...r,
    checked: r.checked.includes(item) ? r.checked.filter((c) => c !== item) : [...r.checked, item],
  })));

  /* Read at the moment they are needed, not when the dialog opened: a preview
     left sitting open past midnight would otherwise print yesterday's date, and
     the validity is counted from the day the slip is actually handed over. */
  const draft = (row: SlipFor): Omit<VerificationSlip, 'controlNo'> => {
    const dateIssued = todayIso();
    return {
      purpose,
      issuedTo: row.issuedTo.trim(),
      section: row.section.trim(),
      stallNo: row.stallNo.trim(),
      checked: row.checked,
      others: row.others.trim(),
      dateIssued,
      validUntil: isoPlusDays(dateIssued, VERIFICATION_VALID_DAYS),
      issuedBy: issuedBy.trim(),
    };
  };

  /* Each slip on the sheet is a separate issuable leaf, so each gets its own
     number — printing four is running off a short pad, not four copies of one. */
  const numbers = peekIds('SSV', existingIds, count);
  const preview: VerificationSlip[] = numbers.map((controlNo, i) => ({
    ...draft(rows[i]),
    issuedBy: issuedBy.trim() || '',
    controlNo,
  }));

  const submit = () => {
    if (!paperSize) { setPaperMissing(true); setError('Choose the bond paper loaded in the printer.'); return; }
    if (!issuedBy.trim()) { setError('Enter the name of the officer issuing these slips.'); return; }
    onConfirm(rows.map(draft), paperSize);
  };

  return (
    <Modal
      title="Print Preview — Stall / Space Verification"
      subtitle={`${count} slip${count === 1 ? '' : 's'} · 1 ${paperName}sheet · four to a sheet · valid ${VERIFICATION_VALID_DAYS} days`}
      stacked wide onClose={onCancel}
    >
      <div className="print-setup">
        <div className="form-group">
          <label className="form-label">Purpose *</label>
          <select className="form-select" value={purpose} onChange={(e) => choosePurpose(e.target.value as VerificationPurpose)}>
            <option value="Renewal">Renewal — existing lessee</option>
            <option value="Issuance">Issuance — new lessee</option>
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Issued By *</label>
          <input
            className="form-input" autoFocus value={issuedBy} placeholder="e.g. Luz M. Maderazo"
            onChange={(e) => { setIssuedBy(e.target.value); setError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          />
        </div>
      </div>

      {/* Up to four slips to a sheet, each for its own tenant with its own
          requirements, so the office can run off a row of stalls at once — or a
          pad of blanks to write in. */}
      <div className="form-group">
        <label className="form-label">Slips on This Sheet · {count} of {SLIPS_PER_SHEET}</label>
        <div className="slip-rows">
          {rows.map((row, i) => (
            <section className="slip-card" key={i} aria-label={`Slip ${i + 1}`}>
              <div className="slip-row">
                <span className="slip-row-no" aria-hidden="true">{i + 1}</span>
                <IssuedToInput
                  label={`Slip ${i + 1}: issued to`} value={row.issuedTo} tenants={lessees}
                  onType={(name) => editRow(i, { issuedTo: name })} onPick={(t) => pickLessee(i, t)}
                />
                <select className="form-select" aria-label={`Slip ${i + 1}: section`} value={row.section} onChange={(e) => editRow(i, { section: e.target.value })}>
                  <option value="">Section — blank</option>
                  {[...new Set([row.section, ...SECTIONS].filter(Boolean))].map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <input className="form-input" aria-label={`Slip ${i + 1}: stall no.`} value={row.stallNo} placeholder="Stall no." onChange={(e) => editRow(i, { stallNo: e.target.value })} />
                <button type="button" className="row-icon-btn danger" title="Take this slip off the sheet" aria-label={`Remove slip ${i + 1}`} disabled={count === 1} onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}>
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>
              <div className="slip-card-label">Requirements checked{row.issuedTo.trim() ? ` — ${row.issuedTo.trim()}` : ''}</div>
              <div className="slip-checkgrid">
                {VERIFICATION_CHECKLIST.map((item) => (
                  <label className="slip-checkbox" key={item}>
                    <input type="checkbox" checked={row.checked.includes(item)} onChange={() => toggle(i, item)} />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
              <input className="form-input slip-card-others" aria-label={`Slip ${i + 1}: others`} value={row.others} placeholder="Others — e.g. until Dec 31, 2026" onChange={(e) => editRow(i, { others: e.target.value })} />
            </section>
          ))}
        </div>
        <div className="slip-add">
          <select className="form-select" value="" disabled={room <= 0 || addableTenants.length === 0} onChange={(e) => addTenant(e.target.value)} aria-label="Add another tenant to this sheet">
            <option value="">{room <= 0 ? 'The sheet is full' : `Add another tenant… (room for ${room} more)`}</option>
            {room > 0 && addableTenants.map((t) => <option key={t.id} value={t.id}>{t.stallId} — {registerName(t.name)}</option>)}
          </select>
          <button type="button" className="btn-outline-sm" disabled={room <= 0} onClick={() => setRows((prev) => [...prev, newSlip()])}>Add a blank slip</button>
          <button type="button" className="btn-outline-sm" disabled={room <= 0} onClick={() => setRows((prev) => [...prev, ...Array.from({ length: SLIPS_PER_SHEET - prev.length }, () => ({ ...prev[0], checked: [...prev[0].checked] }))])}>Fill with copies of slip 1</button>
        </div>
      </div>

      <div className="dialog-note">
        <span className="material-symbols-outlined">info</span>
        <span>
          {count === 1 ? `Control number ${numbers[0]} will be` : `Control numbers ${numbers[0]}–${numbers[numbers.length - 1]} will be`}
          {' '}issued and recorded, dated {formatIsoDate(dateIssued)} and valid until {formatIsoDate(validUntil)}.
          {' '}{count === 1 ? 'It is claimed' : 'They are claimed'} only when this prints.
        </span>
      </div>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}

      <div className={`print-preview${full ? ' fullscreen' : ''}`} aria-label="Preview of the sheet that will print">
        <div className="print-preview-toolbar">
          {/* The paper is chosen here, beside the sheet it changes — every time, never assumed. */}
          <div className="print-preview-paper">
            <label className={`print-paper-select${paperMissing ? ' invalid' : ''}`}>
              <span>Bond paper *</span>
              <select
                className="form-select" value={paperSize} aria-required="true" aria-invalid={paperMissing}
                title="Choose the same paper size in the printer's own window when it opens."
                onChange={(e) => { setPaperSize(e.target.value as PaperSize | ''); setPaperMissing(false); setError(''); }}
              >
                <option value="">Choose the paper in the printer…</option>
                {PAPER_SIZES.map((id) => <option key={id} value={id}>{PAPER[id].name} — {PAPER[id].detail}</option>)}
              </select>
            </label>
            <span className="print-preview-count">{count} slip{count === 1 ? '' : 's'} on 1 {paperName}sheet{paperSize ? '' : ' · shown on A4 until you choose'}</span>
          </div>
          <div className="print-preview-zoom">
            {paper.controls}
            <button type="button" className="row-icon-btn" title={full ? 'Exit fullscreen' : 'Fullscreen'} aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => setFull((v) => !v)}>
              <span className="material-symbols-outlined">{full ? 'fullscreen_exit' : 'fullscreen'}</span>
            </button>
          </div>
        </div>
        <div className="print-preview-viewport" ref={paper.viewportRef}>
          <div className="print-preview-scale zoomable" style={paper.style}>
            <VerificationSheets slips={preview.map((s) => ({ ...s, issuedBy: s.issuedBy || '—' }))} />
          </div>
        </div>
        {paper.calibration}
      </div>

      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={submit}><span className="material-symbols-outlined">print</span>Print Sheet</button>
      </div>
    </Modal>
  );
}

/* ---------- Contract of Lease ----------

   An applicant's Contract of Lease, in the office's own wording
   (src/leaseTerms.ts), with the applicant's particulars already written in:
   the lessee, the stall and its section, the monthly rent, the five-year term
   from the day it is signed, and the office head who signs for the LESSOR.
   Every blank can be changed before printing; one left empty prints as the
   document's line, to be written in by hand. */
function contractFor(applicant: Applicant, tenants: Tenant[], stalls: Stall[], officers: Officer[]): LeaseContract {
  const tenant = tenants.find((t) => t.applicantId === applicant.id);
  const stallNo = (tenant && tenant.stallId && tenant.stallId !== '—' ? tenant.stallId : applicant.stallId) ?? '';
  const stall = stalls.find((s) => s.id === stallNo);
  const section = stall?.section || tenant?.section || (stallNo ? sectionByCode(stallNo.slice(0, 2).toUpperCase())?.name ?? '' : '');
  const barangay = tenant?.barangay.trim() ?? '';
  const head = officers.find((o) => o.name && nameKey(o.name) === nameKey(SUPERVISOR.name))
    ?? officers.find((o) => o.name && o.position === SUPERVISOR.position);
  const today = todayIso();
  return {
    applicantId: applicant.id,
    lessee: tenant?.name || applicant.name,
    residence: barangay ? `${/^(brgy|barangay)\b/i.test(barangay) ? '' : 'Brgy. '}${barangay}, Tanauan, Leyte` : '',
    stallNo,
    section,
    business: businessForSection(section),
    monthlyRent: tenant?.rent || (stallNo ? rentForStall(stallNo, stalls) : 0),
    signedOn: today,
    termFrom: today,
    termTo: leaseEnds(today),
    officeHead: head?.name ?? SUPERVISOR.name,
  };
}

/* What the print screen says first about where the application stands. A
   contract follows the Market Board's approval, so for any other standing the
   officer is reminded before printing one. */
const CONTRACT_STATUS_NOTE: Record<ApplicantStatus, string> = {
  'Approved': '',
  'Pending Review': 'This application is still pending review; a contract is normally signed once the Market Board approves it. ',
  'Incomplete': 'This application is still incomplete; a contract is normally signed once its requirements are in and the Market Board approves it. ',
  'Rejected': 'This application was rejected; a contract is signed only for an application the Market Board approves. ',
  'No BP': 'This stallholder has no business permit on file; the permit is normally filed before a contract is signed. ',
};

/* The rent box keeps digits and one decimal point with at most two places,
   so what it shows is always the figure that prints. Commas are dropped. */
function rentEntry(typed: string): string {
  const [whole, ...rest] = typed.replace(/[^\d.]/g, '').split('.');
  return rest.length ? `${whole}.${rest.join('').slice(0, 2)}` : whole;
}

export function LeaseContractPrintDialog({ applicant, tenants, stalls, officers, onConfirm, onCancel }: {
  applicant: Applicant; tenants: Tenant[]; stalls: Stall[]; officers: Officer[];
  onConfirm: (contract: LeaseContract, pages: number[][], paper: PaperSize) => void;
  onCancel: () => void;
}) {
  const [contract, setContract] = useState<LeaseContract>(() => contractFor(applicant, tenants, stalls, officers));
  const [rentText, setRentText] = useState(() => (contract.monthlyRent > 0 ? String(contract.monthlyRent) : ''));
  /* Which bond paper is in the printer — chosen every time, never assumed. */
  const [paperSize, setPaperSize] = useState<PaperSize | ''>('');
  const [paperMissing, setPaperMissing] = useState(false);
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const paper = usePaperZoom(paperSize);
  /* The pages the contract takes on the chosen paper, measured as it is drawn. */
  const [pages, setPages] = useState<number[][] | null>(null);
  const pageCount = pages?.length ?? 1;
  const paperName = paperSize ? `${PAPER[paperSize].name} ` : '';

  const set = (patch: Partial<LeaseContract>) => setContract((c) => ({ ...c, ...patch }));

  /* A stall from the register brings its section and rent with it, and the
     usual business for the section unless the officer has written their own. */
  const chooseStall = (typed: string) => {
    const stallNo = typed.toUpperCase();
    const stall = stalls.find((s) => s.id === stallNo.trim());
    if (!stall) { set({ stallNo }); return; }
    const rent = rentForStall(stall.id, stalls);
    setRentText(rent > 0 ? String(rent) : '');
    setContract((c) => ({
      ...c, stallNo, section: stall.section, monthlyRent: rent,
      business: !c.business || c.business === businessForSection(c.section) ? businessForSection(stall.section) : c.business,
    }));
  };
  const chooseSection = (section: string) => setContract((c) => ({
    ...c, section,
    business: !c.business || c.business === businessForSection(c.section) ? businessForSection(section) : c.business,
  }));
  /* The term starts the day the contract is signed and runs five years, until
     the officer sets either date apart. */
  const chooseSignedOn = (signedOn: string) => setContract((c) => {
    if (c.termFrom !== c.signedOn) return { ...c, signedOn };
    return { ...c, signedOn, termFrom: signedOn, termTo: c.termTo === leaseEnds(c.termFrom) || !c.termTo ? leaseEnds(signedOn) : c.termTo };
  });
  const chooseTermFrom = (termFrom: string) => setContract((c) => ({
    ...c, termFrom, termTo: c.termTo === leaseEnds(c.termFrom) || !c.termTo ? leaseEnds(termFrom) : c.termTo,
  }));

  const submit = () => {
    if (!paperSize) { setPaperMissing(true); setError('Choose the bond paper loaded in the printer.'); return; }
    if (contract.termFrom && contract.termTo && contract.termTo <= contract.termFrom) { setError('The lease must end after it starts.'); return; }
    if (!pages) return;
    onConfirm(contract, pages, paperSize);
  };

  return (
    <Modal
      title="Print Preview — Contract of Lease"
      subtitle={`${applicant.name} · Application ${applicant.id} · ${pageCount} page${pageCount === 1 ? '' : 's'}`}
      stacked wide onClose={onCancel}
    >
      <div className="lease-setup">
        <div className="form-group">
          <label className="form-label" htmlFor="lease-lessee">Lessee</label>
          <input id="lease-lessee" className="form-input" value={contract.lessee} placeholder="Blank to write in by hand" onChange={(e) => set({ lessee: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="lease-residence">Residing At</label>
          <input id="lease-residence" className="form-input" value={contract.residence} placeholder="e.g. Brgy. San Roque, Tanauan, Leyte" onChange={(e) => set({ residence: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="lease-stall">Stall No.</label>
          <input id="lease-stall" className="form-input" list="lease-stall-ids" value={contract.stallNo} placeholder="e.g. KS-1" onChange={(e) => chooseStall(e.target.value)} />
          <datalist id="lease-stall-ids">{stalls.map((s) => <option key={s.id} value={s.id}>{s.section}</option>)}</datalist>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="lease-section">Section</label>
          <select id="lease-section" className="form-select" value={contract.section} onChange={(e) => chooseSection(e.target.value)}>
            <option value="">Blank — write in by hand</option>
            {[...new Set([contract.section, ...SECTIONS].filter(Boolean))].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="lease-business">For the Business Of</label>
          <input id="lease-business" className="form-input" value={contract.business} placeholder="e.g. selling kakanin" onChange={(e) => set({ business: e.target.value })} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="lease-rent">Monthly Rental (₱)</label>
          <input
            id="lease-rent" className="form-input" inputMode="decimal" value={rentText} placeholder="Blank to write in by hand"
            onChange={(e) => {
              const text = rentEntry(e.target.value);
              setRentText(text);
              const pesos = Number(text);
              set({ monthlyRent: Number.isFinite(pesos) && pesos > 0 ? pesos : 0 });
            }}
          />
        </div>
        <div className="lease-setup-dates">
          <div className="form-group">
            <label className="form-label" htmlFor="lease-signed">Date of Contract</label>
            <input id="lease-signed" type="date" className="form-input" value={contract.signedOn} onChange={(e) => chooseSignedOn(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="lease-from">Lease From</label>
            <input id="lease-from" type="date" className="form-input" value={contract.termFrom} onChange={(e) => { chooseTermFrom(e.target.value); setError(''); }} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="lease-to">Lease To</label>
            <input id="lease-to" type="date" className="form-input" value={contract.termTo} onChange={(e) => { set({ termTo: e.target.value }); setError(''); }} />
          </div>
        </div>
        <div className="form-group lease-setup-wide">
          <label className="form-label" htmlFor="lease-head">Public Market Office Head</label>
          <input id="lease-head" className="form-input" value={contract.officeHead} placeholder="Signs for the LESSOR" onChange={(e) => set({ officeHead: e.target.value })} />
        </div>
      </div>

      <div className="dialog-note">
        <span className="material-symbols-outlined">info</span>
        <span>
          {CONTRACT_STATUS_NOTE[applicant.status]}
          What is filled in above prints underlined. Clear a field, or a date, to print the document's blank line and write it in by hand.
        </span>
      </div>
      {error && <div className="form-error"><span className="material-symbols-outlined">error</span>{error}</div>}

      <div className={`print-preview${full ? ' fullscreen' : ''}`} aria-label="Preview of the contract that will print">
        <div className="print-preview-toolbar">
          <div className="print-preview-paper">
            <label className={`print-paper-select${paperMissing ? ' invalid' : ''}`}>
              <span>Bond paper *</span>
              <select
                className="form-select" value={paperSize} aria-required="true" aria-invalid={paperMissing}
                title="Choose the same paper size in the printer's own window when it opens."
                onChange={(e) => { setPaperSize(e.target.value as PaperSize | ''); setPaperMissing(false); setError(''); }}
              >
                <option value="">Choose the paper in the printer…</option>
                {PAPER_SIZES.map((id) => <option key={id} value={id}>{PAPER[id].name} — {PAPER[id].detail}</option>)}
              </select>
            </label>
            <span className="print-preview-count">{pageCount} {paperName}page{pageCount === 1 ? '' : 's'}{paperSize ? '' : ' · shown on A4 until you choose'}</span>
          </div>
          <div className="print-preview-zoom">
            {paper.controls}
            <button type="button" className="row-icon-btn" title={full ? 'Exit fullscreen' : 'Fullscreen'} aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => setFull((v) => !v)}>
              <span className="material-symbols-outlined">{full ? 'fullscreen_exit' : 'fullscreen'}</span>
            </button>
          </div>
        </div>
        <div className="print-preview-viewport" ref={paper.viewportRef}>
          <div className="print-preview-scale zoomable" style={paper.style}>
            <LeaseContractPages contract={contract} pages={pages} />
          </div>
        </div>
        {paper.calibration}
      </div>
      <LeaseContractMeasure contract={contract} paper={paperSize || 'A4'} onPages={setPages} />

      <div className="modal-footer" style={{ padding: '16px 0 0', borderTop: 'none', justifyContent: 'flex-end' }}>
        <button className="btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={submit}><span className="material-symbols-outlined">print</span>Print Contract</button>
      </div>
    </Modal>
  );
}


/* ============================================================
   Start-up
   ============================================================ */

/* The three office accounts, with any password already chosen on them. */
async function readAccounts(): Promise<{ accounts: Account[]; accountsProblem: string }> {
  try {
    const stored = (await loadAccounts()).map(normalizeAccount).filter((a): a is Account => !!a);
    return { accounts: officeAccounts(stored, new Date()), accountsProblem: '' };
  } catch (error) {
    return { accounts: [], accountsProblem: error instanceof Error ? error.message : 'The accounts could not be read.' };
  }
}

/* Everything the app needs before it can draw: the records, who may sign in,
   and — once per installation — the register brought up to the Market Stall
   Directory. That update only goes ahead after a copy of the records as they
   stood has been put aside; if no copy can be made, nothing is touched and it
   is tried again at the next start. */
async function startUp(): Promise<BootData> {
  const loaded: LoadResult = await loadStored().catch((error: unknown) => ({
    raw: null, idCounters: {}, savedAt: '', imported: false, dataset: '', roster: '',
    problem: error instanceof Error ? error.message : 'The records could not be read.',
  }));
  seedIdCounters(loaded.idCounters);
  let state = stateFrom(loaded.raw);
  /* A new installation starts on the directory itself. */
  let dataset = loaded.raw ? loaded.dataset : DIRECTORY_EDITION;
  let notice = '';
  if (!loaded.problem && loaded.raw && loaded.dataset !== DIRECTORY_EDITION) {
    try {
      const copyAt = await keepCopyBefore(DIRECTORY_EDITION, loaded.raw);
      const fresh = freshFromDirectory(state, copyAt);
      /* Written at once, replacing every table and counter, so nothing old
         can linger in a row the new records happen not to mention. */
      await replaceAll(fresh, currentIdCounters(), DIRECTORY_EDITION);
      state = fresh;
      dataset = DIRECTORY_EDITION;
      notice = `The records now hold only the stall ${DIRECTORY_SOURCE} — ${state.stalls.length} stalls, ${state.tenants.length} tenants. Everything from before was cleared; a copy was saved to ${copyAt}.`;
    } catch (error) {
      seedIdCounters(loaded.idCounters);
      notice = `The records were not updated to the stall ${DIRECTORY_SOURCE}, because a safety copy of the current records could not be made first (${error instanceof Error ? error.message : 'unknown error'}). Nothing was changed; it will be tried again at the next start.`;
    }
  }
  /* A board kept from before the Mayor's office orders gets their staff once.
     Anyone already on it by name stays as the office left them, and the
     roster is marked done with the records, so a seat the office removes
     later is not put back. A new installation already has them. */
  /* Which roster edition the saved records carry; later saves pass it on. */
  let roster = loaded.raw ? loaded.roster : ROSTER_EDITION;
  if (!loaded.problem && loaded.raw && loaded.roster !== ROSTER_EDITION) {
    const counters = { ...currentIdCounters() };
    try {
      const seats = missingStaff(state.officers.map((o) => o.name));
      const next = seats.length === 0 ? state : {
        ...state,
        officers: linkOfficers(withOfficeOrderStaff(state.officers, seats, claimIds('OFC', state.officers.map((o) => o.id), seats.length))),
        logs: [...state.logs, {
          id: nextId('LOG', state.logs.map((l) => l.id)), date: todayIso(), time: nowTimeStr(), type: 'Announcement', recordedBy: 'System update',
          details: `Added to Market Officers from the Mayor's office orders, under ${SUPERVISOR.name} — ${SUPERVISOR.position}: ${seats.map((s) => `${s.name}, ${s.position} (${s.order})`).join('; ')}.`,
        }],
      };
      await persist(next, currentIdCounters(), dataset, ROSTER_EDITION);
      state = next;
      roster = ROSTER_EDITION;
      if (seats.length > 0) notice = [notice, `${seats.length} staff assigned by the Mayor's office orders of October 2026 were added to Market Officers.`].filter(Boolean).join(' ');
    } catch {
      seedIdCounters(counters); // Nothing was saved; it is tried again at the next start.
    }
  }
  const meterImportMarker = 'Electricity meter photo 2026-11-10 revision 5';
  if (!loaded.problem && !state.logs.some(l => l.details.startsWith(meterImportMarker))) {
    const tenants = fillHandwrittenMeters(state.tenants);
    const added = tenants.filter((t, i) => t !== state.tenants[i]);
    if (added.length > 0) {
      try {
        await keepCopyBefore('photo-meters-2026-11-10-revision-5', state);
        const next = { ...state, tenants, logs: [...state.logs, {
          id: nextId('LOG', state.logs.map(l => l.id)), date: todayIso(), time: nowTimeStr(), type: 'Announcement' as const,
          recordedBy: 'System update', details: `${meterImportMarker}: added ${added.map(t => `${t.stallId} = ${t.meters.Electricity}`).join('; ')}. Existing meter numbers preserved.`,
        }] };
        /* `roster`, not ROSTER_EDITION: if the staff update above failed, it must
           still be tried again at the next start rather than marked done here. */
        await persist(next, currentIdCounters(), dataset, roster);
        state = next;
        notice = [notice, `Added electricity meters from the supplied photo to ${added.length} tenant records.`].filter(Boolean).join(' ');
      } catch {
        notice = [notice, 'Meter photo import could not be saved; it will retry next time the system opens.'].filter(Boolean).join(' ');
      }
    }
  }
  /* The 2nd floor vendor list, added once (src/market/secondFloor.ts): its
     stalls after the ground floor's, and a tenant record for each vendor
     numbered after the last one. Anything the records already hold by stall
     ID is left as the office has it, and the logbook entry marks the list
     done, so a 2nd-floor stall the office later removes is not put back. */
  if (!loaded.problem && !state.logs.some((l) => l.details.startsWith(SECOND_FLOOR_IMPORT))) {
    const counters = { ...currentIdCounters() };
    try {
      const { stalls, tenancies } = missingSecondFloor(state.stalls.map((s) => s.id), state.tenants.map((t) => t.stallId));
      const ids = claimIds('TEN', state.tenants.map((t) => t.id), tenancies.length);
      const tenants: Tenant[] = tenancies.map((t, i) => ({
        id: ids[i], name: t.name, phone: '', barangay: '', stallId: t.stallId, section: t.section,
        rent: monthlyRentForStall(t.stallId), status: 'Active', keepers: [], meters: { Electricity: '', Water: '' },
        rentDueDay: DEFAULT_RENT_DUE_DAY, rentPayments: {},
      }));
      const copyAt = loaded.raw && (stalls.length > 0 || tenants.length > 0) ? await keepCopyBefore('second-floor-vendors-2026-09-30', state) : '';
      const details = stalls.length > 0 || tenants.length > 0
        ? `${SECOND_FLOOR_IMPORT}: added ${stalls.length} stalls and ${tenants.length} tenant records to the 2nd Floor section (the list has no PS-51). No rent is billed for them until the office sets the 2nd-floor rate.${copyAt ? ` The records as they stood were saved to ${copyAt}.` : ''}`
        : `${SECOND_FLOOR_IMPORT}: every stall on it was already in the records; nothing was added.`;
      const next: AppState = { ...state, stalls: [...state.stalls, ...stalls.map((s) => ({ ...s, ownRent: 0, lca: false }))], tenants: [...state.tenants, ...tenants], logs: [...state.logs, {
        id: nextId('LOG', state.logs.map((l) => l.id)), date: todayIso(), time: nowTimeStr(), type: 'Announcement' as const, recordedBy: 'System update', details,
      }] };
      await persist(next, currentIdCounters(), dataset, roster);
      state = next;
      if (tenants.length > 0) notice = [notice, `Added the 2nd floor vendor list (as of ${SECOND_FLOOR_AS_OF}): ${stalls.length} stalls and ${tenants.length} tenants. Their rent is ₱0 until the office sets the 2nd-floor rate under Stall Management › Section Rents.`].filter(Boolean).join(' ');
    } catch {
      seedIdCounters(counters); // Nothing was saved; it is tried again at the next start.
      notice = [notice, 'The 2nd floor vendor list could not be saved; it will be tried again the next time the system opens.'].filter(Boolean).join(' ');
    }
  }
  return {
    state, dataset, notice,
    savedAt: loaded.savedAt,
    problem: loaded.problem,
    imported: loaded.imported,
    ...(await readAccounts()),
  };
}

/* Start-up claims ID numbers and may copy the database, so it must happen
   once per launch even when React runs the effect twice (development). */
let startingUp: Promise<BootData> | null = null;
const startUpOnce = () => (startingUp ??= startUp());

/* Reading the records is a round trip to the database, so the app cannot be
   built until they arrive. This holds a plain panel on screen for the moment
   that takes, then hands the records over and steps out of the way. */
function Boot() {
  useEffect(() => { applyAppearance(readAppearance()); }, []);
  const [boot, setBoot] = useState<BootData | null>(null);

  useEffect(() => {
    let dropped = false;
    void startUpOnce().then((data) => { if (!dropped) setBoot(data); });
    return () => { dropped = true; };
  }, []);

  if (!boot) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <img className="boot-logo" src="./logo.jpg" alt="Municipality of Tanauan official seal" />
          <p className="boot-title">Tanauan Public Market</p>
          <p className="boot-note">Opening records&hellip;</p>
        </div>
      </div>
    );
  }

  return <App boot={boot} />;
}

export default Boot;
