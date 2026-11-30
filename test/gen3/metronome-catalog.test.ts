// GLOBAL metronome catalog guard.
//
// The metronome route addresses four GLOBAL rows (the enable toggle + three output levels) and two CONTROLLERS
// rows (tempo + tempo-to-use) by device-true param id. A catalog regeneration must never silently drop or
// renumber them: the ids differ per model (FM3 14878 / FM9 14907 / III 14655; FM9 levels 133..135 vs 119..121),
// so a copied FM3 value would mis-address an FM9 or an Axe-Fx III.
//
// Source tables (not dist): a regenerated catalog is caught even before a build.
import { FM3_PARAMS } from '../../src/gen3/fm3/params.js';
import { FM9_PARAMS } from '../../src/gen3/fm9/params.js';
import { PARAMS as AXE3_PARAMS } from '../../src/gen3/axe-fx-iii/params.js';

type Row = { family: string; paramId: number; name: string; displayLabel?: string; unit?: string };

const LEVEL_LABELS = ['Output 1', 'Output 2', 'USB / Digital'] as const;

const DEVICES: Array<{ name: string; rows: readonly Row[]; toggle: number; levels: readonly number[] }> = [
  { name: 'FM3', rows: FM3_PARAMS as readonly Row[], toggle: 14878, levels: [119, 120, 121] as const },
  { name: 'FM9', rows: FM9_PARAMS as readonly Row[], toggle: 14907, levels: [133, 134, 135] as const },
  { name: 'Axe-Fx III', rows: AXE3_PARAMS as readonly Row[], toggle: 14655, levels: [119, 120, 121] as const }
];

const find = (rows: readonly Row[], name: string): Row | undefined => rows.find((r) => r.name === name);

function expectRow(rows: readonly Row[], name: string, paramId: number, unit: string, label: string, model: string): void {
  const row = find(rows, name);
  if (!row) throw new Error(`${model}: ${name} is missing from the catalog`);
  if (row.family !== 'GLOBAL') throw new Error(`${model}: ${name} moved to family ${row.family}`);
  if (row.paramId !== paramId) throw new Error(`${model}: ${name} id drifted: ${row.paramId}, expected ${paramId}`);
  if (row.unit !== unit) throw new Error(`${model}: ${name} unit drifted: ${row.unit}, expected ${unit}`);
  if ((row.displayLabel ?? '') !== label) throw new Error(`${model}: ${name} label drifted: "${row.displayLabel}", expected "${label}"`);
}

function expectControllersRow(rows: readonly Row[], name: string, paramId: number, unit: string, model: string): void {
  const row = find(rows, name);
  if (!row) throw new Error(`${model}: ${name} is missing from the catalog`);
  if (row.family !== 'CONTROLLERS') throw new Error(`${model}: ${name} moved to family ${row.family}`);
  if (row.paramId !== paramId) throw new Error(`${model}: ${name} id drifted: ${row.paramId}, expected ${paramId}`);
  if (row.unit !== unit) throw new Error(`${model}: ${name} unit drifted: ${row.unit}, expected ${unit}`);
}

export const METRONOME_CATALOG_CASE_COUNT = 18; // 4 GLOBAL rows + 2 CONTROLLERS rows per model, 3 models

export function runMetronomeCatalogTests(): void {
  for (const device of DEVICES) {
    expectRow(device.rows, 'GLOBAL_METRONOME', device.toggle, 'enum', 'Metronome', device.name);
    device.levels.forEach((pid, i) => {
      expectRow(device.rows, `GLOBAL_METLEVEL${i + 1}`, pid, 'numeric', LEVEL_LABELS[i]!, device.name);
    });
    expectControllersRow(device.rows, 'CONTROLLERS_TEMPO', 32, 'numeric', device.name);
    expectControllersRow(device.rows, 'CONTROLLERS_TEMPOTOUSE', 33, 'enum', device.name);
  }
}
