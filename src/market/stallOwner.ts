import { FACILITY_IDS } from './photoLayout';
import type { PhotoArea } from './photoLayout';
import { registerName } from './registerNames';
import { TEMPORARY_CODE } from './directory';

/* `held`: a tenant record names this stall, so its tenant is shown whatever the stall's status says. */
type Owned = { id: string; area: PhotoArea; number: number; status: string; tenant: string; held?: boolean };

/* Who the map names on a stall: the facility it is, VACANT, or the tenant as the
   register writes them. Placeholders such as "(no name on the list)" are shown
   as they are rather than reordered like a name. */
export function ownerLabel(s: Owned): string {
  if (FACILITY_IDS.has(s.id)) return 'PNP / GUARD STATION';
  /* The masterlist's temporary vendors are named by what they sell, not by a person. */
  if (s.id.startsWith(`${TEMPORARY_CODE}-`)) return s.tenant.trim().toUpperCase() || 'TEMPORARY';
  if (s.status === 'Available' && !s.held) return 'VACANT';
  const tenant = s.tenant.trim();
  if (!tenant || tenant.startsWith('(')) return (tenant || 'No name recorded').toUpperCase();
  return registerName(tenant);
}

/* The name as it fits on a stall in the map: SURNAME, first initial, or what
   the stall is when nobody is named on it. */
export function mapName(s: Owned): string {
  if (FACILITY_IDS.has(s.id)) return 'GUARD STATION';
  const full = ownerLabel(s);
  const comma = full.indexOf(',');
  if (comma < 0 || full.startsWith('(')) return full;
  const given = full.slice(comma + 1).trim();
  return given ? `${full.slice(0, comma)}, ${given[0]}.` : full.slice(0, comma);
}

/* Whether the layout sheet draws this position as part of a shared strip
   rather than a partitioned stall (ground floor, lower produce islands). */
export function isSharedStrip(s: { area: PhotoArea; number: number }): boolean {
  return s.area === 'produce' && (s.number >= 173 && s.number <= 179 || s.number >= 207);
}

/* Lower-case, without accents, so "redona" finds REDOÑA. */
export function searchKey(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
