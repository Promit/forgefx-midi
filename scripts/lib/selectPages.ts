/**
 * Read-only mirror of the host's (ForgeFX) page/variant selection.
 *
 * The codec ships the editor layouts as source data; the host resolves them to
 * the pages the editor actually shows for a block's CURRENT state (type value,
 * selector values, connected firmware). This module mirrors that selection so
 * dev tooling (`scripts/layouts-report.ts`) and the geometry suite
 * (`test/editor-geometry.test.ts`) select the same pages the server serves —
 * without the codec depending on a host and without the host's private
 * helpers being exported.
 *
 * Rules mirrored 1:1 (see the host's `selectVariant` / `resolvePagesAt` /
 * `pruneControlsByFw`):
 * - firmware gates: `gtet` inclusive lower, `lt` exclusive upper, both form a
 *   range; a page/variant/control without a gate always holds;
 * - variants: only those with a page that holds on the firmware take part; the
 *   key is the folded selector's current value when a variant names one, else
 *   the block-type value; then value-list membership, then unconditional
 *   (`value === null`) variants; firmware siblings collapse per `preferFw`,
 *   then the pinned variant, then the preferred name, then the first;
 * - pages: firmware-gated pages drop, same-named pages group in source order,
 *   each group collapses to the selector-matching page (its catch-all default
 *   when nothing explicit matches) and firmware siblings per `preferFw`;
 * - controls: a control whose firmware gate does not hold is pruned.
 *
 * Pure: no Node imports, no side effects.
 */
import type {
  EditorFwRange,
  EditorLayoutPage,
  EditorLayoutVariant,
  EditorBlockLayout,
  EditorLayoutRow,
} from '../../src/editorLayouts.js';

/** The firmware level the newest firmware stands for: every `gtet` gate holds, no `lt` gate does. */
export const NEWEST_FW = Number.POSITIVE_INFINITY;

/** Selector symbol → the block's CURRENT ordinal of that selector's parameter. */
export type SelectorValues = (selectorParamName: string) => number | undefined;

/** Parse an editor firmware bound ("maj,min", e.g. "6,03" / "12,00") into a comparable integer. Absent → 0. */
export function fwBound(v?: string): number {
  if (!v) return 0;
  const [maj = 0, min = 0] = v.split(',').map((s) => Number(s.trim()) || 0);
  return maj * 1000 + min;
}

/** A firmware on the scale of {@link fwBound} (13.0 → 13000, 9.02 → 9002); the newest firmware when not given. */
export function fwLevel(fw: { major: number; minor: number } | null | undefined): number {
  return fw && Number.isInteger(fw.major) && Number.isInteger(fw.minor) && fw.major >= 0 && fw.minor >= 0
    ? fw.major * 1000 + fw.minor
    : NEWEST_FW;
}

/** Parse a CLI firmware string ("12.00", "9.02", "12") into a level; the newest firmware when absent. */
export function parseFwLevel(text: string | undefined): number {
  if (text == null || text.trim() === '') return NEWEST_FW;
  const m = /^(\d+)(?:[.,](\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`invalid firmware "${text}" (expected major.minor, e.g. 12.00)`);
  return Number(m[1]) * 1000 + Number(m[2] ?? 0);
}

/** Does an editor firmware gate hold on the firmware level `fw`? */
export function fwGateHolds(gate: EditorFwRange | undefined, fw: number): boolean {
  return !gate || ((gate.gtet == null || fw >= fwBound(gate.gtet)) && (gate.lt == null || fw < fwBound(gate.lt)));
}

/** "10,11,12" → [10, 11, 12]; a blank value parses to NO values (the editor's catch-all). */
export function parseSelectorValues(value: string | null | undefined): number[] {
  return value == null
    ? []
    : value
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
        .map(Number)
        .filter((n) => Number.isFinite(n));
}

/**
 * Among same-named siblings that differ only by firmware gate, keep the one(s)
 * that apply to the NEWEST firmware: a `gtet` sibling supersedes everything,
 * else null-gated siblings supersede `lt`-only ones, else the highest `lt`.
 */
export function preferNewestFw<T extends { fw?: EditorFwRange }>(items: T[]): T[] {
  if (items.length <= 1) return items;
  if (!items.some((i) => i.fw && (i.fw.gtet || i.fw.lt))) return items;
  const gtet = items.filter((i) => i.fw?.gtet);
  if (gtet.length) return [gtet.reduce((a, b) => (fwBound(b.fw!.gtet) > fwBound(a.fw!.gtet) ? b : a))];
  const nullGated = items.filter((i) => !i.fw?.gtet && !i.fw?.lt);
  if (nullGated.length) return nullGated;
  return [items.reduce((a, b) => (fwBound(b.fw!.lt) > fwBound(a.fw!.lt) ? b : a))];
}

/**
 * Same-named firmware siblings whose gates all hold on the firmware level `fw`:
 * the newest firmware → {@link preferNewestFw}; a known firmware → the most
 * specific gate wins (highest `gtet`, then lowest `lt`; a gated sibling beats
 * an ungated one). One sibling is kept, the first on a tie; with no gate in the
 * set every sibling is kept.
 */
export function preferFw<T extends { fw?: EditorFwRange }>(items: T[], fw: number): T[] {
  if (fw === NEWEST_FW) return preferNewestFw(items);
  if (items.length <= 1) return items;
  if (!items.some((i) => i.fw && (i.fw.gtet || i.fw.lt))) return items;
  const low = (i: T) => (i.fw?.gtet ? fwBound(i.fw.gtet) : Number.NEGATIVE_INFINITY);
  const high = (i: T) => (i.fw?.lt ? fwBound(i.fw.lt) : Number.POSITIVE_INFINITY);
  return [items.reduce((a, b) => (low(b) > low(a) || (low(b) === low(a) && high(b) < high(a)) ? b : a))];
}

/**
 * Selector filter for one group of same-named pages: an ungated page is always
 * kept; a gated page is kept when the current selector value is in its value
 * list, an EMPTY value list is the group's default (used when nothing explicit
 * matches). An unknown selector value falls back to the type value, then the
 * group's default, then the first gated page in editor order.
 */
export function filterPagesBySelector(
  group: EditorLayoutPage[],
  typeValue: number | undefined,
  selectors?: SelectorValues,
): EditorLayoutPage[] {
  const isGated = (p: EditorLayoutPage) => p.selectorParamName != null && p.value != null;
  const gated = group.filter((p) => isGated(p) && parseSelectorValues(p.value).length > 0);
  const dflt = group.filter((p) => isGated(p) && parseSelectorValues(p.value).length === 0);
  if (!gated.length && !dflt.length) return group; // nothing selector-gated → all pages always apply
  const ungated = group.filter((p) => !isGated(p));
  const cur = selectors?.((gated[0] ?? dflt[0])!.selectorParamName!);
  if (cur != null) {
    const hit = gated.filter((p) => parseSelectorValues(p.value).includes(cur));
    return [...ungated, ...(hit.length ? hit : dflt)];
  }
  const byType = typeValue != null ? gated.filter((p) => parseSelectorValues(p.value).includes(typeValue)) : [];
  const fallback = dflt.length ? dflt : gated.length ? [gated[0]!] : [];
  return [...ungated, ...(byType.length ? byType : fallback)];
}

/**
 * Drop the controls the firmware level `fw` does not show (row controls and
 * page-level ones alike). Untouched pages and rows stay shared.
 */
export function pruneControlsByFw(page: EditorLayoutPage, fw: number): EditorLayoutPage {
  let touched = false;
  const prune = (controls: EditorLayoutRow['controls']): EditorLayoutRow['controls'] => {
    const kept = controls.filter((c) => {
      const drop = !fwGateHolds(c.fw, fw);
      if (drop) touched = true;
      return !drop;
    });
    return kept.length === controls.length ? controls : kept;
  };
  const rows: EditorLayoutRow[] = page.rows.map((row) => {
    const controls = prune(row.controls);
    return controls === row.controls ? row : { ...row, controls };
  });
  const { pageControls, ...rest } = page;
  const kept = pageControls && prune(pageControls);
  if (!touched) return page;
  return { ...rest, rows, ...(kept?.length ? { pageControls: kept } : {}) };
}

/**
 * Filter a variant's pages down to what the editor shows for the block's
 * current state on firmware level `fw`: the gate of a page must hold, pages
 * group by display name, each group collapses to the selector-matching page(s)
 * and its firmware sibling(s), and per-control firmware gates prune. Order
 * preserved.
 */
export function resolvePagesAt(
  pages: EditorLayoutPage[],
  typeValue: number | undefined,
  selectors: SelectorValues | undefined,
  fw: number,
): EditorLayoutPage[] {
  const order: string[] = [];
  const groups = new Map<string, EditorLayoutPage[]>();
  for (const p of pages) {
    if (!fwGateHolds(p.fw, fw)) continue;
    if (!groups.has(p.name)) {
      groups.set(p.name, []);
      order.push(p.name);
    }
    groups.get(p.name)!.push(p);
  }
  const out: EditorLayoutPage[] = [];
  for (const name of order) {
    for (const p of preferFw(filterPagesBySelector(groups.get(name)!, typeValue, selectors), fw)) out.push(pruneControlsByFw(p, fw));
  }
  return out;
}

/**
 * Pick the block-type / firmware variant that matches the block's CURRENT state
 * on firmware level `fw`; `preferName` is the per-family preferred-variant hint
 * (AM4's Amp block). See the module header for the rule order.
 */
export function selectVariant(
  block: EditorBlockLayout,
  typeValue: number | undefined,
  selectors: SelectorValues | undefined,
  fw: number,
  preferName?: string,
): EditorLayoutVariant | undefined {
  if (!block.variants.length) return undefined;
  const existing = (at: number) =>
    block.variants.filter((v) => fwGateHolds(v.fw, at) && v.pages.some((p) => fwGateHolds(p.fw, at)));
  let at = fw;
  let variants = existing(at);
  if (!variants.length && at !== NEWEST_FW) variants = existing((at = NEWEST_FW));
  if (!variants.length) variants = block.variants;
  const selectorName = variants.find((v) => v.selectorParamName)?.selectorParamName;
  const key = selectorName !== undefined && selectors ? selectors(selectorName) : typeValue;
  let cands = key == null ? [] : variants.filter((v) => parseSelectorValues(v.value).includes(key));
  if (!cands.length) cands = variants.filter((v) => v.value == null);
  if (!cands.length) cands = variants;
  cands = preferFw(cands, at);
  return cands.find((v) => v.pinned) ?? (preferName ? cands.find((v) => v.name === preferName) : undefined) ?? cands[0];
}

/**
 * The block-type value a variant is selected by, from the CLI/selector map:
 * `<FAMILY>_MODEL` where the catalog names one, else `<FAMILY>_TYPE` (the
 * host's `typeSelectorPid` rule). Undefined when neither is given.
 */
export function typeValueOf(family: string, selectors: Readonly<Record<string, number>>): number | undefined {
  return selectors[`${family}_MODEL`] ?? selectors[`${family}_TYPE`];
}
