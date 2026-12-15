// SQLite storage for the Public Market Rental Monitoring System.
//
// The whole system runs offline: this module owns a single SQLite file in the
// Electron user-data folder and is the only thing that touches it. The renderer
// never sees the database — it asks for the records over IPC (see preload.cjs)
// and hands back whatever the operator changed.
//
// The renderer still works with one plain object (the "state") holding a list
// per record type, exactly as it did when the data lived in localStorage. The
// difference is that the object is now assembled from — and written back to —
// real tables, so the records can be read, queried and repaired with any
// standard SQLite tool.
//
// CommonJS (.cjs) because package.json declares "type": "module".

const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

/* ============================================================
   Schema
   ============================================================ */

/* Bumped whenever the statements below change shape. `migrate()` reads the
   number back out of the file to decide what still needs doing. */
const SCHEMA_VERSION = 10;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stalls (
  id             TEXT PRIMARY KEY,
  section        TEXT NOT NULL DEFAULT '',
  tenant         TEXT NOT NULL DEFAULT 'Vacant',
  status         TEXT NOT NULL DEFAULT 'Available',
  lastInspection TEXT NOT NULL DEFAULT '-',
  position       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tenants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  barangay    TEXT NOT NULL DEFAULT '',
  stallId     TEXT NOT NULL DEFAULT '',
  section     TEXT NOT NULL DEFAULT '',
  rent        REAL NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'Active',
  applicantId TEXT,
  photo       TEXT NOT NULL DEFAULT '',
  position    INTEGER NOT NULL DEFAULT 0
);

/* A stall may be tended by more than one person, so keepers are their own
   rows hanging off the tenant rather than columns on it. Deleting the tenant
   clears them out. */
CREATE TABLE IF NOT EXISTS stallkeepers (
  rowid_key TEXT PRIMARY KEY,
  tenantId  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id        TEXT NOT NULL DEFAULT '',
  name      TEXT NOT NULL DEFAULT '',
  phone     TEXT NOT NULL DEFAULT '',
  relation  TEXT NOT NULL DEFAULT '',
  barangay  TEXT NOT NULL DEFAULT '',
  position  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS applicants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  stallId     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'Pending Review',
  dateApplied TEXT NOT NULL DEFAULT '',
  photo       TEXT NOT NULL DEFAULT '',
  position    INTEGER NOT NULL DEFAULT 0
);

/* Which requirements an applicant has filed. One row per submitted document
   keeps the list queryable instead of burying it in a JSON blob. */
CREATE TABLE IF NOT EXISTS applicant_requirements (
  rowid_key   TEXT PRIMARY KEY,
  applicantId TEXT NOT NULL REFERENCES applicants(id) ON DELETE CASCADE,
  requirement TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS utility_bills (
  id              TEXT PRIMARY KEY,
  type            TEXT NOT NULL DEFAULT 'Electricity',
  stallId         TEXT NOT NULL DEFAULT '',
  tenantId        TEXT NOT NULL DEFAULT '',
  tenantName      TEXT NOT NULL DEFAULT '',
  section         TEXT NOT NULL DEFAULT '',
  period          TEXT NOT NULL DEFAULT '',
  periodStart     TEXT NOT NULL DEFAULT '',
  periodEnd       TEXT NOT NULL DEFAULT '',
  previousReading REAL NOT NULL DEFAULT 0,
  currentReading  REAL NOT NULL DEFAULT 0,
  consumption     REAL NOT NULL DEFAULT 0,
  rate            REAL NOT NULL DEFAULT 0,
  fixedCharge     REAL NOT NULL DEFAULT 0,
  amount          REAL NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'Unpaid',
  dateIssued      TEXT NOT NULL DEFAULT '',
  dueDate         TEXT NOT NULL DEFAULT '',
  notes           TEXT NOT NULL DEFAULT '',
  position        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS violations (
  id           TEXT PRIMARY KEY,
  tenant       TEXT NOT NULL DEFAULT '',
  issue        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'Open',
  points       INTEGER NOT NULL DEFAULT 0,
  dateRecorded TEXT NOT NULL DEFAULT '',
  dateResolved TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  position     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS logs (
  id       TEXT PRIMARY KEY,
  date     TEXT NOT NULL DEFAULT '',
  time     TEXT NOT NULL DEFAULT '',
  type     TEXT NOT NULL DEFAULT '',
  details  TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS activities (
  id        TEXT PRIMARY KEY,
  icon      TEXT NOT NULL DEFAULT '',
  iconColor TEXT NOT NULL DEFAULT '',
  text      TEXT NOT NULL DEFAULT '',
  highlight TEXT NOT NULL DEFAULT '',
  time      TEXT NOT NULL DEFAULT '',
  position  INTEGER NOT NULL DEFAULT 0
);

/* Next number handed out per record prefix (TEN, APP, UTL…), so a deleted
   record's number is never reissued. */
CREATE TABLE IF NOT EXISTS id_counters (
  prefix TEXT PRIMARY KEY,
  value  INTEGER NOT NULL DEFAULT 0
);

/* Small key/value corner for bookkeeping: schema version, last save time. */
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_tenants_stall        ON tenants(stallId);
CREATE INDEX IF NOT EXISTS idx_keepers_tenant       ON stallkeepers(tenantId);
CREATE INDEX IF NOT EXISTS idx_requirements_appl    ON applicant_requirements(applicantId);
CREATE INDEX IF NOT EXISTS idx_bills_stall_period   ON utility_bills(stallId, period);
CREATE INDEX IF NOT EXISTS idx_bills_status         ON utility_bills(status);
CREATE INDEX IF NOT EXISTS idx_violations_status    ON violations(status);
CREATE INDEX IF NOT EXISTS idx_logs_date            ON logs(date);

/* The market office's own board. */
CREATE TABLE IF NOT EXISTS officers (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL DEFAULT '',
  position  TEXT NOT NULL DEFAULT '',
  office    TEXT NOT NULL DEFAULT '',
  reportsTo TEXT NOT NULL DEFAULT '',
  phone     TEXT NOT NULL DEFAULT '',
  email     TEXT NOT NULL DEFAULT '',
  status    TEXT NOT NULL DEFAULT 'Vacant',
  appointed TEXT NOT NULL DEFAULT '',
  photo     TEXT NOT NULL DEFAULT '',
  seat      INTEGER NOT NULL DEFAULT 0
);

/* Issued verification slips. Keyed by control number, which is the whole point
   of the document: a slip presented at the licensing office must be traceable
   to the one this office tore off the pad. */
CREATE TABLE IF NOT EXISTS verifications (
  controlNo  TEXT PRIMARY KEY,
  purpose    TEXT NOT NULL DEFAULT '',
  issuedTo   TEXT NOT NULL DEFAULT '',
  section    TEXT NOT NULL DEFAULT '',
  stallNo    TEXT NOT NULL DEFAULT '',
  others     TEXT NOT NULL DEFAULT '',
  dateIssued TEXT NOT NULL DEFAULT '',
  validUntil TEXT NOT NULL DEFAULT '',
  issuedBy   TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0
);

/* Which checklist lines were ticked on a slip, by their printed wording. */
CREATE TABLE IF NOT EXISTS verification_items (
  rowid_key TEXT PRIMARY KEY,
  controlNo TEXT NOT NULL REFERENCES verifications(controlNo) ON DELETE CASCADE,
  item      TEXT NOT NULL DEFAULT '',
  position  INTEGER NOT NULL DEFAULT 0
);

/* A month of rent settled by a tenant, with the early-payment discount that
   was actually taken off. The discount is recorded, not recomputed: changing
   the rate later must not rewrite what a past month was paid. */
CREATE TABLE IF NOT EXISTS rent_payments (
  rowid_key TEXT PRIMARY KEY,
  tenantId  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  period    TEXT NOT NULL DEFAULT '',
  paidOn    TEXT NOT NULL DEFAULT '',
  amount    REAL NOT NULL DEFAULT 0,
  discount  REAL NOT NULL DEFAULT 0
);

/* A tenancy that has ended — the tenant was removed or their stall released.
   Its rent_payments rows go with the tenants row, so the payments and keepers
   are kept here on the record itself, as JSON: an ended tenancy is never
   edited, only read back, and must keep every month it paid. */
CREATE TABLE IF NOT EXISTS ended_tenancies (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL DEFAULT '',
  phone            TEXT NOT NULL DEFAULT '',
  barangay         TEXT NOT NULL DEFAULT '',
  stallId          TEXT NOT NULL DEFAULT '',
  section          TEXT NOT NULL DEFAULT '',
  rent             REAL NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT '',
  applicantId      TEXT,
  rentDueDay       INTEGER NOT NULL DEFAULT 5,
  meterElectricity TEXT NOT NULL DEFAULT '',
  meterWater       TEXT NOT NULL DEFAULT '',
  endedOn          TEXT NOT NULL DEFAULT '',
  endReason        TEXT NOT NULL DEFAULT '',
  endedBy          TEXT NOT NULL DEFAULT '',
  photo            TEXT NOT NULL DEFAULT '',
  keepersJson      TEXT NOT NULL DEFAULT '[]',
  paymentsJson     TEXT NOT NULL DEFAULT '{}',
  position         INTEGER NOT NULL DEFAULT 0
);

/* What each market section charges a month. A stall follows its section's
   rate unless it carries one of its own (stalls.ownRent). */
CREATE TABLE IF NOT EXISTS section_rents (
  id       TEXT PRIMARY KEY,
  rent     REAL NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

/* The tiered water rates in force: the 0–10 cu.m minimum charge and the rate
   per cu.m above it (src/market/waterRates.ts). A bill keeps its own copy in
   utility_bills.waterRatesJson, so changing these never rewrites one. */
CREATE TABLE IF NOT EXISTS water_rates (
  id       TEXT PRIMARY KEY,
  rate     REAL NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_rent_payments_tenant ON rent_payments(tenantId);
CREATE INDEX IF NOT EXISTS idx_verif_items_control  ON verification_items(controlNo);

/* Who may sign in. Kept apart from the records on purpose: restoring a backup
   or resetting the records never changes who can open the system. Passwords
   and recovery codes are stored only as salted PBKDF2 hashes (see
   src/security/accounts.ts); nothing here can be read back as a password. */
CREATE TABLE IF NOT EXISTS accounts (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL DEFAULT '',
  position           TEXT NOT NULL DEFAULT '',
  role               TEXT NOT NULL DEFAULT 'Staff',
  passwordHash       TEXT NOT NULL DEFAULT '',
  passwordSalt       TEXT NOT NULL DEFAULT '',
  passwordIterations INTEGER NOT NULL DEFAULT 0,
  mustChangePassword INTEGER NOT NULL DEFAULT 0,
  recoveryHash       TEXT NOT NULL DEFAULT '',
  recoverySalt       TEXT NOT NULL DEFAULT '',
  failedAttempts     INTEGER NOT NULL DEFAULT 0,
  lockedUntil        TEXT NOT NULL DEFAULT '',
  lastSignIn         TEXT NOT NULL DEFAULT '',
  createdAt          TEXT NOT NULL DEFAULT '',
  passwordChangedAt  TEXT NOT NULL DEFAULT '',
  listOrder          INTEGER NOT NULL DEFAULT 0
);
`;

/* The record types the renderer sends, and the columns each one stores. The
   read, write and delete statements are all generated from this, so adding a
   field is a one-line change here plus a column in the schema above. */
const TABLES = {
  stalls: ['id', 'section', 'tenant', 'status', 'lastInspection', 'permit', 'note', 'ownRent', 'lca'],
  tenants: ['id', 'name', 'phone', 'barangay', 'stallId', 'section', 'rent', 'status', 'applicantId',
    'rentDueDay', 'meterElectricity', 'meterWater', 'photo'],
  applicants: ['id', 'name', 'phone', 'stallId', 'status', 'dateApplied', 'photo'],
  utilities: ['id', 'type', 'stallId', 'tenantId', 'tenantName', 'section', 'period', 'periodStart', 'periodEnd',
    'meterNumber', 'previousReading', 'currentReading', 'consumption', 'rate', 'fixedCharge', 'amount', 'status',
    'dateIssued', 'dueDate', 'notes', 'waterRatesJson'],
  violations: ['id', 'tenant', 'issue', 'status', 'points', 'offence', 'dateRecorded', 'dateResolved', 'notes'],
  logs: ['id', 'date', 'time', 'type', 'details', 'recordedBy', 'visitorCount', 'visitors'],
  activities: ['id', 'icon', 'iconColor', 'text', 'highlight', 'time'],
  officers: ['id', 'name', 'position', 'office', 'reportsTo', 'phone', 'email', 'status', 'appointed', 'photo'],
  endedTenancies: ['id', 'name', 'phone', 'barangay', 'stallId', 'section', 'rent', 'status', 'applicantId',
    'rentDueDay', 'meterElectricity', 'meterWater', 'endedOn', 'endReason', 'endedBy', 'photo', 'keepersJson', 'paymentsJson'],
  sectionRents: ['id', 'rent'],
  waterRates: ['id', 'rate'],
};

/* Some state keys map to a differently named table. */
const TABLE_NAME = { utilities: 'utility_bills', endedTenancies: 'ended_tenancies', sectionRents: 'section_rents', waterRates: 'water_rates' };
const tableOf = (key) => TABLE_NAME[key] || key;

/* Row order is normally kept in `position`. The officers table cannot use that
   name — there, `position` is the post the officer holds — so its order lives
   in `seat`. */
const ORDER_COLUMN = { officers: 'seat' };
const orderOf = (key) => ORDER_COLUMN[key] || 'position';

/* ============================================================
   Connection
   ============================================================ */

let db = null;
let dbFile = '';

/**
 * Opens (creating if needed) the database file and brings its schema up to
 * date. Safe to call more than once — later calls reuse the open handle.
 */
function open(file) {
  if (db) return db;
  dbFile = file;
  fs.mkdirSync(path.dirname(file), { recursive: true });

  db = new Database(file);
  // WAL keeps reads working while a save is in flight and survives a power cut
  // mid-write, which matters on an office machine with no UPS.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  migrate();
  return db;
}

/* Columns added after a database may already have been created. CREATE TABLE
   IF NOT EXISTS brings in whole new tables on its own; a new column on an old
   table has to be added here or the record silently loses the field. */
const ADDED_COLUMNS = [
  ['officers', 'photo', "TEXT NOT NULL DEFAULT ''"],
  ['stalls', 'permit', "TEXT NOT NULL DEFAULT 'Not Recorded'"],
  ['stalls', 'note', "TEXT NOT NULL DEFAULT ''"],
  ['tenants', 'rentDueDay', 'INTEGER NOT NULL DEFAULT 5'],
  ['tenants', 'meterElectricity', "TEXT NOT NULL DEFAULT ''"],
  ['tenants', 'meterWater', "TEXT NOT NULL DEFAULT ''"],
  ['utility_bills', 'meterNumber', "TEXT NOT NULL DEFAULT ''"],
  ['logs', 'recordedBy', "TEXT NOT NULL DEFAULT ''"],
  ['violations', 'offence', 'INTEGER NOT NULL DEFAULT 1'],
  // A visitation entry: how many came, and the names given, one per line.
  ['logs', 'visitorCount', 'INTEGER NOT NULL DEFAULT 0'],
  ['logs', 'visitors', "TEXT NOT NULL DEFAULT ''"],
  // A stall's own monthly rate. NULL on a row saved before rates could be set
  // per stall, so the app can tell "never set" from "follows its section" (0).
  ['stalls', 'ownRent', 'REAL'],
  // LCA: the stall's Lease of Contract Agreement is signed, ticked beside BP.
  ['stalls', 'lca', 'INTEGER NOT NULL DEFAULT 0'],
  // The tier rates a water bill was worked out on, as JSON; '' on a bill from
  // before tiered water billing.
  ['utility_bills', 'waterRatesJson', "TEXT NOT NULL DEFAULT ''"],
  // The 2x2 ID photo (a JPEG data URL) on tenants, applicants and ended
  // tenancies; '' where none is on file.
  ['tenants', 'photo', "TEXT NOT NULL DEFAULT ''"],
  ['applicants', 'photo', "TEXT NOT NULL DEFAULT ''"],
  ['ended_tenancies', 'photo', "TEXT NOT NULL DEFAULT ''"],
  // The stall an applicant asked for. Before this, the table kept only
  // `stallType` (the kind of stall, from before applications named a stall),
  // so the stall asked for was lost whenever the app was closed. The old
  // column is left in place, unread.
  ['applicants', 'stallId', "TEXT NOT NULL DEFAULT ''"],
];

function addMissingColumns() {
  for (const [table, column, decl] of ADDED_COLUMNS) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!have) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

function migrate() {
  db.exec(SCHEMA);
  addMissingColumns();
  const current = Number(readMeta('schema_version') || 0);
  if (current === 8) leaseFieldsToLca();
  if (current !== SCHEMA_VERSION) writeMeta('schema_version', String(SCHEMA_VERSION));
}

/* Version 8 (app 0.3.1) kept a contract number and dates on each tenant. From
   version 9 the office keeps only a tick, LCA, beside BP on the stall: a stall
   whose tenant had any of those filled in starts ticked. The old columns are
   left in place, unread. */
function leaseFieldsToLca() {
  const has = db.prepare('PRAGMA table_info(tenants)').all().some((c) => c.name === 'leaseContractNo');
  if (!has) return;
  db.exec(`UPDATE stalls SET lca = 1 WHERE id IN (
    SELECT stallId FROM tenants
     WHERE leaseContractNo <> '' OR leaseDateSigned <> '' OR leaseStartDate <> '' OR leaseEndDate <> '')`);
}

function readMeta(key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : '';
}

function writeMeta(key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

function close() {
  if (!db) return;
  try { db.close(); } catch { /* already closed */ }
  db = null;
  // Prepared statements belong to the connection just closed.
  statementCache.clear();
  // And what was last written is only known for that connection.
  writtenRows.clear();
}

/* ============================================================
   Reading
   ============================================================ */

/** True when no records have been filed yet, so the caller can seed defaults. */
function isEmpty() {
  return Object.keys(TABLES).every(
    (key) => db.prepare(`SELECT COUNT(*) AS n FROM ${tableOf(key)}`).get().n === 0,
  );
}

/**
 * Reads every table back into the single object the renderer works with.
 * `position` preserves the order rows were filed in, which is the order the
 * tables and lists are displayed in.
 */
function readAll() {
  const state = {};

  for (const [key, columns] of Object.entries(TABLES)) {
    state[key] = db.prepare(`SELECT ${columns.join(', ')} FROM ${tableOf(key)} ORDER BY ${orderOf(key)}, id`).all();
  }

  // Numbers come back out of SQLite as numbers; a NULL applicantId is dropped
  // so the record matches the shape the renderer builds for a new tenant.
  const keepers = db.prepare('SELECT * FROM stallkeepers ORDER BY tenantId, position').all();
  const payments = db.prepare('SELECT * FROM rent_payments ORDER BY tenantId, period').all();
  state.tenants = state.tenants.map((tenant) => {
    const own = keepers
      .filter((k) => k.tenantId === tenant.id)
      .map((k) => ({ id: k.id, name: k.name, phone: k.phone, relation: k.relation, barangay: k.barangay }));
    const row = {
      ...tenant,
      rent: Number(tenant.rent) || 0,
      rentDueDay: Number(tenant.rentDueDay) || 5,
      keepers: own,
      meters: { Electricity: tenant.meterElectricity || '', Water: tenant.meterWater || '' },
      rentPayments: {},
    };
    delete row.meterElectricity;
    delete row.meterWater;
    for (const pay of payments.filter((r) => r.tenantId === tenant.id)) {
      row.rentPayments[pay.period] = {
        period: pay.period,
        paidOn: pay.paidOn,
        amount: Number(pay.amount) || 0,
        discount: Number(pay.discount) || 0,
      };
    }
    if (row.applicantId === null || row.applicantId === undefined) delete row.applicantId;
    return row;
  });

  // Ended tenancies come back in the shape of a tenant, plus when and why it ended.
  const parsed = (text, fallback, isArray) => {
    try { const value = JSON.parse(text); return (isArray ? Array.isArray(value) : value && typeof value === 'object' && !Array.isArray(value)) ? value : fallback; } catch { return fallback; }
  };
  state.endedTenancies = state.endedTenancies.map((ended) => {
    const row = {
      ...ended,
      rent: Number(ended.rent) || 0,
      rentDueDay: Number(ended.rentDueDay) || 5,
      meters: { Electricity: ended.meterElectricity || '', Water: ended.meterWater || '' },
      keepers: parsed(ended.keepersJson, [], true),
      rentPayments: parsed(ended.paymentsJson, {}, false),
    };
    delete row.meterElectricity;
    delete row.meterWater;
    delete row.keepersJson;
    delete row.paymentsJson;
    if (row.applicantId === null || row.applicantId === undefined) delete row.applicantId;
    return row;
  });

  // NULL means the stall predates individual rates; the renderer decides what
  // it should be from the tenant's rent, so it is left out rather than read as 0.
  state.stalls = state.stalls.map((stall) => {
    const row = { ...stall };
    if (row.ownRent === null || row.ownRent === undefined) delete row.ownRent;
    else row.ownRent = Number(row.ownRent) || 0;
    row.lca = Number(row.lca) === 1;
    return row;
  });
  state.sectionRents = state.sectionRents.map((r) => ({ id: r.id, rent: Number(r.rent) || 0 }));
  state.waterRates = state.waterRates.map((r) => ({ id: r.id, rate: Number(r.rate) || 0 }));

  const requirements = db.prepare('SELECT * FROM applicant_requirements ORDER BY applicantId, position').all();
  // No stall asked for comes back as no stallId at all, the shape the
  // renderer gives an application filed with "Decide later".
  state.applicants = state.applicants.map((applicant) => {
    const row = {
      ...applicant,
      requirements: requirements.filter((r) => r.applicantId === applicant.id).map((r) => r.requirement),
    };
    if (!row.stallId) delete row.stallId;
    return row;
  });

  state.violations = state.violations.map((v) => ({ ...v, points: Number(v.points) || 0, offence: Number(v.offence) || 1 }));

  state.logs = state.logs.map((l) => ({
    ...l,
    visitorCount: Number(l.visitorCount) || 0,
    visitors: l.visitors ? String(l.visitors).split('\n').filter(Boolean) : [],
  }));

  const slipItems = db.prepare('SELECT * FROM verification_items ORDER BY controlNo, position').all();
  state.verifications = db.prepare(
    `SELECT controlNo, purpose, issuedTo, section, stallNo, others, dateIssued, validUntil, issuedBy
       FROM verifications ORDER BY position, controlNo`,
  ).all().map((slip) => ({
    ...slip,
    checked: slipItems.filter((i) => i.controlNo === slip.controlNo).map((i) => i.item),
  }));

  const numeric = ['previousReading', 'currentReading', 'consumption', 'rate', 'fixedCharge', 'amount'];
  state.utilities = state.utilities.map((bill) => {
    const row = { ...bill };
    for (const field of numeric) row[field] = Number(row[field]) || 0;
    const tiers = row.waterRatesJson ? parsed(row.waterRatesJson, [], true) : [];
    if (tiers.length) row.waterRates = tiers;
    delete row.waterRatesJson;
    return row;
  });

  return state;
}

function readIdCounters() {
  const counters = {};
  for (const row of db.prepare('SELECT prefix, value FROM id_counters').all()) {
    counters[row.prefix] = Number(row.value) || 0;
  }
  return counters;
}

/** Everything the renderer needs at start-up, in one trip. `dataset` names
    the edition of the stall directory the records were last brought up to,
    `roster` the office-order roster last added to the board. */
function load() {
  return {
    state: readAll(),
    idCounters: readIdCounters(),
    savedAt: readMeta('saved_at'),
    dataset: readMeta('dataset'),
    roster: readMeta('roster'),
    file: dbFile,
  };
}

/* ============================================================
   Writing
   ============================================================ */

/* Prepared statements are built once per table and reused for every save. */
const statementCache = new Map();

/* Each table's rows as this connection last wrote them, by id. The renderer
   sends every record on every save, and a record can carry a 2x2 photo of
   tens of kilobytes, so rewriting them all each time a rent box is ticked
   would write megabytes to disk for one change. A row identical to the one
   last written is skipped. Forgotten whenever the tables change some other
   way (close, clearAll), so a skip never leaves a row out of date. */
const writtenRows = new Map();

function sameRow(before, row) {
  if (!before) return false;
  for (const column of Object.keys(row)) if (before[column] !== row[column]) return false;
  return true;
}

function statementsFor(key) {
  if (statementCache.has(key)) return statementCache.get(key);
  const columns = TABLES[key];
  const table = tableOf(key);
  const order = orderOf(key);
  const assignments = columns.filter((c) => c !== 'id').concat(order);

  const built = {
    upsert: db.prepare(
      `INSERT INTO ${table} (${columns.join(', ')}, ${order})
       VALUES (${columns.map((c) => `@${c}`).join(', ')}, @${order})
       ON CONFLICT(id) DO UPDATE SET ${assignments.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    ),
    remove: db.prepare(`DELETE FROM ${table} WHERE id = ?`),
    ids: db.prepare(`SELECT id FROM ${table}`),
  };
  statementCache.set(key, built);
  return built;
}

/* Values arrive from the renderer as whatever the form produced. Columns are
   typed, so each one is coerced to something SQLite will accept rather than
   letting an undefined blow up the transaction. */
function bindable(record, columns, position, orderColumn = 'position') {
  const row = { [orderColumn]: position };
  // The renderer keeps a tenant's meters nested; the table holds one column each.
  if (record && record.meters && typeof record.meters === 'object') {
    record = { ...record, meterElectricity: record.meters.Electricity || '', meterWater: record.meters.Water || '' };
  }
  // An ended tenancy carries its payments and keepers on the row itself.
  if (record && columns.includes('paymentsJson')) {
    record = {
      ...record,
      paymentsJson: JSON.stringify(record.rentPayments && typeof record.rentPayments === 'object' ? record.rentPayments : {}),
      keepersJson: JSON.stringify(Array.isArray(record.keepers) ? record.keepers : []),
    };
  }
  // A tiered water bill carries the rates it was billed at.
  if (record && columns.includes('waterRatesJson')) {
    record = { ...record, waterRatesJson: Array.isArray(record.waterRates) && record.waterRates.length ? JSON.stringify(record.waterRates) : '' };
  }
  // A visitation's names are a list; the column holds one per line, since a
  // name written surname first carries a comma of its own.
  if (record && Array.isArray(record.visitors)) {
    record = { ...record, visitors: record.visitors.map((n) => String(n).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n') };
  }
  for (const column of columns) {
    const value = record[column];
    if (value === null || value === undefined) {
      row[column] = column === 'applicantId' || column === 'ownRent' ? null : '';
    } else if (typeof value === 'number') {
      row[column] = Number.isFinite(value) ? value : 0;
    } else if (typeof value === 'boolean') {
      row[column] = value ? 1 : 0;
    } else {
      row[column] = String(value);
    }
  }
  // Numeric columns must not arrive as text, or comparisons in SQL misbehave.
  if (row.ownRent !== null && row.ownRent !== undefined) row.ownRent = Number(row.ownRent) || 0;
  for (const column of ['rent', 'points', 'offence', 'visitorCount', 'previousReading', 'currentReading', 'consumption', 'rate', 'fixedCharge', 'amount']) {
    if (column in row) row[column] = Number(row[column]) || 0;
  }
  return row;
}

/**
 * Writes the renderer's object back to the tables: rows that are new or changed
 * are upserted, rows the operator deleted are removed. One transaction, so a
 * crash mid-save leaves the previous records untouched rather than half of each.
 */
function save(payload) {
  const state = payload && payload.state ? payload.state : {};
  const counters = payload && payload.idCounters ? payload.idCounters : {};
  /* Rows written and removed by this save, remembered only once it commits. */
  const wrote = [];
  const removed = [];

  const write = db.transaction(() => {
    for (const [key, columns] of Object.entries(TABLES)) {
      const records = Array.isArray(state[key]) ? state[key] : null;
      if (!records) continue; // key absent — leave that table alone

      const { upsert, remove, ids } = statementsFor(key);
      const known = writtenRows.get(key);
      const keep = new Set();

      records.forEach((record, index) => {
        if (!record || typeof record !== 'object' || !record.id) return;
        const id = String(record.id);
        keep.add(id);
        const row = bindable(record, columns, index, orderOf(key));
        if (known && sameRow(known.get(id), row)) return;
        upsert.run(row);
        wrote.push([key, id, row]);
      });

      for (const row of ids.all()) {
        if (!keep.has(String(row.id))) {
          remove.run(row.id);
          removed.push([key, String(row.id)]);
        }
      }
    }

    if (Array.isArray(state.tenants)) writeKeepers(state.tenants);
    if (Array.isArray(state.tenants)) writeRentPayments(state.tenants);
    if (Array.isArray(state.applicants)) writeRequirements(state.applicants);
    if (Array.isArray(state.verifications)) writeVerifications(state.verifications);

    for (const [prefix, value] of Object.entries(counters)) {
      const next = Number(value);
      if (!Number.isFinite(next)) continue;
      // Never walk a counter backwards, or a number could be handed out twice.
      db.prepare(
        `INSERT INTO id_counters (prefix, value) VALUES (?, ?)
         ON CONFLICT(prefix) DO UPDATE SET value = MAX(value, excluded.value)`,
      ).run(String(prefix), next);
    }

    // Written with the records it describes, so the two can never disagree.
    if (payload && typeof payload.dataset === 'string') writeMeta('dataset', payload.dataset);
    if (payload && typeof payload.roster === 'string') writeMeta('roster', payload.roster);
  });

  write();
  for (const [key, id, row] of wrote) {
    if (!writtenRows.has(key)) writtenRows.set(key, new Map());
    writtenRows.get(key).set(id, row);
  }
  for (const [key, id] of removed) writtenRows.get(key)?.delete(id);

  const savedAt = new Date().toISOString();
  writeMeta('saved_at', savedAt);
  // `written` counts the record rows this save actually wrote.
  return { savedAt, file: dbFile, written: wrote.length };
}

/* Keepers and requirements are child rows without a stable key of their own, so
   each parent's set is rewritten wholesale. Both lists are short. */
function writeKeepers(tenants) {
  const clear = db.prepare('DELETE FROM stallkeepers WHERE tenantId = ?');
  const insert = db.prepare(
    `INSERT INTO stallkeepers (rowid_key, tenantId, id, name, phone, relation, barangay, position)
     VALUES (@rowid_key, @tenantId, @id, @name, @phone, @relation, @barangay, @position)`,
  );
  for (const tenant of tenants) {
    if (!tenant || !tenant.id) continue;
    clear.run(String(tenant.id));
    const keepers = Array.isArray(tenant.keepers) ? tenant.keepers : [];
    keepers.forEach((keeper, index) => {
      if (!keeper || !keeper.name) return;
      insert.run({
        rowid_key: `${tenant.id}#${index}`,
        tenantId: String(tenant.id),
        id: String(keeper.id || `KPR-${index + 1}`),
        name: String(keeper.name || ''),
        phone: String(keeper.phone || ''),
        relation: String(keeper.relation || ''),
        barangay: String(keeper.barangay || ''),
        position: index,
      });
    });
  }
}

/* A tenant's settled months. Rewritten wholesale per tenant, like the keepers:
   the set is small and a month can be un-marked as well as marked. */
function writeRentPayments(tenants) {
  const clear = db.prepare('DELETE FROM rent_payments WHERE tenantId = ?');
  const insert = db.prepare(
    `INSERT INTO rent_payments (rowid_key, tenantId, period, paidOn, amount, discount)
     VALUES (@rowid_key, @tenantId, @period, @paidOn, @amount, @discount)`,
  );
  for (const tenant of tenants) {
    if (!tenant || !tenant.id) continue;
    clear.run(String(tenant.id));
    const payments = tenant.rentPayments && typeof tenant.rentPayments === 'object' ? tenant.rentPayments : {};
    for (const [period, pay] of Object.entries(payments)) {
      if (!pay || typeof pay !== 'object') continue;
      insert.run({
        rowid_key: `${tenant.id}#${period}`,
        tenantId: String(tenant.id),
        period: String(pay.period || period),
        paidOn: String(pay.paidOn || ''),
        amount: Number(pay.amount) || 0,
        discount: Number(pay.discount) || 0,
      });
    }
  }
}

/* Issued slips. A control number is never reissued, so rows are added and
   updated but only removed when the renderer no longer lists them. */
function writeVerifications(slips) {
  const upsert = db.prepare(
    `INSERT INTO verifications (controlNo, purpose, issuedTo, section, stallNo, others, dateIssued, validUntil, issuedBy, position)
     VALUES (@controlNo, @purpose, @issuedTo, @section, @stallNo, @others, @dateIssued, @validUntil, @issuedBy, @position)
     ON CONFLICT(controlNo) DO UPDATE SET
       purpose = excluded.purpose, issuedTo = excluded.issuedTo, section = excluded.section,
       stallNo = excluded.stallNo, others = excluded.others, dateIssued = excluded.dateIssued,
       validUntil = excluded.validUntil, issuedBy = excluded.issuedBy, position = excluded.position`,
  );
  const clearItems = db.prepare('DELETE FROM verification_items WHERE controlNo = ?');
  const addItem = db.prepare(
    `INSERT INTO verification_items (rowid_key, controlNo, item, position)
     VALUES (@rowid_key, @controlNo, @item, @position)`,
  );
  const keep = new Set();
  slips.forEach((slip, index) => {
    if (!slip || !slip.controlNo) return;
    keep.add(String(slip.controlNo));
    upsert.run({
      controlNo: String(slip.controlNo),
      purpose: String(slip.purpose || ''),
      issuedTo: String(slip.issuedTo || ''),
      section: String(slip.section || ''),
      stallNo: String(slip.stallNo || ''),
      others: String(slip.others || ''),
      dateIssued: String(slip.dateIssued || ''),
      validUntil: String(slip.validUntil || ''),
      issuedBy: String(slip.issuedBy || ''),
      position: index,
    });
    clearItems.run(String(slip.controlNo));
    (Array.isArray(slip.checked) ? slip.checked : []).forEach((item, n) => {
      addItem.run({ rowid_key: `${slip.controlNo}#${n}`, controlNo: String(slip.controlNo), item: String(item), position: n });
    });
  });
  for (const row of db.prepare('SELECT controlNo FROM verifications').all()) {
    if (!keep.has(String(row.controlNo))) db.prepare('DELETE FROM verifications WHERE controlNo = ?').run(row.controlNo);
  }
}

function writeRequirements(applicants) {
  const clear = db.prepare('DELETE FROM applicant_requirements WHERE applicantId = ?');
  const insert = db.prepare(
    `INSERT INTO applicant_requirements (rowid_key, applicantId, requirement, position)
     VALUES (?, ?, ?, ?)`,
  );
  for (const applicant of applicants) {
    if (!applicant || !applicant.id) continue;
    clear.run(String(applicant.id));
    const requirements = Array.isArray(applicant.requirements) ? applicant.requirements : [];
    requirements.forEach((requirement, index) => {
      if (typeof requirement !== 'string' || !requirement) return;
      insert.run(`${applicant.id}#${index}`, String(applicant.id), requirement, index);
    });
  }
}

/**
 * Empties every record table. Used by "Reset to defaults" and as the first half
 * of restoring a backup; the caller then saves the records it wants in place.
 */
function clearAll() {
  const wipe = db.transaction(() => {
    for (const key of Object.keys(TABLES)) db.prepare(`DELETE FROM ${tableOf(key)}`).run();
    db.prepare('DELETE FROM stallkeepers').run();
    db.prepare('DELETE FROM applicant_requirements').run();
    db.prepare('DELETE FROM id_counters').run();
  });
  wipe();
  writtenRows.clear();
  writeMeta('saved_at', '');
}

/** Replaces every record in one transaction — restoring a backup. */
function replaceAll(payload) {
  clearAll();
  return save(payload);
}

/* ============================================================
   Accounts
   ============================================================ */

const ACCOUNT_COLUMNS = ['id', 'name', 'position', 'role', 'passwordHash', 'passwordSalt', 'passwordIterations',
  'mustChangePassword', 'recoveryHash', 'recoverySalt', 'failedAttempts', 'lockedUntil', 'lastSignIn',
  'createdAt', 'passwordChangedAt'];
const ACCOUNT_NUMBERS = new Set(['passwordIterations', 'failedAttempts']);

function loadAccounts() {
  return db.prepare(`SELECT ${ACCOUNT_COLUMNS.join(', ')} FROM accounts ORDER BY listOrder, id`).all()
    .map((row) => ({ ...row, mustChangePassword: row.mustChangePassword === 1 }));
}

/* The list is a handful of people, so it is rewritten whole in one
   transaction rather than diffed. */
function saveAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const insert = db.prepare(
    `INSERT INTO accounts (${ACCOUNT_COLUMNS.join(', ')}, listOrder)
     VALUES (${ACCOUNT_COLUMNS.map((c) => `@${c}`).join(', ')}, @listOrder)`,
  );
  db.transaction(() => {
    db.prepare('DELETE FROM accounts').run();
    list.forEach((account, index) => {
      if (!account || !account.id) return;
      const row = { listOrder: index };
      for (const column of ACCOUNT_COLUMNS) {
        const value = account[column];
        if (column === 'mustChangePassword') row[column] = value ? 1 : 0;
        else if (ACCOUNT_NUMBERS.has(column)) row[column] = Number(value) || 0;
        else row[column] = value === null || value === undefined ? '' : String(value);
      }
      insert.run(row);
    });
  })();
  return true;
}

/* ============================================================
   Maintenance
   ============================================================ */

/**
 * Copies the live database to `target` using SQLite's own backup, which is
 * consistent even if a save lands mid-copy — unlike copying the file by hand.
 */
async function backupTo(target) {
  await db.backup(target);
  return target;
}

/** Reclaims space and defragments; cheap at this size, run on demand. */
function compact() {
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM');
}

/** Verifies the file is not corrupt. Returns SQLite's own report. */
function integrityCheck() {
  const rows = db.pragma('integrity_check');
  const result = rows.map((r) => r.integrity_check).join('; ');
  return { ok: result === 'ok', result };
}

function stats() {
  const counts = {};
  for (const key of Object.keys(TABLES)) {
    counts[key] = db.prepare(`SELECT COUNT(*) AS n FROM ${tableOf(key)}`).get().n;
  }
  let bytes = 0;
  try { bytes = fs.statSync(dbFile).size; } catch { /* not written yet */ }
  return { counts, bytes, file: dbFile, schemaVersion: SCHEMA_VERSION, savedAt: readMeta('saved_at') };
}

module.exports = {
  open, close, load, save, replaceAll, clearAll, isEmpty,
  loadAccounts, saveAccounts,
  backupTo, compact, integrityCheck, stats,
  readMeta, writeMeta,
  SCHEMA_VERSION,
};
