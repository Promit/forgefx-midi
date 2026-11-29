/**
 * Editor-layout catalog v2 generator.
 *
 * Parses the "config" layout XML shipped with each Fractal desktop editor
 * (`__block_layout.xml`, `__amp_layout*.xml`) and emits the per-device
 * `<DEV>_LAYOUTS` data files that implement the v2 schema in
 * `src/editorLayouts.ts`. Document order in the XML == on-screen order and is
 * preserved (controls left→right per row, rows top→bottom, pages in tab
 * order). Controls the editor places directly on a page, outside its row
 * sections, are kept as that page's `pageControls`. Every control's editor
 * symbol (`parameterName`) is joined against the device's own parameter
 * catalog to resolve a wire `paramId`.
 *
 * SOURCE ROOT (local editor material — never hard-coded here):
 *   Set FORGEFX_MIDI_EDITOR_XML_ROOT to a directory tree that holds the editor
 *   config XMLs (`__block_layout.xml`, with any `__amp_layout*.xml` beside it).
 *   The tree is walked; devices are matched by the CONFIG/Device model in the
 *   XML, not by directory name.
 *   There is deliberately NO default — the generator refuses to run without it.
 *
 * SOURCES USED (path-free provenance, baked into each output header):
 *   - Axe-Fx III : Axe-Edit III config (firmware ceiling 32.05)
 *   - FM9        : FM9-Edit config       (firmware ceiling 11.00)
 *   - FM3        : FM3-Edit config       (firmware ceiling 12.00)
 *   - AM4        : AM4-Edit config
 *   The candidate directory per model is picked by content (highest
 *   `__amp_layout_vNNpMM` file), never by its path.
 *
 * Amp layouts are firmware-versioned (`__amp_layout*.xml`). All historical
 * variants are kept under the DISTORT family; exactly one is `pinned` to the
 * device's current firmware ceiling.
 *
 * Run: FORGEFX_MIDI_EDITOR_XML_ROOT=... npx tsx scripts/gen-editor-layouts.ts
 */
import { readdirSync, readFileSync, realpathSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeWidget,
  EDITOR_WIDGET_KINDS,
  type DeviceEditorLayouts,
  type EditorBlockLayout,
  type EditorControlVisibility,
  type EditorLayoutVariant,
  type EditorLayoutPage,
  type EditorPageFixed,
  type EditorPageGrid,
  type EditorPageTemplate,
  type EditorLayoutRow,
  type EditorLayoutControl,
  type EditorFwRange,
  type EditorWidgetSize,
} from '../src/editorLayouts.js';
import {
  EDITOR_GEOMETRY_SCHEMA,
  layoutDigest,
  type EditorDeviceGeometry,
  type EditorFootprintKind,
  type EditorRect,
  type EditorWidgetFootprint,
} from '../src/editorGeometry.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');

// --------------------------------------------------------------------------
// Minimal dependency-free XML parser (the package ships no XML dependency).
// Handles: <?...?>, <!-- -->, <tag a="v" .../>, <tag ...>...</tag>, entities.
// Strict about structure: an unterminated tag / comment / declaration, a
// closing tag that does not match the open element, and elements left open at
// the end of the document all throw instead of silently re-nesting the tree.
// --------------------------------------------------------------------------
export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

/** 1-based line of `offset` in `text`, for parse errors. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset && k < text.length; k++) if (text.charCodeAt(k) === 10) line++;
  return line;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Attributes of a tag body; values may be double- or single-quoted (as `findTagEnd` assumes). */
function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = decodeEntities(m[2] ?? m[3]);
  }
  return attrs;
}

/**
 * Index of the `>` that ends the tag starting before `from`, or -1. A `>`
 * inside a quoted attribute value is part of the value, not the tag end: the
 * editor config carries literal `>` glyphs in control captions (e.g.
 * `name="Feedback&#10;L>R"`, `name="Feedback 1->2"`). Ending the tag there
 * would leave the control open and mis-nest every following node: the Delay
 * block's pages were filed under MULTITAP, rows lost controls, and the AM4
 * Global pages landed in the amp family.
 */
function findTagEnd(text: string, from: number): number {
  let quote: string | null = null;
  for (let k = from; k < text.length; k++) {
    const ch = text[k];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return k;
    }
  }
  return -1;
}

export function parseXml(text: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = text.length;
  const skipTo = (from: number, terminator: string, what: string): number => {
    const end = text.indexOf(terminator, from);
    if (end < 0) throw new Error(`XML: unterminated ${what} at line ${lineAt(text, from)}`);
    return end + terminator.length;
  };
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      i = skipTo(i, '-->', 'comment');
      continue;
    }
    if (text.startsWith('<?', i)) {
      i = skipTo(i, '?>', 'processing instruction');
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      i = skipTo(i, ']]>', 'CDATA section');
      continue;
    }
    if (text.startsWith('<!', i)) {
      i = skipTo(i, '>', 'declaration');
      continue;
    }
    const gt = findTagEnd(text, i + 1);
    if (gt < 0) throw new Error(`XML: unterminated tag at line ${lineAt(text, i)}`);
    const inner = text.slice(i + 1, gt);
    const at = i;
    i = gt + 1;
    if (inner.startsWith('/')) {
      // closing tag: must close the innermost open element
      const name = inner.slice(1).trim();
      const open = stack[stack.length - 1];
      if (stack.length <= 1 || open.tag !== name) {
        throw new Error(
          `XML: closing tag </${name}> at line ${lineAt(text, at)} does not match ` +
            (stack.length <= 1 ? 'any open element' : `open <${open.tag}>`),
        );
      }
      stack.pop();
      continue;
    }
    const selfClose = inner.endsWith('/');
    const body = selfClose ? inner.slice(0, -1) : inner;
    const sp = body.search(/\s/);
    const tag = (sp < 0 ? body : body.slice(0, sp)).trim();
    const attrs = sp < 0 ? {} : parseAttrs(body.slice(sp + 1));
    const node: XmlNode = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  if (stack.length > 1) {
    throw new Error(`XML: element <${stack[stack.length - 1].tag}> is never closed (${stack.length - 1} open at end of document)`);
  }
  return root;
}

export function findAll(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}
function firstChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

// --------------------------------------------------------------------------
// Param-catalog resolver: parameterName -> { paramId, family } per device.
// --------------------------------------------------------------------------
export type Resolver = (paramName: string, editorBlockHint: string) => { paramId: number | null; family: string | null };

/** A device's name resolver plus the catalog family symbols it knows. */
export interface ParamCatalog {
  resolve: Resolver;
  /** Catalog family symbols (empty when the catalog carries no families, e.g. AM4). */
  families: ReadonlySet<string>;
}

export async function gen3Catalog(paramsModule: string, arrayExport: string): Promise<ParamCatalog> {
  const mod: any = await import(paramsModule);
  const arr: Array<{ name: string; paramId: number; family: string }> = mod[arrayExport];
  const byName = new Map<string, { paramId: number; family: string }>();
  for (const p of arr) if (!byName.has(p.name)) byName.set(p.name, { paramId: p.paramId, family: p.family });
  const resolve: Resolver = (name) => {
    const hit = byName.get(name);
    return hit ? { paramId: hit.paramId, family: hit.family } : { paramId: null, family: null };
  };
  return { resolve, families: new Set(arr.map((p) => p.family)) };
}

export async function am4Catalog(): Promise<ParamCatalog> {
  return { resolve: await am4Resolver(), families: new Set() };
}

async function am4Resolver(): Promise<Resolver> {
  const mod: any = await import('../src/am4/variantResolverTables.js');
  const byBlock: Record<string, Record<string, readonly number[]>> = mod.PARAMETER_NAME_TO_CACHE_ID;
  const universal: Record<string, number> = mod.UNIVERSAL_BLOCK_PARAMETERS;
  const blocks = Object.keys(byBlock).sort();
  return (name, editorBlockHint) => {
    if (universal[name] !== undefined) return { paramId: universal[name], family: null };
    // Prefer the editor block whose lowercased name best matches an am4 block key.
    const hint = editorBlockHint.toLowerCase().replace(/[^a-z0-9]/g, '');
    const preferred = blocks.find((b) => b.replace(/[^a-z0-9]/g, '') === hint);
    if (preferred) {
      const cids = byBlock[preferred][name];
      if (cids && cids.length) return { paramId: cids[0], family: null };
    }
    for (const b of blocks) {
      const cids = byBlock[b][name];
      if (cids && cids.length) return { paramId: cids[0], family: null };
    }
    return { paramId: null, family: null };
  };
}

// --------------------------------------------------------------------------
// XML -> v2 structures.
// --------------------------------------------------------------------------
export function fwFrom(attrs: Record<string, string>): EditorFwRange | undefined {
  const fw: EditorFwRange = {};
  if (attrs.version_gtet) fw.gtet = attrs.version_gtet;
  if (attrs.version_lt) fw.lt = attrs.version_lt;
  return fw.gtet || fw.lt ? fw : undefined;
}

/** A numeric attribute as an integer, or undefined when it is absent OR empty: `col=""` is an absent
 *  attribute, not a zero (F-10 — `Number('')` silently made every such control start at column 0). */
export const intAttr = (v: string | undefined): number | undefined => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : undefined);

// --------------------------------------------------------------------------
// Editor metrics: the page grids (`PageLayout`) and the control widgets' geometry.
// --------------------------------------------------------------------------

/** The pixel pitch assumed when a page names no known template: the editor's own parameter grid (85x180). */
export const DEFAULT_PITCH_PX: Readonly<{ dx: number; dy: number }> = { dx: 85, dy: 180 };

/** One `PageLayout` of the editor's components config: the page grid, its mixer column and the fixed anchors. */
export interface PageLayoutDef {
  parameters: EditorPageGrid;
  mixer?: EditorPageGrid;
  fixed?: EditorPageFixed;
}

/** The editor's metric tables, read from `__components.xml`. Lookups are BY NAME only. */
export interface EditorMetrics {
  /** `PageLayout` name -> grid / mixer / fixed anchors. */
  pages: ReadonlyMap<string, PageLayoutDef>;
  /** Control widget token (`EditorControl`'s `type`) -> its px size. First-wins anywhere in the file. This is
   *  the table the frozen `size` field (T6) keeps using. */
  widgets: ReadonlyMap<string, Readonly<{ w: number; h: number }>>;
  /** Widget token -> footprint read from the `GenericControls` DIRECT children only (WP10 geometry). */
  footprints: ReadonlyMap<string, EditorWidgetFootprint>;
  /** The editor canvas (`EffectEditorSkin/Widget@name="param_field_stroke"`), in px. */
  canvas?: EditorRect;
  /** The mixer divider (`EffectEditorSkin/Widget@name="mixerDivider"`), relative to `mixerX`. */
  mixerDivider?: EditorRect;
}

/** A px rectangle from a widget's `bounds` attribute (x,y,w,h), or undefined. */
export function boundsRect(a: Record<string, string>): EditorRect | undefined {
  const b = (a.bounds ?? '').split(',').map((s) => s.trim());
  if (b.length !== 4) return undefined;
  const x = intAttr(b[0]);
  const y = intAttr(b[1]);
  const w = intAttr(b[2]);
  const h = intAttr(b[3]);
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined ? { x, y, w, h } : undefined;
}

/** Buttons the editor fixes on the page frame (no column; anchor comes from the PageLayout). */
const FIXED_BUTTON_TOKENS: ReadonlySet<string> = new Set(['btnBypass', 'btnIgnoreScene', 'btnKillDry']);

/** Footprint kind of a direct `GenericControls` widget token. */
function footprintKind(token: string): EditorFootprintKind {
  if (token === 'sectionLabel') return 'sectionLabel';
  if (token === 'labelSeperator' || token.startsWith('seperator') || token.startsWith('separator')) return 'separator';
  if (FIXED_BUTTON_TOKENS.has(token)) return 'fixedButton';
  if (token.startsWith('hslider')) return 'slider';
  return normalizeWidget(token);
}

/** Widget-table orientation: the explicit `vertical` flag, a meter's `mode`, else a wide footprint. */
function footprintOrientation(a: Record<string, string>, w: number, h: number): 'vertical' | 'horizontal' | undefined {
  if (a.vertical === 'true') return 'vertical';
  if (a.vertical === 'false') return 'horizontal';
  if (a.mode === 'vertical' || a.mode === 'horizontal') return a.mode;
  return w > h ? 'horizontal' : undefined;
}

/**
 * The px size of a `GenericControls` direct-child widget, or of the composite child that carries it: the
 * editor's buttons (`btnBypass`, `btnSquareReverse`, …) declare no size of their own and put the real
 * bounds on a nested `Widget` (usually `btn`).
 */
export function directWidgetPx(node: XmlNode): { w: number; h: number } | undefined {
  const own = widgetPx(node.attrs);
  if (own) return own;
  for (const child of node.children) {
    if (child.tag !== 'Widget') continue;
    const px = widgetPx(child.attrs);
    if (px) return px;
  }
  return undefined;
}

/**
 * Read the editor's metric tables from its `__components.xml`: every `PageLayout` (parameters grid, mixer
 * column, fixed button anchors), every control `Widget` that declares a px geometry, the canvas and mixer
 * divider from `EffectEditorSkin`, and — separately — the footprints of the `GenericControls` DIRECT
 * children only. The old first-wins `widgets` table stays untouched: it feeds the frozen `size` field.
 */
export function parseComponents(root: XmlNode): EditorMetrics {  const pages = new Map<string, PageLayoutDef>();
  for (const pl of findAll(root, 'PageLayout')) {
    const name = pl.attrs.name;
    const x = intAttr(pl.attrs.parametersX);
    const y = intAttr(pl.attrs.parametersY);
    const dx = intAttr(pl.attrs.parametersSpacingX);
    const dy = intAttr(pl.attrs.parametersSpacingY);
    if (!name || x === undefined || y === undefined || dx === undefined || dy === undefined) continue;
    const def: PageLayoutDef = { parameters: { x, y, dx, dy } };
    const mx = intAttr(pl.attrs.mixerX);
    const my = intAttr(pl.attrs.mixerY);
    const mdx = intAttr(pl.attrs.mixerSpacingX);
    const mdy = intAttr(pl.attrs.mixerSpacingY);
    if (mx !== undefined && my !== undefined && mdx !== undefined && mdy !== undefined) def.mixer = { x: mx, y: my, dx: mdx, dy: mdy };
    const fixed: EditorPageFixed = {};
    if (pl.attrs.btnBypassPosition) fixed.bypass = pl.attrs.btnBypassPosition;
    if (pl.attrs.btnIgnoreScenePosition) fixed.sceneIgnore = pl.attrs.btnIgnoreScenePosition;
    if (pl.attrs.btnKillDryPosition) fixed.killDry = pl.attrs.btnKillDryPosition;
    if (Object.keys(fixed).length) def.fixed = fixed;
    pages.set(name, def);
  }
  const widgets = new Map<string, { w: number; h: number }>();
  for (const w of findAll(root, 'Widget')) {
    const name = w.attrs.name;
    if (!name || widgets.has(name)) continue;
    const px = widgetPx(w.attrs);
    if (px) widgets.set(name, px);
  }

  // Direct GenericControls children only: a nested helper (`label`, `slotMeter`, …) is not a control token.
  const direct = new Map<string, { w: number; h: number; a: Record<string, string> }>();
  for (const gc of findAll(root, 'GenericControls')) {
    for (const w of gc.children) {
      if (w.tag !== 'Widget') continue;
      const name = w.attrs.name;
      if (!name || direct.has(name)) continue;
      direct.set(name, { ...(directWidgetPx(w) ?? { w: 0, h: 0 }), a: w.attrs });
    }
  }
  const knob = direct.get('knob') ?? { w: 83, h: 136 };
  const footprints = new Map<string, EditorWidgetFootprint>();
  for (const [name, { w, h, a }] of direct) {
    const kind = footprintKind(name);
    const footprint: EditorWidgetFootprint = {
      w,
      h,
      kind,
      compact: h < 0.8 * knob.h || w < 0.8 * knob.w,
    };
    const orientation = footprintOrientation(a, w, h);
    if (orientation) footprint.orientation = orientation;
    if (name === 'sectionLabel') footprint.extent = 'colCount';
    else if (kind === 'separator') footprint.extent = 'separatorHeight';
    footprints.set(name, footprint);
  }

  const skin = findAll(root, 'EffectEditorSkin')[0];
  const skinWidget = (name: string): EditorRect | undefined => {
    if (!skin) return undefined;
    const w = findAll(skin, 'Widget').find((x) => x.attrs.name === name);
    return w ? boundsRect(w.attrs) : undefined;
  };
  const canvas = skinWidget('param_field_stroke');
  const mixerDivider = skinWidget('mixerDivider');

  return {
    pages,
    widgets,
    footprints,
    ...(canvas ? { canvas } : {}),
    ...(mixerDivider ? { mixerDivider } : {}),
  };
}

/** A px rectangle as a slot grid with the page pitch: nearest slot, never below one. */
function slots(size: { w: number; h: number }, pitch: Readonly<{ dx: number; dy: number }>): EditorWidgetSize {
  const w = Math.max(1, Math.round(size.w / pitch.dx));
  const h = Math.max(1, Math.round(size.h / pitch.dy));
  return { w, h };
}

/** The `"x,y"` of a widget's `bounds` (x,y,w,h), or its own width/height pair, in px. */
export function widgetPx(a: Record<string, string>): { w: number; h: number } | undefined {
  const cw = intAttr(a.controlWidth);
  const ch = intAttr(a.controlHeight);
  if (cw !== undefined && ch !== undefined) return { w: cw, h: ch };
  const b = (a.bounds ?? '').split(',').map((s) => s.trim());
  if (b.length !== 4) return undefined;
  const w = intAttr(b[2]);
  const h = intAttr(b[3]);
  return w !== undefined && h !== undefined ? { w, h } : undefined;
}

/** Options the structural builders need to emit the metric fields (absent = emit none, the pre-M4a shape). */
export interface BuildOptions {
  metrics?: EditorMetrics;
  /** Collects one entry per name/token/symbol that could not be resolved (printed + asserted by the run). */
  warn?: (kind: string, name: string) => void;
}

/** The page's template + the pitch its controls are measured with. */
function pageGrid(layoutName: string | undefined, opts: BuildOptions): {
  template?: EditorPageTemplate;
  fixed?: EditorPageFixed;
  pitch: Readonly<{ dx: number; dy: number }>;
} {
  if (layoutName === undefined) return { pitch: DEFAULT_PITCH_PX };
  const def = opts.metrics?.pages.get(layoutName);
  if (!def) {
    opts.warn?.('page-layout', layoutName);
    return { pitch: DEFAULT_PITCH_PX };
  }
  return {
    template: { name: layoutName, parameters: def.parameters, ...(def.mixer ? { mixer: def.mixer } : {}) },
    ...(def.fixed ? { fixed: def.fixed } : {}),
    pitch: { dx: def.parameters.dx, dy: def.parameters.dy },
  };
}

/** The control's slot geometry, or undefined for a one-slot widget / a token the widget table does not know. */
function controlSize(rawWidget: string, pitch: Readonly<{ dx: number; dy: number }>, opts: BuildOptions): EditorWidgetSize | undefined {
  const px = opts.metrics?.widgets.get(rawWidget);
  if (!px) {
    if (opts.metrics) opts.warn?.('widget', rawWidget);
    return undefined;
  }
  const s = slots(px, pitch);
  return s.w === 1 && s.h === 1 ? undefined : s;
}

/** The control's visibility condition, or undefined when it has none / it cannot be resolved in `ownerFamily`. */
function controlVisibility(
  a: Record<string, string>,
  resolve: Resolver,
  editorBlock: string,
  ownerFamily: string | undefined,
  opts: BuildOptions,
): EditorControlVisibility | undefined {
  const name = a.controllingParamName;
  if (!name) return undefined;
  const r = resolve(name, editorBlock);
  if (r.paramId == null || (ownerFamily !== undefined && r.family !== ownerFamily)) {
    // A reference into another family addresses an id space this layout does not draw from: no field.
    opts.warn?.('symbol', name);
    return undefined;
  }
  const vis: EditorControlVisibility = { paramId: r.paramId };
  const anyValue = (a.controllingParamValue ?? '')
    .split(',')
    .map((s) => intAttr(s.trim()))
    .filter((n): n is number => n !== undefined);
  if (anyValue.length) vis.anyValue = anyValue;
  if (a.controllingParamStrValue) vis.pattern = a.controllingParamStrValue;
  return vis;
}

/** Data-driven extent of a control from the editor's label attributes (`sectionLabel_*` / `seperator_height`). */
function controlSpan(a: Record<string, string>): EditorLayoutControl['span'] | undefined {
  const cols = intAttr(a.sectionLabel_col_count);
  const px = intAttr(a.sectionLabel_pixel_count);
  const height = intAttr(a.seperator_height);
  if (cols === undefined && px === undefined && height === undefined) return undefined;
  const span: NonNullable<EditorLayoutControl['span']> = {};
  if (cols !== undefined) span.cols = cols;
  if (px !== undefined) span.px = px;
  if (height !== undefined) span.height = height;
  return span;
}

function buildControl(
  ec: XmlNode,
  resolve: Resolver,
  editorBlock: string,
  opts: BuildOptions = {},
  pitch: Readonly<{ dx: number; dy: number }> = DEFAULT_PITCH_PX,
  ownerFamily?: string,
  ord?: number,
): EditorLayoutControl {
  const a = ec.attrs;
  const paramName = a.parameterName ?? null;
  const rawWidget = a.type ?? '';
  const widget = normalizeWidget(rawWidget);
  const ctrl: EditorLayoutControl = {
    label: a.name ?? '',
    paramName,
    paramId: null,
    widget,
    rawWidget,
  };
  if (paramName) {
    const r = resolve(paramName, editorBlock);
    ctrl.paramId = r.paramId;
  }
  const placement: NonNullable<EditorLayoutControl['placement']> = {};
  const col = intAttr(a.col);
  const offsetX = intAttr(a.offsetX);
  const offsetY = intAttr(a.offsetY);
  if (col !== undefined) placement.col = col;
  if (offsetX !== undefined) placement.offsetX = offsetX;
  if (offsetY !== undefined) placement.offsetY = offsetY;
  if (a.positionExact !== undefined) placement.positionExact = a.positionExact;
  if (Object.keys(placement).length) ctrl.placement = placement;
  if (a.effectName) {
    const rp = paramName ? resolve(paramName, editorBlock) : { paramId: null, family: null };
    ctrl.crossBlock = {
      effect: a.effectName,
      family: rp.family,
      paramName,
      paramId: rp.paramId,
    };
  }
  const fw = fwFrom(a);
  if (fw) ctrl.fw = fw;
  // F-04 / F-03: the widget's slot geometry and the value condition that shows or hides the control. Both
  // come from the editor's own tables; an unknown token or an unresolvable symbol emits NO field.
  const size = controlSize(rawWidget, pitch, opts);
  if (size) ctrl.size = size;
  const visibleIf = controlVisibility(a, resolve, editorBlock, ownerFamily, opts);
  if (visibleIf) ctrl.visibleIf = visibleIf;
  const span = controlSpan(a);
  if (span) ctrl.span = span;
  if (ord !== undefined) ctrl.ord = ord;
  return ctrl;
}

/**
 * A page-level control. A parameter the catalog files under another family than
 * the layout's own keeps its symbol but gets no id: that id belongs to the other
 * family's id space and names an unrelated parameter of this block. A
 * cross-block reference names its owner and keeps its id; row controls are
 * emitted as joined.
 */
function buildPageControl(
  ec: XmlNode,
  resolve: Resolver,
  editorBlock: string,
  ownerFamily: string,
  opts: BuildOptions = {},
  pitch: Readonly<{ dx: number; dy: number }> = DEFAULT_PITCH_PX,
  ord?: number,
): EditorLayoutControl {
  const ctrl = buildControl(ec, resolve, editorBlock, opts, pitch, ownerFamily, ord);
  if (ctrl.paramName && !ctrl.crossBlock) {
    const { family } = resolve(ctrl.paramName, editorBlock);
    if (family !== null && family !== ownerFamily) ctrl.paramId = null;
  }
  return ctrl;
}

/** A page-name fragment for ids: lowercase alphanumerics, hyphen-separated. */
function pageSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
}

/** A firmware fragment for ids: `gte8-00_lt10-00` (empty when the page is ungated). */
function fwIdKey(fw: EditorFwRange | undefined): string {
  if (!fw) return '';
  const norm = (s: string): string => s.replace(/[^0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return [fw.gtet ? `gte${norm(fw.gtet)}` : '', fw.lt ? `lt${norm(fw.lt)}` : ''].filter(Boolean).join('_');
}

/** `${family}:${variantId}:${pageNum ?? 'x'}-${slug(name)}[@${digest8(value)}][~${fwKey}]`. */
function pageId(
  family: string,
  variantId: string,
  pageNum: number | undefined,
  name: string,
  value: string | undefined,
  fw: EditorFwRange | undefined,
): string {
  let id = `${family}:${variantId}:${pageNum ?? 'x'}-${pageSlug(name)}`;
  if (value !== undefined) id += `@${layoutDigest(value).slice(0, 8)}`;
  const fk = fwIdKey(fw);
  if (fk) id += `~${fk}`;
  return id;
}

/**
 * The id part of a FINAL (post-split) variant: its selector value, else its name, plus its own `fw` range key
 * when it has one. Variants that share a value (e.g. COMP value 3 `LT 10` / `10.00`, MULTITAP `fw 9.02`, the
 * firmware-versioned amp variants) therefore each keep one id; it depends on the variant only, never on
 * siblings, so removing one variant never renumbers another's pages.
 */
function variantIdKey(variant: EditorLayoutVariant): string {
  const key = variant.value !== null && variant.value !== '' ? variant.value : variant.name;
  const fk = fwIdKey(variant.fw);
  return `${pageSlug(key)}${fk ? `~${fk}` : ''}`;
}

/**
 * The pages of one `EffectVariant` of the layout family `ownerFamily`. A page
 * holds controls in two places: in the `<Row>`s of its `<Parameters>` /
 * `<Mixer>` sections (`rows`), and directly under the `<Page>` (`pageControls`,
 * document order, same shape as a row control). A page without rows is dropped
 * unless one of its page-level controls has a parameter symbol.
 *
 * With `opts.metrics` the page also carries its `PageLayout` template (grid pitches, mixer column) and the
 * fixed button anchors, and every control its slot `size` (measured with THAT page's pitch) and its
 * `visibleIf` condition. Without it the output is the pre-M4a shape.
 *
 * Every page is stamped with its stable `id` and raw `layoutName`, and every control with its document
 * `ord` (spacers and gated controls included). Kept rows carry their source `<Row>` index (empty rows count).
 */
export function buildPages(
  variantNode: XmlNode,
  resolve: Resolver,
  editorBlock: string,
  ownerFamily: string,
  opts: BuildOptions = {},
): EditorLayoutPage[] {
  const pages: EditorLayoutPage[] = [];
  const variantValue = variantNode.attrs.value;
  const variantKey = variantValue !== undefined && variantValue !== '' ? variantValue : variantNode.attrs.name || 'default';
  for (const pageNode of variantNode.children.filter((c) => c.tag === 'Page')) {
    const pa = pageNode.attrs;
    const rows: EditorLayoutRow[] = [];
    const pageControls: EditorLayoutControl[] = [];
    const grid = pageGrid(pa.layout, opts);
    let pageOrd = 0;
    // Sections appear as <Parameters> and <Mixer>, each holding <Row>s.
    for (const section of pageNode.children) {
      if (section.tag === 'EditorControl') {
        pageControls.push(buildPageControl(section, resolve, editorBlock, ownerFamily, opts, grid.pitch, pageOrd++));
        continue;
      }
      let sectionName: 'parameters' | 'mixer' | null = null;
      if (section.tag === 'Parameters') sectionName = 'parameters';
      else if (section.tag === 'Mixer') sectionName = 'mixer';
      else continue;
      let rowIndex = -1;
      for (const rowNode of section.children) {
        if (rowNode.tag !== 'Row') continue;
        rowIndex++;
        const controls = rowNode.children
          .filter((c) => c.tag === 'EditorControl')
          .map((ec, ord) => buildControl(ec, resolve, editorBlock, opts, grid.pitch, ownerFamily, ord));
        if (controls.length) rows.push({ section: sectionName, index: rowIndex, controls });
      }
    }
    const page: EditorLayoutPage = { name: pa.name ?? '', rows };
    const pageNum = intAttr(pa.pageNum);
    if (pageNum !== undefined) page.pageNum = pageNum;
    const fw = fwFrom(pa);
    if (fw) page.fw = fw;
    if (pa.value !== undefined) page.value = pa.value;
    if (pa.parameterName !== undefined) page.selectorParamName = pa.parameterName;
    if (grid.template) page.template = grid.template;
    if (grid.fixed) page.fixed = grid.fixed;
    if (pageControls.length) page.pageControls = pageControls;
    page.id = pageId(ownerFamily, pageSlug(variantKey), pageNum, page.name, pa.value, fw);
    if (pa.layout !== undefined) page.layoutName = pa.layout;
    // drop pages with nothing to edit (no rows, and no page-level parameter)
    if (page.rows.length || pageControls.some((c) => c.paramName)) pages.push(page);
  }
  return pages;
}

/**
 * (Re)stamp every page id from the FINAL variant, after `splitVariantByPageSelectors` has copied pages into
 * per-type variants: `family:value` (or `family:variant-name`), plus the variant's `fw` key when it has one,
 * plus the page's tab position, name, selector value and own `fw` gate. A `#n` suffix is left for genuine
 * duplicates only. Mutates the generated page objects in place; a shared page object keeps one id.
 */
export function stampPageIds(layouts: DeviceEditorLayouts): void {
  const visited = new WeakSet<object>();
  for (const family of Object.keys(layouts).sort()) {
    const block = layouts[family];
    const used = new Map<string, number>();
    for (const variant of block.variants) {
      const vId = variantIdKey(variant);
      for (const page of variant.pages) {
        if (visited.has(page)) continue;
        visited.add(page);
        const base = pageId(block.family, vId, page.pageNum, page.name, page.value, page.fw);
        const n = (used.get(base) ?? 0) + 1;
        used.set(base, n);
        page.id = n > 1 ? `${base}#${n}` : base;
      }
    }
  }
}

/**
 * The content digest of one family: its layout data (without `revision`) plus every widget footprint and
 * PageLayout template its pages use, the device canvas and mixer divider, the geometry schema and the editor
 * provenance. Every layout-affecting input therefore moves the revision, and an unrelated family's does not.
 */
export function familyRevision(block: EditorBlockLayout, geo: EditorDeviceGeometry | null): string {
  const { revision: _revision, ...rest } = block;
  const tokens = new Set<string>();
  const templates = new Set<string>();
  for (const variant of block.variants) {
    for (const page of variant.pages) {
      const template = page.layoutName ?? page.template?.name;
      if (template !== undefined) templates.add(template);
      for (const control of [...page.rows.flatMap((row) => row.controls), ...(page.pageControls ?? [])]) {
        if (control.rawWidget) tokens.add(control.rawWidget);
      }
    }
  }
  const widgets: Record<string, EditorWidgetFootprint | null> = {};
  for (const token of [...tokens].sort()) widgets[token] = geo?.widgets[token] ?? null;
  const pageTemplates: Record<string, unknown> = {};
  for (const name of [...templates].sort()) pageTemplates[name] = geo?.templates[name] ?? null;
  return layoutDigest({
    block: rest,
    widgets,
    templates: pageTemplates,
    canvas: geo?.canvas ?? null,
    mixerDivider: geo?.mixerDivider ?? null,
    schema: EDITOR_GEOMETRY_SCHEMA,
    editor: geo?.editor ?? null,
    editorVersion: geo?.editorVersion ?? null,
  });
}

/** Attach the per-family content `revision` (see {@link familyRevision}). */
export function stampRevisions(
  layouts: DeviceEditorLayouts,
  geo: EditorDeviceGeometry | null = null,
): DeviceEditorLayouts {
  const out: Record<string, EditorBlockLayout> = {};
  for (const key of Object.keys(layouts)) {
    out[key] = { ...layouts[key], revision: familyRevision(layouts[key], geo) };
  }
  return out;
}

const EDITORNAME_FAMILY_ALIAS: Record<string, string> = {
  FootController: 'FC',
  IRCapture: 'IRCAPTURE',
  FeedbackSend: 'FDBKSEND',
  FeedbackReturn: 'FDBKRET',
  EffectsLoop: 'FXLOOP',
  Tuner: 'TUNER',
};

/**
 * Editor display name for a family hosted by a component that holds several
 * families (see {@link parseBlockLayout}): Multitap variants found inside a
 * Delay component are still the MultiDelay block, not "Delay". Families not
 * listed keep the component's name.
 */
const FAMILY_EDITORNAME: Record<string, string> = {
  MULTITAP: 'MultiDelay',
};

/**
 * Mode of the own (non-cross-block) controls' paramName prefix under `node`,
 * or null when the node has no own parameter controls. `node` may be a whole
 * `EditorControls` component or a single `EffectVariant`.
 */
export function ownPrefixMode(node: XmlNode): string | null {
  const prefixes = new Map<string, number>();
  for (const ec of findAll(node, 'EditorControl')) {
    if (ec.attrs.effectName) continue; // cross-block controls belong elsewhere
    const pn = ec.attrs.parameterName;
    if (!pn) continue;
    const pfx = pn.split('_')[0];
    prefixes.set(pfx, (prefixes.get(pfx) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [k, v] of prefixes) if (v > bestN) { best = k; bestN = v; }
  return best;
}

/** Component family key = mode of own controls' paramName prefix; else editorName alias. */
export function deriveFamily(editorName: string, ecsNode: XmlNode): string {
  return (
    ownPrefixMode(ecsNode) ??
    EDITORNAME_FAMILY_ALIAS[editorName] ??
    editorName.toUpperCase().replace(/[^A-Z0-9]/g, '')
  );
}

/**
 * Type-selector splitter.
 *
 * Most effect blocks don't emit one EffectVariant per block type; instead a
 * single value-less EffectVariant carries many `<Page>`s, each gated by a
 * PAGE-level block-type selector (the editor's `parameterName` + `value` list,
 * e.g. `FUZZ_TYPE="0,7"`). Copied verbatim, those pages collapse into one
 * variant whose tabs are every type's pages flattened — the operator sees
 * "Basic, Basic 2 … Basic 37" for Drive. This reconstructs the
 * AM4-Compressor-style shape the editor really means: one variant per block
 * type, with the selector folded up to the variant `value`. Block types that
 * select an IDENTICAL set of pages are grouped into one variant (reproducing
 * the editor's own `value="6,14"` groupings) so pages are not needlessly
 * duplicated.
 *
 * Only value-less, SINGLE-selector variants are split. Multi-selector blocks
 * (device Global EQ pages keyed by several `GLOBAL_EQ*_TYPE`; the AM4 inline
 * amp keyed by `DISTORT_TYPE`/`DISTORT_EQTYPE`/`CABINET_MODE`) and the
 * firmware-versioned amp/DISTORT family are left intact — their pages keep
 * their per-page selector and the consumer resolves them at render time.
 * Pages that differ only by a firmware gate are always kept (genuine fw
 * revisions of the same tab), as are pages with no selector (they belong to
 * every type).
 *
 * A page whose selector value is EMPTY (`value=""`) is the editor's catch-all
 * for its tab position: it applies to every selector value that no sibling
 * page names, not only to types the editor never lists. A sibling is an
 * explicitly-valued page on the same tab position (`pageNum`; the page name
 * when the page carries none); the catch-all yields a value to it only on the
 * firmware where the sibling holds, so the sibling's gate must contain the
 * catch-all's: a catch-all gated `gtet 8,00` is not blocked by an `lt 8,00`
 * page of the same tab (disjoint), and an alternative tab at that position
 * (Reverb `Ducker` for 0,5 vs the catch-all `Duck + Mod`, AM4 Filter `Filter`
 * for 16 vs the catch-all `Config`) keeps the catch-all away from the types it
 * names. A sibling gate that only partly covers the catch-all's, or a
 * catch-all listed before a sibling it yields to, throws (the editor data has
 * neither). Selector-less pages never claim a value. The synthetic `Default`
 * variant (any value no page lists) still receives every catch-all page.
 */
const DEFAULT_TYPE = Symbol('default-type');
type TypeAssignment = number | typeof DEFAULT_TYPE;

/** The selector values a page `value` list names; blank segments are dropped, so `""` names none (catch-all). */
function selectorValues(value: string): number[] {
  return value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

/** An editor firmware bound ("maj,min", e.g. "8,00", "9,2", "10") on a comparable integer scale (maj*1000+min). */
function fwLevel(bound: string): number {
  const [maj = 0, min = 0] = bound.split(/[,.]/).map((s) => Number(s.trim()) || 0);
  return maj * 1000 + min;
}

/** The firmware span `[from, below)` a gate holds on (`gtet` = from, `lt` = below; no gate = every firmware). */
function fwSpan(g: EditorFwRange | undefined): [number, number] {
  return [g?.gtet ? fwLevel(g.gtet) : -Infinity, g?.lt ? fwLevel(g.lt) : Infinity];
}

/** How the gate `outer` relates to the gate `inner`: it holds on every firmware `inner` does (`contains`), on none
 *  of them (`disjoint`), or on only part of them (`partial`). */
function fwGateRelation(outer: EditorFwRange | undefined, inner: EditorFwRange | undefined): 'contains' | 'disjoint' | 'partial' {
  const [oLo, oHi] = fwSpan(outer);
  const [iLo, iHi] = fwSpan(inner);
  if (oLo <= iLo && iHi <= oHi) return 'contains';
  return Math.max(oLo, iLo) < Math.min(oHi, iHi) ? 'partial' : 'disjoint';
}

/** A firmware gate for an error message. */
function fwText(g: EditorFwRange | undefined): string {
  if (!g || (!g.gtet && !g.lt)) return 'ungated';
  return [g.gtet ? `gtet ${g.gtet}` : '', g.lt ? `lt ${g.lt}` : ''].filter(Boolean).join(' ');
}

/** The tab position a page competes for: its `pageNum`, else its name. */
function tabPosition(p: EditorLayoutPage): string {
  return p.pageNum !== undefined ? `#${p.pageNum}` : `@${p.name}`;
}

export function splitVariantByPageSelectors(base: EditorLayoutVariant, family?: string): EditorLayoutVariant[] {
  if (base.value !== null) return [base]; // already a typed variant (AM4 Comp-style)
  const pages = base.pages;
  const selParams = new Set<string>();
  for (const p of pages) if (p.selectorParamName) selParams.add(p.selectorParamName);
  if (selParams.size !== 1) return [base]; // no selector, or multi-selector (Global / amp)
  const selParam = [...selParams][0];

  const concrete = new Set<number>();
  let hasWildcard = false;
  for (const p of pages) {
    if (p.selectorParamName !== selParam || p.value === undefined) continue;
    if (p.value === '') { hasWildcard = true; continue; }
    for (const tok of p.value.split(',')) {
      const n = Number(tok.trim());
      if (Number.isFinite(n)) concrete.add(n);
    }
  }
  if (concrete.size === 0 && !hasWildcard) return [base];

  const assignments: TypeAssignment[] = [...concrete].sort((a, b) => a - b);
  if (hasWildcard) assignments.push(DEFAULT_TYPE);

  // The values each catch-all page `pages[idx]` yields to an explicitly-valued sibling (same tab position). A
  // catch-all yields a value only on the firmware where the sibling naming it holds, so the sibling's gate must
  // contain the catch-all's (a disjoint sibling never competes with it). Two shapes the editor data does not use
  // are refused rather than guessed at: a sibling that holds on only part of the catch-all's firmware (the
  // catch-all would apply to that value on the rest), and a catch-all listed BEFORE a sibling it yields to
  // (under the editor's first-match-wins order the catch-all would come first).
  const where = `${family ?? '?'} variant '${base.name}'`;
  const yields = new Map<number, Set<number>>();
  pages.forEach((c, idx) => {
    if (c.selectorParamName !== selParam || c.value !== '') return;
    const claimed = new Set<number>();
    pages.forEach((q, qi) => {
      if (qi === idx || q.selectorParamName !== selParam || q.value === undefined) return;
      if (tabPosition(q) !== tabPosition(c)) return;
      const values = selectorValues(q.value);
      if (!values.length) return; // another catch-all names nothing
      const rel = fwGateRelation(q.fw, c.fw);
      if (rel === 'disjoint') return;
      const pair =
        `catch-all page '${c.name}' (${fwText(c.fw)}) and page '${q.name}' ` +
        `(${selParam}="${q.value}", ${fwText(q.fw)}) on tab ${tabPosition(c)}`;
      if (rel === 'partial') throw new Error(`${where}: ${pair}: the sibling's firmware gate only partly covers the catch-all's`);
      if (qi > idx) throw new Error(`${where}: ${pair}: the catch-all precedes the sibling it yields to`);
      for (const v of values) claimed.add(v);
    });
    yields.set(idx, claimed);
  });

  // Pick a type's pages by the editor's document-order first-match-wins rule:
  // within one page slot (pageNum + name + fw signature) the first matching
  // page wins; a selector-less page belongs to every type; a catch-all page
  // (`value=""`) to every type no sibling names, and to the default.
  const pickIndices = (a: TypeAssignment): number[] => {
    const picked: number[] = [];
    const takenSlot = new Set<string>();
    pages.forEach((p, idx) => {
      let match: boolean;
      if (p.selectorParamName !== selParam) match = true;
      else if (p.value === undefined) match = true;
      else if (p.value === '') match = a === DEFAULT_TYPE || !yields.get(idx)!.has(a);
      else match = typeof a === 'number' && p.value.split(',').map((t) => Number(t.trim())).includes(a);
      if (!match) return;
      const slot = `${p.pageNum ?? ''}\u0000${p.name}\u0000${p.fw ? JSON.stringify(p.fw) : ''}`;
      if (takenSlot.has(slot)) return;
      takenSlot.add(slot);
      picked.push(idx);
    });
    return picked;
  };

  // Group type assignments by their picked-page signature.
  const groups = new Map<string, { values: number[]; hasDefault: boolean; idxs: number[] }>();
  const order: string[] = [];
  for (const a of assignments) {
    const idxs = pickIndices(a);
    const sig = idxs.join(',');
    let g = groups.get(sig);
    if (!g) { g = { values: [], hasDefault: false, idxs }; groups.set(sig, g); order.push(sig); }
    if (a === DEFAULT_TYPE) g.hasDefault = true;
    else g.values.push(a);
  }

  const out: EditorLayoutVariant[] = [];
  for (const sig of order) {
    const g = groups.get(sig)!;
    const outPages: EditorLayoutPage[] = g.idxs.map((idx) => {
      // Drop the now-redundant page-level selector; keep fw / pageNum / rows / pageControls.
      const { value: _v, selectorParamName: _s, ...rest } = pages[idx];
      return rest as EditorLayoutPage;
    });
    const values = [...g.values].sort((a, b) => a - b);
    // A group that also catches the wildcard is the "any other type" fallback.
    const isFallback = g.hasDefault;
    const variant: EditorLayoutVariant = {
      name: isFallback ? (values.length ? `${values.join(',')}+default` : 'Default') : values.join(','),
      value: isFallback ? null : values.join(','),
      // The page-level selector moves up with the value: it says WHICH param
      // `value` keys (e.g. DELAY_TYPE, not the model selector DELAY_MODEL).
      selectorParamName: selParam,
      pages: outPages,
    };
    if (base.fw) variant.fw = base.fw;
    out.push(variant);
  }
  return out;
}

/**
 * Parse a `__block_layout.xml` root into families -> block layout.
 *
 * The family is derived PER VARIANT, not per `EditorControls` component. This
 * is a guard for editor builds that merge components: one component can then
 * host more than one catalog family (e.g. the Delay block's DELAY_* variants
 * and the legacy MultiDelay MULTITAP_* variants in one component), and keying
 * the whole component off the mode of all its controls would let one family
 * swallow the other. The sources the committed layouts are generated from keep
 * those components separate, so there this path never moves a variant. A
 * variant leaves its component's family only when its own controls' prefix is
 * itself a catalog family of the device (`knownFamilies`); otherwise (no own
 * parameter controls, a shared prefix such as AM4's `BLOCK_*` mixer controls,
 * or a catalog without families) it inherits the component's family.
 */
export function parseBlockLayout(
  root: XmlNode,
  resolve: Resolver,
  skipAmp: boolean,
  knownFamilies: ReadonlySet<string>,
  opts: BuildOptions = {},
): Map<string, EditorBlockLayout> {
  const out = new Map<string, EditorBlockLayout>();
  for (const ecs of findAll(root, 'EditorControls')) {
    const editorName = ecs.attrs.name ?? '';
    if (skipAmp && editorName === 'Amp') continue; // real amp comes from __amp_layout*.xml
    const variantsGroup = firstChild(ecs, 'EffectVariants');
    if (!variantsGroup) continue;
    const variantNodes = variantsGroup.children.filter((c) => c.tag === 'EffectVariant');
    const componentFamily = deriveFamily(editorName, ecs);
    const parsed: Array<{ family: string; split: EditorLayoutVariant[] }> = [];
    for (const vn of variantNodes) {
      const own = ownPrefixMode(vn);
      const family = own !== null && knownFamilies.has(own) ? own : componentFamily;
      const pages = buildPages(vn, resolve, editorName, family, opts);
      if (!pages.length) continue;
      const variant: EditorLayoutVariant = {
        name: vn.attrs.name ?? '',
        value: vn.attrs.value !== undefined && vn.attrs.value !== '' ? vn.attrs.value : null,
      };
      const fw = fwFrom(vn.attrs);
      if (fw) variant.fw = fw;
      variant.pages = pages;
      parsed.push({ family, split: splitVariantByPageSelectors(variant, family) });
    }
    // A component that hosts several families names each after its own block.
    const multiFamily = new Set(parsed.map((p) => p.family)).size > 1;
    for (const { family, split } of parsed) {
      const existing = out.get(family);
      if (existing) existing.variants.push(...split);
      else {
        const blockName = multiFamily ? FAMILY_EDITORNAME[family] ?? editorName : editorName;
        out.set(family, { editorName: blockName, family, variants: split });
      }
    }
  }
  return out;
}

/** Parse an fw lower bound out of an amp variant name like "Amp GTE 28.09". */
function ampBounds(name: string, fw?: EditorFwRange): { gte: number | null; lt: number | null } {
  const parse = (s: string | undefined): number | null => {
    if (!s) return null;
    const m = s.replace(',', '.').match(/(\d+)(?:\.(\d+))?/);
    if (!m) return null;
    return Number(m[1]) + (m[2] ? Number(m[2]) / 100 : 0);
  };
  const gteN = name.match(/GTE\s*([\d.]+)/i);
  const ltN = name.match(/LT\s*([\d.]+)/i);
  return {
    gte: parse(gteN?.[1]) ?? parse(fw?.gtet),
    lt: parse(ltN?.[1]) ?? parse(fw?.lt),
  };
}

/** Merge fw-versioned amp_layout files into a single DISTORT block layout. */
export function parseAmpLayouts(files: string[], resolve: Resolver, fwCeiling: number, opts: BuildOptions = {}): EditorBlockLayout | null {
  const variants: EditorLayoutVariant[] = [];
  const bounds: Array<{ gte: number | null; lt: number | null }> = [];
  for (const file of files.sort()) {
    const root = parseXml(readFileSync(file, 'utf8'));
    const ecs = findAll(root, 'EditorControls').find((e) => e.attrs.name === 'Amp');
    if (!ecs) continue;
    const group = firstChild(ecs, 'EffectVariants');
    if (!group) continue;
    for (const vn of group.children.filter((c) => c.tag === 'EffectVariant')) {
      const pages = buildPages(vn, resolve, 'Amp', 'DISTORT', opts);
      if (!pages.length) continue;
      const name = vn.attrs.name ?? '';
      const fw = fwFrom(vn.attrs);
      const variant: EditorLayoutVariant = { name, value: null };
      if (fw) variant.fw = fw;
      variant.pages = pages;
      variants.push(variant);
      bounds.push(ampBounds(name, fw));
    }
  }
  if (!variants.length) return null;
  // Pin the variant whose fw range contains the ceiling; prefer the most
  // specific (highest lower bound). Unbounded variants match everything.
  let pinIdx = -1;
  let pinScore = -1;
  bounds.forEach((b, idx) => {
    const okLow = b.gte === null || fwCeiling >= b.gte;
    const okHigh = b.lt === null || fwCeiling < b.lt;
    if (okLow && okHigh) {
      const score = b.gte ?? 0; // prefer highest matching lower bound
      if (score > pinScore) { pinScore = score; pinIdx = idx; }
    }
  });
  if (pinIdx >= 0) variants[pinIdx].pinned = true;
  return { editorName: 'Amp', family: 'DISTORT', variants };
}

// --------------------------------------------------------------------------
// Device XML discovery (matched by model, never by directory name).
// --------------------------------------------------------------------------
export interface DiscoveredDevice {
  model: string;
  xmlDir: string;
  configName: string;
}

/** Recursively collect every `__block_layout.xml` path under `dir`. */
export function findBlockLayouts(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of entries) {
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) findBlockLayouts(p, out);
    else if (name === '__block_layout.xml') out.push(p);
  }
  return out;
}

/** Highest `__amp_layout_vNNpMM.xml` version in `dir`, or -1 when it has none. */
export function ampLayoutVersion(dir: string): number {
  let best = -1;
  try {
    for (const name of readdirSync(dir)) {
      const m = /^__amp_layout_v(\d+)p(\d+)\.xml$/.exec(name);
      if (m) best = Math.max(best, Number(m[1]) * 100 + Number(m[2]));
    }
  } catch {
    return -1;
  }
  return best;
}

/**
 * Discover editor configs anywhere under `root`, matched by CONFIG/Device model
 * id (never by directory name). The whole tree is walked so the root can be a
 * shared archive that holds several editors at differing depths.
 *
 * Per model the candidate with the highest `__amp_layout_vNNpMM` file wins
 * (T13: content-based pick); discovery order breaks ties. Paths are sorted, so
 * selection is deterministic and stable across runs.
 */
export function discoverDevices(root: string): DiscoveredDevice[] {
  const byModel = new Map<string, { device: DiscoveredDevice; version: number }>();
  const order: string[] = [];
  for (const bl of findBlockLayouts(root).sort()) {
    const xmlDir = dirname(bl);
    const root2 = parseXml(readFileSync(bl, 'utf8'));
    const dev = findAll(root2, 'Device')[0];
    const config = findAll(root2, 'CONFIG')[0] ?? root2;
    const model = dev?.attrs.model ?? '?';
    const version = ampLayoutVersion(xmlDir);
    const current = byModel.get(model);
    if (!current) order.push(model);
    if (!current || version > current.version) {
      byModel.set(model, { device: { model, xmlDir, configName: config.attrs.name ?? '' }, version });
    }
  }
  return order.map((model) => byModel.get(model)!.device);
}

// --------------------------------------------------------------------------
// Emission.
// --------------------------------------------------------------------------
function sortedFamilyMap(m: Map<string, EditorBlockLayout>): DeviceEditorLayouts {
  const out: Record<string, EditorBlockLayout> = {};
  for (const key of [...m.keys()].sort()) out[key] = m.get(key)!;
  return out;
}

function countStats(layouts: DeviceEditorLayouts) {
  let variants = 0, pages = 0, controls = 0, withParam = 0, joined = 0;
  let pagesWithPageControls = 0, pageControls = 0;
  for (const fam of Object.values(layouts)) {
    for (const v of fam.variants) {
      variants++;
      for (const p of v.pages) {
        pages++;
        if (p.pageControls) { pagesWithPageControls++; pageControls += p.pageControls.length; }
        for (const r of p.rows) {
          for (const c of r.controls) {
            controls++;
            if (c.paramName) { withParam++; if (c.paramId !== null) joined++; }
          }
        }
      }
    }
  }
  return { families: Object.keys(layouts).length, variants, pages, controls, withParam, joined, pagesWithPageControls, pageControls };
}

/**
 * Compact deterministic serialiser: one control per line (like the prior
 * layout files), so the data files stay reviewable and diff-clean instead of
 * exploding to one scalar per line.
 */
export function serialize(layouts: DeviceEditorLayouts): string {
  const j = (v: unknown) => JSON.stringify(v);
  const lines: string[] = ['{'];
  const famKeys = Object.keys(layouts);
  famKeys.forEach((fk, fi) => {
    const block = layouts[fk];
    lines.push(`  ${j(fk)}: {`);
    lines.push(`    "editorName": ${j(block.editorName)},`);
    lines.push(`    "family": ${j(block.family)},`);
    if (block.revision !== undefined) lines.push(`    "revision": ${j(block.revision)},`);
    lines.push(`    "variants": [`);
    block.variants.forEach((v, vi) => {
      const head: string[] = [`"name": ${j(v.name)}`, `"value": ${j(v.value)}`];
      if (v.selectorParamName !== undefined) head.push(`"selectorParamName": ${j(v.selectorParamName)}`);
      if (v.fw) head.push(`"fw": ${j(v.fw)}`);
      if (v.pinned) head.push(`"pinned": true`);
      lines.push(`      { ${head.join(', ')}, "pages": [`);
      v.pages.forEach((p, pi) => {
        const ph: string[] = [`"name": ${j(p.name)}`];
        if (p.id !== undefined) ph.push(`"id": ${j(p.id)}`);
        if (p.layoutName !== undefined) ph.push(`"layoutName": ${j(p.layoutName)}`);
        if (p.pageNum !== undefined) ph.push(`"pageNum": ${p.pageNum}`);
        if (p.fw) ph.push(`"fw": ${j(p.fw)}`);
        if (p.value !== undefined) ph.push(`"value": ${j(p.value)}`);
        if (p.selectorParamName !== undefined) ph.push(`"selectorParamName": ${j(p.selectorParamName)}`);
        if (p.template) ph.push(`"template": ${j(p.template)}`);
        if (p.fixed) ph.push(`"fixed": ${j(p.fixed)}`);
        lines.push(`        { ${ph.join(', ')}, "rows": [`);
        p.rows.forEach((r, ri) => {
          const rowHead = r.index !== undefined ? `"section": ${j(r.section)}, "index": ${r.index}, ` : `"section": ${j(r.section)}, `;
          lines.push(`          { ${rowHead}"controls": [`);
          r.controls.forEach((c) => lines.push(`            ${j(c)},`));
          lines.push(`          ] }${ri < p.rows.length - 1 ? ',' : ''}`);
        });
        if (p.pageControls) {
          lines.push(`        ], "pageControls": [`);
          p.pageControls.forEach((c) => lines.push(`          ${j(c)},`));
        }
        lines.push(`        ] }${pi < v.pages.length - 1 ? ',' : ''}`);
      });
      lines.push(`      ] }${vi < block.variants.length - 1 ? ',' : ''}`);
    });
    lines.push(`    ]`);
    lines.push(`  }${fi < famKeys.length - 1 ? ',' : ''}`);
  });
  lines.push('}');
  return lines.join('\n');
}

function emit(
  filePath: string,
  constName: string,
  header: string,
  layouts: DeviceEditorLayouts,
): void {
  const content = `${header}\n/* eslint-disable */\nimport type { DeviceEditorLayouts } from '${relImport(filePath)}';\n\nexport const ${constName}: DeviceEditorLayouts = ${serialize(layouts)};\n`;
  writeFileSync(filePath, content);
}

/** Relative import path from a generated file to src/editorGeometry.js. */
function relGeometryImport(filePath: string): string {
  const fromDir = dirname(filePath);
  const target = join(REPO, 'src', 'editorGeometry.js');
  let rel = relative(fromDir, target).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

/** The device's metric tables as the emitted geometry contract (null when it has no canvas, e.g. AM4). */
export function buildDeviceGeometry(
  dev: { editor: string; editorVersion: string | null },
  metrics: EditorMetrics,
): EditorDeviceGeometry | null {
  if (!metrics.canvas) return null;
  const widgets: Record<string, EditorWidgetFootprint> = {};
  for (const name of [...metrics.footprints.keys()].sort()) widgets[name] = metrics.footprints.get(name)!;
  const templates: Record<string, { parameters: EditorPageGrid; mixer?: EditorPageGrid; fixed?: EditorPageFixed }> = {};
  for (const name of [...metrics.pages.keys()].sort()) {
    const def = metrics.pages.get(name)!;
    templates[name] = {
      parameters: { ...def.parameters },
      ...(def.mixer ? { mixer: { ...def.mixer } } : {}),
      ...(def.fixed ? { fixed: { ...def.fixed } } : {}),
    };
  }
  return {
    schema: EDITOR_GEOMETRY_SCHEMA,
    editor: dev.editor,
    editorVersion: dev.editorVersion,
    canvas: { ...metrics.canvas },
    ...(metrics.mixerDivider ? { mixerDivider: { ...metrics.mixerDivider } } : {}),
    widgets,
    templates,
  };
}

function geometryHeader(deviceLabel: string, editor: string, editorVersion: string | null, constName: string): string {
  return [
    `// GENERATED by scripts/gen-editor-layouts.ts — DO NOT EDIT BY HAND.`,
    `// ${deviceLabel} editor geometry — ${editor}${editorVersion ? ` ${editorVersion}` : ''} (schema 1, see src/editorGeometry.ts).`,
    `//`,
    `// Canvas, mixer divider, widget footprints (GenericControls direct children only) and the`,
    `// PageLayout templates' grids and fixed button anchors. Access:`,
    `// \`${constName}.templates['LAYOUT_MIXER1'].parameters\`.`,
  ].join('\n');
}

function emitGeometry(
  filePath: string,
  constName: string,
  header: string,
  geometry: EditorDeviceGeometry | null,
): void {
  const body = geometry ? JSON.stringify(geometry, null, 2) : 'null';
  const type = geometry ? 'EditorDeviceGeometry' : 'null';
  const content = `${header}\n/* eslint-disable */\nimport type { EditorDeviceGeometry } from '${relGeometryImport(filePath)}';\n\nexport const ${constName}: ${type} = ${body};\n`;
  writeFileSync(filePath, content);
}

/** Relative import path from a generated file to src/editorLayouts.js. */
function relImport(filePath: string): string {
  const fromDir = dirname(filePath);
  const target = join(REPO, 'src', 'editorLayouts.js');
  let rel = relative(fromDir, target).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

// --------------------------------------------------------------------------
// Main.
// --------------------------------------------------------------------------
export interface DeviceTarget {
  key: string;
  label: string;
  ceiling: number;
  /** Editor application name (geometry provenance; no path). */
  editor: string;
  /** Editor version the config was taken from, or null when unknown. */
  editorVersion: string | null;
}

export const MODEL_TO_DEVICE: Record<string, DeviceTarget> = {
  '16': { key: 'axe-fx-iii', label: 'Axe-Fx III', ceiling: 32.05, editor: 'Axe-Edit III', editorVersion: '1.14.33' },
  '17': { key: 'fm3', label: 'FM3', ceiling: 12.0, editor: 'FM3-Edit', editorVersion: '1.07.15' },
  '18': { key: 'fm9', label: 'FM9', ceiling: 11.0, editor: 'FM9-Edit', editorVersion: '1.03.19' },
  '21': { key: 'am4', label: 'AM4', ceiling: 0, editor: 'AM4-Edit', editorVersion: null },
};

function headerFor(deviceLabel: string, sourceNote: string, constName: string): string {
  return [
    `// GENERATED by scripts/gen-editor-layouts.ts — DO NOT EDIT BY HAND.`,
    `// ${deviceLabel} editor block-editor UI layouts (v2 schema, see src/editorLayouts.ts).`,
    `//`,
    `// ${sourceNote}`,
    `//`,
    `// Keyed by catalog family symbol. Each block carries its block-type variants`,
    `// (keyed by the editor's block-type selector value), each variant its pages`,
    `// (tabs), each page its rows, each row its controls in editor order. Every`,
    `// control's paramId is the join of its editor parameterName against the`,
    `// device parameter catalog (null when the name has no catalog entry).`,
    `// Controls the editor places directly on a page, outside its rows, are in that`,
    `// page's optional \`pageControls\` (editor order, same shape as a row control;`,
    `// its paramId is also null when the parameter belongs to another family).`,
    `// Firmware-versioned amp variants are all retained; the one pinned to the`,
    `// current firmware ceiling carries \`pinned: true\`. Access:`,
    `// \`${constName}.REVERB.variants[0].pages\`.`,
  ].join('\n');
}

async function main() {
  const root = process.env.FORGEFX_MIDI_EDITOR_XML_ROOT;
  if (!root) {
    console.error('FATAL: set FORGEFX_MIDI_EDITOR_XML_ROOT to the editor-config XML source root.');
    process.exit(2);
  }
  if (!existsSync(root)) {
    console.error(`FATAL: FORGEFX_MIDI_EDITOR_XML_ROOT does not exist: ${root}`);
    process.exit(2);
  }
  const devices = discoverDevices(root);
  console.log('Discovered editor configs (by model):');
  for (const d of devices) console.log(`  model ${d.model} -> ${MODEL_TO_DEVICE[d.model]?.label ?? '?'}  [${d.configName}]  ${d.xmlDir}`);

  const warnings = new Set<string>();
  const warn = (kind: string, name: string): void => { if (warnings.size < 5000) warnings.add(`${kind}:${name}`); };
  const targets: Array<{ file: string; constName: string; label: string }> = [];

  for (const d of devices) {
    const dev = MODEL_TO_DEVICE[d.model];
    if (!dev) continue;

    let catalog: ParamCatalog;
    let outFile: string;
    let constName: string;
    let geoFile: string;
    let geoConstName: string;
    if (dev.key === 'am4') {
      catalog = await am4Catalog();
      outFile = join(REPO, 'src', 'am4', 'editorLayouts.generated.ts');
      constName = 'AM4_LAYOUTS';
      geoFile = join(REPO, 'src', 'am4', 'editorGeometry.generated.ts');
      geoConstName = 'AM4_EDITOR_GEOMETRY';
    } else if (dev.key === 'fm9') {
      catalog = await gen3Catalog('../src/gen3/fm9/params.js', 'FM9_PARAMS');
      outFile = join(REPO, 'src', 'gen3', 'fm9', 'layouts.generated.ts');
      constName = 'FM9_LAYOUTS';
      geoFile = join(REPO, 'src', 'gen3', 'fm9', 'editorGeometry.generated.ts');
      geoConstName = 'FM9_EDITOR_GEOMETRY';
    } else if (dev.key === 'fm3') {
      catalog = await gen3Catalog('../src/gen3/fm3/params.js', 'FM3_PARAMS');
      outFile = join(REPO, 'src', 'gen3', 'fm3', 'layouts.generated.ts');
      constName = 'FM3_LAYOUTS';
      geoFile = join(REPO, 'src', 'gen3', 'fm3', 'editorGeometry.generated.ts');
      geoConstName = 'FM3_EDITOR_GEOMETRY';
    } else {
      catalog = await gen3Catalog('../src/gen3/axe-fx-iii/params.js', 'PARAMS');
      outFile = join(REPO, 'src', 'gen3', 'axe-fx-iii', 'layouts.generated.ts');
      constName = 'AXE3_LAYOUTS';
      geoFile = join(REPO, 'src', 'gen3', 'axe-fx-iii', 'editorGeometry.generated.ts');
      geoConstName = 'AXE3_EDITOR_GEOMETRY';
    }
    const resolve = catalog.resolve;

    // The editor's metric tables (page grids + widget px geometry) live beside the layout XML.
    const compFile = join(d.xmlDir, '__components.xml');
    const metrics = existsSync(compFile) ? parseComponents(parseXml(readFileSync(compFile, 'utf8'))) : undefined;
    if (!metrics) console.warn(`WARN: ${dev.label}: no __components.xml — no template/size fields.`);
    const opts: BuildOptions = { ...(metrics ? { metrics } : {}), warn };

    const ampFiles = readdirSync(d.xmlDir)
      .filter((f) => f.startsWith('__amp_layout') && f.endsWith('.xml'))
      .map((f) => join(d.xmlDir, f));

    const blRoot = parseXml(readFileSync(join(d.xmlDir, '__block_layout.xml'), 'utf8'));
    const map = parseBlockLayout(blRoot, resolve, ampFiles.length > 0, catalog.families, opts);

    if (ampFiles.length) {
      const amp = parseAmpLayouts(ampFiles, resolve, dev.ceiling, opts);
      if (amp) map.set('DISTORT', amp);
    }

    const parsed = sortedFamilyMap(map);
    stampPageIds(parsed);
    const geometry = metrics ? buildDeviceGeometry(dev, metrics) : null;
    const layouts = stampRevisions(parsed, geometry);
    const sourceNote =
      dev.key === 'am4'
        ? `Source: ${d.configName} config. Amp is inline (no separate amp layout).`
        : `Source: ${d.configName} editor config (firmware ceiling ${dev.ceiling.toFixed(2)}). Amp layout is firmware-versioned; historical variants retained.`;

    const stats = countStats(layouts);
    const rate = stats.withParam ? ((stats.joined / stats.withParam) * 100).toFixed(1) : 'n/a';
    emit(outFile, constName, headerFor(dev.label, sourceNote, constName), layouts);
    emitGeometry(geoFile, geoConstName, geometryHeader(dev.label, dev.editor, dev.editorVersion, geoConstName), geometry);
    console.log(
      `\n${dev.label}: families=${stats.families} variants=${stats.variants} pages=${stats.pages} ` +
        `controls=${stats.controls} paramCtrls=${stats.withParam} joined=${stats.joined} (${rate}%) ` +
        `pageControls=${stats.pageControls} on ${stats.pagesWithPageControls} pages, geometry=${geometry ? 'yes' : 'null'}`,
    );
    console.log(`  -> ${outFile}`);
    console.log(`  -> ${geoFile}`);
    targets.push({ file: outFile, constName, label: dev.label });
  }

  // Sanity: widget kinds all in the known set.
  console.log(`\nWidget kinds: ${EDITOR_WIDGET_KINDS.join(', ')}`);

  // Warning report: every page layout / widget token / visibility symbol that could not be resolved. A miss
  // emits NO field (never invented data); the printed list is the review surface for the next regeneration.
  const all = [...warnings].sort();
  console.log(`\nWarnings: ${all.length} unresolved name(s) (no field emitted)`);
  for (const w of all.slice(0, 60)) console.log(`  ${w}`);
  if (all.length > 60) console.log(`  … ${all.length - 60} more`);
}

/** True when this file is the process entry (not imported, e.g. by the generator unit test): the entry path may
 *  lack the extension and may lead through a link, so real paths are compared. */
function isEntry(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const self = realpathSync.native(fileURLToPath(import.meta.url));
  return [argv1, `${argv1}.ts`].some((p) => existsSync(p) && realpathSync.native(p) === self);
}

if (isEntry()) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}