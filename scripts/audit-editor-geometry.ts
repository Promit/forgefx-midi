/**
 * WP10 Stage 1: editor-geometry audit (dev only, read-only).
 *
 * Reads the editor config tree from FORGEFX_MIDI_EDITOR_XML_ROOT and reports
 * per device: config discovery, widget footprints, the H1 offset rule, the H2
 * implicit-column rule, structural counts and the FM3 full-extraction diff.
 * Every path is printed relative to the root. Nothing is written into the repo.
 *
 * Run: npx tsx scripts/audit-editor-geometry.ts [--out <dir>]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  am4Catalog,
  buildPages,
  deriveFamily,
  directWidgetPx,
  discoverDevices,
  findAll,
  findBlockLayouts,
  fwFrom,
  gen3Catalog,
  intAttr,
  ownPrefixMode,
  parseAmpLayouts,
  parseBlockLayout,
  parseComponents,
  parseXml,
  widgetPx,
  MODEL_TO_DEVICE,
  type BuildOptions,
  type EditorMetrics,
  type ParamCatalog,
  type PageLayoutDef,
  type XmlNode,
} from './gen-editor-layouts.js';
import type {
  DeviceEditorLayouts,
  EditorFwRange,
  EditorLayoutControl,
  EditorLayoutPage,
} from '../src/editorLayouts.js';
import { FM3_LAYOUTS } from '../src/gen3/fm3/layouts.generated.js';

const FIXED_BTNS = new Set(['btnBypass', 'btnIgnoreScene', 'btnKillDry']);
/** H1 offsetX rules: A accumulate, B own offset only, C set-and-carry (the review's candidate). */
type H1Rule = 'A' | 'B' | 'C';
const MODEL_ORDER = ['17', '18', '16', '21'];

// --------------------------------------------------------------------------
// Types.
// --------------------------------------------------------------------------
interface Rect { x: number; y: number; w: number; h: number }

interface Candidate {
  model: string;
  configName: string;
  dirAbs: string;
  dirRel: string;
  files: string[];
  ampVersion: number;
}

/** Report shape: the absolute directory stays internal. */
type CandidateReport = Omit<Candidate, 'dirAbs'>;

interface ControlAudit {
  c: EditorLayoutControl;
  a: Record<string, string>;
  conditional: boolean;
}

interface RowAudit {
  index: number;
  section: 'parameters' | 'mixer';
  controls: ControlAudit[];
}

interface PageAudit {
  family: string;
  editorName: string;
  variantName: string;
  variantValue: string | null;
  origin: 'block' | 'amp';
  page: EditorLayoutPage;
  rows: RowAudit[];
}

interface ResolvedControl {
  control: ControlAudit;
  mode: 'exact' | 'fixed' | 'column';
  col?: number;
  x: number;
  y: number;
  rect: Rect | null;
  footprintKnown: boolean;
  spacer: boolean;
}

interface RowScore {
  resolved: ResolvedControl[];
  /** Column-control pairs only: the rects H1/H2 can move. Exact/fixed decorations may legitimately overlay. */
  overlaps: number;
  /** Every non-spacer pair, decorations included. */
  overlapsAll: number;
}

/** Overlap counts of one offsetX rule over ALL rendered rects of every page (cross-region pairs included). */
interface OverlapRuleReport {
  within: number;
  cross: number;
  total: number;
  examples: Array<{ family: string; variant: string; page: string; a: string; ra: Rect; b: string; rb: Rect; cross: boolean }>;
}

interface DeviceReport {
  key: string;
  label: string;
  model: string;
  currentPick: string | null;
  t13Pick: string | null;
  candidates: CandidateReport[];
  metrics: boolean;
  canvas: Rect | null;
  mixerDivider: Rect | null;
  pageLayouts: Array<{ name: string; def: PageLayoutDef }>;
  widgetDisagreements: Array<{ name: string; current: { w: number; h: number }; direct: { w: number; h: number } }>;
  nestedOnlyTokens: string[];
  directOnlyTokens: string[];
  /** Direct `GenericControls` children whose px size comes from a nested composite child (e.g. the `btn` widget). */
  inheritedWidgets: string[];
  missingTokens: Array<{ token: string; uses: number; current: { w: number; h: number } | null }>;
  h1: {
    labels: number;
    labelsApplicable: number;
    labelHitsA: number;
    labelHitsB: number;
    labelHitsA3: number;
    labelHitsB3: number;
    overlapsA: number;
    overlapsB: number;
    overlapsAllA: number;
    overlapsAllB: number;
    rowsAffected: number;
    rowsCompared: number;
    pagesWithoutTemplate: number;
    pagesWithMixerSectionWithoutRegion: number;
    examples: Array<{ family: string; variant: string; page: string; row: number; labels: string[]; xA: number; xB: number }>;
    labelMisses: Array<{ family: string; variant: string; page: string; row: number; label: string; x: number; nearby: number[] }>;
    overlapExamples: Array<{ family: string; variant: string; page: string; row: number; a: string; ra: Rect; b: string; rb: Rect }>;
    planExample: { label: string; labelX: number; control: string; xA: number; xB: number; following: Array<{ label: string; xA: number; xB: number }> } | null;
  };
  h2: {
    implicitRows: number;
    diffRows: number;
    overlapsA: number;
    overlapsB: number;
    examples: Array<{ family: string; variant: string; page: string; row: number; controls: Array<{ label: string; xA: number; xB: number }> }>;
  };
  conditional: {
    afterColumnConditional: number;
    afterAnyConditional: number;
    selfGated: number;
    selfGatedAny: number;
    implicitControls: number;
    controls: number;
    gatedControls: number;
    rows: number;
    families: string[];
  };
  structure: {
    emptyRows: number;
    exactWithOffset: number;
    btnCounts: Record<string, number>;
    btnExact: number;
    fixedAnchor: { present: number; missing: number; applicable: boolean; missingExamples: Array<{ family: string; variant: string; page: string; template: string; token: string }> };
    outsideCanvas: number;
    outsideDialogRects: number;
    outsideExamples: Array<{ family: string; variant: string; page: string; control: string; rect: Rect }>;
    h0: { labels: number; labelsOnColumn: number; labelsNearColumn: number; graphs: number; graphsOnColumn: number; graphsNearColumn: number };
  };
  overlapRules: Record<'A' | 'C', OverlapRuleReport>;
  pitchOverlaps: Array<{ variant: string; page: string; aCross: number; cCross: number; aTotal: number; cTotal: number; pairsA: Array<{ a: string; b: string; ra: Rect; rb: Rect; cross: boolean }>; pairsC: Array<{ a: string; b: string; ra: Rect; rb: Rect; cross: boolean }> }>;
  notes: string[];
}

interface Fm3Diff {
  familiesOnlyBase: string[];
  familiesOnlyExtraction: string[];
  variantsOnlyBase: Array<{ family: string; variant: string }>;
  variantsOnlyExtraction: Array<{ family: string; variant: string }>;
  variantsPageOrderDiff: Array<{ family: string; variant: string; base: string[]; extraction: string[] }>;
  pagesOnlyBase: Array<{ family: string; variant: string; page: string }>;
  pagesOnlyExtraction: Array<{ family: string; variant: string; page: string }>;
  rowMultisetPages: Array<{ family: string; variant: string; page: string; missing: string[]; extra: string[] }>;
  pageControlsPages: Array<{ family: string; variant: string; page: string; missing: string[]; extra: string[]; baseLacks: boolean }>;
  counts: Record<string, number>;
}

// --------------------------------------------------------------------------
// Small helpers.
// --------------------------------------------------------------------------
const rel = (root: string, p: string): string => relative(root, p).replace(/\\/g, '/');
const pct = (n: number, d: number): string => (d ? `${((n / d) * 100).toFixed(1)}%` : 'n/a');
const anchor = (s: string | undefined): { x: number; y: number } | null => {
  if (!s) return null;
  const p = s.split(',').map((t) => t.trim());
  const x = intAttr(p[0]);
  const y = intAttr(p[1]);
  return x !== undefined && y !== undefined ? { x, y } : null;
};
const boundsRect = (a: Record<string, string>): Rect | null => {
  const b = (a.bounds ?? '').split(',').map((t) => t.trim());
  if (b.length !== 4) return null;
  const x = intAttr(b[0]);
  const y = intAttr(b[1]);
  const w = intAttr(b[2]);
  const h = intAttr(b[3]);
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined ? { x, y, w, h } : null;
};
const labelOf = (c: EditorLayoutControl): string => c.label || (c.widget === 'spacer' ? '(spacer)' : '∅');
const hasConditional = (a: Record<string, string>): boolean =>
  a.version_gtet !== undefined || a.version_lt !== undefined || Object.keys(a).some((k) => k.startsWith('controllingParam'));

const rectsOverlap = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Boundary between page audit and its source row indices: mind the empty rows that buildPages drops. */
function pageNodeKept(node: XmlNode): boolean {
  const hasRow = node.children.some(
    (s) => (s.tag === 'Parameters' || s.tag === 'Mixer') && s.children.some((r) => r.tag === 'Row' && r.children.some((c) => c.tag === 'EditorControl')),
  );
  const pageControls = node.children.filter((c) => c.tag === 'EditorControl');
  return hasRow || pageControls.some((c) => c.attrs.parameterName !== undefined);
}

/** Source row indices (empty rows included) for the rows buildPages keeps, in order. */
function sourceRowMeta(pageNode: XmlNode): RowAudit[] {
  const out: RowAudit[] = [];
  for (const section of pageNode.children) {
    const sectionName = section.tag === 'Parameters' ? 'parameters' : section.tag === 'Mixer' ? 'mixer' : null;
    if (!sectionName) continue;
    let index = -1;
    for (const rowNode of section.children) {
      if (rowNode.tag !== 'Row') continue;
      index++;
      const controls = rowNode.children.filter((c) => c.tag === 'EditorControl');
      if (!controls.length) continue;
      out.push({
        index,
        section: sectionName,
        controls: controls.map((n) => ({ a: n.attrs, conditional: hasConditional(n.attrs), c: null as unknown as EditorLayoutControl })),
      });
    }
  }
  return out;
}

function colCountOf(a: Record<string, string>): number | undefined {
  return intAttr(a.sectionLabel_col_count) ?? undefined;
}
function pixelCountOf(a: Record<string, string>): number | undefined {
  return intAttr(a.sectionLabel_pixel_count) ?? undefined;
}
function placementKey(c: EditorLayoutControl): string {
  const p = c.placement;
  if (!p) return '';
  return [p.positionExact ?? '', p.col ?? '', p.offsetX ?? '', p.offsetY ?? ''].join('|');
}
function fwKey(fw: EditorFwRange | undefined): string {
  return fw ? `${fw.gtet ?? ''}..${fw.lt ?? ''}` : '';
}
function controlSig(c: EditorLayoutControl): string {
  return JSON.stringify([c.paramName, c.rawWidget, placementKey(c), fwKey(c.fw)]);
}
function multiset(controls: readonly EditorLayoutControl[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of controls) {
    const k = controlSig(c);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}
function multisetDiff(a: Map<string, number>, b: Map<string, number>): { missing: string[]; extra: string[] } {
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [k, n] of a) {
    const d = n - (b.get(k) ?? 0);
    for (let i = 0; i < d; i++) missing.push(k);
  }
  for (const [k, n] of b) {
    const d = n - (a.get(k) ?? 0);
    for (let i = 0; i < d; i++) extra.push(k);
  }
  return { missing, extra };
}
function shortSig(s: string): string {
  try {
    const [param, raw, placement, fw] = JSON.parse(s) as [string | null, string, string, string];
    return `${param ?? '∅'}/${raw}${placement ? ` @${placement}` : ''}${fw && fw !== '..' ? ` fw=${fw}` : ''}`;
  } catch {
    return s;
  }
}

// --------------------------------------------------------------------------
// Discovery.
// --------------------------------------------------------------------------
function readCandidate(root: string, bl: string): Candidate {
  const node = parseXml(readFileSync(bl, 'utf8'));
  const dev = findAll(node, 'Device')[0];
  const config = findAll(node, 'CONFIG')[0] ?? node;
  const dirAbs = dirname(bl);
  const files = readdirSync(dirAbs).filter((f) => f.endsWith('.xml')).sort();
  let ampVersion = -1;
  for (const f of files) {
    const m = /^__amp_layout_v(\d+)p(\d+)\.xml$/.exec(f);
    if (m) ampVersion = Math.max(ampVersion, Number(m[1]) * 100 + Number(m[2]));
  }
  return {
    model: dev?.attrs.model ?? '?',
    configName: config.attrs.name ?? '',
    dirAbs,
    dirRel: rel(root, dirAbs),
    files,
    ampVersion,
  };
}

/** T13: per model the candidate with the highest `__amp_layout_vNNpMM`; discovery order breaks ties. */
function pickT13(candidates: Candidate[]): Candidate | null {
  let best: Candidate | null = null;
  for (const c of candidates) if (!best || c.ampVersion > best.ampVersion) best = c;
  return best;
}

// --------------------------------------------------------------------------
// Device loading.
// --------------------------------------------------------------------------
interface LoadedDevice {
  report: DeviceReport;
  layouts: DeviceEditorLayouts;
  pages: PageAudit[];
  chosen: Candidate;
  direct: { names: Set<string>; sizes: Map<string, { w: number; h: number }>; inherited: string[] };
}

function buildDirectWidgets(root: XmlNode): LoadedDevice['direct'] {
  const names = new Set<string>();
  const sizes = new Map<string, { w: number; h: number }>();
  const inherited: string[] = [];
  for (const gc of findAll(root, 'GenericControls')) {
    for (const w of gc.children) {
      if (w.tag !== 'Widget') continue;
      const name = w.attrs.name;
      if (!name) continue;
      names.add(name);
      if (sizes.has(name)) continue;
      const px = directWidgetPx(w);
      if (!px) continue;
      sizes.set(name, px);
      if (!widgetPx(w.attrs)) inherited.push(name);
    }
  }
  return { names, sizes, inherited };
}

function catalogFor(key: string): Promise<ParamCatalog> {
  if (key === 'am4') return am4Catalog();
  if (key === 'fm9') return gen3Catalog('../src/gen3/fm9/params.js', 'FM9_PARAMS');
  if (key === 'fm3') return gen3Catalog('../src/gen3/fm3/params.js', 'FM3_PARAMS');
  return gen3Catalog('../src/gen3/axe-fx-iii/params.js', 'PARAMS');
}

function collectBlockPages(
  blockRoot: XmlNode,
  resolve: (name: string, hint: string) => { paramId: number | null; family: string | null },
  knownFamilies: ReadonlySet<string>,
  skipAmp: boolean,
  opts: BuildOptions,
): PageAudit[] {
  const out: PageAudit[] = [];
  for (const ecs of findAll(blockRoot, 'EditorControls')) {
    const editorName = ecs.attrs.name ?? '';
    if (skipAmp && editorName === 'Amp') continue;
    const group = ecs.children.find((c) => c.tag === 'EffectVariants');
    if (!group) continue;
    const componentFamily = deriveFamily(editorName, ecs);
    for (const vn of group.children.filter((c) => c.tag === 'EffectVariant')) {
      const own = ownPrefixMode(vn);
      const family = own !== null && knownFamilies.has(own) ? own : componentFamily;
      const built = buildPages(vn, resolve, editorName, family, opts);
      const kept = vn.children.filter((c) => c.tag === 'Page' && pageNodeKept(c));
      if (kept.length !== built.length) throw new Error(`page alignment: ${editorName} '${vn.attrs.name ?? ''}' ${built.length} built vs ${kept.length} kept`);
      built.forEach((page, i) => {
        const meta = sourceRowMeta(kept[i]);
        if (meta.length !== page.rows.length) throw new Error(`row alignment: ${editorName} '${page.name}' ${page.rows.length} rows vs ${meta.length} kept`);
        const rows: RowAudit[] = page.rows.map((r, ri) => ({
          index: meta[ri].index,
          section: meta[ri].section,
          controls: r.controls.map((c, ci) => ({ c, a: meta[ri].controls[ci].a, conditional: meta[ri].controls[ci].conditional })),
        }));
        out.push({
          family,
          editorName,
          variantName: vn.attrs.name ?? '',
          variantValue: vn.attrs.value !== undefined && vn.attrs.value !== '' ? vn.attrs.value : null,
          origin: 'block',
          page,
          rows,
        });
      });
    }
  }
  return out;
}

function collectAmpPages(
  file: string,
  resolve: (name: string, hint: string) => { paramId: number | null; family: string | null },
  opts: BuildOptions,
): PageAudit[] {
  const root = parseXml(readFileSync(file, 'utf8'));
  const ecs = findAll(root, 'EditorControls').find((e) => e.attrs.name === 'Amp');
  if (!ecs) return [];
  const group = ecs.children.find((c) => c.tag === 'EffectVariants');
  if (!group) return [];
  const out: PageAudit[] = [];
  for (const vn of group.children.filter((c) => c.tag === 'EffectVariant')) {
    const built = buildPages(vn, resolve, 'Amp', 'DISTORT', opts);
    const kept = vn.children.filter((c) => c.tag === 'Page' && pageNodeKept(c));
    if (kept.length !== built.length) throw new Error(`amp page alignment in ${file}`);
    built.forEach((page, i) => {
      const meta = sourceRowMeta(kept[i]);
      if (meta.length !== page.rows.length) throw new Error(`amp row alignment: ${page.name} in ${file}`);
      const rows: RowAudit[] = page.rows.map((r, ri) => ({
        index: meta[ri].index,
        section: meta[ri].section,
        controls: r.controls.map((c, ci) => ({ c, a: meta[ri].controls[ci].a, conditional: meta[ri].controls[ci].conditional })),
      }));
      out.push({
        family: 'DISTORT',
        editorName: 'Amp',
        variantName: vn.attrs.name ?? '',
        variantValue: vn.attrs.value !== undefined && vn.attrs.value !== '' ? vn.attrs.value : null,
        origin: 'amp',
        page,
        rows,
      });
    });
  }
  return out;
}

function countEmptyRowsInFile(file: string): number {
  const root = parseXml(readFileSync(file, 'utf8'));
  return findAll(root, 'Row').filter((r) => !r.children.some((c) => c.tag === 'EditorControl')).length;
}

async function loadDevice(root: string, candidates: Candidate[], model: string): Promise<LoadedDevice> {
  const dev = MODEL_TO_DEVICE[model];
  const current = discoverDevices(root).find((d) => d.model === model);
  const t13 = pickT13(candidates);
  const chosen = t13 ?? candidates[0];
  if (!chosen) throw new Error(`no candidate for model ${model}`);

  const compFile = join(chosen.dirAbs, '__components.xml');
  const compRoot = existsSync(compFile) ? parseXml(readFileSync(compFile, 'utf8')) : null;
  const metrics = compRoot ? parseComponents(compRoot) : undefined;
  const direct = compRoot ? buildDirectWidgets(compRoot) : { names: new Set<string>(), sizes: new Map<string, { w: number; h: number }>(), inherited: [] };
  const skin = compRoot ? findAll(compRoot, 'EffectEditorSkin')[0] : undefined;
  const skinWidget = (name: string): Record<string, string> | undefined =>
    skin ? findAll(skin, 'Widget').find((w) => w.attrs.name === name)?.attrs : undefined;
  const canvas = compRoot ? boundsRect(skinWidget('param_field_stroke') ?? {}) : null;
  const mixerDivider = compRoot ? boundsRect(skinWidget('mixerDivider') ?? {}) : null;

  const catalog = await catalogFor(dev.key);
  const opts: BuildOptions = { ...(metrics ? { metrics } : {}) };
  const ampFiles = chosen.files
    .filter((f) => f.startsWith('__amp_layout') && f.endsWith('.xml'))
    .map((f) => join(chosen.dirAbs, f));
  const blFile = join(chosen.dirAbs, '__block_layout.xml');
  const blRoot = parseXml(readFileSync(blFile, 'utf8'));
  const map = parseBlockLayout(blRoot, catalog.resolve, ampFiles.length > 0, catalog.families, opts);
  if (ampFiles.length) {
    const amp = parseAmpLayouts(ampFiles, catalog.resolve, dev.ceiling, opts);
    if (amp) map.set('DISTORT', amp);
  }
  const layouts: DeviceEditorLayouts = {};
  for (const k of [...map.keys()].sort()) layouts[k] = map.get(k)!;

  const pages: PageAudit[] = [
    ...collectBlockPages(blRoot, catalog.resolve, catalog.families, ampFiles.length > 0, opts),
    ...ampFiles.flatMap((f) => collectAmpPages(f, catalog.resolve, opts)),
  ];

  // Widget footprint tables: current (first Widget anywhere) vs GenericControls direct children only.
  const directOnly: string[] = [];
  const disagreements: Array<{ name: string; current: { w: number; h: number }; direct: { w: number; h: number } }> = [];
  for (const [name, cur] of metrics?.widgets ?? []) {
    const d = direct.sizes.get(name);
    if (d) {
      if (d.w !== cur.w || d.h !== cur.h) disagreements.push({ name, current: cur, direct: d });
    } else if (!direct.names.has(name)) directOnly.push(name);
  }

  // rawWidget usage in the emitted layout (rows + page controls, amp included).
  const uses = new Map<string, number>();
  for (const block of Object.values(layouts)) {
    for (const v of block.variants) {
      for (const p of v.pages) {
        for (const c of [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])]) {
          if (c.rawWidget) uses.set(c.rawWidget, (uses.get(c.rawWidget) ?? 0) + 1);
        }
      }
    }
  }
  const missingTokens = [...uses.entries()]
    .filter(([t]) => !direct.names.has(t))
    .map(([token, n]) => ({ token, uses: n, current: metrics?.widgets.get(token) ?? null }))
    .sort((a, b) => b.uses - a.uses || a.token.localeCompare(b.token));

  const pageLayouts = [...(metrics?.pages ?? [])].map(([name, def]) => ({ name, def }));

  const notes: string[] = [];
  const labelNested = metrics?.widgets.get('label');
  if (labelNested && !direct.names.has('label')) {
    notes.push(`\`label\`: the current table resolves ${labelNested.w}×${labelNested.h} from a nested child; \`label\` is not a direct \`GenericControls\` child.`);
  }
  if (canvas) notes.push('Canvas read from `EffectEditorSkin` → `Widget@name="param_field_stroke"`.');
  else if (compRoot) {
    const names = skin ? findAll(skin, 'Widget').map((w) => w.attrs.name).filter(Boolean) : [];
    notes.push(`No \`param_field_stroke\` under \`EffectEditorSkin\`${names.length ? `; skin widgets: ${names.join(', ')}` : ' (no EffectEditorSkin)'}.`);
  }
  if (mixerDivider) notes.push('`mixerDivider` read from `EffectEditorSkin` → `Widget@name="mixerDivider"` (relative to mixerX).');
  let colCountAttrs = 0;
  let pixelCountAttrs = 0;
  let separatorAttrs = 0;
  for (const ec of findAll(blRoot, 'EditorControl')) {
    if (ec.attrs.sectionLabel_col_count !== undefined) colCountAttrs++;
    if (ec.attrs.sectionLabel_pixel_count !== undefined) pixelCountAttrs++;
    if (ec.attrs.seperator_height !== undefined) separatorAttrs++;
  }
  if (!direct.names.size) notes.push('No `GenericControls` in the config: the direct-child widget table is empty (AM4 has no PageLayout/GenericControls, as the plan states).');
  if (pageLayouts.some((p) => p.def.fixed)) notes.push('Fixed anchors read from `PageLayout@btnBypassPosition` / `btnIgnoreScenePosition` / `btnKillDryPosition`.');
  if (colCountAttrs) notes.push(`\`sectionLabel_col_count\` used by ${colCountAttrs} controls.`);
  if (pixelCountAttrs) notes.push(`\`sectionLabel_pixel_count\` used by ${pixelCountAttrs} controls.`);
  if (separatorAttrs) notes.push(`\`seperator_height\` used by ${separatorAttrs} controls.`);

  const report: DeviceReport = {
    key: dev.key,
    label: dev.label,
    model,
    currentPick: current?.xmlDir ? rel(root, current.xmlDir) : null,
    t13Pick: chosen.dirRel,
    candidates: candidates.map(({ dirAbs: _dirAbs, ...c }) => c),
    metrics: !!metrics,
    canvas,
    mixerDivider,
    pageLayouts,
    widgetDisagreements: disagreements,
    nestedOnlyTokens: directOnly.sort(),
    directOnlyTokens: [...direct.names].filter((n) => !(metrics?.widgets.has(n) ?? false)).sort(),
    inheritedWidgets: direct.inherited.sort(),
    missingTokens,
    h1: { labels: 0, labelsApplicable: 0, labelHitsA: 0, labelHitsB: 0, labelHitsA3: 0, labelHitsB3: 0, overlapsA: 0, overlapsB: 0, overlapsAllA: 0, overlapsAllB: 0, rowsAffected: 0, rowsCompared: 0, pagesWithoutTemplate: 0, pagesWithMixerSectionWithoutRegion: 0, examples: [], labelMisses: [], overlapExamples: [], planExample: null },
    h2: { implicitRows: 0, diffRows: 0, overlapsA: 0, overlapsB: 0, examples: [] },
    conditional: { afterColumnConditional: 0, afterAnyConditional: 0, selfGated: 0, selfGatedAny: 0, implicitControls: 0, controls: 0, gatedControls: 0, rows: 0, families: [] },
    structure: { emptyRows: 0, exactWithOffset: 0, btnCounts: {}, btnExact: 0, fixedAnchor: { present: 0, missing: 0, applicable: true, missingExamples: [] }, outsideCanvas: 0, outsideDialogRects: 0, outsideExamples: [], h0: { labels: 0, labelsOnColumn: 0, labelsNearColumn: 0, graphs: 0, graphsOnColumn: 0, graphsNearColumn: 0 } },
    overlapRules: {
      A: { within: 0, cross: 0, total: 0, examples: [] },
      C: { within: 0, cross: 0, total: 0, examples: [] },
    },
    pitchOverlaps: [],
    notes,
  };

  return { report, layouts, pages, chosen, direct };
}

// --------------------------------------------------------------------------
// Geometry resolution (H1 / H2).
// --------------------------------------------------------------------------
function footprintOf(control: ControlAudit, region: { dx: number; dy: number } | null, direct: Map<string, { w: number; h: number }>): { w: number; h: number } | null {
  const c = control.c;
  if (c.rawWidget === 'sectionLabel') {
    const cols = colCountOf(control.a);
    const px = pixelCountOf(control.a);
    const w = cols !== undefined && region ? cols * region.dx : px ?? direct.get('sectionLabel')?.w ?? 0;
    return { w, h: direct.get('sectionLabel')?.h ?? 20 };
  }
  if (c.widget === 'label' || c.rawWidget === 'labelSeperator') {
    const base = direct.get(c.rawWidget);
    const h = c.rawWidget === 'labelSeperator' ? intAttr(control.a.seperator_height) ?? base?.h ?? 0 : base?.h ?? 0;
    return { w: base?.w ?? 0, h };
  }
  return direct.get(c.rawWidget) ?? null;
}

function resolveRow(
  row: RowAudit,
  page: EditorLayoutPage,
  h1: H1Rule,
  h2: 'A' | 'B',
  direct: Map<string, { w: number; h: number }>,
): RowScore | null {
  const template = page.template;
  if (!template) return null;
  const region = row.section === 'mixer' ? template.mixer : template.parameters;
  if (!region) return null;

  const cols: Array<number | undefined> = [];
  let cursor = 0;
  let last = -1;
  for (const control of row.controls) {
    const c = control.c;
    const fixed = FIXED_BTNS.has(c.rawWidget);
    const exact = c.placement?.positionExact !== undefined;
    if (fixed || exact) {
      cols.push(undefined);
      continue;
    }
    const explicit = c.placement?.col;
    if (explicit !== undefined) {
      cols.push(explicit);
      last = explicit;
    } else {
      const col = h2 === 'A' ? cursor : last + 1;
      cols.push(col);
      last = col;
    }
    cursor++;
  }

  let cumulative = 0;
  let carry = 0;
  const resolved: ResolvedControl[] = row.controls.map((control, i) => {
    const c = control.c;
    const col = cols[i];
    const fixed = FIXED_BTNS.has(c.rawWidget);
    const exact = c.placement?.positionExact !== undefined;
    const fp = footprintOf(control, region, direct);
    const y = region.y + row.index * region.dy + (c.placement?.offsetY ?? 0);
    if (exact) {
      const p = anchor(c.placement?.positionExact);
      const rect = p && fp ? { x: p.x, y: p.y, w: fp.w, h: fp.h } : null;
      return { control, mode: 'exact', x: p?.x ?? region.x, y: p?.y ?? y, rect, footprintKnown: !!fp, spacer: false };
    }
    if (fixed) {
      const key = c.rawWidget === 'btnBypass' ? 'bypass' : c.rawWidget === 'btnIgnoreScene' ? 'sceneIgnore' : 'killDry';
      const p = anchor(page.fixed?.[key]) ?? anchor(c.placement?.positionExact);
      const rect = p && fp ? { x: p.x, y: p.y, w: fp.w, h: fp.h } : null;
      return { control, mode: 'fixed', x: p?.x ?? region.x, y: p?.y ?? y, rect, footprintKnown: !!fp, spacer: false };
    }
    const own = c.placement?.offsetX ?? 0;
    if (h1 === 'A') cumulative += own;
    else if (h1 === 'C' && c.placement?.offsetX !== undefined) carry = own;
    const offset = h1 === 'A' ? cumulative : h1 === 'C' ? carry : own;
    const x = region.x + (col ?? 0) * region.dx + offset;
    const rect = fp ? { x, y, w: fp.w, h: fp.h } : null;
    return { control, mode: 'column', col, x, y, rect, footprintKnown: !!fp, spacer: c.widget === 'spacer' };
  });

  let overlaps = 0;
  let overlapsAll = 0;
  for (let i = 0; i < resolved.length; i++) {
    const a = resolved[i].rect;
    if (!a || resolved[i].spacer) continue;
    for (let j = i + 1; j < resolved.length; j++) {
      const b = resolved[j].rect;
      if (!b || resolved[j].spacer) continue;
      if (!rectsOverlap(a, b)) continue;
      overlapsAll++;
      // Controls that cannot co-exist (firmware gate / controllingParam) are exclusive alternatives.
      if (resolved[i].control.conditional || resolved[j].control.conditional) continue;
      if (resolved[i].mode === 'column' && resolved[j].mode === 'column') overlaps++;
    }
  }
  return { resolved, overlaps, overlapsAll };
}

/**
 * Every RENDERED rect of one page under one offsetX rule, tagged with its region: knobs, toggles, sliders,
 * dropdowns, meters, graphs and buttons. Labels / separators / fixed chrome are excluded (they legitimately
 * sit over controls); conditional alternatives are dropped later, per pair.
 */
function pageRects(
  pageAudit: PageAudit,
  rule: H1Rule,
  direct: Map<string, { w: number; h: number }>,
): Array<{ region: 'parameters' | 'mixer'; rect: Rect; control: ControlAudit }> {
  if (!pageAudit.page.template) return [];
  const out: Array<{ region: 'parameters' | 'mixer'; rect: Rect; control: ControlAudit }> = [];
  for (const row of pageAudit.rows) {
    const score = resolveRow(row, pageAudit.page, rule, 'A', direct);
    if (!score) continue;
    for (const r of score.resolved) {
      if (!r.rect || r.spacer) continue;
      const w = r.control.c.widget;
      if (r.control.c.rawWidget === 'sectionLabel' || w === 'label' || w === 'separator' || w === 'fixedButton') continue;
      if (FIXED_BTNS.has(r.control.c.rawWidget)) continue;
      out.push({ region: row.section, rect: r.rect, control: r.control });
    }
  }
  return out;
}

/** Overlapping rendered pairs on one page under `rule`, within a region and across regions. */
function pageOverlaps(
  pageAudit: PageAudit,
  rule: H1Rule,
  direct: Map<string, { w: number; h: number }>,
): { within: number; cross: number; pairs: Array<{ a: string; b: string; ra: Rect; rb: Rect; cross: boolean }> } {
  const rects = pageRects(pageAudit, rule, direct);
  const out: { within: number; cross: number; pairs: Array<{ a: string; b: string; ra: Rect; rb: Rect; cross: boolean }> } = { within: 0, cross: 0, pairs: [] };
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      // Controls that cannot co-exist (firmware gate / controllingParam) are exclusive alternatives.
      if (a.control.conditional || b.control.conditional) continue;
      if (!rectsOverlap(a.rect, b.rect)) continue;
      const cross = a.region !== b.region;
      if (cross) out.cross++;
      else out.within++;
      out.pairs.push({ a: labelOf(a.control.c), b: labelOf(b.control.c), ra: a.rect, rb: b.rect, cross });
    }
  }
  return out;
}

/** Misses when either region is missing are counted, not scored. */
function scorePage(
  pageAudit: PageAudit,
  h1: H1Rule,
  h2: 'A' | 'B',
  direct: Map<string, { w: number; h: number }>,
): { scores: Array<RowScore | null>; labels: Array<{ row: number; x: number; colCount: number; label: string }> } {
  const scores: Array<RowScore | null> = [];
  const labels: Array<{ row: number; x: number; colCount: number; label: string }> = [];
  pageAudit.rows.forEach((row, ri) => {
    const score = resolveRow(row, pageAudit.page, h1, h2, direct);
    scores.push(score);
    if (!score) return;
    for (const r of score.resolved) {
      const cols = colCountOf(r.control.a);
      if (r.control.c.rawWidget === 'sectionLabel' && r.mode === 'exact' && cols !== undefined) {
        labels.push({ row: ri, x: r.x, colCount: cols, label: r.control.c.label });
      }
    }
  });
  return { scores, labels };
}

function labelHit(
  pageAudit: PageAudit,
  scores: Array<RowScore | null>,
  label: { row: number; x: number },
  tolerance = 2,
): { applicable: boolean; hit: boolean } {
  const labelSection = pageAudit.rows[label.row].section;
  let applicable = false;
  for (let r = label.row; r < pageAudit.rows.length; r++) {
    const row = pageAudit.rows[r];
    if (r > label.row && row.section !== labelSection) break;
    if (r > label.row && row.controls.some((c) => c.c.rawWidget === 'sectionLabel')) break;
    const score = scores[r];
    if (!score) continue;
    for (const c of score.resolved) {
      if (c.mode !== 'column' || c.spacer || !c.control.c.rawWidget) continue;
      applicable = true;
      if (Math.abs(c.x - label.x) <= tolerance) return { applicable: true, hit: true };
    }
  }
  return { applicable, hit: false };
}

function h1Examples(pageAudit: PageAudit, a: Array<RowScore | null>, b: Array<RowScore | null>) {
  const out: Array<{ family: string; variant: string; page: string; row: number; labels: string[]; xA: number; xB: number }> = [];
  a.forEach((sa, ri) => {
    const sb = b[ri];
    if (!sa || !sb) return;
    sa.resolved.forEach((ca, ci) => {
      const cb = sb.resolved[ci];
      if (ca.mode !== 'column' || ca.x === cb.x) return;
      out.push({
        family: pageAudit.family,
        variant: pageAudit.variantName,
        page: pageAudit.page.name,
        row: pageAudit.rows[ri].index,
        labels: [labelOf(ca.control.c)],
        xA: ca.x,
        xB: cb.x,
      });
    });
  });
  return out;
}

function h2Examples(pageAudit: PageAudit, a: Array<RowScore | null>, b: Array<RowScore | null>) {
  const out: Array<{ family: string; variant: string; page: string; row: number; controls: Array<{ label: string; xA: number; xB: number }> }> = [];
  a.forEach((sa, ri) => {
    const sb = b[ri];
    if (!sa || !sb) return;
    const diff: Array<{ label: string; xA: number; xB: number }> = [];
    sa.resolved.forEach((ca, ci) => {
      const cb = sb.resolved[ci];
      if (ca.mode === 'column' && ca.x !== cb.x) diff.push({ label: labelOf(ca.control.c), xA: ca.x, xB: cb.x });
    });
    if (diff.length) out.push({ family: pageAudit.family, variant: pageAudit.variantName, page: pageAudit.page.name, row: pageAudit.rows[ri].index, controls: diff });
  });
  return out;
}

// --------------------------------------------------------------------------
// Structure counts.
// --------------------------------------------------------------------------
function structureCounts(
  loaded: LoadedDevice,
  direct: Map<string, { w: number; h: number }>,
  winner: H1Rule,
  h2winner: 'A' | 'B',
): DeviceReport['structure'] {
  const s: DeviceReport['structure'] = { emptyRows: 0, exactWithOffset: 0, btnCounts: {}, btnExact: 0, fixedAnchor: { present: 0, missing: 0, applicable: loaded.report.pageLayouts.length > 0, missingExamples: [] }, outsideCanvas: 0, outsideDialogRects: 0, outsideExamples: [], h0: { labels: 0, labelsOnColumn: 0, labelsNearColumn: 0, graphs: 0, graphsOnColumn: 0, graphsNearColumn: 0 } };
  const canvas = loaded.report.canvas;

  for (const pageAudit of loaded.pages) {
    const tpl = pageAudit.page.template;
    pageAudit.rows.forEach((row) => {
      const region = row.section === 'mixer' ? tpl?.mixer : tpl?.parameters;
      for (const control of row.controls) {
        const c = control.c;
        const a = control.a;
        if (c.placement?.positionExact !== undefined && (c.placement.offsetX !== undefined || c.placement.offsetY !== undefined)) s.exactWithOffset++;
        if (c.rawWidget.startsWith('btn')) {
          s.btnCounts[c.rawWidget] = (s.btnCounts[c.rawWidget] ?? 0) + 1;
          if (c.placement?.positionExact !== undefined) s.btnExact++;
          if (FIXED_BTNS.has(c.rawWidget) && s.fixedAnchor.applicable) {
            const key = c.rawWidget === 'btnBypass' ? 'bypass' : c.rawWidget === 'btnIgnoreScene' ? 'sceneIgnore' : 'killDry';
            if (pageAudit.page.fixed?.[key]) s.fixedAnchor.present++;
            else {
              s.fixedAnchor.missing++;
              if (s.fixedAnchor.missingExamples.length < 10) {
                s.fixedAnchor.missingExamples.push({
                  family: pageAudit.family,
                  variant: pageAudit.variantName,
                  page: pageAudit.page.name,
                  template: pageAudit.page.template?.name ?? '—',
                  token: c.rawWidget,
                });
              }
            }
          }
        }
      }
      if (!region) return;
      const score = resolveRow(row, pageAudit.page, winner, h2winner, direct);
      if (!score) return;
      for (const r of score.resolved) {
        if (!r.rect || r.spacer) continue;
        const outside = !!canvas && (r.rect.x < canvas.x || r.rect.x + r.rect.w > canvas.x + canvas.w || r.rect.y < canvas.y || r.rect.y + r.rect.h > canvas.y + canvas.h);
        if (outside) {
          // Dialog templates (Modifier, Sequencer) have their own frame and are not on the editor canvas.
          if (/DIALOG/i.test(pageAudit.page.template?.name ?? '')) s.outsideDialogRects++;
          else {
            s.outsideCanvas++;
            if (s.outsideExamples.length < 10) {
              s.outsideExamples.push({ family: pageAudit.family, variant: pageAudit.variantName, page: pageAudit.page.name, control: `${labelOf(r.control.c)} (${r.control.c.rawWidget})`, rect: r.rect });
            }
          }
        }
        const c = r.control.c;
        if (c.placement?.positionExact === undefined) continue;
        if (c.widget === 'graph' || c.rawWidget === 'sectionLabel') {
          const rem = Math.abs(r.x - region.x) % region.dx;
          const onCol = r.x === region.x || rem === 0;
          const nearCol = r.x === region.x || Math.min(rem, region.dx - rem) <= 3;
          if (c.rawWidget === 'sectionLabel') {
            s.h0.labels++;
            if (onCol) s.h0.labelsOnColumn++;
            if (nearCol) s.h0.labelsNearColumn++;
          } else {
            s.h0.graphs++;
            if (onCol) s.h0.graphsOnColumn++;
            if (nearCol) s.h0.graphsNearColumn++;
          }
        }
      }
    });
  }
  return s;
}

// --------------------------------------------------------------------------
// FM3 diff.
// --------------------------------------------------------------------------
function variantKey(v: { name: string; value: string | null; selectorParamName?: string }): string {
  return JSON.stringify([v.name, v.value, v.selectorParamName ?? '']);
}
function variantLabel(key: string): string {
  const [name, value, selector] = JSON.parse(key) as [string, string | null, string];
  return `${name} | value=${value ?? 'null'} | selector=${selector || '—'}`;
}
function pageLabel(key: string): string {
  const [name, pageNum, gtet, lt] = JSON.parse(key) as [string, number | null, string, string];
  const gate = gtet || lt ? ` fw=${gtet || '…'}..${lt || '…'}` : '';
  return `${name}#${pageNum ?? '—'}${gate}`;
}
function pageKey(p: EditorLayoutPage): string {
  return JSON.stringify([p.name, p.pageNum ?? null, p.fw?.gtet ?? '', p.fw?.lt ?? '']);
}

function compareFm3(extraction: DeviceEditorLayouts): Fm3Diff {
  const base = FM3_LAYOUTS;
  const d: Fm3Diff = {
    familiesOnlyBase: [],
    familiesOnlyExtraction: [],
    variantsOnlyBase: [],
    variantsOnlyExtraction: [],
    variantsPageOrderDiff: [],
    pagesOnlyBase: [],
    pagesOnlyExtraction: [],
    rowMultisetPages: [],
    pageControlsPages: [],
    counts: {},
  };
  const baseFams = new Set(Object.keys(base));
  const extFams = new Set(Object.keys(extraction));
  d.familiesOnlyBase = [...baseFams].filter((f) => !extFams.has(f)).sort();
  d.familiesOnlyExtraction = [...extFams].filter((f) => !baseFams.has(f)).sort();

  for (const fam of [...baseFams].filter((f) => extFams.has(f)).sort()) {
    const bv = new Map(base[fam].variants.map((v) => [variantKey(v), v]));
    const ev = new Map(extraction[fam].variants.map((v) => [variantKey(v), v]));
    for (const [k, v] of bv) if (!ev.has(k)) d.variantsOnlyBase.push({ family: fam, variant: k });
    for (const [k] of ev) if (!bv.has(k)) d.variantsOnlyExtraction.push({ family: fam, variant: k });

    for (const [k, bvnt] of bv) {
      const evnt = ev.get(k);
      if (!evnt) continue;
      const bNames = bvnt.pages.map((p) => p.name);
      const eNames = evnt.pages.map((p) => p.name);
      if (JSON.stringify(bNames) !== JSON.stringify(eNames)) {
        d.variantsPageOrderDiff.push({ family: fam, variant: k, base: bNames, extraction: eNames });
      }
      // pair pages by identity, then in order
      const used = new Set<number>();
      const pairs: Array<{ b: EditorLayoutPage; e: EditorLayoutPage }> = [];
      for (const bp of bvnt.pages) {
        const idx = evnt.pages.findIndex((p, i) => !used.has(i) && pageKey(p) === pageKey(bp));
        if (idx >= 0) {
          used.add(idx);
          pairs.push({ b: bp, e: evnt.pages[idx] });
        } else {
          d.pagesOnlyBase.push({ family: fam, variant: k, page: pageKey(bp) });
        }
      }
      evnt.pages.forEach((ep, i) => {
        if (!used.has(i)) d.pagesOnlyExtraction.push({ family: fam, variant: k, page: pageKey(ep) });
      });
      for (const { b, e } of pairs) {
        const bm = multiset(b.rows.flatMap((r) => r.controls));
        const em = multiset(e.rows.flatMap((r) => r.controls));
        const diff = multisetDiff(bm, em);
        if (diff.missing.length || diff.extra.length) {
          d.rowMultisetPages.push({ family: fam, variant: k, page: pageKey(b), ...diff });
        }
        const bp = multiset(b.pageControls ?? []);
        const ep = multiset(e.pageControls ?? []);
        const pdiff = multisetDiff(bp, ep);
        if (pdiff.missing.length || pdiff.extra.length) {
          d.pageControlsPages.push({
            family: fam,
            variant: k,
            page: pageKey(b),
            ...pdiff,
            baseLacks: (b.pageControls?.length ?? 0) === 0 && (e.pageControls?.length ?? 0) > 0,
          });
        }
      }
    }
  }
  const totals = (l: DeviceEditorLayouts) => {
    let variants = 0, pages = 0, controls = 0;
    for (const b of Object.values(l)) for (const v of b.variants) { variants++; for (const p of v.pages) { pages++; controls += p.rows.reduce((n, r) => n + r.controls.length, 0) + (p.pageControls?.length ?? 0); } }
    return { families: Object.keys(l).length, variants, pages, controls };
  };
  const bt = totals(base);
  const et = totals(extraction);
  d.counts = {
    baseFamilies: bt.families,
    extractionFamilies: et.families,
    baseVariants: bt.variants,
    extractionVariants: et.variants,
    basePages: bt.pages,
    extractionPages: et.pages,
    baseControls: bt.controls,
    extractionControls: et.controls,
    familiesOnlyBase: d.familiesOnlyBase.length,
    familiesOnlyExtraction: d.familiesOnlyExtraction.length,
    variantsOnlyBase: d.variantsOnlyBase.length,
    variantsOnlyExtraction: d.variantsOnlyExtraction.length,
    variantsPageOrderDiff: d.variantsPageOrderDiff.length,
    pagesOnlyBase: d.pagesOnlyBase.length,
    pagesOnlyExtraction: d.pagesOnlyExtraction.length,
    rowMultisetPages: d.rowMultisetPages.length,
    pageControlsPages: d.pageControlsPages.length,
    pageControlsPagesBaseLacks: d.pageControlsPages.filter((p) => p.baseLacks).length,
  };
  return d;
}

// --------------------------------------------------------------------------
// Report assembly.
// --------------------------------------------------------------------------
function auditDevice(loaded: LoadedDevice): void {
  const { report, pages, chosen, direct } = loaded;

  // H1 scoring (implicit column fixed to H2-A).
  const h1a: Array<Array<RowScore | null>> = [];
  const h1b: Array<Array<RowScore | null>> = [];
  const labels: Array<{ pageAudit: PageAudit; row: number; x: number; label: string }> = [];
  let comparedRows = 0;
  for (const pageAudit of pages) {
    const sa = scorePage(pageAudit, 'A', 'A', direct.sizes);
    const sb = scorePage(pageAudit, 'B', 'A', direct.sizes);
    h1a.push(sa.scores);
    h1b.push(sb.scores);
    sa.scores.forEach((s) => { if (s) comparedRows++; });
    if (!pageAudit.page.template) report.h1.pagesWithoutTemplate++;
    if (pageAudit.page.template && !pageAudit.page.template.mixer && pageAudit.rows.some((r) => r.section === 'mixer')) report.h1.pagesWithMixerSectionWithoutRegion++;
    for (const label of sa.labels) labels.push({ pageAudit, ...label });
  }
  report.h1.labels = labels.length;
  report.h1.rowsCompared = comparedRows;
  for (const label of labels) {
    const idx = pages.indexOf(label.pageAudit);
    const ra = labelHit(label.pageAudit, h1a[idx], label);
    if (!ra.applicable) continue;
    report.h1.labelsApplicable++;
    if (ra.hit) report.h1.labelHitsA++;
    else if (report.h1.labelMisses.length < 20) {
      const score = h1a[idx][label.row];
      const nearby = score ? score.resolved.filter((r) => r.mode === 'column' && !r.spacer).map((r) => r.x) : [];
      report.h1.labelMisses.push({ family: label.pageAudit.family, variant: label.pageAudit.variantName, page: label.pageAudit.page.name, row: label.row, label: label.label, x: label.x, nearby });
    }
    if (labelHit(label.pageAudit, h1b[idx], label).hit) report.h1.labelHitsB++;
    if (labelHit(label.pageAudit, h1a[idx], label, 3).hit) report.h1.labelHitsA3++;
    if (labelHit(label.pageAudit, h1b[idx], label, 3).hit) report.h1.labelHitsB3++;
  }
  h1a.forEach((scores, i) => scores.forEach((s, ri) => {
    if (!s) return;
    report.h1.overlapsA += s.overlaps;
    report.h1.overlapsAllA += s.overlapsAll;
    if (report.h1.overlapExamples.length >= 12) return;
    for (let x = 0; x < s.resolved.length; x++) {
      const a = s.resolved[x];
      if (!a.rect || a.spacer || a.mode !== 'column') continue;
      for (let y = x + 1; y < s.resolved.length; y++) {
        const b = s.resolved[y];
        if (!b.rect || b.spacer || b.mode !== 'column' || !rectsOverlap(a.rect, b.rect)) continue;
        if (a.control.conditional || b.control.conditional) continue;
        if (report.h1.overlapExamples.length >= 12) break;
        report.h1.overlapExamples.push({
          family: pages[i].family,
          variant: pages[i].variantName,
          page: pages[i].page.name,
          row: pages[i].rows[ri]?.index ?? 0,
          a: `${labelOf(a.control.c)} (${a.control.c.rawWidget})`,
          ra: a.rect,
          b: `${labelOf(b.control.c)} (${b.control.c.rawWidget})`,
          rb: b.rect,
        });
      }
    }
  }));
  h1b.forEach((scores) => scores.forEach((s) => { if (s) { report.h1.overlapsB += s.overlaps; report.h1.overlapsAllB += s.overlapsAll; } }));
  h1a.forEach((a, i) => {
    const b = h1b[i];
    let affected = false;
    a.forEach((sa, ri) => {
      const sb = b[ri];
      if (!sa || !sb) return;
      if (sa.resolved.some((c, ci) => c.mode === 'column' && c.x !== sb.resolved[ci].x)) affected = true;
    });
    if (affected) report.h1.rowsAffected++;
  });
  for (const pageAudit of pages) {
    const i = pages.indexOf(pageAudit);
    for (const ex of h1Examples(pageAudit, h1a[i], h1b[i])) {
      if (report.h1.examples.length < 10) report.h1.examples.push(ex);
    }
  }
  // The plan's FM3 Global example: a col=3 offsetX=60 control under a 4-column sectionLabel at x=620.
  for (let i = 0; i < pages.length && !report.h1.planExample; i++) {
    const pageAudit = pages[i];
    const sa = h1a[i];
    pageAudit.rows.forEach((row, ri) => {
      const scoreA = sa[ri];
      if (!scoreA || report.h1.planExample) return;
      const label = scoreA.resolved.find((r) => r.control.c.rawWidget === 'sectionLabel' && r.control.c.label === 'EFFECT MIXING');
      const spill = scoreA.resolved.find((r) => r.control.c.label === 'Spillover' && r.control.c.placement?.col === 3 && r.control.c.placement?.offsetX === 60);
      if (!label || !spill) return;
      const scoreB = h1b[i][ri];
      if (!scoreB) return;
      const idx = scoreA.resolved.indexOf(spill);
      report.h1.planExample = {
        label: label.control.c.label,
        labelX: label.x,
        control: spill.control.c.label,
        xA: spill.x,
        xB: scoreB.resolved[idx].x,
        following: scoreA.resolved.slice(idx + 1, idx + 4).map((r, k) => ({ label: labelOf(r.control.c), xA: r.x, xB: scoreB.resolved[idx + 1 + k].x })),
      };
    });
  }

  // Rule C (set-and-carry) measurement: ALL rendered rects of every page, cross-region pairs included.
  for (const rule of ['A', 'C'] as const) {
    const acc = report.overlapRules[rule];
    for (const pageAudit of pages) {
      const o = pageOverlaps(pageAudit, rule, direct.sizes);
      acc.within += o.within;
      acc.cross += o.cross;
      for (const pair of o.pairs) {
        if (acc.examples.length >= 12) break;
        acc.examples.push({ family: pageAudit.family, variant: pageAudit.variantName, page: pageAudit.page.name, ...pair });
      }
    }
    acc.total = acc.within + acc.cross;
  }
  // The plan's two PITCH pages (template LAYOUT_MIXER3_XTRA) intrude into the mixer region under A.
  for (const pageAudit of pages) {
    if (pageAudit.family !== 'PITCH') continue;
    const a = pageOverlaps(pageAudit, 'A', direct.sizes);
    const c = pageOverlaps(pageAudit, 'C', direct.sizes);
    if (!a.cross && !c.cross) continue;
    report.pitchOverlaps.push({
      variant: pageAudit.variantName,
      page: pageAudit.page.name,
      aCross: a.cross,
      cCross: c.cross,
      aTotal: a.within + a.cross,
      cTotal: c.within + c.cross,
      pairsA: a.pairs.slice(0, 8),
      pairsC: c.pairs.slice(0, 8),
    });
  }
  report.notes.push(`H1/C overlap totals (all rendered page rects, cross-region included): A ${report.overlapRules.A.total}, C ${report.overlapRules.C.total}.`);

  // H2: offsets follow the H1 winner.
  const h1Winner: 'A' | 'B' = report.h1.overlapsA <= report.h1.overlapsB ? 'A' : 'B';
  const h2a: Array<Array<RowScore | null>> = [];
  const h2b: Array<Array<RowScore | null>> = [];
  for (const pageAudit of pages) {
    h2a.push(scorePage(pageAudit, h1Winner, 'A', direct.sizes).scores);
    h2b.push(scorePage(pageAudit, h1Winner, 'B', direct.sizes).scores);
  }
  h2a.forEach((scores, i) => {
    scores.forEach((sa, ri) => {
      if (!sa) return;
      const implicit = sa.resolved.some((r) => r.mode === 'column' && r.control.c.placement?.col === undefined);
      if (implicit) report.h2.implicitRows++;
      const sb = h2b[i][ri];
      if (sb && sa.resolved.some((r, ci) => r.mode === 'column' && r.x !== sb.resolved[ci].x)) report.h2.diffRows++;
      report.h2.overlapsA += sa.overlaps;
      if (sb) report.h2.overlapsB += sb.overlaps;
    });
  });
  for (const pageAudit of pages) {
    const i = pages.indexOf(pageAudit);
    for (const ex of h2Examples(pageAudit, h2a[i], h2b[i])) {
      if (report.h2.examples.length < 10) report.h2.examples.push(ex);
    }
  }
  report.notes.push(`H1 winner: ${h1Winner} (fewer overlap pairs)`);

  // Conditional cursor risk + structure counts.
  const fams = new Set<string>();
  for (const pageAudit of pages) {
    pageAudit.rows.forEach((row) => {
      let seenAny = false;
      let seenColumn = false;
      for (const control of row.controls) {
        const c = control.c;
        const isColumn = !FIXED_BTNS.has(c.rawWidget) && c.placement?.positionExact === undefined;
        const implicit = isColumn && c.placement?.col === undefined;
        if (implicit && seenColumn) { report.conditional.afterColumnConditional++; report.conditional.rows++; fams.add(pageAudit.family); }
        if (implicit && seenAny) { report.conditional.afterAnyConditional++; }
        report.conditional.controls++;
        if (control.conditional) report.conditional.gatedControls++;
        if (implicit) report.conditional.implicitControls++;
        if (implicit && control.conditional) report.conditional.selfGated++;
        if (c.placement?.positionExact === undefined && c.placement?.col === undefined && control.conditional) report.conditional.selfGatedAny++;
        if (control.conditional) {
          seenAny = true;
          if (isColumn) seenColumn = true;
        }
      }
    });
  }
  report.conditional.families = [...fams].sort();
  const h2Winner: 'A' | 'B' = report.h2.overlapsA <= report.h2.overlapsB ? 'A' : 'B';
  report.structure = structureCounts(loaded, direct.sizes, h1Winner, h2Winner);
  for (const c of chosenFiles(chosen)) report.structure.emptyRows += countEmptyRowsInFile(c);
  report.notes.push(`H2 winner: ${h2Winner} (fewer overlap pairs)`);
}

function chosenFiles(c: Candidate): string[] {
  return c.files.filter((f) => f === '__block_layout.xml' || (f.startsWith('__amp_layout') && f.endsWith('.xml'))).map((f) => join(c.dirAbs, f));
}

// --------------------------------------------------------------------------
// Markdown.
// --------------------------------------------------------------------------
function mdTable(head: string[], rows: Array<Array<string | number>>): string {
  const out = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  const cell = (c: string | number) => String(c).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
  for (const r of rows) out.push(`| ${r.map(cell).join(' | ')} |`);
  return out.join('\n');
}

function renderMarkdown(reports: DeviceReport[], fm3: Fm3Diff): string {
  const L: string[] = [];
  L.push('# WP10 Stage 1 — editor-geometry audit');
  L.push('');
  L.push('Generated by `scripts/audit-editor-geometry.ts`. All paths are relative to `FORGEFX_MIDI_EDITOR_XML_ROOT`.');
  L.push('');
  L.push('## Summary');
  L.push('');
  L.push(mdTable(
    ['Device', 'Labels (applicable)', 'H1 hit A', 'H1 hit B', 'H1 overlaps A', 'H1 overlaps B', 'H1 rows A≠B', 'H2 implicit rows', 'H2 diff rows', 'H2 overlaps A', 'H2 overlaps B', 'Cursor after conditional', 'Missing tokens'],
    reports.map((r) => [
      r.label,
      r.h1.labelsApplicable,
      `${r.h1.labelHitsA} (${pct(r.h1.labelHitsA, r.h1.labelsApplicable)})`,
      `${r.h1.labelHitsB} (${pct(r.h1.labelHitsB, r.h1.labelsApplicable)})`,
      r.h1.overlapsA,
      r.h1.overlapsB,
      r.h1.rowsAffected,
      r.h2.implicitRows,
      r.h2.diffRows,
      r.h2.overlapsA,
      r.h2.overlapsB,
      r.conditional.afterColumnConditional,
      r.missingTokens.length,
    ]),
  ));
  L.push('');
  L.push('## OffsetX rule C — set-and-carry (decision input)');
  L.push('');
  L.push(mdTable(
    ['Device', 'A total', 'A cross-region', 'C total', 'C cross-region', 'PITCH cross-region pages (A → C)'],
    reports.map((r) => [
      r.label,
      r.overlapRules.A.total,
      r.overlapRules.A.cross,
      r.overlapRules.C.total,
      r.overlapRules.C.cross,
      r.pitchOverlaps.length ? r.pitchOverlaps.map((p) => `${p.variant}/${p.page}: ${p.aCross} → ${p.cCross}`).join('; ') : '—',
    ]),
  ));
  {
    const a = reports.reduce((n, r) => n + r.overlapRules.A.total, 0);
    const c = reports.reduce((n, r) => n + r.overlapRules.C.total, 0);
    const pitchA = reports.reduce((n, r) => n + r.pitchOverlaps.reduce((m, p) => m + p.aCross, 0), 0);
    const pitchC = reports.reduce((n, r) => n + r.pitchOverlaps.reduce((m, p) => m + p.cCross, 0), 0);
    L.push('');
    L.push(`All devices: **A ${a}**, **C ${c}** overlapping rendered pairs (cross-region included); PITCH cross-region: **A ${pitchA}**, **C ${pitchC}**.`);
    L.push('');
    L.push(`Decision rule: switch to C when C ≤ A and C removes both PITCH overlaps — here ${c <= a && pitchC === 0 ? 'satisfied → **C**' : 'not satisfied → **keep A**'}.`);
  }
  L.push('');
  L.push('## FM3 full extraction vs committed base');
  L.push('');
  L.push(mdTable(['Category', 'Count'], Object.entries(fm3.counts)));
  L.push('');

  for (const r of reports) {
    L.push(`## ${r.label}`);
    L.push('');
    L.push('### 0. Config discovery');
    L.push('');
    L.push(mdTable(['Candidate', 'Model', 'Config', 'Amp layout version', 'Files'], r.candidates.map((c) => [
      c.dirRel,
      c.model,
      c.configName,
      c.ampVersion >= 0 ? `v${Math.floor(c.ampVersion / 100)}p${String(c.ampVersion % 100).padStart(2, '0')}` : 'none',
      c.files.join(', '),
    ])));
    L.push('');
    L.push(`- Current generator pick: \`${r.currentPick ?? 'none'}\``);
    L.push(`- T13 pick (highest \`__amp_layout_vNNpMM\`): \`${r.t13Pick ?? 'none'}\`${r.candidates.find((c) => c.dirRel === r.t13Pick)?.ampVersion === -1 ? ' — no versioned amp layout, so T13 falls back to the discovery order' : ''}`);
    {
      const maxV = Math.max(...r.candidates.map((c) => c.ampVersion));
      const ties = r.candidates.filter((c) => c.ampVersion === maxV).length;
      if (maxV >= 0 && ties > 1) {
        L.push(`- T13 tie: ${ties} candidates carry the highest amp layout version (v${Math.floor(maxV / 100)}p${String(maxV % 100).padStart(2, '0')}); the discovery order chose the first.`);
      }
    }
    L.push(`- Metrics (\`__components.xml\`): ${r.metrics ? 'present' : 'absent'}`);
    if (r.canvas) L.push(`- Canvas (\`EffectEditorSkin/param_field_stroke\`): \`${r.canvas.x},${r.canvas.y},${r.canvas.w},${r.canvas.h}\``);
    else L.push('- Canvas: **not found** (no `EffectEditorSkin/param_field_stroke`)');
    if (r.mixerDivider) L.push(`- \`mixerDivider\`: \`${r.mixerDivider.x},${r.mixerDivider.y},${r.mixerDivider.w},${r.mixerDivider.h}\``);
    else L.push('- `mixerDivider`: **not found**');
    if (r.pageLayouts.length) {
      L.push('');
      L.push(mdTable(['PageLayout', 'parameters (x,y,dx,dy)', 'mixer (x,y,dx,dy)', 'btn positions'], r.pageLayouts.map(({ name, def }) => [
        name,
        `${def.parameters.x},${def.parameters.y},${def.parameters.dx},${def.parameters.dy}`,
        def.mixer ? `${def.mixer.x},${def.mixer.y},${def.mixer.dx},${def.mixer.dy}` : '—',
        [def.fixed?.bypass ? `bypass=${def.fixed.bypass}` : '', def.fixed?.sceneIgnore ? `sceneIgnore=${def.fixed.sceneIgnore}` : '', def.fixed?.killDry ? `killDry=${def.fixed.killDry}` : ''].filter(Boolean).join(' ') || '—',
      ])));
    } else {
      L.push('- `PageLayout`: **none**');
    }
    L.push('');
    L.push('### 1. Widget footprints');
    L.push('');
    if (!r.pageLayouts.length) L.push('- No `PageLayout` / `GenericControls`: widget geometry is not applicable (AM4).');
    L.push(`- Disagreements (current first-wins anywhere vs \`GenericControls\` direct children): **${r.widgetDisagreements.length}**`);
    if (r.widgetDisagreements.length) {
      L.push('');
      L.push(mdTable(['Token', 'Current', 'Direct'], r.widgetDisagreements.map((w) => [w.name, `${w.current.w}×${w.current.h}`, `${w.direct.w}×${w.direct.h}`])));
    }
    if (r.nestedOnlyTokens.length) L.push(`- Resolved only through a nested child (no direct-child widget): **${r.nestedOnlyTokens.length}** names (full list in report.json; only tokens the layouts use are in the missing table below)`);
    if (r.directOnlyTokens.length) L.push(`- Direct children absent from the frozen first-wins table (no \`size\` field): ${r.directOnlyTokens.map((t) => `\`${t}\``).join(', ')}`);
    if (r.inheritedWidgets.length) L.push(`- Direct children whose px size comes from a nested composite child: ${r.inheritedWidgets.map((t) => `\`${t}\``).join(', ')}`);
    L.push(`- Missing from the direct-children table (used by the layouts): **${r.missingTokens.length}**`);
    if (r.missingTokens.length) {
      L.push('');
      L.push(mdTable(['Token', 'Uses', 'Current table value'], r.missingTokens.map((t) => [t.token, t.uses, t.current ? `${t.current.w}×${t.current.h}` : '—'])));
    }
    L.push('');
    L.push('### 2. H1 — offsetX accumulation');
    L.push('');
    L.push(mdTable(
      ['Metric', 'A accumulate', 'B own offset'],
      [
        [`Labels hit (±2 px; ${r.h1.labelsApplicable}/${r.h1.labels} labels have column controls)`, `${r.h1.labelHitsA}/${r.h1.labelsApplicable} (${pct(r.h1.labelHitsA, r.h1.labelsApplicable)})`, `${r.h1.labelHitsB}/${r.h1.labelsApplicable} (${pct(r.h1.labelHitsB, r.h1.labelsApplicable)})`],
        ['Labels hit (±3 px, context)', `${r.h1.labelHitsA3}/${r.h1.labelsApplicable} (${pct(r.h1.labelHitsA3, r.h1.labelsApplicable)})`, `${r.h1.labelHitsB3}/${r.h1.labelsApplicable} (${pct(r.h1.labelHitsB3, r.h1.labelsApplicable)})`],
        ['Overlapping column pairs', r.h1.overlapsA, r.h1.overlapsB],
        ['Overlapping pairs (incl. exact/fixed)', r.h1.overlapsAllA, r.h1.overlapsAllB],
        ['Rows where A ≠ B', r.h1.rowsAffected, `${r.h1.rowsCompared} rows compared`],
        ['Pages without template', r.h1.pagesWithoutTemplate, ''],
        ['Mixer rows without a mixer region', r.h1.pagesWithMixerSectionWithoutRegion, ''],
      ],
    ));
    if (r.h1.examples.length) {
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Row', 'Control', 'x A', 'x B'], r.h1.examples.map((e) => [e.family, e.variant, e.page, e.row, e.labels.join(', '), e.xA, e.xB])));
    }
    if (r.h1.planExample) {
      const e = r.h1.planExample;
      L.push('');
      L.push(
        `Plan example: \`${e.label}\` at x=${e.labelX} over \`${e.control}\` (col=3, offsetX=60) resolves to ${e.xA} under A and ${e.xB} under B` +
          (e.following.length ? `; the following controls are ${e.following.map((f) => `${f.label.replace(/\s+/g, ' ')} ${f.xA}/${f.xB}`).join(', ')} (A/B).` : '.'),
      );
    }
    if (r.h1.labelMisses.length) {
      L.push('');
      L.push('Labels without a column control at their x (rule A):');
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Row', 'Label', 'x', 'Nearby column x'], r.h1.labelMisses.map((e) => [e.family, e.variant, e.page, e.row, e.label, e.x, e.nearby.join(', ')])));
    }
    if (r.h1.overlapExamples.length) {
      L.push('');
      L.push('Remaining column-pair overlaps under rule A:');
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Row', 'Control A', 'Rect A', 'Control B', 'Rect B'], r.h1.overlapExamples.map((e) => [
        e.family, e.variant, e.page, e.row, e.a, `${e.ra.x},${e.ra.y},${e.ra.w},${e.ra.h}`, e.b, `${e.rb.x},${e.rb.y},${e.rb.w},${e.rb.h}`,
      ])));
    }
    L.push('');
    L.push('### 2b. H1 rule C — set-and-carry');
    L.push('');
    L.push(mdTable(
      ['Rule', 'Within a region', 'Across regions', 'Total'],
      (['A', 'C'] as const).map((rule) => [
        rule === 'A' ? 'A accumulate' : 'C set-and-carry',
        r.overlapRules[rule].within,
        r.overlapRules[rule].cross,
        r.overlapRules[rule].total,
      ]),
    ));
    if (r.pitchOverlaps.length) {
      L.push('');
      L.push('PITCH pages with a cross-region overlap (template `LAYOUT_MIXER3_XTRA`):');
      L.push('');
      L.push(mdTable(['Variant', 'Page', 'A cross / total', 'C cross / total'], r.pitchOverlaps.map((p) => [p.variant, p.page, `${p.aCross} / ${p.aTotal}`, `${p.cCross} / ${p.cTotal}`])));
      for (const p of r.pitchOverlaps) {
        for (const pair of p.pairsA.filter((x) => x.cross)) {
          L.push(`- A: ${p.variant} / ${p.page}: \`${pair.a}\` ${pair.ra.x},${pair.ra.y},${pair.ra.w},${pair.ra.h} × \`${pair.b}\` ${pair.rb.x},${pair.rb.y},${pair.rb.w},${pair.rb.h}`);
        }
      }
    }
    L.push('');
    L.push('### 3. H2 — implicit column');
    L.push('');
    L.push(mdTable(
      ['Metric', 'A ordinal', 'B last+1'],
      [
        ['Rows with implicit controls', r.h2.implicitRows, r.h2.implicitRows],
        ['Rows where A ≠ B', r.h2.diffRows, ''],
        ['Overlapping pairs', r.h2.overlapsA, r.h2.overlapsB],
      ],
    ));
    L.push('');
    L.push(`- Implicit controls after a column-consuming conditional: **${r.conditional.afterColumnConditional}**`);
    L.push(`- Implicit controls after any conditional (including exact/fixed): **${r.conditional.afterAnyConditional}**`);
    L.push(`- Implicit column controls that themselves carry a gate: **${r.conditional.selfGated}**`);
    L.push(`- All controls without col/positionExact that carry a gate (fixed buttons included): **${r.conditional.selfGatedAny}**`);
    L.push(`- Rows: ${r.conditional.rows}; families: ${r.conditional.families.length ? r.conditional.families.map((f) => `\`${f}\``).join(', ') : '—'}`);
    if (r.h2.diffRows) {
      L.push('- The differing rows hold mutually exclusive gated controls at the same explicit column (e.g. `Hold` `version_lt` / `Stack/Hold` `version_gtet` at col 0). After firmware/selector pruning the ordinal cursor (A) matches last+1 (B).');
    }
    if (r.h2.examples.length) {
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Row', 'Controls (x A → x B)'], r.h2.examples.map((e) => [e.family, e.variant, e.page, e.row, e.controls.map((c) => `${c.label}: ${c.xA}→${c.xB}`).join('; ')])));
    }
    L.push('');
    L.push('### 4. Other structure counts');
    L.push('');
    L.push(mdTable(['Metric', 'Count'], [
      ['Empty rows', r.structure.emptyRows],
      ['Controls with positionExact and an offset', r.structure.exactWithOffset],
      ['Fixed anchors present / missing', r.structure.fixedAnchor.applicable ? `${r.structure.fixedAnchor.present} / ${r.structure.fixedAnchor.missing}` : 'n/a (no PageLayout)'],
      ['btn* controls with positionExact', r.structure.btnExact],
      ['Resolved rects outside the canvas (editor pages)', r.structure.outsideCanvas],
      ['Resolved rects outside the canvas (dialog templates, excluded)', r.structure.outsideDialogRects],
      ['sectionLabels positioned on a region column (exact)', `${r.structure.h0.labelsOnColumn}/${r.structure.h0.labels} (${pct(r.structure.h0.labelsOnColumn, r.structure.h0.labels)})`],
      ['sectionLabels positioned on a region column (±3 px)', `${r.structure.h0.labelsNearColumn}/${r.structure.h0.labels} (${pct(r.structure.h0.labelsNearColumn, r.structure.h0.labels)})`],
      ['Graphs positioned on a region column (exact)', `${r.structure.h0.graphsOnColumn}/${r.structure.h0.graphs} (${pct(r.structure.h0.graphsOnColumn, r.structure.h0.graphs)})`],
      ['Graphs positioned on a region column (±3 px)', `${r.structure.h0.graphsNearColumn}/${r.structure.h0.graphs} (${pct(r.structure.h0.graphsNearColumn, r.structure.h0.graphs)})`],
    ]));
    L.push('');
    L.push(`- btn tokens: ${Object.entries(r.structure.btnCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `\`${k}\` ×${v}`).join(', ') || '—'}`);
    if (r.structure.fixedAnchor.missingExamples.length) {
      L.push('');
      L.push('Fixed buttons without a matching template anchor (examples):');
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Template', 'Token'], r.structure.fixedAnchor.missingExamples.map((e) => [e.family, e.variant, e.page, e.template, e.token])));
    }
    if (r.structure.outsideExamples.length) {
      L.push('');
      L.push('Rectangles outside the canvas (examples):');
      L.push('');
      L.push(mdTable(['Family', 'Variant', 'Page', 'Control', 'Rect'], r.structure.outsideExamples.map((e) => [e.family, e.variant, e.page, e.control, `${e.rect.x},${e.rect.y},${e.rect.w},${e.rect.h}`])));
    }
    for (const n of r.notes) L.push(`- ${n}`);
    L.push('');
  }

  L.push('## FM3 differences — detail');
  L.push('');
  L.push(
    'Classification: families, variants (name/value/selector), page names and page order all match. ' +
      `${fm3.counts.rowMultisetPages} page(s) carry a single row-control signature difference, and ` +
      `${fm3.counts.pageControlsPages} page(s) differ in pageControls. The row-control differences are the same token pair: ` +
      'a `sectionLabel` with `positionExact="648,209"` carries `col="0"` in the committed base but `col=""` in the 1.07.15 source ' +
      '(the F-10 empty-attribute fix treats `col=""` as absent); `positionExact` wins over `col`, so the resolved geometry is unchanged. ' +
      'No base-only content and no extra variant/page.',
  );
  L.push('');
  const ex = (title: string, items: string[]) => {
    L.push(`### ${title} (${items.length})`);
    L.push('');
    if (!items.length) L.push('None.');
    for (const i of items.slice(0, 15)) L.push(`- ${i}`);
    if (items.length > 15) L.push(`- … ${items.length - 15} more in report.json`);
    L.push('');
  };
  ex('Families only in the committed base', fm3.familiesOnlyBase.map((f) => `\`${f}\``));
  ex('Families only in the extraction', fm3.familiesOnlyExtraction.map((f) => `\`${f}\``));
  ex('Variants only in the base', fm3.variantsOnlyBase.map((v) => `${v.family} ${variantLabel(v.variant)}`));
  ex('Variants only in the extraction', fm3.variantsOnlyExtraction.map((v) => `${v.family} ${variantLabel(v.variant)}`));
  ex('Variants with a different page name order', fm3.variantsPageOrderDiff.map((v) => `${v.family} ${variantLabel(v.variant)}: base [${v.base.join(', ')}] vs extraction [${v.extraction.join(', ')}]`));
  ex('Pages only in the base', fm3.pagesOnlyBase.map((p) => `${p.family} ${variantLabel(p.variant)} ${pageLabel(p.page)}`));
  ex('Pages only in the extraction', fm3.pagesOnlyExtraction.map((p) => `${p.family} ${variantLabel(p.variant)} ${pageLabel(p.page)}`));
  ex('Pages with a row-control multiset difference', fm3.rowMultisetPages.map((p) => `${p.family} ${variantLabel(p.variant)} ${pageLabel(p.page)}: −${p.missing.slice(0, 3).map(shortSig).join('; ')} +${p.extra.slice(0, 3).map(shortSig).join('; ')}`));
  ex('Pages with a pageControls difference', fm3.pageControlsPages.map((p) => `${p.family} ${variantLabel(p.variant)} ${pageLabel(p.page)}${p.baseLacks ? ' (base lacks pageControls)' : ''}: −${p.missing.slice(0, 3).map(shortSig).join('; ')} +${p.extra.slice(0, 3).map(shortSig).join('; ')}`));
  return L.join('\n');
}

// --------------------------------------------------------------------------
// Main.
// --------------------------------------------------------------------------
async function main(): Promise<void> {
  const root = process.env.FORGEFX_MIDI_EDITOR_XML_ROOT;
  if (!root) {
    console.error('FATAL: set FORGEFX_MIDI_EDITOR_XML_ROOT to the editor-config XML source root.');
    process.exit(2);
  }
  if (!existsSync(root)) {
    console.error('FATAL: FORGEFX_MIDI_EDITOR_XML_ROOT does not exist.');
    process.exit(2);
  }
  const argv = process.argv.slice(2);
  const outIdx = argv.indexOf('--out');
  const outDir = outIdx >= 0 ? argv[outIdx + 1] : undefined;
  if (outIdx >= 0 && !outDir) {
    console.error('FATAL: --out needs a directory.');
    process.exit(2);
  }

  const candidates = findBlockLayouts(root).sort().map((bl) => readCandidate(root, bl));
  const reports: DeviceReport[] = [];
  const loadedByKey = new Map<string, LoadedDevice>();
  for (const model of MODEL_ORDER) {
    const dev = MODEL_TO_DEVICE[model];
    if (!dev) continue;
    const mine = candidates.filter((c) => c.model === model);
    const loaded = await loadDevice(root, mine, model);
    loadedByKey.set(dev.key, loaded);
    auditDevice(loaded);
    reports.push(loaded.report);
  }

  const fm3 = loadedByKey.get('fm3');
  if (!fm3) throw new Error('FM3 not loaded');
  const diff = compareFm3(fm3.layouts);

  const md = renderMarkdown(reports, diff);
  const json = {
    generatedAt: new Date().toISOString(),
    devices: reports,
    fm3Diff: diff,
  };

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'report.md'), md);
    writeFileSync(join(outDir, 'report.json'), JSON.stringify(json, null, 2));
    console.log(`Wrote report.md and report.json to ${outDir}`);
  } else {
    console.log(md);
    console.log(JSON.stringify(json, null, 2));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
