/**
 * Editor geometry contract (WP10): the pixel/grid geometry of the Fractal
 * desktop editors' block pages, and the pure helpers shared by the generator
 * and the resolvers.
 *
 * This module is pure and browser-safe: no Node imports, no side effects. The
 * generated per-device `editorGeometry.generated.ts` files implement
 * {@link EditorDeviceGeometry}; {@link resolvePageGeometry} turns one of those
 * plus a page into the page's {@link EditorPageGeometry}.
 */
import type {
  EditorControlSpan,
  EditorLayoutControl,
  EditorLayoutPage,
  EditorLayoutRow,
  EditorPageFixed,
  EditorPageGrid,
  EditorWidgetKind,
} from './editorLayouts.js';

/** Schema version of {@link EditorDeviceGeometry} / {@link EditorPageGeometry}. */
export const EDITOR_GEOMETRY_SCHEMA = 1 as const;

/** Version of the page-geometry resolver the generated data was shaped for. */
export const EDITOR_GEOMETRY_RESOLVER = 1 as const;

/** A px rectangle. */
export interface EditorRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A footprint kind: a normalised widget kind, or one of the editor's non-widget decorations. */
export type EditorFootprintKind = EditorWidgetKind | 'sectionLabel' | 'separator' | 'fixedButton';

/** One widget's px footprint, read from the editor's `GenericControls` direct children. */
export interface EditorWidgetFootprint {
  w: number;
  h: number;
  kind: EditorFootprintKind;
  /** Smaller than 80 % of the knob's height or width (derived from the table, no widget lists). */
  compact: boolean;
  /** Widget `vertical` flag, meter `mode`, or a wider-than-tall footprint. */
  orientation?: 'vertical' | 'horizontal';
  /** Which control attribute supplies the real extent, for widgets whose table size is a stub. */
  extent?: 'colCount' | 'pixelCount' | 'separatorHeight';
}

/** The editor's metric tables for one device: canvas, divider, widget footprints and page templates. */
export interface EditorDeviceGeometry {
  schema: 1;
  editor: string;
  editorVersion: string | null;
  canvas: EditorRect;
  mixerDivider?: EditorRect;
  widgets: Readonly<Record<string, EditorWidgetFootprint>>;
  templates: Readonly<
    Record<string, { parameters: EditorPageGrid; mixer?: EditorPageGrid; fixed?: EditorPageFixed }>
  >;
}

/** A diagnostic the page resolver can attach to an occurrence. */
export type EditorGeometryIssue =
  | 'unknown-widget'
  | 'no-template'
  | 'no-mixer-region'
  | 'no-anchor'
  | 'cursor-after-conditional'
  | 'outside-canvas'
  | 'zero-extent'
  | 'synthetic';

/** One control occurrence's resolved geometry. */
export interface EditorOccurrenceGeometry {
  rect: EditorRect | null;
  /**
   * Where the occurrence sits. `parameters` and `mixer` are the page's two
   * grids; `page` is a page-level control (fixed button or `pageControls`
   * entry); `side` is a control left of the parameter field (the editor's side
   * area, e.g. the Cab Align zoom switch), never an error.
   */
  region: 'parameters' | 'mixer' | 'page' | 'side';
  how: 'exact' | 'col' | 'cursor' | 'fixed-anchor' | 'none';
  col?: number;
  row?: number;
  kind: EditorFootprintKind;
  compact: boolean;
  orientation?: 'vertical' | 'horizontal';
  issue?: EditorGeometryIssue;
}

/** One page's resolved geometry (parameters region always; mixer only when the template has one). */
export interface EditorPageGeometry {
  schema: 1;
  status: 'complete' | 'partial' | 'none';
  canvas: EditorRect;
  parameters: EditorPageGrid & { cols: number; rows: number };
  mixer?: EditorPageGrid & { cols: number; rows: number; divider?: EditorRect };
  /** Union of the rects that resolved left of the parameter field (region `side`). */
  side?: EditorRect;
  issues: { oid: string; issue: EditorGeometryIssue }[];
}

/**
 * Canonical (sorted-key) JSON of `value` hashed to 16 hex chars. Pure, stable
 * across deep clones, and independent of object key insertion order. Used for
 * the per-family `revision` and for content-derived ids.
 *
 * `undefined` canonicalises to `null` at every depth — as the value itself, as
 * an array entry and as an object property value — so `layoutDigest(undefined)`
 * is the digest of `null`, and an explicitly absent property hashes the same as
 * one set to `null`.
 */
export function layoutDigest(value: unknown): string {
  const text = JSON.stringify(canonical(value));
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  a ^= a >>> 16;
  a = Math.imul(a, 0x7feb352d);
  a ^= a >>> 15;
  b ^= b >>> 13;
  b = Math.imul(b, 0x5bd1e995);
  b ^= b >>> 16;
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Recursively copy plain objects with their keys sorted; arrays keep their order; `undefined` becomes `null`. */
function canonical(value: unknown): unknown {
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) out[key] = canonical(src[key]);
    return out;
  }
  return value;
}

/** Page-wide button tokens and the template anchor each of them sits at. */
const FIXED_ANCHORS: Readonly<Record<string, keyof EditorPageFixed>> = {
  btnBypass: 'bypass',
  btnIgnoreScene: 'sceneIgnore',
  btnKillDry: 'killDry',
};

/** The grid a page without a known template reports: no origin, no pitch. */
const NO_GRID: EditorPageGrid = { x: 0, y: 0, dx: 0, dy: 0 };

/**
 * The stable id of one control occurrence: its page, the section it sits in
 * (`p` parameters, `m` mixer, `pc` page-level), the source row index (empty
 * rows count, so an empty row before a row changes the row part but never the
 * ordinal) and the control's document ordinal in that row.
 */
export function occurrenceId(pageId: string, where: 'p' | 'm' | 'pc', rowIndex: number, ord: number): string {
  return `${pageId}/${where}.${rowIndex}.${ord}`;
}

/** Deep copy of plain page data (arrays and objects); primitives pass through. */
function copyPage<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => copyPage(entry)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      out[key] = copyPage((value as Record<string, unknown>)[key]);
    }
    return out as T;
  }
  return value;
}

/** `"x,y"` → `{ x, y }`; null unless both parts are finite numbers. */
function parseAnchor(value: string | undefined): { x: number; y: number } | null {
  if (value == null) return null;
  const parts = value.split(',');
  if (parts.length !== 2) return null;
  const x = Number(parts[0]!.trim());
  const y = Number(parts[1]!.trim());
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** Smallest rect containing every entry (the caller guarantees at least one). */
function unionRect(rects: readonly EditorRect[]): EditorRect {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const rect of rects) {
    x1 = Math.min(x1, rect.x);
    y1 = Math.min(y1, rect.y);
    x2 = Math.max(x2, rect.x + rect.w);
    y2 = Math.max(y2, rect.y + rect.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/**
 * Apply the editor's data-driven extent overrides to a control's rect, whatever
 * its placement (exact, explicit column or implicit cursor): a section label
 * spans `col_count · dx` (or `pixel_count`) and is 20 px high unless its
 * footprint says otherwise, a separator is `seperator_height` high.
 */
function applySpan(
  rect: EditorRect,
  kind: EditorFootprintKind,
  span: EditorControlSpan | undefined,
  grid: EditorPageGrid,
): void {
  if (kind === 'sectionLabel') {
    rect.w = span?.cols != null ? span.cols * grid.dx : (span?.px ?? rect.w);
    if (!(rect.h > 0)) rect.h = 20;
  } else if (kind === 'separator' && span?.height != null) {
    rect.h = span.height;
  }
}

/**
 * Resolve one page's pixel geometry against its device geometry: a pure
 * function that returns a COPY of `page` with `geometry` set and every control
 * carrying its occurrence `oid` and `geo`. A null `geo` (AM4, no editor
 * metrics) returns the page unchanged.
 *
 * Rules (WP10 Stage 1 decisions):
 * - `positionExact` is the widget rect's top-left including its caption; it
 *   wins over `col`/offsets and takes no column.
 * - `offsetX` is SET-AND-CARRY (WP10 Stage 2 review, rule C): the latest value
 *   seen in the row REPLACES the running offset and applies to that control and
 *   the following column controls; an explicit `offsetX="0"` resets it. It never
 *   accumulates (which pushed the PITCH mixer-side controls over the mixer
 *   divider). `offsetY` applies to its own control only.
 * - A control without `col` and without `positionExact` takes the ordinal
 *   among the row's column-consuming controls PRESENT IN THE PAGE (spacer = 1,
 *   fixed buttons and exact placements = 0). The page is already firmware- and
 *   selector-pruned; the resolver never prunes.
 * - A rect left of the parameter field is region `side` (no error). Every other
 *   rect must stay CONTAINED in the canvas (2 px tolerance on the right and
 *   bottom edges) or it keeps its rect and gets `outside-canvas`; a dialog page
 *   (template name carrying `DIALOG`) draws its own frame and is exempt.
 * - The editor's extent overrides (`span`) apply to exact, explicit-column and
 *   cursor placements alike; a zero-extent rect keeps its geometry and gets
 *   `zero-extent`, and a page with a zero-extent RENDERED control is `partial`.
 * - An implicit-column control after a `visibleIf`-gated column control gets
 *   `cursor-after-conditional`: the gate can hide at runtime, so its column is
 *   not fixed. Its rect stays.
 */
export function resolvePageGeometry(page: EditorLayoutPage, geo: EditorDeviceGeometry | null): EditorLayoutPage {
  if (!geo) return page;
  const pageId = page.id ?? 'page';
  const canvas = { ...geo.canvas };
  const templateName = page.template?.name ?? page.layoutName;
  const template = templateName === undefined ? undefined : geo.templates[templateName];
  /** A dialog template (e.g. the Sequencer) draws its own frame, not the editor canvas. */
  const dialog = /DIALOG/i.test(templateName ?? '');
  const issues: EditorPageGeometry['issues'] = [];
  const sideRects: EditorRect[] = [];
  let cols = 0;
  let rows = 0;
  let mixerCols = 0;
  let mixerRows = 0;

  /**
   * Region/issue post-processing shared by every resolved rect. A rect left of
   * the parameter field is region `side` (its own area, exempt from the canvas
   * rule). Every other rect must be fully CONTAINED in the canvas: its right
   * edge > `canvas.x + w` or its bottom edge > `canvas.y + h` (2 px tolerance)
   * keeps its geometry and gets `outside-canvas`. A dialog page (its template
   * name carries `DIALOG`) is not on the canvas and is exempt. A zero-extent
   * rect is kept and flagged `zero-extent` when it carries no placement issue.
   */
  const finish = (occ: EditorOccurrenceGeometry): EditorOccurrenceGeometry => {
    if (occ.rect == null || occ.issue != null) return occ;
    const { x, y, w, h } = occ.rect;
    if (!dialog) {
      if (x + w <= canvas.x || x < canvas.x - 2) return { ...occ, region: 'side' };
      if (x + w > canvas.x + canvas.w + 2 || y + h > canvas.y + canvas.h + 2) {
        return { ...occ, issue: 'outside-canvas' };
      }
    }
    if (w <= 0 || h <= 0) return { ...occ, issue: 'zero-extent' };
    return occ;
  };

  const shapeOf = (control: EditorLayoutControl): Pick<EditorOccurrenceGeometry, 'kind' | 'compact' | 'orientation'> => {
    if (control.widget === 'spacer') return { kind: 'spacer', compact: false };
    const footprint = geo.widgets[control.rawWidget];
    return {
      kind: footprint?.kind ?? 'unknown',
      compact: footprint?.compact ?? false,
      ...(footprint?.orientation ? { orientation: footprint.orientation } : {}),
    };
  };

  /** Shape after a `span` extent override: the RESOLVED rect decides the orientation (a separator's height makes it vertical). */
  const oriented = (
    shape: Pick<EditorOccurrenceGeometry, 'kind' | 'compact' | 'orientation'>,
    control: EditorLayoutControl,
    rect: EditorRect,
  ): Pick<EditorOccurrenceGeometry, 'kind' | 'compact' | 'orientation'> => {
    if (!control.span) return shape;
    if (rect.h > rect.w) return { ...shape, orientation: 'vertical' };
    if (rect.w > rect.h) return { ...shape, orientation: 'horizontal' };
    return shape;
  };

  /** The fixed-button occurrence of `control`, or null when it is not one. */
  const fixedOccurrence = (control: EditorLayoutControl): EditorOccurrenceGeometry | null => {
    const anchorKey = FIXED_ANCHORS[control.rawWidget];
    if (anchorKey === undefined) return null;
    const footprint = geo.widgets[control.rawWidget];
    const at = parseAnchor(template?.fixed?.[anchorKey]);
    const rect = at ? { x: at.x, y: at.y, w: footprint?.w ?? 0, h: footprint?.h ?? 0 } : null;
    return finish({
      rect,
      region: 'page',
      how: 'fixed-anchor',
      kind: footprint?.kind ?? 'fixedButton',
      compact: footprint?.compact ?? true,
      ...(footprint?.orientation ? { orientation: footprint.orientation } : {}),
      ...(rect ? {} : { issue: 'no-anchor' }),
    });
  };

  /** One row control: fixed button, spacer, exact placement, or grid column. */
  const placeInRow = (
    control: EditorLayoutControl,
    section: 'parameters' | 'mixer',
    rowIndex: number,
    col: number | undefined,
    rowOffsetX: number,
  ): EditorOccurrenceGeometry => {
    const fixed = fixedOccurrence(control);
    if (fixed) return fixed;
    if (control.widget === 'spacer') {
      return {
        rect: null,
        region: section,
        how: col === undefined ? 'none' : control.placement?.col != null ? 'col' : 'cursor',
        ...(col === undefined ? {} : { col }),
        kind: 'spacer',
        compact: false,
      };
    }
    const shape = shapeOf(control);
    const footprint = geo.widgets[control.rawWidget];
    const colPart = col === undefined ? {} : { col };
    if (!template) return { rect: null, region: section, how: 'none', ...colPart, ...shape, issue: 'no-template' };
    const grid = section === 'mixer' ? template.mixer : template.parameters;
    if (!grid) return { rect: null, region: section, how: 'none', ...colPart, ...shape, issue: 'no-mixer-region' };
    if (!footprint) return { rect: null, region: section, how: 'none', ...colPart, ...shape, issue: 'unknown-widget' };
    const exact = control.placement?.positionExact;
    if (exact !== undefined) {
      const at = parseAnchor(exact);
      if (!at) return { rect: null, region: section, how: 'none', ...shape, issue: 'no-anchor' };
      const rect: EditorRect = { x: at.x, y: at.y, w: footprint.w, h: footprint.h };
      applySpan(rect, footprint.kind, control.span, grid);
      return finish({ rect, region: section, how: 'exact', ...oriented(shape, control, rect) });
    }
    const rect: EditorRect = {
      x: grid.x + (col ?? 0) * grid.dx + rowOffsetX,
      y: grid.y + rowIndex * grid.dy + (control.placement?.offsetY ?? 0),
      w: footprint.w,
      h: footprint.h,
    };
    // The editor sizes a label / separator by its data span, not by its table stub.
    applySpan(rect, footprint.kind, control.span, grid);
    return finish({
      rect,
      region: section,
      how: control.placement?.col != null ? 'col' : 'cursor',
      ...colPart,
      ...oriented(shape, control, rect),
    });
  };

  /** One page-level control: fixed button, spacer, exact placement, or no anchor. */
  const placeOnPage = (control: EditorLayoutControl): EditorOccurrenceGeometry => {
    const fixed = fixedOccurrence(control);
    if (fixed) return fixed;
    if (control.widget === 'spacer') return { rect: null, region: 'page', how: 'none', kind: 'spacer', compact: false };
    const shape = shapeOf(control);
    const footprint = geo.widgets[control.rawWidget];
    if (!footprint) return { rect: null, region: 'page', how: 'none', ...shape, issue: 'unknown-widget' };
    const exact = control.placement?.positionExact;
    if (exact === undefined) return { rect: null, region: 'page', how: 'none', ...shape, issue: 'no-anchor' };
    const at = parseAnchor(exact);
    if (!at) return { rect: null, region: 'page', how: 'none', ...shape, issue: 'no-anchor' };
    const rect: EditorRect = { x: at.x, y: at.y, w: footprint.w, h: footprint.h };
    applySpan(rect, footprint.kind, control.span, template?.parameters ?? NO_GRID);
    return finish({ rect, region: 'page', how: 'exact', ...oriented(shape, control, rect) });
  };

  const copy = copyPage(page);
  const outRows: EditorLayoutRow[] = copy.rows.map((row, rowAt) => {
    const rowIndex = row.index ?? rowAt;
    const section = row.section;
    const where = section === 'mixer' ? 'm' : 'p';
    let cursor = 0;
    let offsetX = 0;
    let conditionalBefore = false;
    const controls = row.controls.map((control, at) => {
      const ord = control.ord ?? at;
      const oid = occurrenceId(pageId, where, rowIndex, ord);
      const consumesColumn =
        FIXED_ANCHORS[control.rawWidget] === undefined && control.placement?.positionExact === undefined;
      let col: number | undefined;
      let rowOffsetX = 0;
      if (consumesColumn) {
        col = control.placement?.col ?? cursor;
        cursor += 1;
        if (control.placement?.offsetX !== undefined) offsetX = control.placement.offsetX;
        rowOffsetX = offsetX;
      }
      const occurrence = placeInRow(control, section, rowIndex, col, rowOffsetX);
      if (occurrence.region !== 'page') occurrence.row = rowIndex;
      // A cursor-placed control after a runtime-visible gate keeps its rect but its column is not fixed.
      if (
        consumesColumn &&
        control.widget !== 'spacer' &&
        control.placement?.col == null &&
        conditionalBefore &&
        occurrence.issue == null
      ) {
        occurrence.issue = 'cursor-after-conditional';
      }
      if (consumesColumn && control.visibleIf) conditionalBefore = true;
      if (occurrence.region === 'parameters') {
        if (col !== undefined) cols = Math.max(cols, col + 1);
        rows = Math.max(rows, rowIndex + 1);
      } else if (occurrence.region === 'mixer') {
        if (col !== undefined) mixerCols = Math.max(mixerCols, col + 1);
        mixerRows = Math.max(mixerRows, rowIndex + 1);
      }
      if (occurrence.issue) issues.push({ oid, issue: occurrence.issue });
      if (occurrence.region === 'side' && occurrence.rect) sideRects.push(occurrence.rect);
      return { ...control, oid, geo: occurrence };
    });
    return { ...row, controls };
  });

  let outPageControls: EditorLayoutControl[] | undefined;
  if (copy.pageControls) {
    outPageControls = copy.pageControls.map((control, at) => {
      const ord = control.ord ?? at;
      const oid = occurrenceId(pageId, 'pc', 0, ord);
      const occurrence = placeOnPage(control);
      if (occurrence.issue) issues.push({ oid, issue: occurrence.issue });
      if (occurrence.region === 'side' && occurrence.rect) sideRects.push(occurrence.rect);
      return { ...control, oid, geo: occurrence };
    });
  }

  const resolved = [...outRows.flatMap((row) => row.controls), ...(outPageControls ?? [])];
  /** A control the operator reads or turns, as opposed to a label / separator / fixed chrome. */
  const isRendered = (kind: string): boolean =>
    kind !== 'spacer' && kind !== 'label' && kind !== 'sectionLabel' && kind !== 'separator' && kind !== 'fixedButton';
  const complete =
    template !== undefined &&
    resolved.every(
      (control) =>
        control.geo!.rect != null || control.geo!.kind === 'spacer' || control.geo!.kind === 'fixedButton',
    ) &&
    resolved.every((control) => {
      const rect = control.geo!.rect;
      return rect == null || !isRendered(control.geo!.kind) || (rect.w > 0 && rect.h > 0);
    });

  const geometry: EditorPageGeometry = {
    schema: EDITOR_GEOMETRY_SCHEMA,
    status: template === undefined ? 'none' : complete ? 'complete' : 'partial',
    canvas,
    parameters: { ...(template?.parameters ?? NO_GRID), cols, rows },
    ...(template?.mixer
      ? {
          mixer: {
            ...template.mixer,
            cols: mixerCols,
            rows: mixerRows,
            ...(geo.mixerDivider
              ? {
                  divider: {
                    x: template.mixer.x + geo.mixerDivider.x,
                    y: geo.mixerDivider.y,
                    w: geo.mixerDivider.w,
                    h: geo.mixerDivider.h,
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(sideRects.length ? { side: unionRect(sideRects) } : {}),
    issues,
  };

  return {
    ...copy,
    rows: outRows,
    ...(outPageControls ? { pageControls: outPageControls } : {}),
    geometry,
  };
}
