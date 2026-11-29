/**
 * WP10 Stage 2a — emitted editor geometry and the WP10 layout fields.
 *
 * Expected values are hand-copied from the editor config (canvas, PageLayout
 * grids, GenericControls footprints, source row indices), never computed by
 * the code under test. Runs against the committed generated data, so no editor
 * sources are needed; the last case re-checks a few values against the XML and
 * skips when FORGEFX_MIDI_EDITOR_XML_ROOT is unset.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildDeviceGeometry,
  discoverDevices,
  familyRevision,
  stampRevisions,
  MODEL_TO_DEVICE,
  parseComponents,
  parseXml,
} from '../scripts/gen-editor-layouts.js';
import { layoutDigest } from '../src/editorGeometry.js';
import { FM3_EDITOR_GEOMETRY } from '../src/gen3/fm3/editorGeometry.generated.js';
import { FM9_EDITOR_GEOMETRY } from '../src/gen3/fm9/editorGeometry.generated.js';
import { AXE3_EDITOR_GEOMETRY } from '../src/gen3/axe-fx-iii/editorGeometry.generated.js';
import { AM4_EDITOR_GEOMETRY } from '../src/am4/editorGeometry.generated.js';
import { FM3_LAYOUTS } from '../src/gen3/fm3/layouts.generated.js';
import { FM9_LAYOUTS } from '../src/gen3/fm9/layouts.generated.js';
import { AXE3_LAYOUTS } from '../src/gen3/axe-fx-iii/layouts.generated.js';
import { AM4_LAYOUTS } from '../src/am4/editorLayouts.generated.js';
import type { DeviceEditorLayouts } from '../src/editorLayouts.js';

const fail = (msg: string): never => {
  throw new Error(`[editor-geometry-emit] ${msg}`);
};

const eq = (what: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const DEVICES: Array<[string, DeviceEditorLayouts]> = [
  ['FM3', FM3_LAYOUTS],
  ['FM9', FM9_LAYOUTS],
  ['Axe-Fx III', AXE3_LAYOUTS],
  ['AM4', AM4_LAYOUTS],
];

const cases: Array<[string, () => void]> = [
  ['FM3 canvas and mixer divider', () => {
    if (!FM3_EDITOR_GEOMETRY) fail('FM3 geometry missing');
    eq('canvas', FM3_EDITOR_GEOMETRY.canvas, { x: 300, y: 18, w: 972, h: 378 });
    eq('mixerDivider', FM3_EDITOR_GEOMETRY.mixerDivider, { x: -12, y: 42, w: 6, h: 333 });
  }],
  ['FM3 page templates', () => {
    const g = FM3_EDITOR_GEOMETRY!;
    const mixer2 = g.templates.LAYOUT_MIXER2;
    eq('LAYOUT_MIXER2 parameters', mixer2?.parameters, { x: 305, y: 50, dx: 85, dy: 180 });
    eq('LAYOUT_MIXER2 mixer', mixer2?.mixer, { x: 1094, y: 50, dx: 85, dy: 180 });
    const ampMixer2 = g.templates.LAYOUT_AMP_MIXER2;
    eq('LAYOUT_AMP_MIXER2 parameters', ampMixer2?.parameters, { x: 305, y: 22, dx: 85, dy: 210 });
    eq('LAYOUT_AMP_MIXER2 mixer', ampMixer2?.mixer, { x: 1094, y: 22, dx: 85, dy: 210 });
    eq('LAYOUT_MIXER1 mixer', g.templates.LAYOUT_MIXER1?.mixer, { x: 1179, y: 50, dx: 85, dy: 180 });
    eq('LAYOUT_GEQ parameters', g.templates.LAYOUT_GEQ?.parameters, { x: 305, y: 50, dx: 77, dy: 180 });
  }],
  ['FM3 widget footprints', () => {
    const w = FM3_EDITOR_GEOMETRY!.widgets;
    const knob = w.knob;
    eq('knob size', [knob?.w, knob?.h], [83, 136]);
    eq('knob compact', knob?.compact, false);
    const toggle = w.toggleHorz;
    eq('toggleHorz size', [toggle?.w, toggle?.h], [83, 55]);
    eq('toggleHorz compact', toggle?.compact, true);
    eq('knobMiniReadout2 size', [w.knobMiniReadout2?.w, w.knobMiniReadout2?.h], [80, 108]);
    eq('dropdown1p5ThinTight1Line size', [w.dropdown1p5ThinTight1Line?.w, w.dropdown1p5ThinTight1Line?.h], [124, 50]);
    const meter = w.meterGainHeadroom;
    eq('meterGainHeadroom size', [meter?.w, meter?.h], [420, 20]);
    eq('meterGainHeadroom orientation', meter?.orientation, 'horizontal');
    const slider = w.slider;
    eq('slider size', [slider?.w, slider?.h], [73, 320]);
    eq('slider orientation', slider?.orientation, 'vertical');
    const hslider = w.hslider;
    eq('hslider size', [hslider?.w, hslider?.h], [182, 80]);
    eq('hslider orientation', hslider?.orientation, 'horizontal');
  }],
  ['source row indices count the empty rows', () => {
    // PITCH / Dual Harmony / Custom: parameters row 0 of the source is empty, so the kept row's index is 1.
    const pitch = FM3_LAYOUTS.PITCH!.variants.find((v) => v.name === 'Dual Harmony');
    const custom = pitch?.pages.find((p) => p.name === 'Custom' && p.pageNum === 2);
    if (!custom) fail('premise: PITCH Dual Harmony Custom page');
    eq('PITCH Custom parameter row index', custom.rows.filter((r) => r.section === 'parameters').map((r) => r.index), [1]);
    // FUZZ variant 63 / Advanced: same shape (one empty row before the kept row).
    const fuzz = FM3_LAYOUTS.FUZZ!.variants.find((v) => v.value === '63');
    const advanced = fuzz?.pages.find((p) => p.name === 'Advanced' && p.pageNum === 3);
    if (!advanced) fail('premise: FUZZ 63 Advanced page');
    eq('FUZZ 63 Advanced parameter row index', advanced.rows.filter((r) => r.section === 'parameters').map((r) => r.index), [1]);
  }],
  ['ord is present and strictly increasing within each row and pageControls', () => {
    for (const [label, data] of DEVICES) {
      for (const block of Object.values(data)) {
        for (const variant of block.variants) {
          for (const page of variant.pages) {
            for (const controls of [...page.rows.map((r) => r.controls), ...(page.pageControls ? [page.pageControls] : [])]) {
              const ords = controls.map((c) => c.ord);
              if (ords.some((n) => typeof n !== 'number')) {
                fail(`${label} ${block.family}/${page.name}: a control has no ord (${ords.join(',')})`);
              }
              if (ords.some((n, i) => i > 0 && n! <= ords[i - 1]!)) {
                fail(`${label} ${block.family}/${page.name}: ord not strictly increasing (${ords.join(',')})`);
              }
            }
          }
        }
      }
    }
  }],
  ['page ids are unique per device', () => {
    for (const [label, data] of DEVICES) {
      const ids = Object.values(data).flatMap((b) => b.variants.flatMap((v) => v.pages.map((p) => p.id)));
      if (ids.some((id) => typeof id !== 'string')) fail(`${label}: a page has no id`);
      if (new Set(ids).size !== ids.length) fail(`${label}: duplicate page ids`);
    }
  }],
  ['AM4 has no geometry but its pages still carry id and row index', () => {
    if (AM4_EDITOR_GEOMETRY !== null) fail(`AM4 geometry ${JSON.stringify(AM4_EDITOR_GEOMETRY)}`);
    const pages = Object.values(AM4_LAYOUTS).flatMap((b) => b.variants.flatMap((v) => v.pages));
    if (!pages.length) fail('premise: AM4 pages');
    if (pages.some((p) => typeof p.id !== 'string')) fail('AM4 page without id');
    if (pages.some((p) => p.rows.some((r) => typeof r.index !== 'number'))) fail('AM4 row without index');
  }],
  ['layoutDigest is canonical, 16 hex and stable', () => {
    const a = { a: 1, b: { x: 2, y: 3 } };
    const b = { b: { y: 3, x: 2 }, a: 1 };
    const digest = layoutDigest(a);
    if (!/^[0-9a-f]{16}$/.test(digest)) fail(`digest ${digest}`);
    eq('key order', layoutDigest(b), digest);
    eq('deep clone', layoutDigest(clone(a)), digest);
    // `undefined` canonicalises to `null` at every depth, so a digest never throws on it.
    if (!/^[0-9a-f]{16}$/.test(layoutDigest(undefined))) fail('layoutDigest(undefined) is not a digest');
    eq('undefined', layoutDigest(undefined), layoutDigest(null));
    eq('object property', layoutDigest({ a: undefined }), layoutDigest({ a: null }));
    eq('array entry', layoutDigest([1, undefined]), layoutDigest([1, null]));
  }],
  ['buildDeviceGeometry returns copies of the device constants', () => {
    const metrics = parseComponents(
      parseXml(
        '<CONFIG><EffectEditorSkin><Widget name="param_field_stroke" bounds="300,18,972,378"/>' +
          '<Widget name="mixerDivider" bounds="-12,42,6,333"/></EffectEditorSkin>' +
          '<PageLayouts><PageLayout name="L" parametersX="305" parametersY="50" parametersSpacingX="85" parametersSpacingY="180"/></PageLayouts>' +
          '<GenericControls><Widget name="knob" controlWidth="83" controlHeight="136"/></GenericControls></CONFIG>',
      ),
    );
    const geometry = buildDeviceGeometry({ editor: 'E', editorVersion: null }, metrics);
    if (!geometry) fail('no geometry built');
    if (geometry.canvas === metrics.canvas) fail('canvas is a reference to the parsed constant');
    if (geometry.templates.L === undefined) fail('missing template');
    geometry.canvas.w = 1;
    geometry.templates.L!.parameters.dx = 1;
    eq('canvas constant untouched', metrics.canvas, { x: 300, y: 18, w: 972, h: 378 });
    eq('template constant untouched', metrics.pages.get('L')!.parameters.dx, 85);
  }],
  ['a family revision covers the block AND the geometry it uses', () => {
    const geo = FM3_EDITOR_GEOMETRY!;
    const family = 'CABINET';
    const block = FM3_LAYOUTS[family]!;
    if (!block.revision) fail('premise: FM3 CABINET has a revision');
    eq('the emitted revision equals familyRevision(block, geometry)', block.revision, familyRevision(block, geo));
    eq('stable across deep clones', familyRevision(clone(block), clone(geo)), block.revision);
    // Every emitted revision matches the helper on the whole device.
    const restamped = stampRevisions(clone(FM3_LAYOUTS), clone(geo));
    for (const [name, fam] of Object.entries(FM3_LAYOUTS)) eq(`${name} revision`, restamped[name]!.revision, fam.revision);

    // one exact position
    const moved = clone(block);
    const exact = moved.variants.flatMap((v) => v.pages.flatMap((p) => p.rows.flatMap((r) => r.controls))).find((c) => c.placement?.positionExact);
    if (!exact) fail('premise: an exact-positioned FM3 CABINET control');
    exact.placement!.positionExact = '999,999';
    if (familyRevision(moved, geo) === block.revision) fail('a positionExact change did not change the revision');

    // one pageControls entry (a family that has them)
    const withPageControls = Object.values(FM3_LAYOUTS).find((b) => b.variants.some((v) => v.pages.some((p) => p.pageControls?.length)));
    if (!withPageControls) fail('premise: an FM3 family with pageControls');
    const pc = clone(withPageControls);
    const pageControl = pc.variants.flatMap((v) => v.pages.flatMap((p) => p.pageControls ?? []))[0];
    pageControl.label = `${pageControl.label} changed`;
    if (familyRevision(pc, geo) === withPageControls.revision) fail('a pageControls change did not change the revision');

    // page order within a variant
    const reordered = clone(block);
    const variant = reordered.variants.find((v) => v.pages.length > 1);
    if (!variant) fail('premise: an FM3 CABINET variant with several pages');
    variant.pages.reverse();
    if (familyRevision(reordered, geo) === block.revision) fail('a page-order change did not change the revision');
  }],
  ['the revision follows the footprints / templates the family uses, and only those', () => {
    // One footprint changed in a CLONED device geometry: a family that uses `knob` moves, one that does not
    // keeps its revision. The stamping runs on cloned data with that geometry.
    const geometry = clone(FM3_EDITOR_GEOMETRY!);
    const knob = geometry.widgets.knob;
    if (!knob) fail('premise: FM3 knob footprint');
    geometry.widgets.knob = { ...knob, h: 140 };
    const restamped = stampRevisions(clone(FM3_LAYOUTS), geometry);
    const uses = (family: string, token: string): boolean =>
      (FM3_LAYOUTS[family]!.variants ?? []).some((v) =>
        v.pages.some((p) =>
          [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])].some((c) => c.rawWidget === token),
        ),
      );
    if (!uses('CABINET', 'knob')) fail('premise: CABINET uses knob');
    if (uses('MIDIBLOCK', 'knob')) fail('premise: MIDIBLOCK uses no knob');
    if (restamped.CABINET!.revision === FM3_LAYOUTS.CABINET!.revision) {
      fail('a knob footprint change did not move a knob-using family');
    }
    eq('a family that does not use the changed footprint keeps its revision', restamped.MIDIBLOCK!.revision, FM3_LAYOUTS.MIDIBLOCK!.revision);

    // The page templates a family uses are part of its revision too (CABINET uses LAYOUT_MIXER1 / _2 / _3 …).
    const templateName = FM3_LAYOUTS.CABINET!.variants.flatMap((v) => v.pages).find((p) => p.template)?.template?.name;
    if (!templateName) fail('premise: CABINET page templates');
    const templates = clone(FM3_EDITOR_GEOMETRY!);
    const tpl = templates.templates[templateName]!;
    templates.templates[templateName] = { ...tpl, parameters: { ...tpl.parameters, dx: 100 } };
    if (familyRevision(FM3_LAYOUTS.CABINET!, templates) === FM3_LAYOUTS.CABINET!.revision) {
      fail('a template pitch change did not move the revision');
    }
    eq('an unrelated family keeps its revision across a template change', familyRevision(FM3_LAYOUTS.MIDIBLOCK!, templates), FM3_LAYOUTS.MIDIBLOCK!.revision);
  }],
  ['geometry schemas and canvases for the gen-3 devices', () => {
    for (const [label, geometry] of [
      ['FM3', FM3_EDITOR_GEOMETRY],
      ['FM9', FM9_EDITOR_GEOMETRY],
      ['Axe-Fx III', AXE3_EDITOR_GEOMETRY],
    ] as const) {
      if (!geometry) fail(`${label} geometry missing`);
      eq(`${label} schema`, geometry.schema, 1);
      eq(`${label} canvas`, geometry.canvas, { x: 300, y: 18, w: 972, h: 378 });
    }
  }],
  ['the emitted tables match the editor XML (skips without the source root)', () => {
    const root = process.env.FORGEFX_MIDI_EDITOR_XML_ROOT;
    if (!root) return;
    const device = discoverDevices(root).find((d) => MODEL_TO_DEVICE[d.model]?.key === 'fm3');
    if (!device) return;
    const metrics = parseComponents(parseXml(readFileSync(join(device.xmlDir, '__components.xml'), 'utf8')));
    const fromXml = buildDeviceGeometry(MODEL_TO_DEVICE['17']!, metrics);
    if (!fromXml) fail('FM3 geometry could not be built from the XML');
    eq('canvas from XML', fromXml.canvas, FM3_EDITOR_GEOMETRY!.canvas);
    eq('LAYOUT_MIXER2 from XML', fromXml.templates.LAYOUT_MIXER2, FM3_EDITOR_GEOMETRY!.templates.LAYOUT_MIXER2);
    for (const token of ['knob', 'toggleHorz', 'knobMiniReadout2', 'dropdown1p5ThinTight1Line', 'meterGainHeadroom', 'slider', 'hslider']) {
      eq(`${token} footprint from XML`, fromXml.widgets[token], FM3_EDITOR_GEOMETRY!.widgets[token]);
    }
    // Buttons carry their px size on a nested `Widget`; the generator resolves that inheritance.
    eq('btnBypass footprint from XML', [fromXml.widgets.btnBypass?.w, fromXml.widgets.btnBypass?.h], [74, 28]);
    eq('btnSquareReverse footprint from XML', [fromXml.widgets.btnSquareReverse?.w, fromXml.widgets.btnSquareReverse?.h], [28, 28]);
    eq('btnBypass footprint in the emitted data', FM3_EDITOR_GEOMETRY!.widgets.btnBypass?.w, 74);
  }],
];

export const EDITOR_GEOMETRY_EMIT_CASE_COUNT = cases.length;

export function runEditorGeometryEmitTests(): void {
  for (const [name, run] of cases) {
    try {
      run();
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`);
    }
  }
}
