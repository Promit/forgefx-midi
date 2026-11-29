/**
 * WP10 Stage 2b — the page-geometry resolver.
 *
 * Every expected number is SOURCE geometry, hand-copied from the editor config
 * (the WP10 §3 / §5 tables) — never computed by the resolver under test. The
 * AMP pages are selected the way the server selects them (pinned variant, the
 * page alternative for selector value `DISTORT_EQTYPE=0`, firmware 12.00); the
 * sweep resolves every page alternative of every variant at the newest
 * firmware. No editor sources are needed: this runs on the committed data.
 */
import { FM3_LAYOUTS } from '../src/gen3/fm3/layouts.generated.js';
import { FM9_LAYOUTS } from '../src/gen3/fm9/layouts.generated.js';
import { AXE3_LAYOUTS } from '../src/gen3/axe-fx-iii/layouts.generated.js';
import { AM4_LAYOUTS } from '../src/am4/editorLayouts.generated.js';
import { FM3_EDITOR_GEOMETRY } from '../src/gen3/fm3/editorGeometry.generated.js';
import { FM9_EDITOR_GEOMETRY } from '../src/gen3/fm9/editorGeometry.generated.js';
import { AXE3_EDITOR_GEOMETRY } from '../src/gen3/axe-fx-iii/editorGeometry.generated.js';
import { occurrenceId, resolvePageGeometry } from '../src/editorGeometry.js';
import type { EditorGeometryIssue, EditorRect } from '../src/editorGeometry.js';
import type { DeviceEditorLayouts, EditorLayoutPage, EditorLayoutVariant } from '../src/editorLayouts.js';
import { stampGraphKeys } from '../src/visuals.js';
import { NEWEST_FW, fwBound, fwGateHolds, resolvePagesAt } from '../scripts/lib/selectPages.js';

const fail = (msg: string): never => {
  throw new Error(`[editor-geometry] ${msg}`);
};

const eq = (what: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Every control of a resolved page (row controls and page-level ones). */
const controlsOf = (page: EditorLayoutPage) => [...page.rows.flatMap((r) => r.controls), ...(page.pageControls ?? [])];

/** The single control with parameter symbol `paramName` on `page`. */
function controlOf(page: EditorLayoutPage, paramName: string) {
  const hits = controlsOf(page).filter((c) => c.paramName === paramName);
  if (hits.length !== 1) fail(`${page.name}: expected exactly one ${paramName}, got ${hits.length}`);
  return hits[0]!;
}

/** The resolved px rect of `paramName` on `page`. */
const rectOf = (page: EditorLayoutPage, paramName: string): EditorRect => {
  const rect = controlOf(page, paramName).geo?.rect;
  if (!rect) fail(`${page.name}: ${paramName} has no rect`);
  return rect;
};

// ── The server's page selection, mirrored in `scripts/lib/selectPages.ts` ──
// The codec must not depend on a host, and the server's helpers are not exported,
// so the mirror lives in a dev-tooling module both this suite and the layouts
// report script use. Only the rules the suite needs are exposed there.

/** The firmware-12 AMP pages (the pinned variant, the `DISTORT_EQTYPE=0` alternatives). */
const AMP_VARIANT: EditorLayoutVariant = FM3_LAYOUTS.DISTORT?.variants.find((v) => v.pinned) ??
  fail('premise: FM3 AMP pinned variant');
const AMP_PAGES = resolvePagesAt(AMP_VARIANT.pages, 0, (name) => (name === 'DISTORT_EQTYPE' ? 0 : undefined), 12000);
const AMP = AMP_PAGES.map((page) => resolvePageGeometry(page, FM3_EDITOR_GEOMETRY));

const ampPage = (name: string): EditorLayoutPage => {
  const page = AMP.find((p) => p.name === name);
  return page ?? fail(`premise: AMP page ${name}`);
};

const cases: Array<[string, () => void]> = [
  ['AMP resolves to the ten editor tabs in order', () => {
    eq('tab names', AMP.map((p) => p.name), [
      'Authentic', 'Ideal', 'Preamp', 'Power Amp', 'Pwr Tubes + CF',
      'Power Supply', 'Speaker', 'Input EQ', 'Output EQ', 'Dynamics',
    ]);
  }],
  ['Ideal: every source rect, the exact meter and the mixer column', () => {
    const ideal = ampPage('Ideal');
    eq('Ideal width/height', [ideal.geometry!.parameters.x, ideal.geometry!.parameters.y,
      ideal.geometry!.parameters.dx, ideal.geometry!.parameters.dy], [305, 22, 85, 210]);
    eq('Ideal parameter cells', [ideal.geometry!.parameters.cols, ideal.geometry!.parameters.rows], [9, 2]);
    eq('Ideal mixer cells', [ideal.geometry!.mixer!.cols, ideal.geometry!.mixer!.rows], [2, 2]);
    eq('Ideal mixer divider', ideal.geometry!.mixer!.divider, { x: 1082, y: 42, w: 6, h: 333 });
    eq('Ideal status', ideal.geometry!.status, 'complete');

    eq('Drive', rectOf(ideal, 'DISTORT_DRIVE'), { x: 305, y: 22, w: 83, h: 136 });
    eq('Boost (offsetY -70)', rectOf(ideal, 'DISTORT_BOOST'), { x: 305, y: 162, w: 83, h: 55 });
    eq('Input Trim', rectOf(ideal, 'DISTORT_TRIM'), { x: 305, y: 232, w: 83, h: 136 });
    eq('Fat (col 3)', rectOf(ideal, 'DISTORT_FAT'), { x: 560, y: 162, w: 83, h: 55 });
    eq('High Treble (col 3)', rectOf(ideal, 'DISTORT_HITREBLE'), { x: 560, y: 232, w: 83, h: 136 });
    eq('Bright (col 4)', rectOf(ideal, 'DISTORT_BRIGHT'), { x: 645, y: 162, w: 83, h: 55 });
    eq('Bright Cap (col 4)', rectOf(ideal, 'DISTORT_BRIGHTCAP'), { x: 645, y: 232, w: 83, h: 136 });
    eq('Master (col 8)', rectOf(ideal, 'DISTORT_MASTER'), { x: 985, y: 22, w: 83, h: 136 });
    eq('Vplate meter (exact)', rectOf(ideal, 'DISTORT_VPLATEMON'), { x: 465, y: 370, w: 420, h: 20 });
    eq('Level (mixer row 0)', rectOf(ideal, 'DISTORT_LEVEL'), { x: 1094, y: 22, w: 83, h: 136 });
    eq('Balance (mixer row 0)', rectOf(ideal, 'DISTORT_PAN'), { x: 1179, y: 22, w: 83, h: 136 });
    eq('Input Select (mixer row 1 col 0)', rectOf(ideal, 'DISTORT_INPUTSELECT'), { x: 1094, y: 232, w: 83, h: 85 });

    eq('Vplate how', controlOf(ideal, 'DISTORT_VPLATEMON').geo!.how, 'exact');
    eq('Level how/col', [controlOf(ideal, 'DISTORT_LEVEL').geo!.how, controlOf(ideal, 'DISTORT_LEVEL').geo!.col], ['cursor', 0]);
    eq('Input Select row', controlOf(ideal, 'DISTORT_INPUTSELECT').geo!.row, 1);
  }],
  ['Speaker: exact columns, graph, selectors and the compact stacks', () => {
    const speaker = ampPage('Speaker');
    eq('Speaker status', speaker.geometry!.status, 'complete');

    eq('Freq', rectOf(speaker, 'DISTORT_SPKRLFREQ'), { x: 305, y: 30, w: 80, h: 96 });
    eq('Gain', rectOf(speaker, 'DISTORT_SPKRLFGAIN'), { x: 305, y: 128, w: 80, h: 76 });
    eq('Q', rectOf(speaker, 'DISTORT_SPKRLFQ'), { x: 305, y: 206, w: 80, h: 76 });
    eq('XF HPF', rectOf(speaker, 'DISTORT_XFHPF'), { x: 305, y: 284, w: 80, h: 108 });
    const graph = controlsOf(speaker).find((c) => c.rawWidget === 'graph4');
    if (!graph) fail('premise: Speaker graph4');
    eq('graph4', graph.geo!.rect, { x: 395, y: 24, w: 338, h: 260 });
    eq('Speaker Model', rectOf(speaker, 'DISTORT_SPKRMODEL'), { x: 405, y: 284, w: 124, h: 50 });
    eq('Auto Z', rectOf(speaker, 'DISTORT_AUTO_SPKR_Z'), { x: 405, y: 345, w: 124, h: 50 });
    eq('Drive', rectOf(speaker, 'DISTORT_SPKRDRIVE'), { x: 900, y: 30, w: 80, h: 108 });
    eq('Motor Drive', rectOf(speaker, 'DISTORT_MOTORDRIVE'), { x: 985, y: 30, w: 80, h: 108 });
    eq('Dynamics', rectOf(speaker, 'DISTORT_SPKRDYNAMICS'), { x: 900, y: 157, w: 80, h: 108 });
    eq('MD Time', rectOf(speaker, 'DISTORT_MDTIME'), { x: 985, y: 157, w: 80, h: 108 });
    eq('Thump', rectOf(speaker, 'DISTORT_SPKRTHUMP'), { x: 900, y: 284, w: 80, h: 108 });
    // Plan §3 rows the first round left out. All are the SOURCE rects (positionExact + the editor's
    // GenericControls footprint; verified against the 1.07.15 XML in the emit suite).
    eq('Cab Resonance', rectOf(speaker, 'DISTORT_CABRESONANCE'), { x: 542, y: 284, w: 80, h: 108 });
    eq('Breakup', rectOf(speaker, 'DISTORT_SPKRBREAKUP'), { x: 640, y: 284, w: 83, h: 85 });
    eq('High Freq (x=745)', rectOf(speaker, 'DISTORT_SPKRHFREQ'), { x: 745, y: 30, w: 80, h: 96 });
    eq('HF Reso (x=745)', rectOf(speaker, 'DISTORT_SPKRHFGAIN'), { x: 745, y: 128, w: 80, h: 76 });
    eq('HF Slope (x=745)', rectOf(speaker, 'DISTORT_SPKRHFQ'), { x: 745, y: 206, w: 80, h: 76 });
    eq('XFormer Hi Freq (x=745)', rectOf(speaker, 'DISTORT_XFLPF'), { x: 745, y: 284, w: 80, h: 108 });
    const separator = controlsOf(speaker).find((c) => c.rawWidget === 'labelSeperator');
    if (!separator) fail('premise: Speaker separator');
    eq('separator', separator.geo!.rect, { x: 860, y: 25, w: 2, h: 345 });
    eq('separator orientation', separator.geo!.orientation, 'vertical');
    eq('Output Type', rectOf(speaker, 'DISTORT_OUTPUTTYPE'), { x: 1025, y: 294, w: 124, h: 76 });
    eq('MD Mon', rectOf(speaker, 'DISTORT_MDMON'), { x: 1071, y: 25, w: 83, h: 266 });
    eq('Level (mixer row 0)', rectOf(speaker, 'DISTORT_LEVEL'), { x: 1179, y: 50, w: 83, h: 120 });
    eq('Pan (mixer row 1)', rectOf(speaker, 'DISTORT_PAN'), { x: 1179, y: 185, w: 83, h: 120 });
  }],
  ['Preamp: section labels and the spacer hole', () => {
    const preamp = ampPage('Preamp');
    const labels = controlsOf(preamp).filter((c) => c.rawWidget === 'sectionLabel').map((c) => c.geo!.rect);
    // The source has three labels on this page; the third (562,29,166,20) is not in the plan table.
    eq('section labels', labels, [
      { x: 307, y: 29, w: 251, h: 20 },
      { x: 562, y: 29, w: 166, h: 20 },
      { x: 817, y: 209, w: 251, h: 20 },
    ]);

    const row0 = preamp.rows.filter((r) => r.section === 'parameters' && r.index === 0);
    if (row0.length !== 1) fail('premise: Preamp parameter row 0');
    const inHole = row0[0]!.controls.filter((c) => {
      const rect = c.geo?.rect;
      return rect != null && rect.x >= 815 && rect.x < 900;
    });
    eq('no control in the col-6 hole', inHole.map((c) => c.paramName), []);
    const spacer = row0[0]!.controls.find((c) => c.rawWidget === 'spacer');
    if (!spacer) fail('premise: Preamp spacer');
    eq('spacer col 6 place', [spacer.geo!.col, spacer.geo!.rect], [6, null]);
    eq('HPF after the hole', rectOf(preamp, 'DISTORT_HPFREQ'), { x: 900, y: 50, w: 83, h: 136 });
  }],
  ['Global page: offsetX accumulates along the row (620 / 705 / 790 / 875)', () => {
    const block = FM3_LAYOUTS.GLOBAL ?? fail('premise: FM3 GLOBAL layout');
    const raw = (block.variants[0]?.pages ?? []).find((p) => p.name === 'Config') ?? fail('premise: GLOBAL Config page');
    const page = resolvePageGeometry(raw, FM3_EDITOR_GEOMETRY);
    eq('Delay Spill (col 3, offsetX 60)', rectOf(page, 'GLOBAL_DELAYSPILL').x, 620);
    eq('Reverb Mix (col 4)', rectOf(page, 'GLOBAL_REVERBMIX').x, 705);
    eq('Effects Mix (col 5)', rectOf(page, 'GLOBAL_EFFECTSMIX').x, 790);
    eq('Gate Offset (col 6)', rectOf(page, 'GLOBAL_GATE_OFFSET').x, 875);
    eq('row 0 y', [rectOf(page, 'GLOBAL_DELAYSPILL').y, rectOf(page, 'GLOBAL_GATE_OFFSET').y], [50, 50]);
    eq('Delay Spill how/col', [controlOf(page, 'GLOBAL_DELAYSPILL').geo!.how, controlOf(page, 'GLOBAL_DELAYSPILL').geo!.col], ['col', 3]);
  }],
  ['fixed buttons sit at the template anchors and take no column', () => {
    const ideal = ampPage('Ideal');
    const bypass = controlOf(ideal, 'DISTORT_BYPASS');
    // The editor's button composite carries no size of its own: the generator inherits the nested `btn` child's 74x28.
    eq('bypass rect', bypass.geo!.rect, { x: 1188, y: 360, w: 74, h: 28 });
    eq('bypass region/how', [bypass.geo!.region, bypass.geo!.how, bypass.geo!.col], ['page', 'fixed-anchor', undefined]);
    eq('scene ignore rect', controlOf(ideal, 'DISTORT_SCENEIGNORE').geo!.rect, { x: 1104, y: 360, w: 74, h: 28 });
    eq('Bypass Mode keeps mixer col 1', [controlOf(ideal, 'DISTORT_BYPASSMODE').geo!.col, controlOf(ideal, 'DISTORT_BYPASSMODE').geo!.how], [1, 'cursor']);
  }],
  ['Cab Align Zoom is a side occurrence, not an error', () => {
    const cabinet = FM3_LAYOUTS.CABINET ?? fail('premise: FM3 CABINET layout');
    const raw = (cabinet.variants[0]?.pages ?? []).find((p) => p.name === 'Align') ?? fail('premise: CABINET Align page');
    const page = resolvePageGeometry(raw, FM3_EDITOR_GEOMETRY);
    const zoom = controlOf(page, 'CABINET_ZOOM');
    eq('zoom rect', zoom.geo!.rect, { x: 196, y: 230, w: 83, h: 136 });
    eq('zoom region', zoom.geo!.region, 'side');
    eq('zoom has no issue', zoom.geo!.issue, undefined);
    const side = page.geometry!.side;
    if (!side) fail('page has no side rect');
    if (!(side.x <= 196 && side.y <= 230 && side.x + side.w >= 279 && side.y + side.h >= 366)) {
      fail(`side rect ${JSON.stringify(side)} does not contain the zoom control`);
    }
    eq('page status', page.geometry!.status, 'complete');
  }],
  ['occurrenceId is stable, unique per page and keyed by the source row index', () => {
    eq('format', occurrenceId('pg', 'p', 2, 3), 'pg/p.2.3');
    eq('stable', occurrenceId('pg', 'p', 2, 3), occurrenceId('pg', 'p', 2, 3));
    const ideal = ampPage('Ideal');
    const oids = controlsOf(ideal).map((c) => c.oid);
    if (oids.some((oid) => typeof oid !== 'string')) fail('Ideal: a control has no oid');
    eq('unique oids', new Set(oids).size, oids.length);
    // An empty source row counts in the row part, but the ordinals start at 0 in their own row.
    const pitch = FM3_LAYOUTS.PITCH ?? fail('premise: FM3 PITCH layout');
    const custom = (pitch.variants.find((v) => v.name === 'Dual Harmony')?.pages ?? [])
      .find((p) => p.name === 'Custom' && p.pageNum === 2) ?? fail('premise: PITCH Dual Harmony Custom page');
    const resolved = resolvePageGeometry(custom, FM3_EDITOR_GEOMETRY);
    const rows = resolved.rows.filter((r) => r.section === 'parameters');
    eq('custom source row index', rows.map((r) => r.index), [1]);
    eq('oid uses row.index and the row-local ord', rows[0]!.controls[0]!.oid, `${custom.id}/p.1.0`);
  }],
  ['the resolver is pure and deterministic', () => {
    const source = AMP_PAGES.find((p) => p.name === 'Ideal') ?? fail('premise: raw Ideal page');
    const before = clone(source);
    const once = resolvePageGeometry(source, FM3_EDITOR_GEOMETRY);
    const twice = resolvePageGeometry(source, FM3_EDITOR_GEOMETRY);
    eq('input unchanged', source, before);
    eq('same output twice', once, twice);
    if (once === source) fail('the resolver returned its input');
    if (once.rows === source.rows) fail('the resolver shared the input rows');
  }],
  ['AM4 has no geometry: the page comes back unchanged', () => {
    const block = Object.values(AM4_LAYOUTS)[0] ?? fail('premise: AM4 layouts');
    const page = block.variants[0]?.pages[0] ?? fail('premise: an AM4 page');
    const resolved = resolvePageGeometry(page, null);
    if ('geometry' in resolved) fail('AM4 page gained a geometry');
    if (resolved.rows[0]?.controls[0] && resolved.rows[0].controls[0].oid !== undefined) fail('AM4 control gained an oid');
    eq('AM4 page unchanged', resolved, page);
  }],
  ['sweep: every page alternative at a firmware where it holds (pinned counts)', () => {
    // Mirror of the server's `pruneControlsByFw`. Every page alternative is resolved at a firmware where its
    // own gate holds: a page with an `lt` bound is resolved just below it (one minor unit down), the rest at
    // the newest firmware. That covers the ~25 % of pages the newest-firmware sweep skipped.
    const fwOf = (page: EditorLayoutPage): number => (page.fw?.lt ? fwBound(page.fw.lt) - 1 : NEWEST_FW);
    const pruneControlsByFw = (page: EditorLayoutPage, fw: number): EditorLayoutPage => {
      const prune = (controls: EditorLayoutPage['rows'][number]['controls']) => controls.filter((c) => fwGateHolds(c.fw, fw));
      const rows = page.rows.map((row) => {
        const controls = prune(row.controls);
        return controls.length === row.controls.length ? row : { ...row, controls };
      });
      const { pageControls, ...rest } = page;
      const kept = pageControls ? prune(pageControls) : undefined;
      return { ...rest, rows, ...(kept?.length ? { pageControls: kept } : {}) };
    };

    // Per-device pinned counts. Each line's comment says what it counts.
    const devices: Array<
      [
        string,
        DeviceEditorLayouts,
        typeof FM3_EDITOR_GEOMETRY,
        {
          pages: number;
          ltGated: number;
          status: { complete: number; partial: number; none: number };
          issues: Partial<Record<EditorGeometryIssue, number>>;
        },
      ]
    > = [
      // FM3: 950 pages, 236 of them `lt`-gated (25 %). Every page is complete: the only zero-extent occurrences
      // are labels (labelBold / labelModifier) and the header-owned btnKillDry, which do not degrade a page.
      // zero-extent = those labels + btnKillDry (no `<Widget>` entry at all); no-anchor = fixed buttons on the
      // older LAYOUT_MIXER0 pages + page-level controls without an anchor; outside-canvas = rects past the
      // canvas' right/bottom edge that a dialog template does not cover; cursor-after-conditional = implicit
      // columns after a visibleIf gate.
      [
        'FM3',
        FM3_LAYOUTS,
        FM3_EDITOR_GEOMETRY,
        {
          pages: 950,
          ltGated: 236,
          status: { complete: 950, partial: 0, none: 0 },
          issues: { 'zero-extent': 319, 'outside-canvas': 12, 'no-anchor': 18, 'cursor-after-conditional': 3 },
        },
      ],
      // FM9: same shape (853 pages, 159 lt-gated, all complete).
      [
        'FM9',
        FM9_LAYOUTS,
        FM9_EDITOR_GEOMETRY,
        {
          pages: 853,
          ltGated: 159,
          status: { complete: 853, partial: 0, none: 0 },
          issues: { 'zero-extent': 307, 'outside-canvas': 13, 'no-anchor': 18, 'cursor-after-conditional': 9 },
        },
      ],
      // Axe-Fx III: 42 partial pages — 40 FUZZ Advanced pages render `dropdown1mhz` (no size anywhere in the
      // config) and the 2 CABINET "Cab More..." pages carry a page-level sectionLabel with no anchor. The rest
      // are complete; no page is `none` (every page names a known template).
      [
        'Axe-Fx III',
        AXE3_LAYOUTS,
        AXE3_EDITOR_GEOMETRY,
        {
          pages: 1175,
          ltGated: 266,
          status: { complete: 1133, partial: 42, none: 0 },
          issues: { 'zero-extent': 406, 'outside-canvas': 19, 'no-anchor': 20, 'cursor-after-conditional': 3 },
        },
      ],
    ];

    /** Same counts in a stable key order (the `eq` helper compares JSON text). */
    const sorted = (r: Partial<Record<string, number>>): Record<string, number> =>
      Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
    const hows: Partial<Record<string, number>> = {};
    const regions: Partial<Record<string, number>> = {};
    const unknown: string[] = [];
    let occurrences = 0;
    let totalLt = 0;
    for (const [label, layouts, geometry, pinned] of devices) {
      const issues: Partial<Record<EditorGeometryIssue, number>> = {};
      const status = { complete: 0, partial: 0, none: 0 };
      let pages = 0;
      let lt = 0;
      for (const block of Object.values(layouts)) {
        for (const variant of block.variants) {
          for (const raw of variant.pages) {
            const fw = fwOf(raw);
            if (raw.fw?.lt) lt += 1;
            if (!fwGateHolds(raw.fw, fw)) fail(`${label} ${block.family}/${raw.name}: resolved outside its own gate`);
            const page = pruneControlsByFw(raw, fw);
            const resolved = resolvePageGeometry(page, geometry);
            pages += 1;
            status[resolved.geometry!.status] += 1;
            if (page.template && geometry.templates[page.template.name] && resolved.geometry!.status === 'none') {
              fail(`${label} ${block.family}/${page.name}: no-template despite a known template`);
            }
            for (const control of controlsOf(resolved)) {
              occurrences += 1;
              const occ = control.geo!;
              hows[occ.how] = (hows[occ.how] ?? 0) + 1;
              regions[occ.region] = (regions[occ.region] ?? 0) + 1;
              if (occ.issue) {
                issues[occ.issue] = (issues[occ.issue] ?? 0) + 1;
                if (occ.issue === 'no-template' && page.template) {
                  fail(`${label} ${block.family}/${page.name}: no-template on template ${page.template.name}`);
                }
              }
              if (occ.rect == null && occ.issue === 'unknown-widget' && occ.kind !== 'spacer') {
                unknown.push(`${label} ${block.family} / ${variant.name} / ${page.name}: ${control.rawWidget}`);
              }
            }
          }
        }
      }
      eq(`${label} pages`, pages, pinned.pages);
      eq(`${label} lt-gated pages`, lt, pinned.ltGated);
      eq(`${label} page status`, status, pinned.status);
      eq(`${label} issues`, sorted(issues), sorted(pinned.issues));
      totalLt += lt;
    }
    if (occurrences === 0) fail('the sweep resolved nothing');
    if (totalLt === 0) fail('the sweep covered no lt-gated page');
    // No allowlist: every active non-spacer control has a footprint on every device.
    if (unknown.length) fail(`unknown widget tokens: ${unknown.slice(0, 10).join('; ')}`);
    if (!hows.exact || !hows.cursor || !regions.side) fail('the sweep saw no exact/cursor placement or no side occurrence');
  }],
  ['S1 — a section label placed by the cursor takes span.cols too', () => {
    // GLOBAL Out 1 EQ: "EQ Disabled. …" carries sectionLabel_col_count=8 and NO positionExact, so the row
    // cursor places it. The source span makes it 8 columns wide (8 * 85 = 680), not its 0-wide table stub.
    const global = FM3_LAYOUTS.GLOBAL ?? fail('premise: FM3 GLOBAL layout');
    const pages = (global.variants[0]?.pages ?? []).map((p) => resolvePageGeometry(p, FM3_EDITOR_GEOMETRY));
    const page =
      pages.find((p) => controlsOf(p).some((c) => c.rawWidget === 'sectionLabel' && c.label.startsWith('EQ Disabled'))) ??
      fail('premise: GLOBAL EQ Disabled page');
    const label =
      controlsOf(page).find((c) => c.rawWidget === 'sectionLabel' && c.label.startsWith('EQ Disabled')) ??
      fail('premise: EQ Disabled label');
    eq('label how/rect', [label.geo!.how, label.geo!.rect], ['cursor', { x: 305, y: 50, w: 680, h: 20 }]);
    eq('label has no issue', label.geo!.issue, undefined);
  }],
  ['S2 — inherited button size, zero-extent issue, partial only for a RENDERED zero-extent control', () => {
    // btnSquareReverse declares no bounds; its nested `btn` child is 28x28, so the generator resolves that.
    const peq = (FM3_LAYOUTS.PEQ?.variants[0]?.pages ?? []).find((p) => p.name === 'PEQ') ?? fail('premise: FM3 PEQ page');
    const peqPage = resolvePageGeometry(peq, FM3_EDITOR_GEOMETRY);
    const button = controlsOf(peqPage).find((c) => c.rawWidget === 'btnSquareReverse') ?? fail('premise: PEQ btnSquareReverse');
    eq('btnSquareReverse size', [button.geo!.rect?.w, button.geo!.rect?.h], [28, 28]);
    // The source puts them at y=380, so their bottom edge (408) runs 12 px past the canvas bottom (396).
    eq('btnSquareReverse issue', button.geo!.issue, 'outside-canvas');

    // A label is sized by its text in the editor: its table width is 0. The occurrence is marked but the page
    // stays complete (a label is decoration, not a rendered control).
    const cab =
      (FM3_LAYOUTS.CABINET?.variants.find((v) => v.value === '0')?.pages ?? []).find((p) => p.name === 'Cab') ??
      fail('premise: CABINET Cab page');
    const cabPage = resolvePageGeometry(cab, FM3_EDITOR_GEOMETRY);
    const bold = controlsOf(cabPage).find((c) => c.rawWidget === 'labelBold') ?? fail('premise: CABINET labelBold');
    eq('labelBold rect/issue', [bold.geo!.rect, bold.geo!.issue], [{ x: 315, y: 63, w: 0, h: 28 }, 'zero-extent']);
    eq('label-only zero extent keeps the page complete', cabPage.geometry!.status, 'complete');

    // Axe-Fx III `dropdown1mhz` has no bounds and no composite child anywhere in its config: the entry stays,
    // resolves 0x0 and the FUZZ Advanced page that renders it becomes partial.
    const fuzz =
      (AXE3_LAYOUTS.FUZZ?.variants.find((v) => v.value === '63')?.pages ?? []).find((p) => p.name === 'Advanced') ??
      fail('premise: III FUZZ 63 Advanced');
    const fuzzPage = resolvePageGeometry(fuzz, AXE3_EDITOR_GEOMETRY);
    const dropdown = controlsOf(fuzzPage).find((c) => c.rawWidget === 'dropdown1mhz') ?? fail('premise: FUZZ Oversampling');
    eq('dropdown1mhz rect/issue', [dropdown.geo!.rect, dropdown.geo!.issue], [{ x: 900, y: 230, w: 0, h: 0 }, 'zero-extent']);
    eq('rendered zero extent makes the page partial', fuzzPage.geometry!.status, 'partial');
  }],
  ['S3 — separator orientation follows the resolved rect, not the stub footprint', () => {
    // CABINET Align: labelSeperator is 2x0 in the widget table (so the table says horizontal); the source
    // seperator_height 125 makes the resolved rect 2x125, which is vertical.
    const cabinet = FM3_LAYOUTS.CABINET ?? fail('premise: FM3 CABINET layout');
    const raw = (cabinet.variants[0]?.pages ?? []).find((p) => p.name === 'Align') ?? fail('premise: CABINET Align');
    const page = resolvePageGeometry(raw, FM3_EDITOR_GEOMETRY);
    const separator = controlsOf(page).find((c) => c.rawWidget === 'labelSeperator') ?? fail('premise: Align separator');
    eq('separator rect', separator.geo!.rect, { x: 518, y: 245, w: 2, h: 125 });
    eq('separator orientation', separator.geo!.orientation, 'vertical');
    eq('table footprint orientation', FM3_EDITOR_GEOMETRY!.widgets.labelSeperator?.orientation, 'horizontal');
  }],
  ['S4 — outside-canvas means not contained, with a 2 px tolerance; side rects are exempt', () => {
    // Synthetic page on a real template: the canvas is 300..1272 wide and the knob is 83 wide.
    const ctl = (x: number) => ({
      label: 'K',
      paramName: null,
      paramId: null,
      widget: 'knob' as const,
      rawWidget: 'knob',
      placement: { positionExact: `${x},50` },
    });
    const pageAt = (x: number): EditorLayoutPage => ({
      name: 'T',
      id: 'T',
      template: { name: 'LAYOUT_MIXER1', parameters: { x: 305, y: 50, dx: 85, dy: 180 } },
      rows: [{ section: 'parameters', index: 0, controls: [ctl(x)] }],
    });
    eq(
      'right edge 1274 is inside the tolerance',
      controlsOf(resolvePageGeometry(pageAt(1191), FM3_EDITOR_GEOMETRY))[0]!.geo!.issue,
      undefined,
    );
    eq('right edge 1275 is outside', controlsOf(resolvePageGeometry(pageAt(1192), FM3_EDITOR_GEOMETRY))[0]!.geo!.issue, 'outside-canvas');
    // The source case: the PEQ band buttons sit at y=380 and run 12 px past the canvas bottom.
    const peq = (FM3_LAYOUTS.PEQ?.variants[0]?.pages ?? []).find((p) => p.name === 'PEQ') ?? fail('premise: FM3 PEQ page');
    const resolved = resolvePageGeometry(peq, FM3_EDITOR_GEOMETRY);
    const button = controlsOf(resolved).find((c) => c.rawWidget === 'btnSquareReverse') ?? fail('premise: PEQ button');
    eq('PEQ band button', [button.geo!.rect, button.geo!.issue], [{ x: 384, y: 380, w: 28, h: 28 }, 'outside-canvas']);
    // A rect left of the field is region `side` and carries no canvas issue (the Cab Align case above).
  }],
  ['S5 — an implicit column after a visibleIf gate gets cursor-after-conditional', () => {
    // REVERB Default (fw < 8) Advanced: Early Send is gated by an early-reflection type; the controls after it
    // are cursor-placed, so which column they land in depends on the gate. Their rects stay.
    const reverb = FM3_LAYOUTS.REVERB ?? fail('premise: FM3 REVERB layout');
    const variant = reverb.variants.find((v) => v.name === 'Default' && v.fw?.lt === '8') ?? fail('premise: REVERB Default (fw < 8) variant');
    const raw = variant.pages.find((p) => p.name === 'Advanced' && p.pageNum === 1) ?? fail('premise: REVERB Advanced 1');
    const page = resolvePageGeometry(raw, FM3_EDITOR_GEOMETRY);
    const earlySend = controlOf(page, 'REVERB_EARLYSEND');
    if (!earlySend.visibleIf) fail('premise: Early Send is gated');
    eq('the gated control itself keeps no issue', earlySend.geo!.issue, undefined);
    eq(
      'implicit controls after the gate',
      ['REVERB_INPDIFF', 'REVERB_INDIFFTIME', 'REVERB_DIFFUSION'].map((name) => {
        const control = controlOf(page, name);
        return [control.geo!.how, control.geo!.issue, control.geo!.rect?.x];
      }),
      [
        ['cursor', 'cursor-after-conditional', 560],
        ['cursor', 'cursor-after-conditional', 645],
        ['cursor', 'cursor-after-conditional', 815],
      ],
    );
  }],
  ['offsetX is set-and-carry (rule C): the PITCH pages stay out of the mixer', () => {
    // Under accumulation (A) the PITCH Quad Detune/Delay page put Feedback Mode at x=935 (right edge 1018,
    // 4 px into the mixer at 1014); Dual Shift/Master+Mod's Input Mode landed at 940. Rule C replaces the
    // running offset (80 / an explicit 0) instead of adding to the previous one.
    const pitch = FM3_LAYOUTS.PITCH ?? fail('premise: FM3 PITCH layout');
    const detune = pitch.variants.find((v) => v.name === 'Quad Detune') ?? fail('premise: PITCH Quad Detune');
    const delay = (detune.pages ?? []).find((p) => p.name === 'Delay') ?? fail('premise: Quad Detune Delay');
    const resolved = resolvePageGeometry(delay, FM3_EDITOR_GEOMETRY);
    const feedback = controlOf(resolved, 'PITCH_FDBKMODE');
    eq('Feedback Mode (offsetX 80)', [feedback.geo!.how, feedback.geo!.rect], ['cursor', { x: 895, y: 50, w: 83, h: 136 }]);
    eq('mixer column', [resolved.geometry!.mixer!.x, resolved.geometry!.mixer!.dx], [1014, 85]);
    const shift = pitch.variants.find((v) => v.name === 'Dual Shift') ?? fail('premise: PITCH Dual Shift');
    const masterMod = (shift.pages ?? []).find((p) => p.name === 'Master+Mod') ?? fail('premise: PITCH Dual Shift Master+Mod');
    eq('Input Mode (col 7, offsetX 0)', rectOf(resolvePageGeometry(masterMod, FM3_EDITOR_GEOMETRY), 'PITCH_INMODE').x, 900);
  }],
  ['stampGraphKeys marks the slots it adds as synthetic', () => {
    // DISTORT: the Output EQ page gains a fader-bank graph slot.
    const stamped = stampGraphKeys('DISTORT', AMP_PAGES);
    const outputEq = stamped.find((p) => p.name === 'Output EQ') ?? fail('premise: stamped Output EQ page');
    const added = controlsOf(outputEq).find((c) => c.synthetic);
    if (!added) fail('Output EQ: no synthetic slot');
    eq('synthetic flag', added.synthetic, true);
    eq('synthetic oid', added.oid, `${outputEq.id}/syn.outputEq`);
    if (!added.oid!.endsWith('/syn.outputEq')) fail(`oid ${added.oid}`);

    // CABINET: the DynaCab page gains one slot per column (variant '1' carries the DynaCab controls).
    const cabinet = FM3_LAYOUTS.CABINET ?? fail('premise: FM3 CABINET layout');
    const dynaVariant = cabinet.variants.find((v) => v.value === '1') ?? fail('premise: CABINET variant 1');
    const cabSlots = stampGraphKeys('CABINET', dynaVariant.pages)
      .flatMap((p) => controlsOf(p))
      .filter((c) => c.synthetic);
    if (cabSlots.length < 2) fail(`CABINET: expected the two DynaCab slots, got ${cabSlots.length}`);
    for (const slot of cabSlots) {
      if (!slot.oid!.endsWith(`/syn.${slot.graphKey}`)) fail(`CABINET oid ${slot.oid} for ${slot.graphKey}`);
    }

    // CHORUS: the fallback-slot path adds its LFO display.
    const chorus = FM3_LAYOUTS.CHORUS ?? fail('premise: FM3 CHORUS layout');
    const fallback = stampGraphKeys('CHORUS', chorus.variants[0]!.pages)
      .flatMap((p) => controlsOf(p))
      .find((c) => c.synthetic);
    if (!fallback) fail('CHORUS: no synthetic fallback slot');
    if (!fallback.oid!.endsWith(`/syn.${fallback.graphKey}`)) fail(`CHORUS oid ${fallback.oid}`);

    // A control that is only STAMPED keeps its identity and gains no synthetic flag.
    const speaker = stamped.find((p) => p.name === 'Speaker') ?? fail('premise: stamped Speaker page');
    const graph = speaker.rows.flatMap((r) => r.controls).find((c) => c.rawWidget === 'graph4');
    if (!graph) fail('premise: Speaker graph4');
    eq('stamped key', graph.graphKey, 'speaker');
    eq('stamped control is not synthetic', graph.synthetic, undefined);
    eq('stamped control keeps no synthetic oid', graph.oid, undefined);
  }],
];

export const EDITOR_GEOMETRY_CASE_COUNT = cases.length;

export function runEditorGeometryTests(): void {
  for (const [name, run] of cases) {
    try {
      run();
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`);
    }
  }
}
