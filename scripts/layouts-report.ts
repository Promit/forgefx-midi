/**
 * Editor-layout report for one device / family / firmware / selector state.
 *
 * Dev-only tooling (never shipped, never served): it resolves a family's
 * editor layout the way the host does — the variant per the mirrored
 * `selectVariant`, the pages per `resolvePagesAt`, the per-control firmware
 * pruning — then runs the page-geometry resolver over each selected page and
 * prints the result as markdown, optionally with one SVG per page so the
 * maintainer can compare it against the real editor (FM3-Edit, Axe-Edit III, …).
 *
 * It uses the COMMITTED generated data only: no editor sources, no XML, no
 * device. Run with:
 *
 *   npx tsx scripts/layouts-report.ts --device fm3 --family DISTORT --fw 12.00 \
 *     --sel DISTORT_TYPE=0,DISTORT_EQTYPE=0 [--out <dir>] [--svg]
 *
 * `--device` is one of fm3 | fm9 | axe-fx-iii | am4; `--fw` defaults to the
 * newest firmware; each `--sel SYMBOL=value` is one selector's current ordinal
 * (a type value — `<FAMILY>_MODEL` / `<FAMILY>_TYPE` — picks the variant, the
 * others pick the page alternatives). Without `--out` the markdown goes to
 * stdout; `--svg` needs `--out` and writes one `<page-id>.svg` per page there.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EditorDeviceGeometry, EditorOccurrenceGeometry, EditorPageGeometry, EditorRect } from '../src/editorGeometry.js';
import { resolvePageGeometry } from '../src/editorGeometry.js';
import type { DeviceEditorLayouts, EditorLayoutControl, EditorLayoutPage } from '../src/editorLayouts.js';
import { AM4_LAYOUTS } from '../src/am4/editorLayouts.generated.js';
import { AXE3_LAYOUTS } from '../src/gen3/axe-fx-iii/layouts.generated.js';
import { FM3_LAYOUTS } from '../src/gen3/fm3/layouts.generated.js';
import { FM9_LAYOUTS } from '../src/gen3/fm9/layouts.generated.js';
import { AXE3_EDITOR_GEOMETRY } from '../src/gen3/axe-fx-iii/editorGeometry.generated.js';
import { FM3_EDITOR_GEOMETRY } from '../src/gen3/fm3/editorGeometry.generated.js';
import { FM9_EDITOR_GEOMETRY } from '../src/gen3/fm9/editorGeometry.generated.js';
import {
  NEWEST_FW,
  fwGateHolds,
  parseFwLevel,
  resolvePagesAt,
  selectVariant,
  typeValueOf,
  type SelectorValues,
} from './lib/selectPages.js';

/** The devices with committed editor layouts + geometry. */
export type ReportDevice = 'fm3' | 'fm9' | 'axe-fx-iii' | 'am4';

interface DeviceSource {
  label: string;
  layouts: DeviceEditorLayouts;
  /** Null for AM4: no editor metrics are generated for it, so pages resolve without geometry. */
  geometry: EditorDeviceGeometry | null;
  /** The host's per-family preferred-variant hint (AM4 only: its Amp block names the variant 'Amp'). */
  preferredVariant?: Readonly<Record<string, string>>;
}

const DEVICES: Readonly<Record<ReportDevice, DeviceSource>> = {
  fm3: { label: 'FM3', layouts: FM3_LAYOUTS, geometry: FM3_EDITOR_GEOMETRY },
  fm9: { label: 'FM9', layouts: FM9_LAYOUTS, geometry: FM9_EDITOR_GEOMETRY },
  'axe-fx-iii': { label: 'Axe-Fx III', layouts: AXE3_LAYOUTS, geometry: AXE3_EDITOR_GEOMETRY },
  am4: { label: 'AM4', layouts: AM4_LAYOUTS, geometry: null, preferredVariant: { DISTORT: 'Amp' } },
};

/** Everything the report prints for one selection. */
export interface ReportRequest {
  device: ReportDevice;
  /** Catalog family symbol (a key into the device's editor layouts). */
  family: string;
  /** Firmware "major.minor"; absent → the newest firmware. */
  fw?: string;
  /** Selector symbol → its current ordinal. */
  selectors?: Readonly<Record<string, number>>;
  /** Also render one SVG per page (returned, not written: the CLI writes them). */
  svg?: boolean;
}

/** The resolved selection plus its rendered outputs. */
export interface LayoutsReport {
  device: ReportDevice;
  deviceLabel: string;
  editor: string | null;
  editorVersion: string | null;
  family: string;
  editorName: string;
  revision: string | null;
  /** The firmware the selection was resolved at, as asked (a fallback to the newest is reported). */
  fw: number;
  /** The caller's firmware, whether or not the selection fell back to the newest. */
  requestedFw: number;
  variant: { name: string; value: string | null; fw?: { gtet?: string; lt?: string }; pinned: boolean };
  selectors: Array<[string, number]>;
  pages: EditorLayoutPage[];
  markdown: string;
  svgs: Array<{ id: string; svg: string }>;
}

/** Firmware level → "12.00" (newest → "newest"). */
function fwLabel(level: number): string {
  if (level === NEWEST_FW) return 'newest';
  return `${Math.floor(level / 1000)}.${String(level % 1000).padStart(2, '0')}`;
}

const dash = (value: unknown): string => (value === undefined || value === null || value === '' ? '-' : String(value));

const escapeCell = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

const rectText = (rect: EditorRect | null | undefined): string =>
  rect ? `${rect.x},${rect.y},${rect.w},${rect.h}` : '-';

const placements = (control: EditorLayoutControl): string => {
  const p = control.placement;
  if (!p) return '-';
  const parts: string[] = [];
  if (p.col != null) parts.push(`col=${p.col}`);
  if (p.offsetX != null) parts.push(`offsetX=${p.offsetX}`);
  if (p.offsetY != null) parts.push(`offsetY=${p.offsetY}`);
  if (p.positionExact != null) parts.push(`exact=${p.positionExact}`);
  return parts.length ? parts.join(' ') : '-';
};

/** Every control of a resolved page: row controls in row order, then page-level ones. */
export function controlsOf(page: EditorLayoutPage): EditorLayoutControl[] {
  return [...page.rows.flatMap((row) => row.controls), ...(page.pageControls ?? [])];
}

/** Grid line of the page summary, e.g. "x=305 y=22 dx=85 dy=210 (9 x 2)". */
function gridText(grid: EditorPageGeometry['parameters']): string {
  return `x=${grid.x} y=${grid.y} dx=${grid.dx} dy=${grid.dy} (${grid.cols} x ${grid.rows})`;
}

function pageSummary(page: EditorLayoutPage): string[] {
  const geometry = page.geometry;
  const template = page.template?.name;
  const lines = [
    `- id: \`${dash(page.id)}\`${page.pageNum === undefined ? '' : ` (page ${page.pageNum})`}`,
    `- layout: ${dash(page.layoutName)}; template: ${dash(template)}`,
    `- geometry: ${geometry?.status ?? 'none'}`,
    `- canvas: ${rectText(geometry?.canvas)}`,
    `- parameters: ${geometry ? gridText(geometry.parameters) : '-'}`,
  ];
  if (geometry?.mixer) {
    const divider = geometry.mixer.divider ? `; divider ${rectText(geometry.mixer.divider)}` : '';
    lines.push(`- mixer: ${gridText(geometry.mixer)}${divider}`);
  } else {
    lines.push('- mixer: -');
  }
  lines.push(`- side: ${rectText(geometry?.side)}`);
  lines.push(`- issues: ${geometry?.issues.length ?? 0}`);
  return lines;
}

/** The per-page markdown: a summary block and the occurrence table. */
function pageMarkdown(index: number, page: EditorLayoutPage): string {
  const out = [`## ${index + 1}. ${page.name}`, '', ...pageSummary(page), ''];
  out.push('| oid | label | paramName | rawWidget | placement | rect | how | region | issue |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const control of controlsOf(page)) {
    const geo: EditorOccurrenceGeometry | undefined = control.geo;
    out.push(
      '| ' +
        [
          escapeCell(dash(control.oid)),
          escapeCell(control.label),
          escapeCell(dash(control.paramName)),
          escapeCell(control.rawWidget),
          escapeCell(placements(control)),
          rectText(geo?.rect),
          dash(geo?.how),
          dash(geo?.region),
          dash(geo?.issue),
        ].join(' | ') +
        ' |',
    );
  }
  out.push('');
  return out.join('\n');
}

/** A variant firmware gate as header text: ", fw >= 8,00" / ", fw < 8,00". */
function variantFw(gate: { gtet?: string; lt?: string } | undefined): string {
  if (!gate) return '';
  if (gate.gtet && gate.lt) return `, fw ${gate.gtet}..<${gate.lt}`;
  if (gate.gtet) return `, fw >= ${gate.gtet}`;
  return `, fw < ${gate.lt}`;
}

/** The whole report as markdown. */
function reportMarkdown(report: Omit<LayoutsReport, 'markdown' | 'svgs'>): string {  const fwNote = report.fw === report.requestedFw ? '' : ` (fell back from ${fwLabel(report.requestedFw)})`;
  const lines = [
    `# Layouts report - ${report.deviceLabel} / ${report.family}`,
    '',
    '| field | value |',
    '| --- | --- |',
    `| device | ${report.device} (${report.deviceLabel}) |`,
    `| editor | ${report.editor ?? 'n/a'}${report.editorVersion ? ` ${report.editorVersion}` : ''} |`,
    `| family | ${report.family} (${report.editorName}) |`,
    `| family revision | ${dash(report.revision)} |`,
    `| firmware | ${fwLabel(report.fw)}${fwNote} |`,
    `| selectors | ${report.selectors.length ? report.selectors.map(([k, v]) => `${k}=${v}`).join(', ') : '-'} |`,
    `| variant | ${report.variant.name} (value: ${dash(report.variant.value)}${variantFw(report.variant.fw)}${report.variant.pinned ? ', pinned' : ''}) |`,
    `| pages | ${report.pages.length} |`,
    '',
  ];
  for (const [index, page] of report.pages.entries()) lines.push(pageMarkdown(index, page));
  return lines.join('\n');
}

/** XML-escape text for SVG. */
const xml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Region fill colours (plain named SVG colours; an issue highlights the rect). */
const REGION_FILL: Readonly<Record<EditorOccurrenceGeometry['region'], string>> = {
  parameters: 'lightsteelblue',
  mixer: 'lightgreen',
  page: 'lightgray',
  side: 'lightyellow',
};

/** The union of the canvas and every rect, with a margin, as "x y w h". */
function viewBoxOf(canvas: EditorRect, rects: readonly EditorRect[], margin = 12): string {
  let x1 = canvas.x - margin;
  let y1 = canvas.y - margin;
  let x2 = canvas.x + canvas.w + margin;
  let y2 = canvas.y + canvas.h + margin;
  for (const rect of rects) {
    x1 = Math.min(x1, rect.x - margin);
    y1 = Math.min(y1, rect.y - margin);
    x2 = Math.max(x2, rect.x + rect.w + margin);
    y2 = Math.max(y2, rect.y + rect.h + margin);
  }
  return `${x1} ${y1} ${x2 - x1} ${y2 - y1}`;
}

/**
 * One page as SVG: the canvas outline, the parameters and mixer region boxes,
 * and every occurrence rect (its label in small text). Region colours, a dashed
 * outline for `side` rects, and a highlight fill for rects with an issue.
 */
export function pageSvg(page: EditorLayoutPage): string {
  const geometry = page.geometry;
  const canvas = geometry?.canvas ?? { x: 0, y: 0, w: 1, h: 1 };
  const occurrences = controlsOf(page).filter((c) => c.geo?.rect != null);
  const rects = occurrences.map((c) => c.geo!.rect!);
  const shapes: string[] = [];
  shapes.push(
    `<rect x="${canvas.x}" y="${canvas.y}" width="${canvas.w}" height="${canvas.h}" fill="none" stroke="black" stroke-width="1"/>`,
  );
  if (geometry) {
    const gridBox = (grid: EditorPageGeometry['parameters']): EditorRect => ({
      x: grid.x,
      y: grid.y,
      // The grid's extent, clipped to the canvas: `rows * dy` includes the pitch past the last row.
      w: Math.min(grid.cols * grid.dx, canvas.x + canvas.w - grid.x),
      h: Math.min(grid.rows * grid.dy, canvas.y + canvas.h - grid.y),
    });
    if (geometry.parameters.cols > 0 && geometry.parameters.rows > 0) {
      const box = gridBox(geometry.parameters);
      shapes.push(`<rect ${boxAttrs(box)} fill="none" stroke="steelblue" stroke-dasharray="6 4"/>`);
      shapes.push(text(box.x + 4, box.y + 12, 'parameters', 'steelblue'));
    }
    if (geometry.mixer) {
      if (geometry.mixer.cols > 0 && geometry.mixer.rows > 0) {
        const box = gridBox(geometry.mixer);
        shapes.push(`<rect ${boxAttrs(box)} fill="none" stroke="seagreen" stroke-dasharray="6 4"/>`);
        shapes.push(text(box.x + 4, box.y + 12, 'mixer', 'seagreen'));
      }
      if (geometry.mixer.divider) {
        const d = geometry.mixer.divider;
        shapes.push(`<rect ${boxAttrs(d)} fill="none" stroke="seagreen" stroke-width="2"/>`);
      }
    }
  }
  // Occurrence rects, then their labels on top.
  const labels: string[] = [];
  for (const control of occurrences) {
    const geo = control.geo!;
    const rect = geo.rect!;
    const fill = geo.issue ? 'tomato' : REGION_FILL[geo.region];
    const dashed = geo.region === 'side' ? ' stroke-dasharray="4 3"' : '';
    shapes.push(`<rect ${boxAttrs(rect)} fill="${fill}" fill-opacity="0.75" stroke="black"${dashed}/>`);
    const name = control.paramName ?? (control.label || control.rawWidget);
    labels.push(text(rect.x + 2, rect.y + 11, `${name}${geo.issue ? ` [${geo.issue}]` : ''}`, 'black'));
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxOf(canvas, rects)}" font-family="monospace">`,
    `<title>${xml(`${page.name} - ${page.id ?? ''}`)}</title>`,
    ...shapes,
    ...labels,
    '</svg>',
    '',
  ].join('\n');
}

function boxAttrs(rect: EditorRect): string {
  return `x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}"`;
}

function text(x: number, y: number, value: string, fill: string): string {
  return `<text x="${x}" y="${y}" font-size="8" fill="${fill}">${xml(value)}</text>`;
}

/** A page id as a file name: everything outside `[A-Za-z0-9._-]` becomes one dash. */
export function pageFileStem(page: EditorLayoutPage, index: number): string {
  const raw = page.id ?? `${index + 1}-${page.name}`;
  return raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || `page-${index + 1}`;
}

/**
 * Resolve one selection and render it. Throws on an unknown device/family or a
 * family without variants; everything else (a firmware fallback, an unknown
 * widget) is reported in the output.
 */
export function buildReport(request: ReportRequest): LayoutsReport {
  const source = DEVICES[request.device];
  if (!source) throw new Error(`unknown device "${request.device}" (expected ${Object.keys(DEVICES).join(' | ')})`);
  const block = source.layouts[request.family];
  if (!block) {
    const families = Object.keys(source.layouts).sort();
    throw new Error(`${source.label} has no layout for family "${request.family}" (families: ${families.join(', ')})`);
  }
  const selectors: Record<string, number> = { ...request.selectors };
  const selectorsOf: SelectorValues = (name) => selectors[name];
  const typeValue = typeValueOf(request.family, selectors);
  const requestedFw = parseFwLevel(request.fw);
  const variant = selectVariant(block, typeValue, selectorsOf, requestedFw, source.preferredVariant?.[request.family]);
  if (!variant) throw new Error(`${request.family}: no variant to select`);

  // The host resolves a known firmware that has no variant at the newest level instead; its pages follow.
  let fw = requestedFw;
  if (fw !== NEWEST_FW && !(fwGateHolds(variant.fw, fw) && variant.pages.some((p) => fwGateHolds(p.fw, fw)))) fw = NEWEST_FW;

  const pages = resolvePagesAt(variant.pages, typeValue, selectorsOf, fw).map((page) =>
    resolvePageGeometry(page, source.geometry),
  );
  const head: Omit<LayoutsReport, 'markdown' | 'svgs'> = {
    device: request.device,
    deviceLabel: source.label,
    editor: source.geometry?.editor ?? null,
    editorVersion: source.geometry?.editorVersion ?? null,
    family: block.family,
    editorName: block.editorName,
    revision: block.revision ?? null,
    fw,
    requestedFw,
    variant: {
      name: variant.name,
      value: variant.value,
      ...(variant.fw ? { fw: variant.fw } : {}),
      pinned: variant.pinned === true,
    },
    selectors: Object.entries(selectors).sort(([a], [b]) => a.localeCompare(b)),
    pages,
  };
  return {
    ...head,
    markdown: reportMarkdown(head),
    svgs: request.svg ? pages.map((page, index) => ({ id: pageFileStem(page, index), svg: pageSvg(page) })) : [],
  };
}

interface CliOptions {
  device: ReportDevice;
  family: string;
  fw?: string;
  selectors: Record<string, number>;
  out?: string;
  svg: boolean;
}

/** Parse `--device`, `--family`, `--fw`, `--sel`, `--out`, `--svg`. Throws on a malformed argument. */
export function parseArgs(argv: readonly string[]): CliOptions {
  let device: string | undefined;
  let family: string | undefined;
  let fw: string | undefined;
  let out: string | undefined;
  let svg = false;
  const selectors: Record<string, number> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--device') device = value();
    else if (arg === '--family') family = value();
    else if (arg === '--fw') fw = value();
    else if (arg === '--out') out = value();
    else if (arg === '--svg') svg = true;
    else if (arg === '--sel') {
      const text = value();
      for (const pair of text.split(',').map((s) => s.trim()).filter((s) => s !== '')) {
        const eq = pair.indexOf('=');
        if (eq <= 0) throw new Error(`--sel entry "${pair}" is not SYMBOL=value`);
        const symbol = pair.slice(0, eq).trim();
        const ordinal = Number(pair.slice(eq + 1).trim());
        if (!Number.isInteger(ordinal) || ordinal < 0) throw new Error(`--sel ${symbol}: "${pair.slice(eq + 1)}" is not a non-negative integer`);
        selectors[symbol] = ordinal;
      }
    } else if (arg === '--help' || arg === '-h') {
      throw new Error('usage: layouts-report.ts --device fm3|fm9|axe-fx-iii|am4 --family FAMILY [--fw 12.00] [--sel SYMBOL=value,...] [--out <dir>] [--svg]');
    } else throw new Error(`unknown argument "${arg}"`);
  }
  if (!device) throw new Error('--device is required (fm3 | fm9 | axe-fx-iii | am4)');
  if (!(device in DEVICES)) throw new Error(`unknown device "${device}" (expected ${Object.keys(DEVICES).join(' | ')})`);
  if (!family) throw new Error('--family is required (a catalog family symbol)');
  if (svg && !out) throw new Error('--svg needs --out <dir>');
  return { device: device as ReportDevice, family, ...(fw !== undefined ? { fw } : {}), selectors, ...(out !== undefined ? { out } : {}), svg };
}

/** CLI entry: build, print (or write) the markdown, then the SVGs when asked. */
export function main(argv: readonly string[]): number {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (e) {
    console.error(`layouts-report: ${(e as Error).message}`);
    return 2;
  }
  let report: LayoutsReport;
  try {
    report = buildReport({ device: options.device, family: options.family, fw: options.fw, selectors: options.selectors, svg: options.svg });
  } catch (e) {
    console.error(`layouts-report: ${(e as Error).message}`);
    return 1;
  }
  if (!options.out) {
    process.stdout.write(report.markdown);
    return 0;
  }
  mkdirSync(options.out, { recursive: true });
  const file = join(options.out, 'report.md');
  writeFileSync(file, report.markdown, 'utf8');
  const written = report.svgs.map(({ id, svg }) => {
    const target = join(options.out!, `${id}.svg`);
    writeFileSync(target, svg, 'utf8');
    return target;
  });
  console.log(`wrote ${file}`);
  for (const target of written) console.log(`wrote ${target}`);
  return 0;
}

// Direct invocation (`tsx scripts/layouts-report.ts …`), not an import from a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
