// User-supplied annotated missing-meter sheet, received 2026-11-10.
// Serial numbers only: handwriting does not establish a calibration result.
// Stall IDs follow the masterlist of 2026-11-11 (FD/VS are now FV, CS is MS,
// and the lower produce islands from 172 on are numbered one lower). Names are
// as the sheets wrote them; sameHolder() matches them to the masterlist's.
import { sameHolder } from './registerNames.ts';

export const HANDWRITTEN_METERS = [
  ['FS-107', 'Joey Abando', '586854'],
  ['FS-109', 'Melvin Flores', '587243'],
  ['FS-110', 'Renalyn Melo', '202305055621'],
  ['FS-137', 'Danilo Abanag', '2023094892811'],
  ['FS-148', 'Ricardo Ordame', '202304779091'],
  ['FV-8', 'Saclay Julieta', '228775112'],
  // Confirmed by the user: both stalls share this meter.
  ['FV-68', 'Ladan Mae Merlyn', '202492330431'],
  ['FV-69', 'Ladan Mae Merlyn', '202492330431'],
  ['FV-84', 'Cinco Jocelyn', '2022053058691'],
  ['FV-85', 'Cinco Jocelyn', '2022053058691'],
  ['FV-86', 'Ponferada Victoriano', '62010375'],
  ['FV-87', 'Ponferada Victoriano', '62010375'],
  ['MS-16', 'Lorena Lipayon', '220078024'],
  ['MS-17', 'Fernando Borrel', '2105374231'],
  ['MS-18', 'Gemma Gamez', '491236'],
  ['MS-58', 'Jaime Oringo', '587455'],
  ['MS-59', 'Caroline Emoylan', '587782'],
] as const;

/** Green printed serials on the same supplied sheet. Keep suffix I as a letter. */
export const GREEN_PRINTED_METERS = [
  ['DS-73', 'Operio Jenefer', '23040184265'],
  ['FS-116', 'Milo Duzon', 'KW202392137224I'],
  ['FS-131', 'Janith Cinco', '210527309I'],
  ['FS-144', 'John Drandreb Gerilla', '586848'],
  ['KS-1', 'Norida Lerios', 'KW202392137204I'],
  ['KS-3', 'Mary Joy Aguillon', 'KW202392136742I'],
  ['MS-21', 'Nida Salve', '202205304699I'],
  ['MS-54', 'Leo Lanza', '587794'],
] as const;

// Additional numbers and individual assignments explicitly confirmed by the user.
// Directory spellings are retained to match the existing tenant records.
export const CONFIRMED_METERS = [
  ['MS-60', 'Caroline Emoylan', '22007578'],
  ['FV-183', 'Garcia Roberto III', '20106271079'],
  ['MS-28', 'Joy Almaden (P)', '2022031869311'],
  ['MS-31', 'Solidad Cervantes', '2022053064051'],
  ['MS-34', 'Ashley Magdua', '2023054901611'],
  ['FS-118', 'Lyza Dela Cruz', '2025929829481'],
  ['MS-56', 'Ronalyn Bigoy', '250121231841'],
  ['FV-71', 'Cinco Jacquiline', '202205305666I'],
  ['FV-70', 'Saclay Julieta', '42312.2'],
  ['MS-33', 'Jetro Villero', '2509162516'],
  ['MS-38', 'Baby J Arcena', '586957'],
  ['MS-40', 'Eileen Dapitan', '201800005435'],
  ['FV-160', 'Modesto Jade', 'WJF95902029'],
  ['FV-184', 'Rellona Evangeline', '2018000045793'],
  ['FV-186', 'Blase Maricel', '586853'],
  ['FV-191', 'Marabut Mylene', '23040184894'],
] as const;

export const PHOTO_METERS = [...HANDWRITTEN_METERS, ...GREEN_PRINTED_METERS, ...CONFIRMED_METERS];

/** Match both stall and holder; do not transfer a former holder's meter. */
export function fillHandwrittenMeters<T extends { stallId: string; name: string; meters: { Electricity: string; Water: string } }>(tenants: T[]): T[] {
  return tenants.map(tenant => {
    if (tenant.meters.Electricity.trim()) return tenant;
    const row = PHOTO_METERS.find(([stall, name]) => stall === tenant.stallId && sameHolder(name, tenant.name));
    return row ? { ...tenant, meters: { ...tenant.meters, Electricity: row[2] } } : tenant;
  });
}
