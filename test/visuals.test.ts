/**
 * Block visuals — role resolution per device + graph-slot normalisation.
 *
 * Covers `src/visuals.ts` (role tables, resolver, slot normaliser, stamping) and
 * `src/devices/gen3/visuals.ts` (binding to each gen-3 device's own catalog):
 *   - per model (FM3 / FM9 / Axe-Fx III) every served paramId is that device's own id for the
 *     role's symbol — no id ever leaks from another device's catalog;
 *   - required roles: a visual is dropped when no `requires` group resolves; optional roles are
 *     simply left out; the presence filter drops absent roles (monitors exempt);
 *   - strict layout narrowing (the server adds a Default variant's controls for add-on variants:
 *     the reverb types whose only page is 'Pitch Shift' then keep their decay visual);
 *   - COMP variants: full curve / THRESH2-only / SUSTAIN-only (gain-reduction display) / none;
 *   - GATE variants, TREMOLO tremolo vs panner, CONTROLLERS lfo1/lfo2/adsr1/adsr2;
 *   - DELAY: the echo train (without layout narrowing) and its own EQ page (graph_eq / graph3 →
 *     delayEq, two peaks + the cuts);
 *   - the fallback slots of CHORUS / COMP / WAH / REVERB / DELAY: every served visual of those
 *     families is anchored on some page, once per key per page;
 *   - graph-slot normalisation of the layout tokens, and stamping over every shipped layout
 *     (idempotent, one slot per key per page, the CABINET Align twins collapsed);
 *   - the EQ protocol tables: label → shape, slope dB/oct, estimated graphic centres, per-band PEQ
 *     side/slope ownership, GEQ centres per graphic-EQ type, the AMP / Drive EQ types and on/off enums.
 */
import {
  BLOCK_VISUAL_DEFS,
  VISUAL_KEYS,
  eqShapeForLabel,
  estimatedBandCenters,
  graphSlotKey,
  layoutParamIds,
  resolveBlockVisuals,
  slopeDbPerOctFromLabel,
  stampGraphKeys,
  type BlockVisual,
  type EqShape,
  type GraphSlotKey,
  type VisualCatalogParam,
} from '../src/visuals.js';
import { blockVisuals, gen3VisualModel, hasBlockVisuals, type Gen3VisualModel } from '../src/devices/gen3/visuals.js';
import { FM3_PARAMS_BY_FAMILY, FM3_LAYOUTS, FM3_RANGES, FM3_ENUM_OVERRIDES } from '../src/gen3/fm3/index.js';
import { FM9_PARAMS_BY_FAMILY, FM9_LAYOUTS, FM9_RANGES, FM9_ENUM_OVERRIDES } from '../src/gen3/fm9/index.js';
import {
  PARAMS_BY_FAMILY as AXE3_PARAMS_BY_FAMILY,
  AXE3_LAYOUTS,
  AXE3_RANGES,
  AXE3_ENUM_OVERRIDES,
} from '../src/gen3/axe-fx-iii/index.js';
import type { DeviceEditorLayouts, EditorLayoutPage } from '../src/editorLayouts.js';

export const VISUALS_CASE_COUNT = 27;

type Catalog = Readonly<Record<string, readonly VisualCatalogParam[]>>;
/** Just the display range fields the FUZZ EQ check reads (the generated range tables carry more). */
type Ranges = Readonly<Record<string, Readonly<Record<number, { displayMin?: number; displayMax?: number }>>>>;
type Enums = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
const DEVICES: ReadonlyArray<{ model: Gen3VisualModel; byte: number; catalog: Catalog; layouts: DeviceEditorLayouts; ranges: Ranges; enums: Enums }> = [
  { model: 'fm3', byte: 0x11, catalog: FM3_PARAMS_BY_FAMILY as unknown as Catalog, layouts: FM3_LAYOUTS as unknown as DeviceEditorLayouts, ranges: FM3_RANGES as unknown as Ranges, enums: FM3_ENUM_OVERRIDES },
  { model: 'fm9', byte: 0x12, catalog: FM9_PARAMS_BY_FAMILY as unknown as Catalog, layouts: FM9_LAYOUTS as unknown as DeviceEditorLayouts, ranges: FM9_RANGES as unknown as Ranges, enums: FM9_ENUM_OVERRIDES },
  { model: 'axe3', byte: 0x10, catalog: AXE3_PARAMS_BY_FAMILY as unknown as Catalog, layouts: AXE3_LAYOUTS as unknown as DeviceEditorLayouts, ranges: AXE3_RANGES as unknown as Ranges, enums: AXE3_ENUM_OVERRIDES },
];

function fail(msg: string): never {
  throw new Error(`[visuals] ${msg}`);
}
function eq<T>(got: T, want: T, msg: string): void {
  if (got !== want) fail(`${msg}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
function eqJson(got: unknown, want: unknown, msg: string): void {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) fail(`${msg}: got ${a}, want ${b}`);
}
function idOf(catalog: Catalog, family: string, name: string): number | undefined {
  return catalog[family]?.find((p) => p.name === name)?.paramId;
}
function byKey(vs: readonly BlockVisual[], key: string): BlockVisual | undefined {
  return vs.find((v) => v.key === key);
}
function rolesOf(v: BlockVisual | undefined): string {
  return v ? Object.keys(v.roles).sort().join(',') : '-';
}
/** Every control of a page, in document order (its rows, then the page-level controls). */
function allControls(page: EditorLayoutPage): EditorLayoutPage['rows'][number]['controls'] {
  return [...page.rows.flatMap((r) => r.controls), ...(page.pageControls ?? [])];
}
/** Pages of the named variant of a family's layout (all of them, as shipped). */
function variantPages(layouts: DeviceEditorLayouts, family: string, name: string): EditorLayoutPage[] {
  const v = layouts[family]?.variants.find((x) => x.name === name);
  if (!v) fail(`no '${name}' variant in ${family}`);
  return v.pages;
}

// ── 1. every symbol of every table exists on every device ─────────────────
function symbolsResolveEverywhere(): void {
  // The AMP's Input / Output EQ visuals are built from bands, not from a def (ampEqVisuals), so they
  // are offered on the full catalog beside the def table.
  const PACKED = new Set(['inputEq', 'outputEq']);
  for (const d of DEVICES) {
    for (const [family, defs] of Object.entries(BLOCK_VISUAL_DEFS)) {
      for (const def of defs) {
        for (const symbol of [...Object.values(def.roles), ...Object.values(def.monitorRoles ?? {})]) {
          if (idOf(d.catalog, family, symbol as string) == null) fail(`${d.model}: ${family} symbol ${symbol} is not in the catalog`);
        }
      }
      // with the full catalog (no presence filter) every def of the family is offered
      const keys = blockVisuals(d.model, family).map((v) => v.key).filter((k) => !PACKED.has(k));
      eq(keys.join(','), defs.map((x) => x.key).join(','), `${d.model} ${family}: all visuals offered on the full catalog`);
    }
  }
}

// ── 2. ids come from the device's OWN catalog (no cross-device leak) ──────
function idsAreDeviceOwn(): void {
  let differing = 0;
  for (const d of DEVICES) {
    for (const [family, defs] of Object.entries(BLOCK_VISUAL_DEFS)) {
      const served = blockVisuals(d.model, family);
      for (const def of defs) {
        const v = byKey(served, def.key)!;
        for (const [role, symbol] of Object.entries({ ...def.roles, ...def.monitorRoles })) {
          const want = idOf(d.catalog, family, symbol as string);
          eq((v.roles as Record<string, number>)[role], want, `${d.model} ${family}.${def.key}.${role} (${symbol})`);
          for (const other of DEVICES) {
            if (other === d) continue;
            const otherId = idOf(other.catalog, family, symbol as string);
            if (otherId !== want) differing++;
          }
        }
      }
    }
  }
  if (differing === 0) fail('expected at least one symbol whose paramId differs across devices (else the leak check proves nothing)');
  // spot checks where the devices genuinely disagree
  const time = (m: Gen3VisualModel) => byKey(blockVisuals(m, 'DELAY'), 'echo')?.roles.time;
  eq(time('fm3'), 8, 'FM3 DELAY_TIME');
  eq(time('fm9'), 12, 'FM9 DELAY_TIME');
  eq(time('axe3'), 2, 'III DELAY_TIME');
  const rt = (m: Gen3VisualModel) => byKey(blockVisuals(m, 'REVERB'), 'decay')?.roles.time;
  eq(rt('fm3'), 1, 'FM3 REVERB_TIME');
  eq(rt('fm9'), 11, 'FM9 REVERB_TIME');
  eq(rt('axe3'), 1, 'III REVERB_TIME');
  const skew = (m: Gen3VisualModel) => byKey(blockVisuals(m, 'CONTROLLERS'), 'lfo1')?.roles.skew;
  eq(skew('fm3'), 119, 'FM3 CONTROLLERS_LFO1BETA');
  eq(skew('axe3'), 167, 'III CONTROLLERS_LFO1BETA');
  const curve = (m: Gen3VisualModel) => byKey(blockVisuals(m, 'CONTROLLERS'), 'adsr2')?.roles.curve;
  eq(curve('fm3'), 129, 'FM3 CONTROLLERS_ADSR2_TYPE');
  eq(curve('axe3'), 177, 'III CONTROLLERS_ADSR2_TYPE');
  // the model byte resolves the same catalog as the key
  for (const d of DEVICES) {
    eq(JSON.stringify(blockVisuals(d.byte, 'COMP')), JSON.stringify(blockVisuals(d.model, 'COMP')), `${d.model} by model byte`);
  }
}

// ── 3. required vs optional roles ─────────────────────────────────────────
function requiredRoles(): void {
  const rows = (names: Record<string, number>): VisualCatalogParam[] => Object.entries(names).map(([name, paramId]) => ({ name, paramId }));
  // REVERB: time is required, the rest optional
  eq(resolveBlockVisuals(rows({ REVERB_PREDELAY: 9, REVERB_EARLYLEVEL: 7 }), 'REVERB').length, 0, 'REVERB without TIME → dropped');
  const onlyTime = resolveBlockVisuals(rows({ REVERB_TIME: 42 }), 'REVERB');
  eq(onlyTime.length, 1, 'REVERB with TIME only → offered');
  eq(rolesOf(onlyTime[0]), 'time', 'REVERB optional roles left out');
  eq(onlyTime[0]!.roles.time, 42, 'REVERB time id from the given catalog');
  // CABINET needs both delays (CABINET_ZOOM is no role: an unknown symbol here is simply ignored)
  eq(resolveBlockVisuals(rows({ CABINET_DELAY1: 16, CABINET_ZOOM: 40 }), 'CABINET').length, 0, 'CABINET with one delay → dropped');
  eq(rolesOf(resolveBlockVisuals(rows({ CABINET_DELAY1: 16, CABINET_DELAY2: 17, CABINET_ZOOM: 40 }), 'CABINET')[0]), 'delay1,delay2', 'CABINET roles: the two delays only');
  // the presence filter drops a required role → visual gone; an unrelated visual of the family stays
  const fm3Filter = FM3_PARAMS_BY_FAMILY.FILTER!;
  const allButFreq = fm3Filter.filter((p) => p.name !== 'FILTER_FREQ').map((p) => p.paramId);
  const filtered = blockVisuals('fm3', 'FILTER', allButFreq);
  eq(byKey(filtered, 'response'), undefined, 'FILTER without FREQ present → no response');
  eq(byKey(filtered, 'lfo')?.key, 'lfo', 'FILTER LFO unaffected by FREQ');
  // empty presence set → nothing but monitor-only roles, which never satisfy a requirement
  eq(blockVisuals('fm3', 'COMP', []).length, 0, 'COMP with nothing present → dropped');
  // unknown family / device
  eq(blockVisuals('fm3', 'NOT_A_FAMILY').length, 0, 'unknown family');
  eq(resolveBlockVisuals(undefined, 'COMP').length, 0, 'no catalog rows');
}

/** A family's visuals narrowed by one shipped layout variant (no present filter). */
function withLayout(model: Gen3VisualModel, family: string, pages: readonly EditorLayoutPage[]): BlockVisual[] {
  return blockVisuals(model, family, null, { layoutParamIds: layoutParamIds(pages) });
}

// ── 4. COMP variants (from the shipped layouts) ───────────────────────────
function compVariants(): void {
  for (const d of DEVICES) {
    const visual = (variant: string) => byKey(withLayout(d.model, 'COMP', variantPages(d.layouts, 'COMP', variant)), 'dynamics');
    const full = visual('Studio FF');
    eq(full?.title, 'Compressor curve', `${d.model} Studio FF title`);
    eq(full?.mode, 'compressor', `${d.model} Studio FF mode`);
    eq(rolesOf(full), 'autoMakeup,gainReduction,knee,level,mix,ratio,threshold', `${d.model} Studio FF roles`);
    const thresh2 = visual('Dynamics');
    eq(thresh2?.title, 'Gain reduction', `${d.model} Dynamics (THRESH2-only) title`);
    eq(rolesOf(thresh2), 'gainReduction,level,mix,threshold2', `${d.model} Dynamics roles`);
    const sustain = visual('Pedal1');
    eq(sustain?.title, 'Gain reduction', `${d.model} Pedal1 (SUSTAIN-only) title`);
    eq(rolesOf(sustain), 'gainReduction,level,mix,sustain', `${d.model} Pedal1 roles`);
    eq(visual('Compander'), undefined, `${d.model} Compander: no threshold/sustain → no visual`);
    // the monitor role survives a presence set that lacks it
    const thrRatio = [idOf(d.catalog, 'COMP', 'COMP_THRESH')!, idOf(d.catalog, 'COMP', 'COMP_RATIO')!];
    eq(rolesOf(byKey(blockVisuals(d.model, 'COMP', thrRatio), 'dynamics')), 'gainReduction,ratio,threshold', `${d.model} monitor role is never presence-filtered`);
    // present set and layout narrowing combine: a role must pass both
    const pedal1 = layoutParamIds(variantPages(d.layouts, 'COMP', 'Pedal1'));
    const noMix = [...pedal1].filter((id) => id !== idOf(d.catalog, 'COMP', 'COMP_MIX'));
    eq(rolesOf(byKey(blockVisuals(d.model, 'COMP', noMix, { layoutParamIds: pedal1 }), 'dynamics')), 'gainReduction,level,sustain', `${d.model} Pedal1 minus a non-present MIX`);
  }
}

// ── 4b. layout narrowing is strict (the server decides the Default-variant exception) ──
function layoutNarrowing(): void {
  const rows = (names: Record<string, number>): VisualCatalogParam[] => Object.entries(names).map(([name, paramId]) => ({ name, paramId }));
  const catalog = rows({ REVERB_TIME: 1, REVERB_PREDELAY: 9, REVERB_EARLYLEVEL: 7, REVERB_SHIFT1: 54 });
  eq(resolveBlockVisuals(catalog, 'REVERB', null, { layoutParamIds: [54] }).length, 0, 'a layout showing none of the decay params → no decay');
  eq(rolesOf(resolveBlockVisuals(catalog, 'REVERB', null, { layoutParamIds: [1, 54] })[0]), 'time', 'roles narrowed to what the layout shows');
  eq(resolveBlockVisuals(catalog, 'REVERB', null, { layoutParamIds: [9] }).length, 0, 'layout without the required role → dropped');
  eq(rolesOf(resolveBlockVisuals(catalog, 'REVERB', [1, 9], { layoutParamIds: [1, 7, 9] })[0]), 'predelay,time', 'present set and layout both apply');
  // real data: the shift-capable REVERB variants resolve their pages from the source's catch-all rule, so
  // every variant that lists decay-bearing pages keeps the decay visual; the "layout without the decay
  // params drops it" case is covered above with a synthetic catalog (the current source has no variant
  // whose only page is Pitch Shift)
  for (const d of DEVICES) {
    const shift = d.layouts.REVERB!.variants.find((v) => v.value === '1,2,3,6,7,8,9,10');
    if (!shift) fail(`${d.model}: no REVERB '1,2,3,6,7,8,9,10' variant`);
    if (!layoutParamIds(shift.pages).size) fail(`${d.model}: shift variant resolves no parameter`);
    if (byKey(withLayout(d.model, 'REVERB', shift.pages), 'decay')?.roles.time == null) fail(`${d.model} shift variant → decay with time`);
    const dflt = d.layouts.REVERB!.variants.find((v) => v.value === null);
    if (!dflt) fail(`${d.model}: no REVERB Default variant`);
    const union = new Set([...layoutParamIds(shift.pages), ...layoutParamIds(dflt.pages)]);
    if (byKey(blockVisuals(d.model, 'REVERB', null, { layoutParamIds: union }), 'decay')?.roles.time == null) fail(`${d.model} shift ∪ Default → decay with time`);
  }
}

// ── 5. GATE variants ──────────────────────────────────────────────────────
function gateVariants(): void {
  for (const d of DEVICES) {
    const visual = (variant: string) => byKey(withLayout(d.model, 'GATE', variantPages(d.layouts, 'GATE', variant)), 'dynamics');
    const withRatio = visual('3');
    eq(withRatio?.mode, 'gate', `${d.model} GATE mode`);
    eq(withRatio?.title, 'Gate curve', `${d.model} GATE title`);
    if (withRatio?.roles.ratio == null || withRatio.roles.knee == null) fail(`${d.model} GATE type 3: ratio + knee expected`);
    const rangeOnly = visual('1,2');
    if (rangeOnly?.roles.range == null) fail(`${d.model} GATE types 1,2: range expected (a gate with no ratio is still drawn)`);  }
}

// ── 6. TREMOLO: tremolo vs panner ─────────────────────────────────────────
function tremoloModes(): void {
  for (const d of DEVICES) {
    const visual = (variant: string) => byKey(withLayout(d.model, 'TREMOLO', variantPages(d.layouts, 'TREMOLO', variant)), 'lfo');
    const panner = visual('1');
    eq(panner?.mode, 'panner', `${d.model} TREMOLO panner mode`);
    eq(panner?.title, 'Panner LFO', `${d.model} panner title`);
    if (panner?.roles.width == null || panner.roles.center == null || panner.roles.depth != null) fail(`${d.model} panner: width+center, no depth`);
    const trem = byKey(withLayout(d.model, 'TREMOLO', d.layouts.TREMOLO!.variants.find((v) => v.value === '3')!.pages), 'lfo');
    eq(trem?.mode, 'tremolo', `${d.model} TREMOLO type 3 mode`);
    if (trem?.roles.depth == null) fail(`${d.model} tremolo: depth expected`);
  }
}

// ── 7. CONTROLLERS → lfo1 / lfo2 / adsr1 / adsr2 ─────────────────────────
function controllers(): void {
  for (const d of DEVICES) {
    const vs = blockVisuals(d.model, 'CONTROLLERS');
    eq(vs.map((v) => `${v.key}:${v.kind}:${v.title}`).join('|'), 'lfo1:lfo:LFO 1|lfo2:lfo:LFO 2|adsr1:adsr:ADSR 1|adsr2:adsr:ADSR 2', `${d.model} CONTROLLERS visuals`);
    const [l1, l2, a1, a2] = vs;
    eq(l1!.roles.rate, idOf(d.catalog, 'CONTROLLERS', 'CONTROLLERS_LFO1FREQ'), `${d.model} lfo1 rate`);
    eq(l2!.roles.rate, idOf(d.catalog, 'CONTROLLERS', 'CONTROLLERS_LFO2FREQ'), `${d.model} lfo2 rate`);
    if (l1!.roles.rate === l2!.roles.rate) fail(`${d.model} lfo1/lfo2 must not share a rate param`);
    eq(rolesOf(l1), 'depth,duty,hicut,phase,quantize,rate,run,shape,skew,tempo', `${d.model} lfo1 roles`);
    eq(rolesOf(a1), 'attack,curve,decay,mode,release,sustainLevel,sustainTime,threshold', `${d.model} adsr1 roles`);
    eq(a2!.roles.attack, idOf(d.catalog, 'CONTROLLERS', 'CONTROLLERS_ADSR2ATTACK'), `${d.model} adsr2 attack`);
    // the shipped layout (every page of the single variant) keeps all four
    eq(withLayout(d.model, 'CONTROLLERS', d.layouts.CONTROLLERS!.variants[0]!.pages).length, 4, `${d.model} CONTROLLERS layout keeps all four`);
  }
}

// ── 8. DELAY: a shipped layout narrows the echo; without one it still resolves ────────────────
function delayWithoutLayout(): void {
  for (const d of DEVICES) {
    const layout = d.layouts.DELAY;
    const echo = byKey(blockVisuals(d.model, 'DELAY'), 'echo');
    eq(echo?.kind, 'echo', `${d.model} DELAY echo offered`);
    eq(echo?.title, 'Echo train', `${d.model} DELAY title`);
    eq(rolesOf(echo), 'feedback,feedbackR,masterFeedback,routing,spread,tempo,tempoR,time,timeR,timeRatio', `${d.model} DELAY roles`);
    // the source ships a Delay layout on FM3/FM9/III now (AM4 has none): its Time/FB variant keeps the
    // echo, narrowing the roles through the ids the page shows
    if (layout) {
      const timed = layout.variants.find((v) => v.pages.some((p) => p.name === 'Time/FB'));
      if (!timed) fail(`${d.model}: DELAY layout without a Time/FB variant`);
      if (byKey(withLayout(d.model, 'DELAY', timed.pages), 'echo')?.roles.time == null) fail(`${d.model} DELAY Time/FB variant: echo without time`);
    }
  }
}

// ── 9. other families resolve on every device ─────────────────────────────
function otherFamilies(): void {
  for (const d of DEVICES) {
    const cab = byKey(blockVisuals(d.model, 'CABINET'), 'cabAlign');
    eq(`${rolesOf(cab)}:${cab?.roles.delay1},${cab?.roles.delay2}`, 'delay1,delay2:16,17', `${d.model} cab align roles + ids`);
    eq(byKey(blockVisuals(d.model, 'WAH'), 'response')?.mode, 'wah', `${d.model} WAH response mode`);
    eq(byKey(blockVisuals(d.model, 'FILTER'), 'response')?.mode, 'filter', `${d.model} FILTER response mode`);
    for (const fam of ['CHORUS', 'FLANGER', 'PHASER']) eq(byKey(blockVisuals(d.model, fam), 'lfo')?.mode, 'mod', `${d.model} ${fam} lfo`);
    // a comb-filter type (no FREQ on its pages, but its cut knobs) gets no response; all-pass does
    const comb = d.layouts.FILTER!.variants.find((v) => v.value === '12,13');
    if (!comb) fail(`${d.model}: no FILTER comb variant '12,13'`);
    eq(byKey(withLayout(d.model, 'FILTER', comb.pages), 'response'), undefined, `${d.model} comb filter → no response`);
    eq(byKey(withLayout(d.model, 'FILTER', comb.pages), 'lfo'), undefined, `${d.model} comb filter → no LFO (its pages show no LFO control)`);
    // envelope / touch-wah types: neither; auto-wah: its LFO but no static response
    const env = d.layouts.FILTER!.variants.find((v) => v.value === '15,17');
    const auto = d.layouts.FILTER!.variants.find((v) => v.value === '16');
    if (!env || !auto) fail(`${d.model}: FILTER envelope '15,17' / auto-wah '16' variants expected`);
    eq(withLayout(d.model, 'FILTER', env.pages).length, 0, `${d.model} envelope filter → no visual`);
    eq(withLayout(d.model, 'FILTER', auto.pages).map((v) => v.key).join(','), 'lfo', `${d.model} auto-wah → LFO only`);
    const allPass = d.layouts.FILTER!.variants.find((v) => v.value === '14');
    if (!allPass) fail(`${d.model}: no FILTER all-pass variant '14'`);
    eq(byKey(withLayout(d.model, 'FILTER', allPass.pages), 'response')?.roles.freq, idOf(d.catalog, 'FILTER', 'FILTER_FREQ'), `${d.model} all-pass filter → response with freq`);
  }
}

// ── 10. graph-slot normalisation of the layout tokens ─────────────────────
function slotTokens(): void {
  const cases: Array<[string, string, string | undefined, GraphSlotKey | null, string[]?]> = [
    ['COMP', 'graph_comp_studio', 'Basic', 'dynamics'],
    ['COMP', 'graph_eq', 'Sidechain', 'sidechainEq'],
    ['REVERB', 'graph_eq', 'EQ', 'reverbEq'],
    ['REVERB', 'graph_reverb', 'EQ', 'reverbEq'],
    ['FLANGER', 'graph_lfo', 'Basic', 'lfo'],
    ['FLANGER', 'graph_lfo', 'Expert 1', 'lfo'],
    ['PHASER', 'graph_lfo', 'Basic', 'lfo'],
    ['PHASER', 'graph_phaser', 'LFO', 'lfo'],
    ['TREMOLO', 'graph_trem', 'Tremolo', 'lfo'],
    ['TREMOLO', 'graph_trem', 'Panner', 'lfo'],
    ['FILTER', 'graph_filter', 'Filter', 'response'],
    ['FILTER', 'graph_filter', 'LFO', 'lfo'],
    ['FILTER', 'graph_filter', 'Modulation', 'lfo'],
    ['DYNDIST', 'graph_filter', 'Config', 'response'],
    ['DELAY', 'graph_eq', 'EQ', 'delayEq'],
    ['DELAY', 'graph3', 'EQ', 'delayEq'],
    ['DISTORT', 'graph4', 'Input EQ', null],
    ['DISTORT', 'graph4', 'Input EQ', 'inputEq', ['DISTORT_INEQTYPE', 'DISTORT_INEQFREQ']],
    ['DISTORT', 'graph4', 'Speaker', 'speaker'],
    ['DISTORT', 'graph4', 'Speaker', 'speaker', ['DISTORT_SPKRLFREQ', 'DISTORT_SPKRLFQ']],
    // the row wins over the page name: an Input-EQ row on a page called Speaker is still the input EQ
    ['DISTORT', 'graph4', 'Speaker', 'inputEq', ['DISTORT_INEQTYPE']],
    ['PLEX', 'graph4', 'Filter', 'response'],
    ['MULTITAP', 'graph3', 'EQ', 'response'],
    ['PEQ', 'graph_peq', 'PEQ', 'eq'],
    ['GLOBAL', 'graph_peq', 'Out 1 EQ', 'eq'],
    ['MEGATAP', 'graph_megatap', 'Tap Control', null],
    ['MOD', 'graph_modifier', 'Modifier', null],
    ['RTA', 'graph_rta', 'RTA', null],
    ['TONEMATCH', 'graph_eqMatch', 'Capture', null],
    ['CABINET', 'graph_cab', 'Align', 'cabAlign'],
    ['CABINET', 'graph_cabZoom', 'Align', 'cabAlign'],
    ['CABINET', 'graph_cab_mm', 'Align', 'cabAlign'],
    ['CABINET', 'graph_cabZoom_mm', 'Align', 'cabAlign'],
    ['CONTROLLERS', 'graph_lfo', 'LFO 1 + 2', 'lfo1', ['CONTROLLERS_LFO1TYPE', 'CONTROLLERS_LFO1RUN', null as unknown as string]],
    ['CONTROLLERS', 'graph_lfo', 'LFO 1 + 2', 'lfo2', ['CONTROLLERS_LFO2TYPE', 'CONTROLLERS_LFO2RUN']],
    ['CONTROLLERS', 'graph_lfo', 'LFO 1 + 2', null, []], // both instances on the page, no row hint → ambiguous
    ['CONTROLLERS', 'graph_adsr', 'ADSR 1', 'adsr1', ['CONTROLLERS_ADSR1SOURCE']],
    ['CONTROLLERS', 'graph_adsr_marker', 'ADSR 2', 'adsr2', []], // page name alone is unambiguous
    ['COMP', 'knobCompact', 'Basic', null],
    ['COMP', '', 'Basic', null],
  ];
  for (const [family, token, page, want, row] of cases) {
    eq(graphSlotKey(family, token, { page, rowParamNames: row }), want, `${family} ${token} on '${page}'`);
  }
}

// ── 11. stamping over every shipped layout ────────────────────────────────
function stampAllLayouts(): void {
  const validKeys = new Set<string>([...VISUAL_KEYS, 'eq']);
  for (const d of DEVICES) {
    let stamped = 0;
    for (const [family, block] of Object.entries(d.layouts)) {
      for (const v of block.variants) {
        const before = JSON.stringify(v.pages);
        const out = stampGraphKeys(family, v.pages);
        eq(JSON.stringify(v.pages), before, `${d.model} ${family}/${v.name}: source layout not mutated`);
        eq(out.length, v.pages.length, `${d.model} ${family}/${v.name}: page count`);
        out.forEach((page, i) => {
          const src = v.pages[i]!;
          let graphs = 0;
          const controls = [...page.rows.flatMap((r) => r.controls), ...(page.pageControls ?? [])];
          for (const c of controls) {
            if (c.widget === 'graph') graphs++;
            if (c.graphKey == null) continue;
            if (c.widget !== 'graph') fail(`${d.model} ${family}: a non-graph control got a graphKey`);
            if (!validKeys.has(c.graphKey)) fail(`${d.model} ${family}: bad key ${c.graphKey}`);
            const defs = (BLOCK_VISUAL_DEFS[family] ?? []).some((x) => x.key === c.graphKey);
            const ampEq = family === 'DISTORT' && (c.graphKey === 'inputEq' || c.graphKey === 'outputEq');
            const pageVisual = c.graphKey === graphSlotKey(family, c.rawWidget, { page: page.name });
            if (c.graphKey !== 'eq' && !defs && !ampEq && !pageVisual) {
              fail(`${d.model} ${family}: key ${c.graphKey} has no definition in the family`);
            }
            stamped++;
          }
          if (graphs === 0 && page !== src) fail(`${d.model} ${family}/${page.name}: a page without graphs must keep its identity`);
        });
      }
    }
    if (stamped === 0) fail(`${d.model}: nothing stamped`);
    // CONTROLLERS: the current LFO page stamps lfo1 + lfo2, the ADSR pages adsr1 / adsr2
    const ctl = stampGraphKeys('CONTROLLERS', d.layouts.CONTROLLERS!.variants[0]!.pages);
    const keysOn = (re: RegExp) => [...new Set(ctl.filter((p) => re.test(p.name)).flatMap((p) => p.rows.flatMap((r) => r.controls.map((c) => c.graphKey).filter(Boolean))))].sort().join(',');
    eq(keysOn(/^LFO/), 'lfo1,lfo2', `${d.model} CONTROLLERS LFO page keys`);
    eq(keysOn(/^ADSR 1$/), 'adsr1', `${d.model} CONTROLLERS ADSR 1 page keys`);
    eq(keysOn(/^ADSR 2$/), 'adsr2', `${d.model} CONTROLLERS ADSR 2 page keys`);
    // COMP Studio FF: dynamics on Basic and its filter response on Sidechain.
    const comp = stampGraphKeys('COMP', variantPages(d.layouts, 'COMP', 'Studio FF'));
    const compKeys = comp.flatMap((p) => p.rows.flatMap((r) => r.controls.filter((c) => c.widget === 'graph').map((c) => `${p.name}:${c.graphKey ?? '-'}`)));
    eq(compKeys.join(','), 'Basic:dynamics,Sidechain:sidechainEq', `${d.model} COMP Studio FF slots`);
    const compVisuals = resolveBlockVisuals(d.catalog.COMP, 'COMP', null, { layoutParamIds: layoutParamIds(comp), pages: comp });
    eq(byKey(compVisuals, 'sidechainEq')?.roles.filterType, idOf(d.catalog, 'COMP', 'COMP_EQTYPE'),
      `${d.model} Sidechain EQ binds its own filter selector`);
    const triChorus = d.layouts.CHORUS?.variants.find((v) => v.value === '15');
    if (!triChorus) fail(`${d.model}: missing Stereo Tri-Chorus layout`);
    const chorus = stampGraphKeys('CHORUS', triChorus.pages);
    const anchored = chorus.filter((p) => p.pageControls?.some((c) => c.graphKey === 'lfo'));
    eq(anchored.length, 1, `${d.model} Chorus LFO has one fallback slot`);
    eq(anchored[0]!.rows.some((r) => r.controls.some((c) => c.paramName === 'CHORUS_RATE')), true,
      `${d.model} Chorus LFO next to its rate control`);
  }
}

// ── 12. layoutParamIds skips cross-block refs and decorative controls ─────
function presentIds(): void {
  const pages: EditorLayoutPage[] = [
    {
      name: 'P',
      rows: [
        {
          section: 'parameters',
          controls: [
            { label: 'Rate', paramName: 'X_RATE', paramId: 3, widget: 'knob', rawWidget: 'knob' },
            { label: '', paramName: null, paramId: null, widget: 'graph', rawWidget: 'graph_lfo' },
            {
              label: 'Metronome', paramName: 'GLOBAL_METRONOME', paramId: 77, widget: 'knob', rawWidget: 'knob',
              crossBlock: { effect: 'ID_GLOBAL', family: 'GLOBAL', paramName: 'GLOBAL_METRONOME', paramId: 77 },
            },
          ],
        },
      ],
      pageControls: [{ label: 'Depth', paramName: 'X_DEPTH', paramId: 5, widget: 'knob', rawWidget: 'knob' }],
    },
  ];
  eq([...layoutParamIds(pages)].join(','), '3,5', 'own row and page-level param ids');
}

// ── 13. device gating ─────────────────────────────────────────────────────
function deviceGating(): void {
  eq(gen3VisualModel(0x11), 'fm3', 'model byte 0x11');
  eq(gen3VisualModel(0x10), 'axe3', 'model byte 0x10');
  eq(gen3VisualModel(0x12), 'fm9', 'model byte 0x12');
  eq(gen3VisualModel(0x14), null, 'VP4 byte has no visuals');
  eq(gen3VisualModel(0x15), null, 'AM4 byte has no visuals');
  eq(gen3VisualModel('vp4'), null, 'VP4 key');
  eq(gen3VisualModel('toString'), null, 'prototype keys are not models');
  eq(hasBlockVisuals('fm9'), true, 'hasBlockVisuals fm9');
  eq(blockVisuals('vp4', 'COMP').length, 0, 'VP4 → none');
  eq(blockVisuals(0x15, 'COMP').length, 0, 'AM4 → none');
  // no CABINET visuals (hence no mic slots) outside gen 3
  for (const model of ['vp4', 0x15] as const) eq(blockVisuals(model, 'CABINET').length, 0, `${model}: no CABINET visuals`);
  // the AMP speaker impedance is a gen-3 block visual: AM4 / VP4 never see it
  for (const model of ['vp4', 0x15] as const) eq(blockVisuals(model, 'DISTORT').length, 0, `${model}: no AMP visuals (speaker included)`);
}

// ── 14. AMP Input / Output EQ (served bands, never fixed ids) ──────────
function ampEq(): void {
  for (const d of DEVICES) {
    const block = d.layouts.DISTORT;
    if (!block) fail(`${d.model}: no DISTORT layout`);
    let input: BlockVisual | undefined;
    let output: BlockVisual | undefined;
    for (const v of block.variants) {
      const pages = stampGraphKeys('DISTORT', v.pages);
      const served = resolveBlockVisuals(d.catalog.DISTORT, 'DISTORT', null, { pages });
      if (!input) {
        input = byKey(served, 'inputEq');
        if (input) {
          const page = pages.find((p) => /^input\s*eq$/i.test(p.name));
          if (!page) fail(`${d.model}: no Input EQ page`);
          const keys = [...page.rows.flatMap((r) => r.controls), ...(page.pageControls ?? [])]
            .map((c) => c.graphKey).filter(Boolean);
          eq(keys.join(','), 'inputEq', `${d.model}: Input EQ page slot`);
        }
      }
      if (!output) {
        output = byKey(served, 'outputEq');
        if (output) {
          for (const p of pages) {
            const on = [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])].some((c) => c.graphKey === 'outputEq');
            if (on && !/^\s*output\s*eq\s*$/i.test(p.name)) fail(`${d.model} ${v.name}/${p.name}: outputEq slot on a page that is not the Output EQ`);
          }
        }
      }
    }
    if (!input) fail(`${d.model}: no Amp Input EQ visual`);
    if (!output) fail(`${d.model}: no Amp Output EQ visual`);
    eq(input.kind, 'eq', `${d.model} inputEq kind`);
    eq(input.mode, 'parametric', `${d.model} inputEq mode`);
    const ib = input.bands ?? [];
    eq(ib.map((b) => b.key).join(','), 'peak,lowCut,highCut', `${d.model} inputEq bands`);
    eq(ib[0]!.freq, idOf(d.catalog, 'DISTORT', 'DISTORT_INEQFREQ'), `${d.model} inputEq peak freq`);
    eq(ib[0]!.gain, idOf(d.catalog, 'DISTORT', 'DISTORT_INEQGAIN'), `${d.model} inputEq peak gain`);
    eq(ib[0]!.q, idOf(d.catalog, 'DISTORT', 'DISTORT_INEQQ'), `${d.model} inputEq peak q`);
    eq(ib[0]!.type, idOf(d.catalog, 'DISTORT', 'DISTORT_INEQTYPE'), `${d.model} inputEq peak type`);
    eq(ib[1]!.shape, 'lowcut', `${d.model} inputEq low cut`);
    eq(ib[1]!.freq, idOf(d.catalog, 'DISTORT', 'DISTORT_HPFREQ'), `${d.model} inputEq low-cut freq`);
    eq(ib[2]!.shape, 'highcut', `${d.model} inputEq high cut`);
    eq(ib[2]!.freq, idOf(d.catalog, 'DISTORT', 'DISTORT_HICUT'), `${d.model} inputEq high-cut freq`);

    eq(output.kind, 'eq', `${d.model} outputEq kind`);
    eq(output.mode, 'graphic', `${d.model} outputEq mode`);
    const ob = output.bands ?? [];
    eq(ob.length, 8, `${d.model}: the Output EQ draws its 8-band page`);
    eq(ob.map((b) => b.centerHz).join(','), '62,125,250,500,1000,2000,4000,8000', `${d.model} outputEq centers`);
    for (const b of ob) {
      if (b.shape !== 'bell') fail(`${d.model}: outputEq band ${b.key} is not a bell`);
      if (idOf(d.catalog, 'DISTORT', b.key) !== b.gain) fail(`${d.model}: outputEq band ${b.key} uses another id`);
    }
    const namedPage = block.variants.flatMap((v) => v.pages).find((p) =>
      /^output\s*eq$/i.test(p.name) && p.rows.some((r) => r.controls.some((c) => c.label === 'Low Mid' && /^DISTORT_EQ\d+$/.test(c.paramName ?? '')))
    );
    if (namedPage) {
      const pages = stampGraphKeys('DISTORT', [namedPage]);
      const named = byKey(resolveBlockVisuals(d.catalog.DISTORT, 'DISTORT', null, { pages }), 'outputEq');
      const namedBands = named?.bands ?? [];
      const index = namedBands.findIndex((b) => b.label === 'Low Mid');
      if (index < 0) fail(`${d.model}: the named Output EQ page has no 'Low Mid' band`);
      // A named fader names a position, not a frequency: the band gets an even (estimated) centre.
      eq(namedBands[index]!.centerEstimated, true, `${d.model} named band is estimated`);
      eq(namedBands[index]!.centerHz, estimatedBandCenters(namedBands.length)[index], `${d.model} named band estimated centre`);
      eq(named?.bands?.some((b) => b.label === 'Low Mid' && b.gain != null), true, `${d.model} named gain fader`);
      eq(pages[0]!.pageControls?.some((c) => c.graphKey === 'outputEq'), true, `${d.model} named Output EQ slot`);
    }
  }
}

// ── 16. DynaCab: one mic graphic slot per column on the page with the DynaCab controls ──
function dynaCab(): void {
  const def = BLOCK_VISUAL_DEFS.CABINET?.find((d) => d.key === 'dynaCab');
  const def2 = BLOCK_VISUAL_DEFS.CABINET?.find((d) => d.key === 'dynaCab2');
  if (!def) fail('CABINET has no dynaCab visual');
  if (!def2) fail('CABINET has no dynaCab2 visual (slot 2)');
  eq(def.kind, 'dynaCab', 'dynaCab kind');
  eq(def2.kind, 'dynaCab', 'dynaCab2 kind');
  eq(def.requires.map((g) => g.join('+')).join(','), 'position+distance', 'dynaCab needs the mic on the cab');
  eq(def2.requires.map((g) => g.join('+')).join(','), 'position+distance', 'dynaCab2 needs the mic on the cab');
  const all = (p: EditorLayoutPage) => [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])];
  for (const d of DEVICES) {
    const served = byKey(blockVisuals(d.model, 'CABINET'), 'dynaCab');
    const served2 = byKey(blockVisuals(d.model, 'CABINET'), 'dynaCab2');
    if (!served || !served2) fail(`${d.model}: CABINET serves no dynaCab pair`);
    eq(served.title, 'DynaCab mic', `${d.model} dynaCab title`);
    eq(served2.title, 'DynaCab mic 2', `${d.model} dynaCab2 title`);
    for (const [slot, visual, n] of [[1, served, '1'], [2, served2, '2']] as const) {
      eq(visual.roles.position, idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_R${n}`), `${d.model} dynaCab${n} position`);
      eq(visual.roles.distance, idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_Z${n}`), `${d.model} dynaCab${n} distance`);
      eq(visual.roles.cabType, idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_TYPE${n}`), `${d.model} dynaCab${n} cab`);
      eq(visual.roles.mic, idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_MIC${n}`), `${d.model} dynaCab${n} mic`);
      if (!idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_R${n}`) || !idOf(d.catalog, 'CABINET', `CABINET_DYNACAB_Z${n}`)) {
        fail(`${d.model}: CABINET_DYNACAB_R${n}/Z${n} missing from the catalog`);
      }
      // every device's own ids must not leak between slots
      if (n === '2' && visual.roles.position != null && served.roles.position != null) {
        // the two slots are different params by definition
        if (visual.roles.position === served.roles.position) fail(`${d.model}: slot 2 reuses slot 1's position id`);
      }
    }
    for (const v of d.layouts.CABINET!.variants) {
      const pages = stampGraphKeys('CABINET', v.pages);
      const slotsFor = (key: string) => pages.filter((p) => all(p).some((c) => c.graphKey === key));
      for (const [key, role, distance] of [['dynaCab', 'CABINET_DYNACAB_R1', 'CABINET_DYNACAB_Z1'], ['dynaCab2', 'CABINET_DYNACAB_R2', 'CABINET_DYNACAB_Z2']] as const) {
        const dynaPages = pages.filter((p) => {
          const names = new Set(all(p).map((c) => c.paramName));
          return names.has(role) && names.has(distance);
        });
        const slots = slotsFor(key);
        eq(slots.length, dynaPages.length ? 1 : 0, `${d.model} ${v.name}: one ${key} slot`);
        if (dynaPages.length) {
          eq(slots[0]!.name, dynaPages[0]!.name, `${d.model} ${v.name}: ${key} slot on the DynaCab page`);
          eq(all(slots[0]!).filter((c) => c.graphKey === key).length, 1, `${d.model} ${v.name}: no second ${key} slot`);
        }
      }
      // the two columns on the same page yield exactly two mic slots, in column order
      const both = pages.filter((p) => {
        const names = new Set(all(p).map((c) => c.paramName));
        return names.has('CABINET_DYNACAB_R1') && names.has('CABINET_DYNACAB_R2');
      });
      for (const page of both) {
        eq(all(page).filter((c) => c.graphKey === 'dynaCab' || c.graphKey === 'dynaCab2').map((c) => c.graphKey).join(','), 'dynaCab,dynaCab2', `${d.model} ${v.name}/${page.name}: two mic slots in column order`);
      }
      // the mic graphics are offered only while the layout shows their controls
      const offered = resolveBlockVisuals(d.catalog.CABINET, 'CABINET', null, { layoutParamIds: layoutParamIds(pages), pages });
      const names = new Set(all(pages[0] ?? { rows: [], pageControls: [] }).map((c) => c.paramName));
      for (const key of ['dynaCab', 'dynaCab2'] as const) {
        const def = BLOCK_VISUAL_DEFS.CABINET!.find((x) => x.key === key)!;
        const possible = pages.some((p) => {
          const ns = new Set(all(p).map((c) => c.paramName));
          return def.requires.some((group) => group.every((r) => ns.has(def.roles[r] ?? null)));
        });
        eq(byKey(offered, key) != null, possible, `${d.model} ${v.name}: ${key} offered with its column`);
        if (names.size === 0) fail(`${d.model}: empty CABINET page`);
      }
    }
  }
  // a column-2-only page (no slot 1) gets only slot 2's graphic, and the other way round
  const graph = (key: string) => ({ label: '', paramName: null, paramId: null, widget: 'graph' as const, rawWidget: 'graph_cab', graphKey: key });
  const knob = (name: string) => ({ label: name, paramName: name, paramId: 1, widget: 'knob' as const, rawWidget: 'knob' });
  const only2 = stampGraphKeys('CABINET', [{ name: 'Cab', rows: [{ section: 'parameters', controls: [knob('CABINET_DYNACAB_R2'), knob('CABINET_DYNACAB_Z2')] }] }]);
  eq(all(only2[0]!).filter((c) => c.graphKey === 'dynaCab2').length, 1, 'slot 2 alone gets its own graphic');
  eq(all(only2[0]!).filter((c) => c.graphKey === 'dynaCab').length, 0, 'slot 2 alone invents no slot 1');
  const real = stampGraphKeys('CABINET', [{ name: 'Cab', rows: [{ section: 'parameters', controls: [knob('CABINET_DYNACAB_R1'), knob('CABINET_DYNACAB_Z1'), graph('dynaCab')] }] }]);
  eq(all(real[0]!).filter((c) => c.graphKey === 'dynaCab').length, 1, 'a real graph slot is never duplicated');
}

// ── 17. DELAY: its EQ page anchors the block's own parametric EQ ──────────
function delayEq(): void {
  for (const d of DEVICES) {
    const layout = d.layouts.DELAY;
    if (!layout) fail(`${d.model}: no DELAY layout`);
    let pages = 0;
    eq(byKey(resolveBlockVisuals(d.catalog.DELAY, 'DELAY'), 'delayEq'), undefined, `${d.model}: delayEq needs its stamped slot`);
    for (const v of layout.variants) {
      for (const page of stampGraphKeys('DELAY', v.pages)) {
        const slots = allControls(page).filter((c) => c.widget === 'graph' && /^(graph_eq|graph3)$/.test((c.rawWidget ?? '').trim().toLowerCase()));
        if (!slots.length) continue;
        pages++;
        const where = `${d.model} ${v.name}/${page.name}`;
        if (slots.some((c) => c.graphKey !== 'delayEq')) {
          fail(`${where}: EQ slot not stamped delayEq (${slots.map((c) => `${c.rawWidget}:${c.graphKey ?? '-'}`).join(',')})`);
        }
        const visual = byKey(resolveBlockVisuals(d.catalog.DELAY, 'DELAY', null, { layoutParamIds: layoutParamIds([page]), pages: [page] }), 'delayEq');
        if (!visual) fail(`${where}: no delayEq visual`);
        eq(`${visual.kind}:${visual.mode}:${visual.title}`, 'eq:parametric:Delay EQ', `${where}: delayEq kind/mode/title`);
        eq(
          (visual.bands ?? []).map((b) => `${b.key}:${b.shape}`).join(','),
          'peak1:bell,peak2:bell,lowCut:lowcut,highCut:highcut',
          `${where}: delayEq bands`
        );
        const band = (key: string) => visual.bands?.find((b) => b.key === key);
        eq(band('peak1')?.freq, idOf(d.catalog, 'DELAY', 'DELAY_FREQ1'), `${where}: peak 1 freq`);
        eq(band('peak1')?.q, idOf(d.catalog, 'DELAY', 'DELAY_Q1'), `${where}: peak 1 q`);
        eq(band('peak1')?.gain, idOf(d.catalog, 'DELAY', 'DELAY_GAIN1'), `${where}: peak 1 gain`);
        eq(band('peak2')?.freq, idOf(d.catalog, 'DELAY', 'DELAY_FREQ2'), `${where}: peak 2 freq`);
        eq(band('peak2')?.q, idOf(d.catalog, 'DELAY', 'DELAY_Q2'), `${where}: peak 2 q`);
        eq(band('peak2')?.gain, idOf(d.catalog, 'DELAY', 'DELAY_GAIN2'), `${where}: peak 2 gain`);
        eq(band('lowCut')?.freq, idOf(d.catalog, 'DELAY', 'DELAY_LOCUT'), `${where}: low cut`);
        eq(band('highCut')?.freq, idOf(d.catalog, 'DELAY', 'DELAY_HICUT'), `${where}: high cut`);
      }
    }
    if (!pages) fail(`${d.model}: no DELAY EQ page`);
  }
}

// ── 18. the fallback families: the visuals their layouts serve are anchored on their pages ──
/**
 * Every visual one of the five fallback families serves for a variant has a slot on that variant's pages
 * (and no page repeats a key). Slot-gated keys are excluded: the resolver offers them because the stamped
 * page carries their key, so asserting that they are stamped would be circular, not evidence.
 */
function fallbackSlots(): void {
  const SLOT_GATED: ReadonlySet<string> = new Set(['delayEq', 'reverbEq', 'sidechainEq']);
  const FAMILIES: ReadonlyArray<readonly [string, string]> = [
    ['CHORUS', 'lfo'], ['COMP', 'dynamics'], ['WAH', 'response'], ['REVERB', 'decay'], ['DELAY', 'echo'],
  ];
  for (const d of DEVICES) {
    for (const [family, key] of FAMILIES) {
      const layout = d.layouts[family];
      if (!layout) fail(`${d.model}: no ${family} layout`);
      let anchored = false;
      for (const v of layout.variants) {
        const where = `${d.model} ${family}/${v.name}`;
        const pages = stampGraphKeys(family, v.pages);
        for (const page of pages) {
          // A slot's identity is its key plus its visibility state (the zoom pair shares a key).
          const ids = allControls(page).filter((c) => c.widget === 'graph' && c.graphKey).map((c) => `${c.graphKey}|${c.visibleIf ? JSON.stringify(c.visibleIf) : ''}`);
          eq(new Set(ids).size, ids.length, `${where}/${page.name}: one slot per key and visibility state`);
        }
        const stamped = new Set(pages.flatMap((p) => allControls(p).map((c) => c.graphKey)).filter((k): k is GraphSlotKey => k != null));
        if (stamped.has(key)) anchored = true;
        const served = resolveBlockVisuals(d.catalog[family], family, null, { layoutParamIds: layoutParamIds(pages), pages });
        for (const visual of served) {
          if (!SLOT_GATED.has(visual.key) && !stamped.has(visual.key)) fail(`${where}: served '${visual.key}' has no slot`);
        }
        // What fixes WAH is that the page gets a slot at all: the `graph_filter` token only names it
        // (graphSlotKey maps that token to 'response' on any non-modulation page).
        if (family === 'WAH') {
          const page = pages.find((p) => allControls(p).some((c) => c.graphKey === 'response'));
          if (!page) fail(`${where}: no response slot`);
          eq(page.name, 'Wah', `${where}: wah response on the Wah page`);
          eq(allControls(page).find((c) => c.graphKey === 'response')?.rawWidget, 'graph_filter', `${where}: wah slot token`);
        }
        if (family === 'REVERB') {
          const decayPages = pages.filter((p) => allControls(p).some((c) => c.graphKey === 'decay')).map((p) => p.name);
          eq(decayPages.join(','), 'Basic', `${where}: decay anchored on Basic, not on the EQ page`);
        }
      }
      if (!anchored) fail(`${d.model} ${family}: '${key}' is never anchored`);
    }
  }
}

// ── 19. stamping is idempotent (a second pass never re-points a slot) ─────
function stampIdempotent(): void {
  for (const d of DEVICES) {
    for (const [family, block] of Object.entries(d.layouts)) {
      for (const v of block.variants) {
        const once = stampGraphKeys(family, v.pages);
        eq(JSON.stringify(stampGraphKeys(family, once)), JSON.stringify(once), `${d.model} ${family}/${v.name}: stamp(stamp(x)) === stamp(x)`);
      }
    }
  }
}

// ── 20. CABINET Align: one cabAlign slot per visibility state, no twin left as a gap ──
function cabAlignSlot(): void {
  for (const d of DEVICES) {
    for (const v of d.layouts.CABINET!.variants) {
      const pages = stampGraphKeys('CABINET', v.pages);
      v.pages.forEach((src, i) => {
        if (!allControls(src).some((c) => c.widget === 'graph')) return;
        const page = pages[i]!;
        const where = `${d.model} ${v.name}/${page.name}`;
        const aligns = allControls(page).filter((c) => c.graphKey === 'cabAlign');
        // One slot per visibility state: a page without a Zoom condition collapses to one; the Zoom pair
        // (visibleIf CABINET_ZOOM 0 / 1) keeps BOTH, so the client can draw the state it is in.
        const states = new Set(aligns.map((c) => (c.visibleIf ? JSON.stringify(c.visibleIf) : '')));
        eq(aligns.length, states.size, `${where}: one cabAlign slot per visibility state`);
        // the twin survives only as a DISTINCT state (the Zoom pair); without a condition it is a repeat
        for (const c of aligns) {
          if (/graph_cabZoom/i.test(c.rawWidget ?? '') && !c.visibleIf) fail(`${where}: the ${c.rawWidget} twin survived without a visibility state`);
        }
        eq(allControls(page).filter((c) => c.widget === 'graph' && c.graphKey == null).length, 0, `${where}: no unstamped graph slot left behind`);
        // the surviving slots are the FIRST of each state, in document order
        const expected: string[] = [];
        const seenIds = new Set<string>();
        for (const c of allControls(src).filter((x) => x.widget === 'graph')) {
          const id = c.visibleIf ? JSON.stringify(c.visibleIf) : '';
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          expected.push(c.rawWidget);
        }
        eq(aligns.map((c) => c.rawWidget).join(','), expected.join(','), `${where}: the first slot of each state is kept`);
      });
    }
  }
  // a twinned pair WITHOUT a condition is one slot, and a twin alone in its row leaves no empty row behind
  const graph = (rawWidget: string): EditorLayoutPage['rows'][number]['controls'][number] =>
    ({ label: '', paramName: null, paramId: null, widget: 'graph', rawWidget });
  const [lone] = stampGraphKeys('CABINET', [{
    name: 'Align',
    rows: [
      { section: 'parameters', controls: [graph('graph_cab'), graph('graph_cabZoom')] },
      { section: 'parameters', controls: [graph('graph_cab_mm')] },
    ],
  }]);
  if (!lone) fail('CABINET: the stamped page vanished');
  eq(lone.rows.length, 1, 'CABINET: a row the dedupe emptied is dropped');
  eq(allControls(lone).map((c) => c.rawWidget).join(','), 'graph_cab', 'CABINET: the first slot is the one kept');
  // the zoom pair: same key, different visibleIf -> both stay; an exact repeat of either is dropped
  const zoom = (rawWidget: string, value: number): EditorLayoutPage['rows'][number]['controls'][number] =>
    ({ ...graph(rawWidget), visibleIf: { paramId: 40, anyValue: [value] } });
  const [pair] = stampGraphKeys('CABINET', [{
    name: 'Align',
    rows: [{ section: 'parameters', controls: [zoom('graph_cab', 0), zoom('graph_cabZoom', 1), zoom('graph_cab_mm', 0)] }],
  }]);
  if (!pair) fail('CABINET: the zoom page vanished');
  eq(allControls(pair).map((c) => c.rawWidget).join(','), 'graph_cab,graph_cabZoom', 'CABINET: the zoom pair survives, the repeat of state 0 does not');
}

// ── 21. AMP Speaker: the illustrative impedance visual and its `graph4` slot ──
function speakerImpedance(): void {
  const def = BLOCK_VISUAL_DEFS.DISTORT?.find((d) => d.key === 'speaker');
  if (!def) fail('DISTORT has no speaker visual');
  eq(def.kind, 'response', 'speaker kind');
  eq(def.mode, 'impedance', 'speaker mode');
  eq(def.requires.map((g) => g.join('+')).join(','), 'lowFreq+lowReso', 'speaker requires the LF resonance');
  const symbols: Record<string, string> = {
    lowFreq: 'DISTORT_SPKRLFREQ', lowReso: 'DISTORT_SPKRLFGAIN', lowQ: 'DISTORT_SPKRLFQ',
    highFreq: 'DISTORT_SPKRHFREQ', highReso: 'DISTORT_SPKRHFGAIN', highSlope: 'DISTORT_SPKRHFQ',
    model: 'DISTORT_SPKRMODEL',
  };
  for (const d of DEVICES) {
    const served = byKey(blockVisuals(d.model, 'DISTORT'), 'speaker');
    if (!served) fail(`${d.model}: DISTORT serves no speaker visual`);
    eq(served.title, 'Speaker impedance', `${d.model} speaker title`);
    eq(served.kind, 'response', `${d.model} speaker kind`);
    eq(served.mode, 'impedance', `${d.model} speaker mode`);
    for (const [role, symbol] of Object.entries(symbols)) {
      eq(served.roles[role as keyof typeof served.roles], idOf(d.catalog, 'DISTORT', symbol), `${d.model} speaker ${role} (${symbol})`);
    }
    // the model selector is a caption role, and never part of `requires`
    eq(served.roles.model, idOf(d.catalog, 'DISTORT', 'DISTORT_SPKRMODEL'), `${d.model} speaker model label role`);
    eq(def.requires.some((g) => g.includes('model')), false, 'the model is not required');

    // graph4 discrimination on the real pages: Speaker → speaker, Input EQ → inputEq
    let speakers = 0;
    let inputs = 0;
    for (const v of d.layouts.DISTORT!.variants) {
      for (const page of v.pages) {
        for (const row of page.rows) {
          const names = row.controls.map((c) => c.paramName);
          for (const c of row.controls) {
            if (c.widget !== 'graph' || c.rawWidget !== 'graph4') continue;
            const key = graphSlotKey('DISTORT', c.rawWidget, { page: page.name, rowParamNames: names });
            if (/^speaker$/i.test(page.name)) {
              eq(key, 'speaker', `${d.model} Speaker graph4`);
              speakers++;
            } else if (/^input\s*eq$/i.test(page.name)) {
              eq(key, 'inputEq', `${d.model} Input EQ graph4`);
              inputs++;
            }
          }
        }
      }
    }
    if (!speakers) fail(`${d.model}: no Speaker graph4 slot`);
    if (!inputs) fail(`${d.model}: no Input EQ graph4 slot`);
  }
  // the LF roles are FM3 29/30/43 and III 26/27/41: the plan's ids are device-true, never cross-device
  const fm3 = byKey(blockVisuals('fm3', 'DISTORT'), 'speaker')!;
  eq(fm3.roles.lowFreq, 29, 'FM3 speaker lowFreq');
  eq(fm3.roles.lowReso, 30, 'FM3 speaker lowReso');
  eq(fm3.roles.lowQ, 43, 'FM3 speaker lowQ');
  eq(fm3.roles.highFreq, 45, 'FM3 speaker highFreq');
  eq(fm3.roles.highReso, 46, 'FM3 speaker highReso');
  eq(fm3.roles.highSlope, 102, 'FM3 speaker highSlope');
  eq(fm3.roles.model, 130, 'FM3 speaker model');
  const iii = byKey(blockVisuals('axe3', 'DISTORT'), 'speaker')!;
  eq(iii.roles.lowFreq, 26, 'III speaker lowFreq');
  eq(iii.roles.highSlope, 100, 'III speaker highSlope');
  eq(iii.roles.model, 128, 'III speaker model');
  // requires: lowFreq + lowReso; the HF roles are optional
  const rows = (names: Record<string, number>): VisualCatalogParam[] => Object.entries(names).map(([name, paramId]) => ({ name, paramId }));
  eq(byKey(resolveBlockVisuals(rows({ DISTORT_SPKRLFREQ: 29 }), 'DISTORT'), 'speaker'), undefined, 'speaker without lowReso → dropped');
  const lfOnly = byKey(resolveBlockVisuals(rows({ DISTORT_SPKRLFREQ: 29, DISTORT_SPKRLFGAIN: 30 }), 'DISTORT'), 'speaker');
  eq(lfOnly?.roles.lowFreq, 29, 'speaker from the LF roles alone');
  eq(lfOnly?.roles.highFreq, undefined, 'no fabricated HF role');
}

// ── 14b. FUZZ (Drive): ten fixed-centre graphic bands from the Graphic EQ page's labels ──
function fuzzEq(): void {
  const WANT = '100,160,250,400,640,1000,1600,2500,4000,6400';
  for (const d of DEVICES) {
    const layout = d.layouts.FUZZ;
    if (!layout) fail(`${d.model}: no FUZZ layout`);
    let served: BlockVisual | undefined;
    for (const v of layout.variants) {
      const pages = stampGraphKeys('FUZZ', v.pages);
      const visual = byKey(resolveBlockVisuals(d.catalog.FUZZ, 'FUZZ', null, { pages }), 'eq');
      if (!visual) continue;
      const where = `${d.model} ${v.name}`;
      const eqPage = pages.find((p) => allControls(p).some((c) => c.paramName === 'FUZZ_EQ1'));
      if (!eqPage) fail(`${where}: no Graphic EQ page with FUZZ_EQ1`);
      eq(visual.kind, 'eq', `${where}: FUZZ EQ kind`);
      eq(visual.mode, 'graphic', `${where}: FUZZ EQ mode`);
      eq(visual.title, 'EQ', `${where}: FUZZ EQ title`);
      const bands = visual.bands ?? [];
      eq(bands.length, 10, `${where}: FUZZ EQ bands`);
      eq(bands.map((b) => b.key).join(','), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `FUZZ_EQ${n}`).join(','), `${where}: FUZZ EQ band keys`);
      eq(bands.map((b) => b.centerHz).join(','), WANT, `${where}: FUZZ EQ centres from the layout labels`);
      for (const b of bands) {
        eq(b.gain, idOf(d.catalog, 'FUZZ', b.key), `${where}: ${b.key} gain`);
        eq(b.shape, 'bell', `${where}: ${b.key} shape`);
        const pid = idOf(d.catalog, 'FUZZ', b.key)!;
        eq(d.ranges.FUZZ?.[pid]?.displayMin, -12, `${where}: ${b.key} min`);
        eq(d.ranges.FUZZ?.[pid]?.displayMax, 12, `${where}: ${b.key} max`);
      }
      served ??= visual;
    }
    if (!served) fail(`${d.model}: no FUZZ (Drive) EQ visual`);

    // A band whose layout label does not parse carries NO centre. The client would pin such a band at its
    // default frequency and stack the curve there, so the visual simply leaves it out (and with no parsed
    // centre at all there is no visual, so the page keeps its faders).
    const variant = layout.variants.find((v) => v.pages.some((p) => allControls(p).some((c) => c.paramName === 'FUZZ_EQ1')));
    if (!variant) fail(`${d.model}: no FUZZ variant with the Graphic EQ page`);
    const relabel = (name: string | null | undefined): string | null => {
      const label = name ?? '';
      return /^FUZZ_EQ\d+$/.test(label) ? 'warm' : null;
    };
    const withLabel = (pages: EditorLayoutPage[], labels: (name: string | null | undefined) => string | null): EditorLayoutPage[] =>
      pages.map((page) => ({
        ...page,
        rows: page.rows.map((row) => ({
          ...row,
          controls: row.controls.map((c) => {
            const label = labels(c.paramName);
            return label == null ? c : { ...c, label };
          })
        }))
      }));
    const oneBand = (name: string | null | undefined): string | null => (name === 'FUZZ_EQ5' ? 'warm' : null);
    const partial = byKey(resolveBlockVisuals(d.catalog.FUZZ, 'FUZZ', null, { pages: stampGraphKeys('FUZZ', withLabel(variant.pages, oneBand)) }), 'eq');
    eq(partial?.bands?.length, 9, `${d.model}: a band without a parsed centre is skipped`);
    eq(partial?.bands?.some((b) => b.key === 'FUZZ_EQ5'), false, `${d.model}: no centreless FUZZ band is served`);
    eq(partial?.bands?.every((b) => b.centerHz != null), true, `${d.model}: every served FUZZ band has its centre`);
    const none = byKey(resolveBlockVisuals(d.catalog.FUZZ, 'FUZZ', null, { pages: stampGraphKeys('FUZZ', withLabel(variant.pages, relabel)) }), 'eq');
    eq(none, undefined, `${d.model}: no FUZZ EQ visual when no centre parses (the page keeps its faders)`);
  }
}

// ── 22. EQ label tables: the shape / slope / centre protocol rules ────────
function eqLabelTables(): void {
  // The shared rule table: uppercased, whitespace collapsed, the first matching rule wins.
  const rows: Array<[string, EqShape | null]> = [
    ['TILT EQ', 'tilt'],
    ['Tilt', 'tilt'],
    ['HIGH SHELF', 'highshelf'],
    ['Hi Shelving', 'highshelf'],
    ['HIGHSHELF', 'highshelf'],
    ['Low Shelf', 'lowshelf'],
    ['Low-Shelf', 'lowshelf'],
    ['LOWSHELF', 'lowshelf'],
    ['LOW CUT', 'lowcut'],
    ['LOW_CUT', 'lowcut'],
    ['Low\nCut', 'lowcut'],
    ['High Pass', 'lowcut'],
    ['High-Pass', 'lowcut'],
    ['HPF', 'lowcut'],
    ['HIGH CUT', 'highcut'],
    ['High\nCut', 'highcut'],
    ['Low Pass', 'highcut'],
    ['Low-Pass', 'highcut'],
    ['LPF', 'highcut'],
    ['PEAKING', 'bell'],
    ['Bell', 'bell'],
    ['Peaking 2', 'bell'],
    ['Low Mid', null],
    ['High Mid', null],
    ['', null],
  ];
  for (const [label, want] of rows) eq(eqShapeForLabel(label), want, `shape of '${label}'`);
  // Side-less labels resolve only with the side their band owns.
  for (const [label, low, high] of [
    ['Shelving', 'lowshelf', 'highshelf'],
    ['Shelving 2', 'lowshelf', 'highshelf'],
    ['Blocking', 'lowcut', 'highcut'],
  ] as const) {
    eq(eqShapeForLabel(label), null, `'${label}' without a side`);
    eq(eqShapeForLabel(label, 'low'), low, `'${label}' on the low side`);
    eq(eqShapeForLabel(label, 'high'), high, `'${label}' on the high side`);
  }
  // Slope labels: the pattern carries dB/oct, anything else is unmapped.
  const slopes: Array<[string, number | null]> = [
    ['6 dB/OCT', 6],
    ['12 dB / oct', 12],
    ['24dB/Oct', 24],
    ['1.5 dB/OCT', 1.5],
    ['12 dB', null],
    ['warm', null],
    ['', null],
    ['0 dB/OCT', null],
  ];
  for (const [label, want] of slopes) eq(slopeDbPerOctFromLabel(label), want, `slope of '${label}'`);
  // Estimated graphic centres: 100 Hz … 6400 Hz, even log spacing.
  eqJson(estimatedBandCenters(0), [], 'centres(0)');
  eqJson(estimatedBandCenters(1), [800], 'centres(1)');
  eqJson(estimatedBandCenters(3), [100, 800, 6400], 'centres(3)');
  eqJson(estimatedBandCenters(4), [100, 400, 1600, 6400], 'centres(4)');
  eqJson(estimatedBandCenters(5), [100, 283, 800, 2263, 6400], 'centres(5)');
  const ten = estimatedBandCenters(10);
  eq(ten.length, 10, 'centres(10) length');
  eq(`${ten[0]},${ten[9]}`, '100,6400', 'centres(10) endpoints');
  for (let i = 1; i < ten.length; i++) if (ten[i]! <= ten[i - 1]!) fail(`centres(10) not increasing at ${i}`);
  // Every device's own type / slope / on-off labels follow the tables, and each enum starts at ordinal 0
  // (so the served value IS the index into `shapes` / `slopeDbPerOct`).
  const TYPES: ReadonlyArray<[string, string, 'low' | 'high' | undefined]> = [
    ['PEQ', 'PEQ_TYPE1', 'low'],
    ['PEQ', 'PEQ_TYPE2', 'low'],
    ['PEQ', 'PEQ_TYPE3', undefined],
    ['PEQ', 'PEQ_TYPE4', 'high'],
    ['PEQ', 'PEQ_TYPE5', 'high'],
    ['DISTORT', 'DISTORT_INEQTYPE', undefined],
  ];
  const SLOPES: ReadonlyArray<[string, string]> = [
    ['PEQ', 'PEQ_LOWSLOPE'],
    ['PEQ', 'PEQ_HIGHSLOPE'],
    ['REVERB', 'REVERB_LOWSLOPE'],
    ['REVERB', 'REVERB_HIGHSLOPE'],
    ['DELAY', 'DELAY_HPF_ORDER'],
    ['DELAY', 'DELAY_LPF_ORDER'],
  ];
  const ENABLES: ReadonlyArray<[string, string]> = [
    ['FUZZ', 'FUZZ_EQON'],
    ['DISTORT', 'DISTORT_EQONOFF'],
  ];
  for (const d of DEVICES) {
    const labelsOf = (family: string, symbol: string): readonly string[] => {
      const pid = idOf(d.catalog, family, symbol);
      if (pid == null) fail(`${d.model}: ${family}.${symbol} is not in the catalog`);
      eq(d.ranges[family]?.[pid]?.displayMin, 0, `${d.model} ${symbol} displayMin (ordinal = served value)`);
      const labels = d.enums[family]?.[String(pid)];
      if (!labels?.length) fail(`${d.model}: ${family}.${symbol} (${pid}) has no enum labels`);
      return labels;
    };
    for (const [family, symbol, side] of TYPES) {
      for (const label of labelsOf(family, symbol)) {
        if (eqShapeForLabel(label, side) == null) fail(`${d.model}: ${symbol} label '${label}' has no shape`);
      }
    }
    for (const [family, symbol] of SLOPES) {
      const table = labelsOf(family, symbol).map((label) => slopeDbPerOctFromLabel(label));
      if (table.some((v) => v == null)) fail(`${d.model}: ${symbol} has a label without dB/oct (${JSON.stringify(table)})`);
      if (!table.every((v, i) => i === 0 || v! > table[i - 1]!)) fail(`${d.model}: ${symbol} dB/oct not increasing`);
    }
    for (const [family, symbol] of ENABLES) {
      const labels = labelsOf(family, symbol);
      const off = labels.flatMap((label, i) => (/^\s*(off|bypass(ed)?)\s*$/i.test(label) ? [i] : []));
      eqJson(off, [0], `${d.model} ${symbol} off ordinals`);
    }
  }
  // The PEQ tables the shapes come from (band → shapes, side, slope ownership) are asserted in peqBands().
}

// ── 23. PEQ: shape per type ordinal, band sides and slope ownership ───────
function peqBands(): void {
  const WANT_SHAPES: Readonly<Record<number, string>> = {
    1: 'lowshelf,bell,lowcut,lowshelf,bell',
    2: 'bell,lowshelf,lowshelf,bell',
    3: 'bell,bell',
    4: 'bell,highshelf,highshelf,bell',
    5: 'highshelf,bell,highcut,highshelf,bell',
  };
  const WANT_SIDE: Readonly<Record<number, string | undefined>> = { 1: 'low', 2: 'low', 3: undefined, 4: 'high', 5: 'high' };
  for (const d of DEVICES) {
    const layout = d.layouts.PEQ;
    if (!layout) fail(`${d.model}: no PEQ layout`);
    const pages = stampGraphKeys('PEQ', layout.variants[0]!.pages);
    const opts = { layoutParamIds: layoutParamIds(pages), pages };
    const bands = byKey(blockVisuals(d.model, 'PEQ', null, opts), 'eq')?.bands ?? [];
    eq(bands.map((b) => b.key).join(','), 'band1,band2,band3,band4,band5', `${d.model} PEQ bands`);
    for (const band of bands) {
      const n = Number(band.key.slice('band'.length));
      const where = `${d.model} PEQ ${band.key}`;
      if ('shape' in band) fail(`${where}: a typed band carries no static shape`);
      eq(band.type, idOf(d.catalog, 'PEQ', `PEQ_TYPE${n}`), `${where}: type id`);
      eq(band.shapes?.join(','), WANT_SHAPES[n], `${where}: shapes per type ordinal`);
      eq(band.side, WANT_SIDE[n], `${where}: side`);
      eq(band.freq, idOf(d.catalog, 'PEQ', `PEQ_FREQ${n}`), `${where}: freq id`);
      eq(band.gain, idOf(d.catalog, 'PEQ', `PEQ_GAIN${n}`), `${where}: gain id`);
      eq(band.q, idOf(d.catalog, 'PEQ', `PEQ_Q${n}`), `${where}: q id`);
      // Bands 1 and 5 own the cut slopes; the pivot 3 and its neighbours have none.
      if (n === 1 || n === 5) {
        eq(band.slope, idOf(d.catalog, 'PEQ', n === 1 ? 'PEQ_LOWSLOPE' : 'PEQ_HIGHSLOPE'), `${where}: slope id`);
        eq(band.slopeDbPerOct?.join(','), '6,12,18,24,30,36', `${where}: slope table`);
      } else {
        eq(band.slope, undefined, `${where}: no slope`);
        eq(band.slopeDbPerOct, undefined, `${where}: no slope table`);
      }
    }
    // Without enum labels the ids still resolve but no shape / slope table is invented.
    const bare = byKey(resolveBlockVisuals(d.catalog.PEQ, 'PEQ', null, opts), 'eq')?.bands ?? [];
    eq(bare[0]!.shapes, undefined, `${d.model} PEQ without enum labels: no shapes`);
    eq(bare[0]!.slopeDbPerOct, undefined, `${d.model} PEQ without enum labels: no slope table`);
    eq(bare[0]!.slope, idOf(d.catalog, 'PEQ', 'PEQ_LOWSLOPE'), `${d.model} PEQ without enum labels: the slope id stays`);
  }
  // FM3 ids are device-true: bands 1–5 are freq 0–4, q 5–9, gain 10–14, type 15–19, slopes 30 / 31.
  const fm3 = resolveBlockVisuals(
    FM3_PARAMS_BY_FAMILY.PEQ as unknown as readonly VisualCatalogParam[], 'PEQ', null,
    { enumLabels: (pid) => FM3_ENUM_OVERRIDES.PEQ?.[String(pid)] },
  ).find((v) => v.key === 'eq')!.bands!;
  eq(fm3.map((b) => `${b.freq}/${b.q}/${b.gain}/${b.type}`).join(','),
    '0/5/10/15,1/6/11/16,2/7/12/17,3/8/13/18,4/9/14/19', 'FM3 PEQ ids');
  eq(`${fm3[0]!.slope},${fm3[4]!.slope}`, '30,31', 'FM3 PEQ slope ids');
}

// ── 24. GEQ: band centres from the type's own labels, Master Q ────────────
function geqCenters(): void {
  // FM3's shipped graphic-EQ table, per type value (device-true labels).
  const FM3_WANT: Readonly<Record<string, string>> = {
    '0,4': '31,63,125,250,500,1000,2000,4000,8000,16000',
    '1,5': '80,160,320,640,1250,2500,5000,10000',
    '2,6': '100,200,400,800,1600,3200,6400',
    '16': '100,200,400,800,1600,3200,6400',
    '17': '62,125,250,500,1000,2000,4000',
    '3,7': '200,400,800,1600,3200',
    '8': '100,283,800,2263,6400',
    '14': '80,240,750,2200,6600',
    '9': '100,400,1600,6400',
    '10,11': '100,800,6400',
    '12,13': '100,160,250,400,640,1000,1600,2500,4000,6400',
    '15': '100,400,1600,6400',
  };
  /** Type values whose labels name positions instead of frequencies. */
  const NAMED = new Set(['8', '9', '10,11', '15']);
  for (const d of DEVICES) {
    const layout = d.layouts.GEQ;
    if (!layout) fail(`${d.model}: no GEQ layout`);
    let sawNamed = false;
    for (const v of layout.variants) {
      const where = `${d.model} GEQ/${v.name}`;
      const pages = stampGraphKeys('GEQ', v.pages);
      const visual = byKey(blockVisuals(d.model, 'GEQ', null, { layoutParamIds: layoutParamIds(pages), pages }), 'eq');
      if (!visual) fail(`${where}: no EQ visual`);
      eq(`${visual.kind}:${visual.mode}:${visual.title}`, 'eq:graphic:EQ', `${where}: kind/mode/title`);
      const bands = visual.bands ?? [];
      const shown = new Set(pages.flatMap((p) => [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])])
        .filter((c) => /^GEQ_GAIN\d+$/.test(c.paramName ?? '') && !c.crossBlock)
        .map((c) => c.paramName));
      eq(bands.length, shown.size, `${where}: one band per served fader`);
      eq(visual.qScale, idOf(d.catalog, 'GEQ', 'GEQ_MASTERQ'), `${where}: Master Q`);
      const centres = bands.map((b) => b.centerHz);
      if (centres.some((hz) => hz == null)) fail(`${where}: a band without a centre`);
      for (let i = 1; i < centres.length; i++) {
        if (centres[i]! <= centres[i - 1]!) fail(`${where}: centres not increasing (${centres.join(',')})`);
      }
      for (const band of bands) {
        eq(band.shape, 'bell', `${where}: ${band.key} shape`);
        const n = band.key.slice('band'.length);
        eq(band.gain, idOf(d.catalog, 'GEQ', `GEQ_GAIN${n}`), `${where}: ${band.key} gain id`);
      }
      if (d.model !== 'fm3') continue;
      if (v.value == null) fail(`${where}: a value-less GEQ variant`);
      const want = FM3_WANT[v.value];
      if (want == null) fail(`${where}: no expected centre table`);
      eq(centres.join(','), want, `${where}: centres`);
      const estimated = bands.filter((b) => b.centerEstimated === true);
      if (NAMED.has(v.value)) {
        sawNamed = true;
        eq(estimated.length, bands.length, `${where}: every named band is estimated`);
      } else {
        eq(estimated.length, 0, `${where}: parsed labels are exact`);
      }
    }
    if (d.model === 'fm3') {
      if (!sawNamed) fail('FM3: no named GEQ type');
      // A named bank keeps its captions so the client can label the estimated positions.
      const passive = layout.variants.find((v) => v.value === '8');
      if (!passive) fail('FM3: no 5 Band Passive GEQ type');
      const pages = stampGraphKeys('GEQ', passive.pages);
      const bands = byKey(blockVisuals('fm3', 'GEQ', null, { layoutParamIds: layoutParamIds(pages), pages }), 'eq')!.bands!;
      eq(bands.map((b) => b.label).join(','), 'Low,Low Mid,Mid,High Mid,High', 'FM3 5 Band Passive captions');
    }
  }
}

// ── 25. AMP Input / Output EQ and Drive EQ: types and on/off enums ────────
function ampEqTypes(): void {
  for (const d of DEVICES) {
    let input: BlockVisual | undefined;
    let output: BlockVisual | undefined;
    for (const v of d.layouts.DISTORT!.variants) {
      const pages = stampGraphKeys('DISTORT', v.pages);
      const served = blockVisuals(d.model, 'DISTORT', null, { layoutParamIds: layoutParamIds(pages), pages });
      input ??= byKey(served, 'inputEq');
      const out = byKey(served, 'outputEq');
      if (output == null && out?.enable != null) output = out;
    }
    if (!input) fail(`${d.model}: no Amp Input EQ visual`);
    if (!output) fail(`${d.model}: no Amp Output EQ visual with its on/off enum`);
    const peak = input.bands![0]!;
    eq(peak.type, idOf(d.catalog, 'DISTORT', 'DISTORT_INEQTYPE'), `${d.model} input EQ type id`);
    eq(peak.shapes?.join(','), 'lowshelf,bell,highshelf,tilt', `${d.model} input EQ shapes`);
    eq(peak.shapes?.[3], 'tilt', `${d.model} input EQ TILT`);
    if ('shape' in peak) fail(`${d.model}: the typed input peak carries no static shape`);
    eqJson(output.enable, { param: idOf(d.catalog, 'DISTORT', 'DISTORT_EQONOFF'), off: [0] }, `${d.model} output EQ enable`);
    for (const band of output.bands ?? []) {
      eq(band.shape, 'bell', `${d.model} output EQ ${band.key} shape`);
      if (band.label == null) fail(`${d.model} output EQ ${band.key} has no caption`);
    }
    // Drive (FUZZ): the Graphic EQ's ten bands, with its EQ on/off enum.
    const layout = d.layouts.FUZZ;
    if (!layout) fail(`${d.model}: no FUZZ layout`);
    let fuzz: BlockVisual | undefined;
    for (const v of layout.variants) {
      const pages = stampGraphKeys('FUZZ', v.pages);
      fuzz = byKey(blockVisuals(d.model, 'FUZZ', null, { layoutParamIds: layoutParamIds(pages), pages }), 'eq');
      if (fuzz) break;
    }
    if (!fuzz) fail(`${d.model}: no FUZZ EQ visual`);
    eqJson(fuzz.enable, { param: idOf(d.catalog, 'FUZZ', 'FUZZ_EQON'), off: [0] }, `${d.model} FUZZ EQ enable`);
    eq(fuzz.bands?.[0]?.label, '100', `${d.model} FUZZ EQ first caption`);
  }
}

// ── 26. cut slopes: REVERB and DELAY low / high cuts ─────────────────────
function cutSlopes(): void {
  for (const d of DEVICES) {
    let reverb: BlockVisual | undefined;
    for (const v of d.layouts.REVERB!.variants) {
      const pages = stampGraphKeys('REVERB', v.pages);
      const visual = byKey(blockVisuals(d.model, 'REVERB', null, { layoutParamIds: layoutParamIds(pages), pages }), 'reverbEq');
      const low = visual?.bands?.find((b) => b.key === 'lowCut');
      const high = visual?.bands?.find((b) => b.key === 'highCut');
      if (low?.slope != null && high?.slope != null) { reverb = visual; break; }
    }
    if (!reverb) fail(`${d.model}: no REVERB variant with both cut slopes`);
    const rLow = reverb.bands!.find((b) => b.key === 'lowCut')!;
    const rHigh = reverb.bands!.find((b) => b.key === 'highCut')!;
    eq(rLow.slope, idOf(d.catalog, 'REVERB', 'REVERB_LOWSLOPE'), `${d.model} reverb low slope id`);
    eq(rLow.slopeDbPerOct?.join(','), '6,12', `${d.model} reverb low slope table`);
    eq(rHigh.slope, idOf(d.catalog, 'REVERB', 'REVERB_HIGHSLOPE'), `${d.model} reverb high slope id`);
    eq(rHigh.slopeDbPerOct?.join(','), '6,12', `${d.model} reverb high slope table`);
    eq(rLow.q, idOf(d.catalog, 'REVERB', 'REVERB_LOWQ'), `${d.model} reverb low cut q`);
    eq(rHigh.q, idOf(d.catalog, 'REVERB', 'REVERB_HIGHQ'), `${d.model} reverb high cut q`);

    let delay: BlockVisual | undefined;
    for (const v of d.layouts.DELAY!.variants) {
      const pages = stampGraphKeys('DELAY', v.pages);
      const visual = byKey(blockVisuals(d.model, 'DELAY', null, { layoutParamIds: layoutParamIds(pages), pages }), 'delayEq');
      const low = visual?.bands?.find((b) => b.key === 'lowCut');
      if (low?.slope != null) { delay = visual; break; }
    }
    if (!delay) fail(`${d.model}: no DELAY variant with the cut slopes`);
    const dLow = delay.bands!.find((b) => b.key === 'lowCut')!;
    const dHigh = delay.bands!.find((b) => b.key === 'highCut')!;
    eq(dLow.slope, idOf(d.catalog, 'DELAY', 'DELAY_HPF_ORDER'), `${d.model} delay low-cut slope id`);
    eq(dLow.slopeDbPerOct?.join(','), '6,12,24,36,48', `${d.model} delay low-cut slope table`);
    eq(dHigh.slope, idOf(d.catalog, 'DELAY', 'DELAY_LPF_ORDER'), `${d.model} delay high-cut slope id`);
    eq(dHigh.slopeDbPerOct?.join(','), '6,12,24,36,48', `${d.model} delay high-cut slope table`);
    // Both cuts share one filter Q; the two peaks keep their own.
    const filterQ = idOf(d.catalog, 'DELAY', 'DELAY_FILTERQ');
    eq(dLow.q, filterQ, `${d.model} delay low-cut q`);
    eq(dHigh.q, filterQ, `${d.model} delay high-cut q`);
    eq(delay.bands!.find((b) => b.key === 'peak1')!.q, idOf(d.catalog, 'DELAY', 'DELAY_Q1'), `${d.model} delay peak 1 q`);
    eq(delay.bands!.find((b) => b.key === 'peak2')!.q, idOf(d.catalog, 'DELAY', 'DELAY_Q2'), `${d.model} delay peak 2 q`);
  }
}

export function runVisualsTests(): void {
  symbolsResolveEverywhere();
  idsAreDeviceOwn();
  requiredRoles();
  compVariants();
  layoutNarrowing();
  gateVariants();
  tremoloModes();
  controllers();
  delayWithoutLayout();
  otherFamilies();
  slotTokens();
  stampAllLayouts();
  presentIds();
  deviceGating();
  ampEq();
  fuzzEq();
  dynaCab();
  delayEq();
  fallbackSlots();
  stampIdempotent();
  cabAlignSlot();
  speakerImpedance();
  eqLabelTables();
  peqBands();
  geqCenters();
  ampEqTypes();
  cutSlopes();
}
