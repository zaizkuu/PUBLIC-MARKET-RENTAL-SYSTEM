/* ============================================================
   Market Stall Directory
   ============================================================

   The stall register as the market office handed it over: its masterlist
   (attendance sheet) of 11 November 2026 — stalls 1 to 211 on the ground
   floor in five sections, plus a few temporary vendors, each with its holder
   as SURNAME, GIVEN NAMES and the W/LCA and BP columns. It replaced the
   earlier "Market Stall Directory" (194 stalls in seven sections): the
   masterlist folds Fruits/Duma and Vegetable into Fruits & Vegetables, and
   Chicken and Beef & Pork into Meat, the way the office now lists them.

   Stall numbers are the ones painted on the layout, unique across the whole
   ground floor (the 2nd floor numbers its own from 1 — see secondFloor.ts,
   which this directory does not include). A stall's ID is its section code followed by that number exactly as
   the directory prints it, so stall 1 in the Kakanin section is KS-1 and
   stall 105 in Fish is FS-105 — found on the sheet by the same number.

   Plain TypeScript with no imports, so the Node test runner can load it as-is
   (see tests/directory.test.mjs).
   ============================================================ */

export type SectionInfo = {
  /** The section's name as the directory prints it. */
  name: string;
  /** Two-letter prefix of every stall ID in the section. */
  code: string;
  /** Monthly rent under Section 43 (chicken is charged as meat). */
  rate: number;
  /** Fits a graph axis or a narrow column. */
  short: string;
  /** 2 for the upstairs sections; the ground floor when left out. Each floor
      numbers its stalls from 1, so the floor keeps them apart. */
  floor?: number;
};

/* In the directory's own order. Change a code here and nothing else needs
   editing: every stall ID, form and rate lookup reads this list. */
export const SECTION_LIST: SectionInfo[] = [
  { name: 'Kakanin', code: 'KS', rate: 1000, short: 'Kakanin' },
  { name: 'Dried Fish/Eggs', code: 'DS', rate: 1000, short: 'Dried Fish' },
  { name: 'Fruits & Vegetables', code: 'FV', rate: 1000, short: 'Fruits & Veg' },
  { name: 'Meat', code: 'MS', rate: 1500, short: 'Meat' },
  { name: 'Fish', code: 'FS', rate: 1000, short: 'Fish' },
  /* The masterlist's TEMP rows (flower shop, lumpia, lotto) carry no rent
     and no name, so nothing is billed until the office sets a rate. */
  { name: 'Temporary', code: 'TS', rate: 0, short: 'Temporary' },
  /* The 2nd floor vendor list (src/market/secondFloor.ts) gives no rent and
     the rate schedule has no 2nd-floor line, so nothing is billed until the
     office confirms the rate. Setting it here makes new 2nd-floor tenancies
     quote it; tenant records already added keep the rent stored on them. */
  { name: '2nd Floor', code: 'PS', rate: 0, short: '2nd Floor', floor: 2 },
];

/** The floor a stall is on, read from its prefix: 1 unless its section says otherwise. */
export function stallFloor(id: string): number {
  return sectionByCode(id.slice(0, 2))?.floor ?? 1;
}

export const SECTION_NAMES = SECTION_LIST.map((s) => s.name);

/* Prefixes the register used before the masterlist, kept only so a backup
   restored from that time still quotes the right rent: KK from before the
   directory, and the directory's Fruits/Duma, Vegetable and Chicken. */
const LEGACY_RATES: Record<string, number> = { KK: 1000, FD: 1000, VS: 1000, CS: 1500 };

export function sectionInfo(section: string): SectionInfo | undefined {
  return SECTION_LIST.find((s) => s.name === section);
}

export function sectionByCode(code: string): SectionInfo | undefined {
  const upper = code.toUpperCase();
  return SECTION_LIST.find((s) => s.code === upper);
}

/** KS + 1 → KS-1: the number as the directory prints it, no leading zeros. */
export function stallIdFor(code: string, number: number): string {
  return `${code.toUpperCase()}-${number}`;
}

/* Stall IDs in number order — KS-2 before KS-10 — rather than letter order. */
export function compareStallIds(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}

/* The directory's own order: by the number on the layout, whatever the
   section — KS-4, DS-5, DS-6, FV-7… — the ground floor first, then the 2nd
   floor from PS-1. IDs without a number go last. */
export function compareStallNumbers(a: string, b: string): number {
  const floors = stallFloor(a) - stallFloor(b);
  if (floors !== 0) return floors;
  const x = stallNumber(a);
  const y = stallNumber(b);
  if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return x - y;
  if (Number.isFinite(x) !== Number.isFinite(y)) return Number.isFinite(x) ? -1 : 1;
  return compareStallIds(a, b);
}

/** The number painted on the stall, or NaN for an ID that carries none. */
export function stallNumber(id: string): number {
  const digits = id.match(/(\d+)\s*$/);
  return digits ? parseInt(digits[1], 10) : NaN;
}

/** The highest stall number in use plus one — what a new stall is numbered.
    Given a floor, only that floor's stalls count, since each floor starts at 1. */
export function nextStallNumber(ids: string[], floor?: number): number {
  const numbers = ids.filter((id) => floor === undefined || stallFloor(id) === floor).map(stallNumber).filter((n) => Number.isFinite(n));
  return (numbers.length > 0 ? Math.max(...numbers) : 0) + 1;
}

/** The monthly rate a stall pays, read from its prefix. */
export function rateForStallId(stallId: string): number {
  const prefix = stallId.slice(0, 2).toUpperCase();
  return sectionByCode(prefix)?.rate ?? LEGACY_RATES[prefix] ?? 0;
}

/**
 * Reads what an officer typed into a Stall ID box for a stall in `section`.
 * A bare number takes the section's prefix ("74" → "KS-74"); a full ID is
 * tidied ("ks-074" → "KS-74"). A prefix belonging to another section, or
 * anything that is not a stall ID at all, comes back as an error.
 */
export function parseStallId(typed: string, section: string): { id: string } | { error: string } {
  const info = sectionInfo(section);
  const text = typed.trim().toUpperCase().replace(/\s+/g, '');
  const bare = text.match(/^(\d{1,4})$/);
  const full = text.match(/^([A-Z]{2})-?(\d{1,4})$/);
  if (!info) return text ? { id: text } : { error: 'Enter a stall ID.' };
  if (bare) return { id: stallIdFor(info.code, parseInt(bare[1], 10)) };
  if (full) {
    if (full[1] !== info.code) return { error: `Stall IDs in the ${info.name} section start with ${info.code}- (for example ${stallIdFor(info.code, 1)}).` };
    return { id: stallIdFor(info.code, parseInt(full[2], 10)) };
  }
  return { error: `Enter the stall number, or a stall ID such as ${stallIdFor(info.code, 1)}.` };
}

/** The same stall number under another section's prefix. */
export function renumberForSection(stallId: string, section: string): string {
  const info = sectionInfo(section);
  const number = stallNumber(stallId);
  if (!info || !Number.isFinite(number)) return stallId;
  return stallIdFor(info.code, number);
}

/* ---------- The directory itself ----------

   The office's masterlist of 11 November 2026 (the attendance sheet, stalls
   1–211), which replaces the earlier Market Stall Directory outright.

   [stall number, holder, section code, checks, note].
   The holder is written as the masterlist prints it, SURNAME, GIVEN NAMES.
   `checks` carries the W/LCA and BP columns: 'L' where W/LCA is ticked or
   dated, 'B' where BP is ticked. A dated LCA keeps its date in the note.
   VACANT is a stall the masterlist marks vacant. Where someone has written a
   name by hand on a VACANT row, the stall still loads as vacant and the note
   says who was written in, for the office to confirm. KS #179 says NO STALL
   and is left out. */

export const VACANT = 'Vacant';
/** Kept so a backup from the earlier directory still reads; the masterlist has no such rows. */
export const NO_NAME = '(no name written)';
const GUARD = 'Guard Station';

/** Stalls that are on the layout but are not rented to a vendor. The
    temporary vendors have no name on the masterlist, so they are not tenants
    either: their stall shows what is sold there. */
export const NON_VENDOR_STALLS = new Set([GUARD, 'PNP/Guard Station']);
export const TEMPORARY_CODE = 'TS';

export type DirectoryRow = [number, string, string, string, string?];

export const DIRECTORY_ROWS: DirectoryRow[] = [
  [1, 'LERIOS, NORIDAN', 'KS', 'LB'],
  [2, 'REDONA, NARCISA', 'KS', 'LB'],
  [3, 'AGUILLON, MARY JOY', 'KS', 'LB'],
  [4, 'MODESTO, JADE', 'KS', 'LB'],
  [5, 'OPERIO, JENEFER', 'DS', 'LB'],
  [6, 'CAIMOY, GENEVIEVE', 'DS', 'LB'],
  [7, 'CINCO, JACQUILINE', 'FV', 'B'],
  [8, 'SACLAY, JULIETA', 'FV', 'B'],
  [9, 'LADAN, MAE MERLYN', 'FV', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [10, 'LADAN, MAE MERLYN', 'FV', ''],
  [11, 'DUQUILLA, IRENE', 'FV', 'B'],
  [12, 'BASIHAN, JOSEPHINE', 'FV', 'B'],
  [13, 'CAMPOSANO, LISA', 'FV', 'LB'],
  [14, 'MARABUT, MYRA', 'FV', 'B'],
  [15, 'LIPAYON, ROMEO', 'MS', 'LB'],
  [16, 'LOTEYRO, LEYMAR', 'MS', 'B'],
  [17, 'TABOADA, LORENA', 'MS', 'LB', 'Handwritten: printed LIPAYON, MARY JOY bracketed out and TABOADA LORENA written in'],
  [18, 'BORREL, FERNANDO', 'MS', 'B'],
  [19, 'GAMEZ, GEMMA', 'MS', 'B'],
  [20, 'SALVE, NIDA', 'MS', 'B'],
  [21, 'SALVE, NIDA', 'MS', ''],
  [22, 'GAVEN, FATIMA', 'MS', 'B'],
  [23, 'CAMERO, DESIDERIO', 'MS', 'B'],
  [24, 'GERILLA, KIM JORDAN', 'MS', 'B'],
  [25, VACANT, 'MS', ''],
  [26, 'BIGOY, REGGIE', 'MS', 'B'],
  [27, 'ODTUHAN, AIZA', 'MS', 'B'],
  [28, 'ALMADEN, JOY', 'MS', 'B'],
  [29, 'MAGDUA, ALWIN', 'MS', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [30, 'CERVANTES, PERCIVAL', 'MS', 'B'],
  [31, 'CERVANTES, SOLIDAD', 'MS', 'L'],
  [32, 'VILLERO, JETRO', 'MS', 'LB'],
  [33, 'VILLERO, JETRO', 'MS', 'L'],
  [34, 'MAGDUA, ASHLEY', 'MS', 'LB'],
  [35, VACANT, 'MS', ''],
  [36, VACANT, 'MS', ''],
  [37, 'ARCENA, BABY JANE', 'MS', 'B'],
  [38, 'ARCENA, BABY JANE', 'MS', ''],
  [39, 'DAPITAN, EILEEN', 'MS', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [40, 'DAPITAN, EILEEN', 'MS', ''],
  [41, 'LAURINO, MARITES', 'MS', 'B'],
  [42, VACANT, 'MS', ''],
  [43, VACANT, 'MS', '', 'Printed VACANT but ALMADEN, MARY ANN handwritten in the name columns; loaded as vacant'],
  [44, 'TIZON, ELIZA', 'MS', 'LB'],
  [45, 'LANZA, VILMA', 'MS', 'B'],
  [46, 'RIPALDA, CHRISTINE', 'MS', 'B'],
  [47, 'LONZAGA, MARTHA', 'MS', 'LB'],
  [48, 'ALMADEN, JENNIFER', 'MS', 'LB'],
  [49, 'BANEZ, CELESTE', 'MS', 'LB'],
  [50, 'TERADO, JINGJING', 'MS', 'B'],
  [51, 'MAGDUA, CHARLES GODWIN', 'MS', 'B'],
  [52, 'ALMADEN, MARY ANN', 'MS', 'B'],
  [53, 'LANZA, LEO', 'MS', 'B'],
  [54, 'LANZA, LEO', 'MS', ''],
  [55, 'BIGOY, RONALYN', 'MS', 'B'],
  [56, 'BIGOY, RONALYN', 'MS', ''],
  [57, 'ORINGO, JAIME', 'MS', 'B'],
  [58, 'ORINGO, JAIME', 'MS', ''],
  [59, 'EMOYLAN, CAROLINE', 'MS', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [60, 'EMOYLAN, CAROLINE', 'MS', ''],
  [61, 'LIPAYON, GERRY', 'MS', 'B'],
  [62, 'GERILLA, LEODEGARIO', 'MS', 'B'],
  [63, 'DUZON, DULCE', 'FV', 'B'],
  [64, 'VERTUDES, KATE', 'FV', 'LB'],
  [65, VACANT, 'FV', '', 'BP column ticked on a VACANT row; not loaded'],
  [66, VACANT, 'FV', '', 'BP column ticked on a VACANT row; not loaded'],
  [67, VACANT, 'FV', '', 'BP column ticked on a VACANT row; not loaded'],
  [68, 'LADAN, MAE MERLYN', 'FV', 'B'],
  [69, 'LADAN, MAE MERLYN', 'FV', ''],
  [70, 'SACLAY, JULIETA', 'FV', 'LB', 'LCA dated 5.26.22 on the masterlist'],
  [71, 'CINCO, JACQUILINE', 'FV', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [72, VACANT, 'DS', '', 'BP column ticked on a VACANT row; not loaded'],
  [73, 'OPERIO, JENNIFER', 'DS', 'LB'],
  [74, VACANT, 'KS', '', 'Printed VACANT but GALAZAN, ERMALYN handwritten (BP ticked); loaded as vacant'],
  [75, VACANT, 'KS', '', 'Printed VACANT but GALLAMAS, DIOMEDES handwritten (BP ticked); loaded as vacant'],
  [76, 'ELARDO, ROSARIO', 'KS', 'LB'],
  [77, 'ARELLANO, JOEL', 'KS', 'LB'],
  [78, 'MEDRANO, MARTHY', 'KS', 'B'],
  [79, 'FLORES, CATHERINE', 'KS', 'LB'],
  [80, 'FLORES, JACQUILINE', 'KS', 'B'],
  [81, 'CESAR, RHODORA', 'KS', 'LB'],
  [82, VACANT, 'DS', '', 'BP column ticked on a VACANT row; not loaded'],
  [83, VACANT, 'DS', '', 'BP column ticked on a VACANT row; not loaded'],
  [84, 'CINCO, JOCELYN', 'FV', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [85, 'CINCO, JOCELYN', 'FV', 'L', 'LCA dated 6.27.22 on the masterlist'],
  [86, 'PONFERADA, VICTORIANO', 'FV', 'B'],
  [87, 'PONFERADA, VICTORIANO', 'FV', ''],
  [88, 'ANOS, DIANE', 'FV', 'LB'],
  [89, 'MARTOS, SYLVIA', 'FV', 'LB'],
  [90, 'PELINO, FLORENTINA', 'FV', 'B'],
  [91, 'MAGDUA, GENEVIEVE', 'FV', 'LB'],
  [92, 'GUARDAYA, LOURCEL', 'FV', 'LB'],
  [93, 'TELEMBAN, ESMERALDA', 'FV', 'LB'],
  [94, 'GASING, NESTOR', 'FV', 'B'],
  [95, GUARD, 'FV', '', 'Guard station on the masterlist (no stall number)'],
  [96, 'AVILA, DAISY', 'FS', 'LB', 'Stall code prefix partly covered by correction tape; read as FS'],
  [97, 'TAYANES, ARIEL', 'FS', 'B'],
  [98, 'TAYANES, JENNIFER', 'FS', 'B'],
  [99, 'ABANDO, KIRBY', 'FS', 'B'],
  [100, 'AGUILAR, JOEL', 'FS', 'LB'],
  [101, 'AGUILAR, JOVE', 'FS', 'B'],
  [102, 'IMPORTA, SONNY', 'FS', 'B'],
  [103, 'ALBAO, NICANORA', 'FS', 'B'],
  [104, 'AGUILAR, GLEEN', 'FS', 'LB'],
  [105, 'AGUILAR, GLORIA', 'FS', 'LB'],
  [106, 'ABAS, FELISA', 'FS', 'B'],
  [107, 'ABANDO, JOEY', 'FS', 'B'],
  [108, 'CANDELA, MARILYN', 'FS', 'B'],
  [109, 'FLORES, MELVIN', 'FS', 'B'],
  [110, 'MELO, RENALYN', 'FS', 'L', 'LCA dated 6.21.22 on the masterlist'],
  [111, 'MELO, MELBA', 'FS', 'LB', 'LCA dated 6.21.22 on the masterlist'],
  [112, 'PARDALES, ABELARDO', 'FS', 'LB'],
  [113, 'BAGUISA, MERLY', 'FS', 'LB'],
  [114, 'BAGUISA, COLITA', 'FS', 'LB'],
  [115, 'TOMANDA, DANIEL', 'FS', 'B'],
  [116, 'DUZON, MILO', 'FS', 'B'],
  [117, 'DE LA CRUZ, CORAZO/LYZA', 'FS', 'LB', 'First name printed CORAZO/LYZA (two names, possibly CORAZON)'],
  [118, 'DE LA CRUZ, CORAZO/LYZA', 'FS', 'L', 'First name printed CORAZO/LYZA (two names, possibly CORAZON)'],
  [119, 'SALANO, MARY ANN', 'FS', 'B'],
  [120, 'UBALDO, NILDA', 'FS', 'B'],
  [121, 'VERTUDES, ERIC', 'FS', 'B'],
  [122, VACANT, 'FS', '', 'Printed VACANT but REMENTILLA, MARLON handwritten; loaded as vacant'],
  [123, VACANT, 'FS', '', 'Printed VACANT but REMENTILLA, MARLON handwritten; loaded as vacant'],
  [124, VACANT, 'FS', ''],
  [125, VACANT, 'FS', ''],
  [126, 'GARCIA, REGINE', 'FS', 'B'],
  [127, VACANT, 'FS', ''],
  [128, VACANT, 'FS', ''],
  [129, VACANT, 'FS', ''],
  [130, 'CINCO, JANITH', 'FS', 'B'],
  [131, VACANT, 'FS', ''],
  [132, 'AGUILLON, SANDRO', 'FS', 'B'],
  [133, VACANT, 'FS', ''],
  [134, 'PLABA, PRINCESS', 'FS', 'B'],
  [135, 'AGUILLON, MA. CLARISSA', 'FS', 'B'],
  [136, 'ORDAME, CHARINA', 'FS', 'B'],
  [137, 'ABANAG, DANILO', 'FS', 'B'],
  [138, 'ABANAG, ALMMA', 'FS', 'LB', 'LCA dated 6.27.22 on the masterlist'],
  [139, 'BARCILLA, LAILA', 'FS', 'LB'],
  [140, 'PLABA, JOVITA', 'FS', 'B'],
  [141, 'ABANO, DENNIS', 'FS', 'LB'],
  [142, 'ABANO, HAIDE', 'FS', 'LB'],
  [143, 'GERILLA, JOHN DRANDREB', 'FS', 'LB', 'LCA dated 6.15.22 on the masterlist'],
  [144, 'GERILLA, JOHN DRANDREB', 'FS', ''],
  [145, 'LABRADO, RESHILLE', 'FS', 'B'],
  [146, 'COSTIMIANO, BENECIO', 'FS', 'LB', 'LCA dated 6.25.22 on the masterlist'],
  [147, 'LAURENTE, KAREN', 'FS', 'B'],
  [148, 'ORDAME, RICARDO', 'FS', 'B'],
  [149, 'ORDAME, RINE', 'FS', 'B'],
  [150, 'MONSAGA, MICHELLE', 'FS', 'B'],
  [151, 'PALABIO, FRANCISCO GRAY', 'FS', 'B'],
  [152, 'SABALZA, DARLYNA', 'FS', 'LB'],
  [153, 'CRISOLOGO, CRISPIN', 'FS', 'B'],
  [154, 'ESPADA, EVELYN', 'FS', 'LB'],
  [155, 'CREER, HERSHEY', 'FS', 'B'],
  [156, 'CREER, HERSHEY', 'FS', ''],
  [157, 'MORANTE, ELSA', 'FS', 'B'],
  [158, 'DUZON, DULCE', 'FS', 'B'],
  [159, 'VILLERO, CRISANTA', 'FV', 'B'],
  [160, 'MODESTO, JADE', 'FV', 'LB'],
  [161, 'VILLERO, ESTER', 'FV', 'LB'],
  [162, 'ALBAO, DARWIN', 'FV', 'B'],
  [163, 'PODOL, RAMIL', 'FV', 'LB'],
  [164, 'UDTOHAN, NEIL', 'FV', 'LB'],
  [165, 'GARCIA, VELMA', 'FV', 'LB'],
  [166, 'PARANAS, LYN', 'FV', 'B'],
  [167, 'TOLIBAS, ROSLYN', 'FV', 'B'],
  [168, 'LAGARTO, MARY JEAN', 'FV', 'LB'],
  [169, 'ZIALCITA, SHERYL', 'FV', 'B'],
  [170, 'SALCEDO, SOFIA MAE', 'FV', 'B'],
  [171, 'LANCARAN, ISABELITA', 'DS', 'B'],
  [172, VACANT, 'DS', ''],
  [173, VACANT, 'KS', '', 'Printed VACANT but SORIANO, FLORITA handwritten (BP ticked); loaded as vacant'],
  [174, VACANT, 'KS', '', 'Printed VACANT but ESTRELLITA ARZAGA handwritten; loaded as vacant'],
  [175, VACANT, 'KS', ''],
  [176, VACANT, 'KS', '', 'Printed VACANT; RUSTOM PRISNO handwritten above the row; BP ticked; loaded as vacant'],
  [177, 'ESLABAN, JULIEFE', 'KS', 'B', 'Section column reads ESLABAN instead of a section; loaded under KAKANIN from the KS prefix'],
  [178, 'PELINO, ERVIN', 'KS', 'B', 'Section column reads PERALTA instead of a section; loaded under KAKANIN from the KS prefix'],
  // 179: KS #179 — the masterlist says NO STALL, so there is no stall to load.
  [180, VACANT, 'DS', ''],
  [181, 'SALCEDO, SHAINE MARIE', 'FV', 'LB', 'LCA dated 6.29.22 on the masterlist'],
  [182, VACANT, 'FV', ''],
  [183, 'GARCIA, ROBERTO', 'FV', 'B'],
  [184, 'RELLONA, EVANGELINE', 'FV', 'B'],
  [185, VACANT, 'FV', ''],
  [186, 'BLASE, MARICEL', 'FV', 'B'],
  [187, 'AMISTOSO, JONATHAN', 'FV', 'B'],
  [188, 'DUMALAORON, ESTELITA', 'FV', 'LB'],
  [189, 'ROYERAS, FRANCISCO', 'FV', 'B'],
  [190, 'CAMINO, CHEENEE', 'FV', 'LB'],
  [191, 'MARABUT, MYLENE', 'FV', 'B'],
  [192, 'MENAYA, ROY', 'FV', 'B'],
  [193, 'LAMOSTE, REY', 'FV', 'B'],
  [194, 'VILLEGAS, KAREN', 'FV', 'B'],
  [195, 'OLGUIRA, ANGEILA MAE', 'FV', 'B'],
  [196, 'YEPES, OSCAR', 'FV', 'LB'],
  [197, 'CORDERO, MA. NILDA', 'FV', 'B'],
  [198, 'SOLANO, WILSON', 'FV', 'B'],
  [199, 'BOCO, RIA', 'FV', 'B'],
  [200, 'DANGCO, JAMEL ROSE', 'FV', 'B'],
  [201, 'CATAN, ROSARIO', 'FV', 'B'],
  [202, 'NERJA, NERLY', 'FV', 'LB'],
  [203, 'CANAYON, MADELYN', 'FV', 'B'],
  [204, 'ESTEMBER, CHEREMAE', 'FV', 'LB', 'LCA dated 6.29.22 on the masterlist'],
  [205, 'DADIZON, JOY', 'DS', 'B'],
  [206, 'Flower Shop (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
  [207, 'Lumpia (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
  [208, 'Lumpia (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
  [209, 'Lumpia (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
  [210, 'Flower Shop (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
  [211, 'Lotto (temporary)', 'TS', 'B', 'Temporary vendor; the masterlist gives no stall number or name'],
];

/** Where the masterlist came from, for messages and the logbook. */
export const DIRECTORY_SOURCE = 'masterlist of 11 November 2026';

/** Bumped whenever the rows above change, so an installation knows to reload them.
    A new edition starts every record afresh (see freshFromDirectory in App.tsx),
    after a copy of the records as they stood has been saved. The "b" edition
    numbered stalls as printed (KS-1); 2026-11-11 is the office's masterlist. */
export const DIRECTORY_EDITION = 'stall-masterlist-2026-11-11';

export type DirectoryStall = {
  id: string;
  section: string;
  tenant: string;
  status: 'Occupied' | 'Available';
  permit: 'With BP' | 'No BP' | 'Not Recorded';
  lca: boolean;
  lastInspection: string;
  note: string;
};

/** A vendor's hold on one stall — a tenant record before the app adds its own fields.
    `number` is the stall's number in the directory, which also numbers the tenant record. */
export type DirectoryTenancy = { number: number; stallId: string; name: string; section: string; rent: number };

/**
 * The register the directory describes: every stall in stall-number order,
 * and one tenancy per stall a vendor holds. A vendor on several stalls holds
 * several tenancies, the same way the office bills them.
 */
export function buildDirectory(): { stalls: DirectoryStall[]; tenancies: DirectoryTenancy[] } {
  const stalls: DirectoryStall[] = [];
  const tenancies: DirectoryTenancy[] = [];
  for (const [number, vendor, code, checks, note = ''] of [...DIRECTORY_ROWS].sort((a, b) => a[0] - b[0])) {
    const section = sectionByCode(code);
    if (!section) throw new Error(`Directory row ${number} names an unknown section code ${code}.`);
    const id = stallIdFor(code, number);
    const open = vendor === VACANT || vendor === NO_NAME;
    /* A held stall with BP blank has no permit; a vacant stall, or the guard
       station, has nobody to hold one. */
    const permit = open || NON_VENDOR_STALLS.has(vendor) ? 'Not Recorded' : checks.includes('B') ? 'With BP' : 'No BP';
    stalls.push({
      id,
      section: section.name,
      tenant: open ? VACANT : vendor,
      status: open ? 'Available' : 'Occupied',
      permit,
      lca: !open && checks.includes('L'),
      lastInspection: '-',
      note,
    });
    if (!open && !NON_VENDOR_STALLS.has(vendor) && code !== TEMPORARY_CODE) {
      tenancies.push({ number, stallId: id, name: vendor, section: section.name, rent: section.rate });
    }
  }
  return { stalls, tenancies };
}
