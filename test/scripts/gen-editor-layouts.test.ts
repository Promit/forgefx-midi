/**
 * Editor-layout generator (`scripts/gen-editor-layouts.ts`) — unit goldens on
 * tiny inline XML (no editor material needed):
 *   1. the XML scan keeps quoted `>` inside the value and reads single-quoted
 *      attributes;
 *   2. structural errors throw instead of silently re-nesting the tree: a closing
 *      tag that does not match the open element, a stray closing tag, a tag or
 *      comment without its end, an element left open at the end;
 *   3. the page-selector splitter folds pages into per-type variants that carry
 *      the selector parameter, and gives a catch-all page (`value=""`) to every
 *      type no explicitly-valued page on the same tab position (with a firmware
 *      gate that contains the catch-all's) names; a sibling gate that only
 *      partly covers the catch-all's, or a catch-all listed before a sibling it
 *      yields to, throws;
 *   4. the per-variant family path: a component hosting two catalog families
 *      yields both, a variant whose prefix is no catalog family stays with its
 *      component, and without catalog families nothing moves.
 */
import {
  parseXml,
  parseBlockLayout,
  parseAmpLayouts,
  parseComponents,
  splitVariantByPageSelectors,
  buildPages,
  stampPageIds,
  type Resolver,
} from '../../scripts/gen-editor-layouts.js';
import type { DeviceEditorLayouts, EditorLayoutVariant } from '../../src/editorLayouts.js';
import { layoutDigest } from '../../src/editorGeometry.js';
import { FM3_LAYOUTS } from '../../src/gen3/fm3/layouts.generated.js';
import { FM9_LAYOUTS } from '../../src/gen3/fm9/layouts.generated.js';
import { AXE3_LAYOUTS } from '../../src/gen3/axe-fx-iii/layouts.generated.js';
import { AM4_LAYOUTS } from '../../src/am4/editorLayouts.generated.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const fail = (msg: string): never => {
  throw new Error(`[scripts/gen-editor-layouts] ${msg}`);
};

const eq = (what: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
};

function expectThrow(xml: string, pattern: RegExp, what: string): void {
  try {
    parseXml(xml);
  } catch (e) {
    const msg = (e as Error).message;
    if (!pattern.test(msg)) fail(`${what}: unexpected error '${msg}'`);
    return;
  }
  fail(`${what}: parseXml accepted ${JSON.stringify(xml)}`);
}

/** Resolver stub: any name resolves (paramId = name length), family = name prefix. */
const resolveStub: Resolver = (name) => ({ paramId: name.length, family: name.split('_')[0] });

const ctl = (name: string, param: string) => `<EditorControl name="${name}" parameterName="${param}" type="knob"/>`;
const page = (name: string, body: string, attrs = '') =>
  `<Page name="${name}"${attrs}><Parameters><Row>${body}</Row></Parameters></Page>`;

const cases: Array<[string, () => void]> = [
  ['quoted > stays in the value; single-quoted attributes are read', () => {
    const root = parseXml(
      `<?xml version="1.0"?><!-- c > d --><Row><EditorControl name="Feedback&#10;L>R" parameterName='DELAY_FEEDLR'/>` +
        `<EditorControl name="Feedback 1->2" parameterName="MULTITAP_FEEDBACK12"/></Row>`,
    );
    const row = root.children[0];
    if (root.children.length !== 1 || row.tag !== 'Row') fail('root must hold one Row');
    if (row.children.length !== 2) fail(`Row must hold 2 controls, got ${row.children.length}`);
    const [a, b] = row.children;
    if (a.attrs.name !== 'Feedback\nL>R' || a.attrs.parameterName !== 'DELAY_FEEDLR') fail(`first control ${JSON.stringify(a.attrs)}`);
    if (b.attrs.name !== 'Feedback 1->2' || b.children.length !== 0) fail(`second control ${JSON.stringify(b.attrs)}`);
  }],
  ['a closing tag must match the open element', () => {
    expectThrow('<A><B></A></B>', /closing tag <\/A> .* open <B>/, 'crossed closing tags');
    expectThrow('<A></A></A>', /closing tag <\/A> .* any open element/, 'stray closing tag');
    expectThrow('</A>', /any open element/, 'closing tag without an open element');
  }],
  ['unterminated constructs and unclosed elements throw', () => {
    expectThrow('<A><B name="x" ', /unterminated tag/, 'tag without its end');
    expectThrow('<A name="unclosed quote>', /unterminated tag/, 'quote running to the end');
    expectThrow('<A><!-- no end', /unterminated comment/, 'comment without its end');
    expectThrow('<A><B/>', /<A> is never closed/, 'element open at the end');
  }],
  ['page selectors fold into per-type variants carrying the selector', () => {
    const base: EditorLayoutVariant = {
      name: 'Delay',
      value: null,
      pages: [
        { name: 'Time', rows: [{ section: 'parameters', controls: [] }], selectorParamName: 'DELAY_TYPE', value: '0' },
        { name: 'Time', rows: [{ section: 'parameters', controls: [] }], selectorParamName: 'DELAY_TYPE', value: '1' },
        { name: 'EQ', rows: [{ section: 'parameters', controls: [] }] },
        { name: 'Time', rows: [{ section: 'parameters', controls: [] }], selectorParamName: 'DELAY_TYPE', value: '' },
      ],
    };
    const out = splitVariantByPageSelectors(base);
    const shape = out.map((v) => `${v.name}|${v.value}|${v.selectorParamName}|${v.pages.length}`).join(' ');
    if (shape !== '0|0|DELAY_TYPE|2 1|1|DELAY_TYPE|2 Default|null|DELAY_TYPE|2') fail(`split ${shape}`);
    for (const v of out) for (const p of v.pages) {
      if (p.selectorParamName !== undefined || p.value !== undefined) fail('split pages must drop the page-level selector');
    }
    const plain = splitVariantByPageSelectors({ name: 'Plain', value: null, pages: [base.pages[2]] });
    if (plain.length !== 1 || plain[0].selectorParamName !== undefined) fail('a selector-less variant stays as it is');
  }],
  ['a catch-all page reaches every type no sibling on its tab names', () => {
    // Each page carries one control whose label identifies it.
    const pg = (id: string, name: string, pageNum: number, value?: string, fw?: { gtet?: string; lt?: string }) => ({
      name,
      pageNum,
      rows: [{ section: 'parameters' as const, controls: [{ label: id, paramName: null, paramId: null, widget: 'knob' as const, rawWidget: 'knob' }] }],
      ...(fw ? { fw } : {}),
      ...(value !== undefined ? { selectorParamName: 'T_TYPE', value } : {}),
    });
    const base: EditorLayoutVariant = {
      name: 'T',
      value: null,
      pages: [
        pg('main0', 'Main', 0, '0'),
        pg('alt1', 'Alt', 0, '1'), // another tab on position 0: keeps the catch-all Main away from 1
        pg('mainAny', 'Main', 0, ''),
        pg('extra2', 'Extra', 1, '2'), // type 2 is named only on another tab
        pg('mod3', 'Mod', 2, '3', { gtet: '8,00' }),
        pg('modOld', 'Mod', 2, undefined, { lt: '8,00' }), // selector-less: claims nothing
        pg('modAny', 'Mod', 2, '', { gtet: '8,00' }),
        pg('old0', 'Old', 3, '0', { lt: '5' }), // never holds together with the gtet 5 catch-all
        pg('oldAny', 'Old', 3, '', { gtet: '5' }),
      ],
    };
    const out = splitVariantByPageSelectors(base);
    const shape = out
      .map((v) => `${v.name}=${v.pages.map((p) => p.rows[0].controls[0].label).join(',')}`)
      .join(' ');
    const expected = [
      '0=main0,modOld,modAny,old0,oldAny',
      '1=alt1,modOld,modAny,oldAny',
      '2=mainAny,extra2,modOld,modAny,oldAny',
      '3=mainAny,mod3,modOld,oldAny',
      'Default=mainAny,modOld,modAny,oldAny',
    ].join(' ');
    if (shape !== expected) fail(`catch-all fold ${shape}`);
  }],
  ['a catch-all yields only where the sibling gate contains its own; partial cover and order throw', () => {
    const pg = (id: string, name: string, pageNum: number, value?: string, fw?: { gtet?: string; lt?: string }) => ({
      name,
      pageNum,
      rows: [{ section: 'parameters' as const, controls: [{ label: id, paramName: null, paramId: null, widget: 'knob' as const, rawWidget: 'knob' }] }],
      ...(fw ? { fw } : {}),
      ...(value !== undefined ? { selectorParamName: 'T_TYPE', value } : {}),
    });
    const shapeOf = (pages: EditorLayoutVariant['pages']) =>
      splitVariantByPageSelectors({ name: 'T', value: null, pages }, 'TFAM')
        .map((v) => `${v.name}=${v.pages.map((p) => p.rows[0].controls[0].label).join(',')}`)
        .join(' ');
    // An ungated sibling contains the catch-all's gtet 9 gate: type 4 never draws the catch-all.
    const contained = shapeOf([pg('w4', 'Wide', 0, '4'), pg('wAny', 'Wide', 0, '', { gtet: '9' }), pg('x5', 'X', 1, '5')]);
    if (contained !== '4=w4 5=wAny,x5 Default=wAny') fail(`containment ${contained}`);
    const expectSplitThrow = (pages: EditorLayoutVariant['pages'], pattern: RegExp, what: string) => {
      try {
        shapeOf(pages);
      } catch (e) {
        const msg = (e as Error).message;
        if (!/^TFAM variant 'T': /.test(msg) || !pattern.test(msg)) fail(`${what}: unexpected error '${msg}'`);
        return;
      }
      fail(`${what}: the splitter accepted it`);
    };
    // The sibling holds on part of the catch-all's firmware only: which page type 4 shows there is not decidable.
    expectSplitThrow([pg('n4', 'Main', 0, '4', { gtet: '8,00' }), pg('nAny', 'Main', 0, '')], /only partly covers/, 'narrower sibling');
    expectSplitThrow(
      [pg('s4', 'Main', 0, '4', { lt: '10' }), pg('sAny', 'Main', 0, '', { gtet: '8,00' })],
      /'Main' \(T_TYPE="4", lt 10\).*only partly covers/,
      'straddling sibling',
    );
    // A catch-all listed before the sibling it yields to.
    expectSplitThrow([pg('eAny', 'Main', 0, ''), pg('e4', 'Main', 0, '4')], /precedes the sibling/, 'catch-all first');
  }],
  ['per-variant family: a merged component yields both families', () => {
    const xml =
      `<CONFIG><EditorControls name="Delay"><EffectVariants>` +
      `<EffectVariant value="" name="Delay">${page('Time', ctl('Time', 'DELAY_TIME') + ctl('Feedback L>R', 'DELAY_FEEDLR') + ctl('Mix', 'BLOCK_MIX'))}</EffectVariant>` +
      `<EffectVariant value="0" name="Quad-Tap">${page('Taps', ctl('Time 1', 'MULTITAP_TIME1') + ctl('Time 2', 'MULTITAP_TIME2') + ctl('Time 3', 'MULTITAP_TIME3'))}</EffectVariant>` +
      `<EffectVariant value="1" name="Mixer Only">${page('Mix', ctl('Mix', 'BLOCK_MIX'))}</EffectVariant>` +
      `</EffectVariants></EditorControls></CONFIG>`;
    const root = parseXml(xml);

    const split = parseBlockLayout(root, resolveStub, false, new Set(['DELAY', 'MULTITAP']));
    const fams = [...split.keys()].sort().join(',');
    if (fams !== 'DELAY,MULTITAP') fail(`families ${fams}`);
    const delay = split.get('DELAY')!;
    const multi = split.get('MULTITAP')!;
    if (delay.editorName !== 'Delay' || multi.editorName !== 'MultiDelay') fail(`editor names ${delay.editorName}/${multi.editorName}`);
    // Component mode: MULTITAP 3, DELAY 2, BLOCK 2. BLOCK_* is no catalog family,
    // so the mixer-only variant stays with the component's family.
    const multiNames = multi.variants.map((v) => v.name).join(',');
    if (multiNames !== 'Quad-Tap,Mixer Only') fail(`MULTITAP variants ${multiNames}`);
    if (delay.variants.map((v) => v.name).join(',') !== 'Delay') fail('DELAY variants');
    const caption = delay.variants[0].pages[0].rows[0].controls[1];
    if (caption.label !== 'Feedback L>R' || caption.paramName !== 'DELAY_FEEDLR') fail('quoted > caption lost its control');

    // Without catalog families (AM4 catalog), nothing moves: one family, the component mode.
    const merged = parseBlockLayout(root, resolveStub, false, new Set());
    if ([...merged.keys()].join(',') !== 'MULTITAP' || merged.get('MULTITAP')!.variants.length !== 3) {
      fail(`no-family catalog: ${[...merged.keys()].join(',')}`);
    }
    if (merged.get('MULTITAP')!.editorName !== 'Delay') fail('the component keeps its own editor name');
  }],
  ['page template, fixed anchors, widget size and visibility (F-01 / F-04 / F-03)', () => {
    const components = parseXml(
      '<CONFIG><PageLayouts>' +
        '<PageLayout name="LAYOUT_MIXER1" parametersX="305" parametersY="50" parametersSpacingX="85" parametersSpacingY="180" ' +
        'mixerX="1179" mixerY="50" mixerSpacingX="85" mixerSpacingY="180" btnBypassPosition="1188,360" btnKillDryPosition="1020,360"/>' +
        '<PageLayout name="PARTIAL" parametersX="305" />' +
        '</PageLayouts><Widgets>' +
        '<Widget name="knob" controlWidth="83" controlHeight="136"/>' +
        '<Widget name="graph_cab" bounds="0,0,856,200"/>' +
        '<Widget name="slider" bounds="0,0,73,320"/>' +
        '<Widget name="btnSquare" bounds="0,0,28,28"/>' +
        '</Widgets></CONFIG>',
    );
    const metrics = parseComponents(components);
    const warns: string[] = [];
    const xml =
      '<EffectVariant value="" name="E">' +
      '<Page name="Align" pageNum="3" layout="LAYOUT_MIXER1"><Parameters><Row>' +
      '<EditorControl name="M" parameterName="CABINET_BTN_MUTE1" type="btnSquare" positionExact="330,344"/>' +
      '<EditorControl name="Level" parameterName="CABINET_LEVEL" type="knob" col="3"/>' +
      '<EditorControl name="Graph" type="graph_cab" positionExact="305,18" controllingParamName="CABINET_ZOOM" controllingParamValue="0"/>' +
      '<EditorControl name="Graph" type="graph_cabZoom" positionExact="305,18" controllingParamName="CABINET_ZOOM" controllingParamValue="1"/>' +
      '<EditorControl name="Fader" parameterName="CABINET_LEVEL" type="slider"/>' +
      '<EditorControl name="Mystery" parameterName="CABINET_LEVEL" type="not_in_the_table"/>' +
      '<EditorControl name="Cross" parameterName="CABINET_LEVEL" type="knob" controllingParamName="DELAY_TIME" controllingParamValue="1"/>' +
      '<EditorControl name="Both" parameterName="CABINET_LEVEL" type="knob" controllingParamName="CABINET_ZOOM" controllingParamValue="0,1" controllingParamStrValue="ON"/>' +
      '</Row></Parameters></Page>' +
      '<Page name="Unknown" pageNum="4" layout="NOT_A_LAYOUT"><Parameters><Row>' + ctl('Mix', 'CABINET_LEVEL') + '</Row></Parameters></Page>' +
      '</EffectVariant>';
    const pages = buildPages(parseXml(xml).children[0], resolveStub, 'Cab', 'CABINET', { metrics, warn: (k, n) => warns.push(`${k}:${n}`) });
    if (pages.length !== 2) fail(`pages ${pages.length}`);
    const [align, unknown] = pages;
    // F-01: the PageLayout template (grid + mixer) and the fixed button anchors; no template when unknown
    const tpl = align.template;
    if (JSON.stringify(tpl) !== JSON.stringify({ name: 'LAYOUT_MIXER1', parameters: { x: 305, y: 50, dx: 85, dy: 180 }, mixer: { x: 1179, y: 50, dx: 85, dy: 180 } })) fail(`template ${JSON.stringify(tpl)}`);
    if (JSON.stringify(align.fixed) !== JSON.stringify({ bypass: '1188,360', killDry: '1020,360' })) fail(`fixed ${JSON.stringify(align.fixed)}`);
    if (unknown.template !== undefined || unknown.fixed !== undefined) fail('an unknown page layout emits no template');
    if (!warns.includes('page-layout:NOT_A_LAYOUT')) fail(`missing page-layout warning (${warns.join(',')})`);
    // F-04: slots only for a non-1x1 widget, measured with the page's pitch (graph 856x200 -> 10x1)
    const [m, level, graph0, graph1, fader, mystery, cross, both] = align.rows[0].controls;
    if (m.size !== undefined) fail(`a 1x1 button emits no size (${JSON.stringify(m.size)})`);
    if (level.size !== undefined) fail(`a knob emits no size (${JSON.stringify(level.size)})`);
    if (JSON.stringify(graph0.size) !== JSON.stringify({ w: 10, h: 1 })) fail(`graph size ${JSON.stringify(graph0.size)}`);
    if (JSON.stringify(fader.size) !== JSON.stringify({ w: 1, h: 2 })) fail(`slider size ${JSON.stringify(fader.size)}`);
    if (mystery.size !== undefined) fail('an unknown widget token emits no size');
    if (!warns.includes('widget:not_in_the_table')) fail(`missing widget warning (${warns.join(',')})`);
    // F-03: the controlling parameter resolved in the owning family; a foreign symbol emits no field
    if (JSON.stringify(graph0.visibleIf) !== JSON.stringify({ paramId: 'CABINET_ZOOM'.length, anyValue: [0] })) fail(`visibleIf 0 ${JSON.stringify(graph0.visibleIf)}`);
    if (JSON.stringify(graph1.visibleIf) !== JSON.stringify({ paramId: 'CABINET_ZOOM'.length, anyValue: [1] })) fail(`visibleIf 1 ${JSON.stringify(graph1.visibleIf)}`);
    if (cross.visibleIf !== undefined) fail('a controlling symbol of another family emits no field');
    if (!warns.includes('symbol:DELAY_TIME')) fail(`missing symbol warning (${warns.join(',')})`);
    if (JSON.stringify(both.visibleIf) !== JSON.stringify({ paramId: 'CABINET_ZOOM'.length, anyValue: [0, 1], pattern: 'ON' })) fail(`visibleIf list ${JSON.stringify(both.visibleIf)}`);
  }],
  ['an empty numeric attribute is absent, not zero (F-10)', () => {
    const xml =
      '<EffectVariant value="" name="E">' +
      '<Page name="More" pageNum="" version_gtet=""><Parameters><Row>' +
      '<EditorControl name="Ducker" parameterName="REVERB_THRESH" type="knob" col="" offsetX="" offsetY="4"/>' +
      '<EditorControl name="Time" parameterName="REVERB_TIME" type="knob" col="2" offsetX="0"/>' +
      '<EditorControl name="Empty" parameterName="REVERB_PREDELAY" type="knob" col="" offsetX="" offsetY=""/>' +
      '</Row></Parameters></Page>' +
      '<Page name="Basic" pageNum="3"><Parameters><Row>' + ctl('Mix', 'BLOCK_MIX') + '</Row></Parameters></Page>' +
      '</EffectVariant>';
    const variant = parseXml(xml).children[0];
    const pages = buildPages(variant, resolveStub, 'Delay', 'DELAY');
    if (pages.length !== 2) fail(`pages ${pages.length}`);
    const [more, basic] = pages;
    if (more.pageNum !== undefined) fail(`empty pageNum became ${more.pageNum}`);
    if (more.fw !== undefined) fail(`empty version_gtet became ${JSON.stringify(more.fw)}`);
    const [ducker, time, empty] = more.rows[0].controls;
    // col/offsetX are absent (not 0); a given offsetY and a real col keep their value
    if (JSON.stringify(ducker.placement) !== JSON.stringify({ offsetY: 4 })) fail(`ducker placement ${JSON.stringify(ducker.placement)}`);
    if (JSON.stringify(time.placement) !== JSON.stringify({ col: 2, offsetX: 0 })) fail(`time placement ${JSON.stringify(time.placement)}`);
    // every numeric attribute empty: no placement object at all
    if (empty.placement !== undefined) fail(`empty placement ${JSON.stringify(empty.placement)}`);
    if (basic.pageNum !== 3) fail(`pageNum ${basic.pageNum}`);
  }],
  ['pages carry id, layoutName, source row index, ord and span', () => {
    const xml =
      '<EffectVariant value="4" name="V">' +
      '<Page name="P" pageNum="2" layout="LAYOUT_MIXER2">' +
      '<EditorControl name="PC0" parameterName="X_P0" type="knob"/>' +
      '<Parameters>' +
      '<Row><EditorControl name="A" parameterName="X_A" type="knob"/></Row>' +
      '<Row></Row>' +
      '<Row>' +
      '<EditorControl name="B" parameterName="X_B" type="knob"/>' +
      '<EditorControl name="S" type="sectionLabel" positionExact="305,18" sectionLabel_col_count="4"/>' +
      '<EditorControl name="Sp" type="spacer"/>' +
      '<EditorControl name="C" parameterName="X_C" type="knob" version_gtet="3"/>' +
      '</Row>' +
      '</Parameters>' +
      '<EditorControl name="PC1" parameterName="X_P1" type="knob"/>' +
      '</Page></EffectVariant>';
    const [page] = buildPages(parseXml(xml).children[0], resolveStub, 'X', 'X');
    if (!page) fail('page dropped');
    if (page.id !== 'X:4:2-p') fail(`page id ${page.id}`);
    if (page.layoutName !== 'LAYOUT_MIXER2') fail(`layoutName ${page.layoutName}`);
    if (page.rows.length !== 2) fail(`rows ${page.rows.length}`);
    // the empty <Row> is dropped, but the following row keeps its source index 2
    if (page.rows[0].index !== 0 || page.rows[1].index !== 2) fail(`row indices ${page.rows.map((r) => r.index).join(',')}`);
    const ords = page.rows[1].controls.map((c) => c.ord);
    if (JSON.stringify(ords) !== '[0,1,2,3]') fail(`row ord ${JSON.stringify(ords)}`);
    if (JSON.stringify(page.rows[1].controls[1].span) !== '{"cols":4}') fail(`span ${JSON.stringify(page.rows[1].controls[1].span)}`);
    const pcOrds = (page.pageControls ?? []).map((c) => c.ord);
    if (JSON.stringify(pcOrds) !== '[0,1]') fail(`pageControls ord ${JSON.stringify(pcOrds)}`);
  }],
  ['the shipped generated layouts are unchanged (regeneration is deliberate)', () => {
    // Pinned so a generator/data change must be a deliberate, reviewed act (the fields the generator emits
    // are additive; a regeneration that changes anything else shows up here). Line endings are normalized
    // first, so a CRLF checkout hashes the same as an LF one (as newer-firmware-golden.test.ts does).
    const digest = createHash('sha256');
    for (const file of ['gen3/fm3', 'gen3/fm9', 'gen3/axe-fx-iii']) {
      const text = readFileSync(new URL(`../../src/${file}/layouts.generated.ts`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      digest.update(text);
    }
    digest.update(readFileSync(new URL('../../src/am4/editorLayouts.generated.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
    const want = '6951b328dc38cb000f7912e8e0efb768106f1307b6bcb82a09d520288aff5d46';
    const got = digest.digest('hex');
    if (got !== want) fail(`generated layout data changed (${got}); regenerate deliberately and update the digest`);
  }],
  ['FM9 / Axe-Fx III / AM4 only gained the WP10 fields (partition)', () => {
    // The regenerated data may carry ONLY the fields WP10 adds: per-family `revision`, page `id` /
    // `layoutName`, row `index`, control `ord` / `span`. Stripped of those, each device's data must be
    // digest-identical to the committed data from before the regeneration (pinned below).
    const strip = (n: unknown): unknown => {
      if (Array.isArray(n)) return n.map(strip);
      if (!n || typeof n !== 'object') return n;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(n)) {
        if (k === 'revision' || k === 'id' || k === 'layoutName' || k === 'index' || k === 'ord' || k === 'span') continue;
        out[k] = strip(v);
      }
      return out;
    };
    const before: Array<[string, DeviceEditorLayouts, string]> = [
      ['FM9', FM9_LAYOUTS, '784c452fea643961'],
      ['Axe-Fx III', AXE3_LAYOUTS, 'c6f87d377ac11446'],
      ['AM4', AM4_LAYOUTS, 'd45470def35cdb83'],
    ];
    for (const [label, data, want] of before) {
      const got = layoutDigest(strip(data));
      if (got !== want) fail(`${label} changed beyond the WP10 fields (${got}, want ${want})`);
    }
    // and the new fields really are there, on every device
    for (const [label, data] of before) {
      const blocks = Object.values(data);
      if (!blocks.every((b) => typeof b.revision === 'string')) fail(`${label}: a family has no revision`);
      const pages = blocks.flatMap((b) => b.variants.flatMap((v) => v.pages));
      if (!pages.every((p) => typeof p.id === 'string')) fail(`${label}: a page has no id`);
      if (!pages.every((p) => p.rows.every((r) => typeof r.index === 'number'))) fail(`${label}: a row has no index`);
      const controls = pages.flatMap((p) => [...p.rows.flatMap((r) => r.controls), ...(p.pageControls ?? [])]);
      if (!controls.every((c) => typeof c.ord === 'number')) fail(`${label}: a control has no ord`);
    }
  }],
  ['FM3 matches the pre-WP10 committed base (one pinned difference)', () => {
    // FM3 is a full 1.07.15 extraction now, not a migrated base. Compare it against the committed pre-WP10
    // data at tree f281f2f7… (`src/gen3/fm3/layouts.generated.ts`), read ONCE through `git show` and compared
    // offline: strip the WP10 and metric fields the regeneration added, then the only remaining difference is
    // the 10 MULTITAP "More..." section labels whose source `col=""` is absent (F-10) while the base carried
    // `placement.col: 0`; `positionExact` wins, so no geometry moved. Both digests below are that comparison.
    const STRIPPED = ['revision', 'id', 'layoutName', 'index', 'ord', 'span', 'size', 'visibleIf', 'template', 'fixed'];
    const strip = (n: unknown): unknown => {
      if (Array.isArray(n)) return n.map(strip);
      if (!n || typeof n !== 'object') return n;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(n)) {
        if (STRIPPED.includes(k)) continue;
        out[k] = strip(v);
      }
      return out;
    };
    const addRedundantCol = (n: any): any => {
      if (Array.isArray(n)) return n.map(addRedundantCol);
      if (!n || typeof n !== 'object') return n;
      const out: any = {};
      for (const [k, v] of Object.entries(n)) out[k] = addRedundantCol(v);
      if (out.rawWidget === 'sectionLabel' && out.placement?.positionExact === '648,209' && out.placement.col === undefined) {
        out.placement = { positionExact: '648,209', col: 0 };
      }
      return out;
    };
    const stripped = strip(FM3_LAYOUTS);
    eq('FM3 + the 10 redundant cols equals the committed base', layoutDigest(addRedundantCol(stripped)), 'e5947fb1aaf62797');
    let redundant = 0;
    for (const block of Object.values(FM3_LAYOUTS) as any[]) {
      for (const variant of block.variants) {
        for (const page of variant.pages) {
          for (const control of [...page.rows.flatMap((r: any) => r.controls), ...(page.pageControls ?? [])]) {
            if (control.rawWidget === 'sectionLabel' && control.placement?.positionExact === '648,209') redundant += 1;
          }
        }
      }
    }
    eq('the pinned difference is exactly the 10 MULTITAP labels', redundant, 10);
    // Stage 1 counts (families / variants / pages / controls) stay as audited.
    let families = 0, variants = 0, pages = 0, controls = 0;
    for (const block of Object.values(FM3_LAYOUTS)) {
      families++;
      for (const v of block.variants) {
        variants++;
        for (const p of v.pages) {
          pages++;
          controls += p.rows.reduce((n, r) => n + r.controls.length, 0) + (p.pageControls?.length ?? 0);
        }
      }
    }
    eq('FM3 counts', [families, variants, pages, controls], [44, 188, 950, 18336]);
  }],
  ['page ids are stamped from the FINAL variant after the type split', () => {
    // A split variant's pages carry the type's value (`FUZZ:63`, `COMP:3~lt10-00`), not the pre-split
    // component key ("drive"); variants that share a value add their own firmware key.
    const fm3 = FM3_LAYOUTS as any;
    const pinned = fm3.DISTORT.variants.find((v: any) => v.pinned);
    const ideal = pinned.pages.find((p: any) => p.name === 'Ideal');
    eq('DISTORT Ideal', ideal.id, 'DISTORT:amp-gte-8-00~gte8-00:1-ideal@7b1e812f');
    eq('FUZZ 63 Tone', fm3.FUZZ.variants.find((v: any) => v.value === '63').pages.filter((p: any) => p.name === 'Tone').map((p: any) => p.id), [
      'FUZZ:63:1-tone~lt5',
      'FUZZ:63:1-tone~gte5',
    ]);
    eq('COMP value 3 pair', fm3.COMP.variants.filter((v: any) => v.value === '3').map((v: any) => v.pages[0].id), [
      'COMP:3~lt10-00:x-basic',
      'COMP:3~gte10-00:x-basic',
    ]);
    eq('MULTITAP fw 9.02', fm3.MULTITAP.variants.find((v: any) => v.name === 'Quad-Tap Delay fw 9.02').pages[0].id, 'MULTITAP:0~gte9-02:x-master');

    // Genuine duplicates only keep a `#n` suffix (the editor itself lists those pages twice).
    for (const [label, data, want] of [['FM3', FM3_LAYOUTS, 5], ['FM9', FM9_LAYOUTS, 4], ['Axe-Fx III', AXE3_LAYOUTS, 5], ['AM4', AM4_LAYOUTS, 1]] as const) {
      const pages = Object.values(data).flatMap((b) => b.variants.flatMap((v) => v.pages));
      const ids = pages.map((p) => p.id);
      if (new Set(ids).size !== ids.length) throw new Error(`${label}: duplicate page ids`);
      eq(`${label} #n suffixed ids`, ids.filter((id) => String(id).includes('#')).length, want);
    }

    // Stripping the ids from a clone and re-stamping reproduces them — and removing one variant changes no
    // other variant's ids (a variant's id part depends on that variant only).
    const cloneData = JSON.parse(JSON.stringify(FM3_LAYOUTS)) as any;
    for (const block of Object.values(cloneData) as any[]) {
      for (const variant of block.variants) for (const page of variant.pages) delete page.id;
    }
    const fuzz = cloneData.FUZZ;
    const removed = fuzz.variants.findIndex((v: any) => v.value === '63');
    fuzz.variants.splice(removed, 1);
    stampPageIds(cloneData);
    const idsOf = (data: any, family: string, skipValue = false) =>
      data[family].variants.filter((v: any) => (skipValue ? v.value !== '63' : true)).flatMap((v: any) => v.pages.map((p: any) => p.id));
    eq('re-stamped FUZZ ids without type 63', idsOf(cloneData, 'FUZZ'), idsOf(FM3_LAYOUTS, 'FUZZ', true));
    for (const family of Object.keys(cloneData)) {
      if (family === 'FUZZ') continue;
      eq(`${family} ids are unchanged`, idsOf(cloneData, family), idsOf(FM3_LAYOUTS, family));
    }
  }],
];

export const GEN_EDITOR_LAYOUTS_CASE_COUNT = cases.length;

export function runGenEditorLayoutsTests(): void {
  for (const [name, run] of cases) {
    try {
      run();
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`);
    }
  }
}
