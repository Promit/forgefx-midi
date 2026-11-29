/**
 * Gen-3 roster projections — goldens frozen from the pre-migration ForgeFX
 * server's live-validated helpers (fixtures/roster.expected.json): the palette
 * roster, the eid → {slug, instance} sweep 0..200, and per-family instance
 * counts. Byte-exact parity gates the server's switch to these package
 * implementations (migration Phase 4).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EDITOR_BLOCK_LABELS,
  blockRefForEid,
  blockInstances,
  editorLabelFromComponent,
  effectRoster,
  rosterSortKey,
  slugForEffectId,
} from '../../../src/devices/gen3/roster.js';
import { listBlockTypes, swapBlockType } from '../../../src/devices/gen3/presetAuthor.js';
import {
  decodeGen3PresetDump,
  MODEL_AXE_FX_III,
  MODEL_FM3,
  MODEL_FM9,
} from '../../../src/devices/gen3/presetBody.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

interface RosterFixture {
  roster: { slug: string; name: string; page: number }[];
  refByEid: Record<string, { slug: string; instance: number } | null>;
  slugByEid: Record<string, string | null>;
  instances: Record<string, number>;
}

export const FM3_ROSTER_CASE_COUNT = 11;

export function runGen3RosterTests(): void {
  const exp = JSON.parse(readFileSync(join(FIXTURES, 'roster.expected.json'), 'utf8')) as RosterFixture;
  const fail = (msg: string): never => { throw new Error(`[gen3/roster] ${msg}`); };

  const roster = effectRoster();
  // The legacy projection stays byte-identical to the frozen server golden; the Quick Build fields are
  // additive on the row.
  const legacy = roster.map(({ slug, name, page }) => ({ slug, name, page }));
  if (JSON.stringify(legacy) !== JSON.stringify(exp.roster)) {
    const got = JSON.stringify(legacy).slice(0, 200);
    fail(`effectRoster() legacy projection diverged from server golden: ${got}…`);
  }

  // Quick Build labels: every roster slug has an explicit editor label (no string matching), no label or
  // sort key collides, and the label source is marked for the one roster fallback.
  for (const row of roster) {
    const entry = EDITOR_BLOCK_LABELS[row.slug];
    if (!entry) fail(`roster slug '${row.slug}' has no EDITOR_BLOCK_LABELS entry`);
    if (row.label !== entry!.label || row.group !== entry!.group) fail(`row '${row.slug}' label/group diverged from the table`);
    if (!row.sortKey || row.sortKey !== rosterSortKey(row.label) && row.group !== 'loop') fail(`row '${row.slug}' has a bad sortKey`);
  }
  const tableOnly = Object.keys(EDITOR_BLOCK_LABELS).filter((slug) => !roster.some((row) => row.slug === slug));
  if (tableOnly.length) fail(`EDITOR_BLOCK_LABELS has non-roster slugs: ${tableOnly.join(',')}`);
  const labels = roster.map((row) => row.label.toLowerCase());
  if (new Set(labels).size !== labels.length) fail('two roster rows share a Quick Build label');
  const keys = roster.map((row) => row.sortKey);
  if (new Set(keys).size !== keys.length) fail('two roster rows share a Quick Build sort key');
  const sources = roster.filter((row) => row.labelSource === 'roster').map((row) => row.slug);
  if (sources.join(',') !== 'multitap') fail(`unexpected roster-sourced labels: ${sources.join(',')}`);
  if (roster.some((row) => row.instances !== blockInstances(row.slug))) fail('row.instances diverged from blockInstances');
  if (rosterSortKey('M-Comp / PanTrm!') !== 'mcomppantrm') fail('rosterSortKey is not lowercase/punctuation-stripped');
  // The Axis order module mirrors this rule as quickBuildSortKey; both suites pin the same expected strings.
  const sortKeyCases: Array<[string, string]> = [
    ['Tremolo/Panner', 'tremolopanner'],
    ['Ten-Tap Delay', 'tentapdelay'],
    ['Ring Modulator', 'ringmodulator'],
    ['Volume/Pan', 'volumepan'],
    ['Multiband Comp', 'multibandcomp'],
    ['Parametric EQ', 'parametriceq'],
    ['Gate Expander', 'gateexpander'],
    ['Input USB', 'inputusb']
  ];
  for (const [label, key] of sortKeyCases) {
    if (rosterSortKey(label) !== key) fail(`rosterSortKey('${label}') = '${rosterSortKey(label)}', expected '${key}'`);
  }

  // Frozen editor <BlockIcon name> sets: the independent source of the editor labels. Every editor-sourced
  // row's component must exist in all three configs and its label must be the documented expansion — a
  // typo'd label ("Gate Expandr") or a stale component fails here instead of matching the same table.
  const frozen = JSON.parse(readFileSync(join(FIXTURES, '../../fixtures/editor-block-labels.expected.json'), 'utf8')) as Record<string, string[] | string>;
  const devices = ['fm3', 'fm9', 'axe-fx-iii'] as const;
  const sets = Object.fromEntries(devices.map((device) => [device, new Set(frozen[device] as string[])])) as Record<(typeof devices)[number], Set<string>>;
  for (const device of devices) {
    if (!sets[device].has('GateExpander')) fail(`editor fixture for ${device} is missing a known BlockIcon`);
  }
  const expansions: Array<[string, string]> = [
    ['GateExpander', 'Gate Expander'], ['GraphicEQ', 'Graphic EQ'], ['MultibandComp', 'Multiband Comp'],
    ['ParametricEQ', 'Parametric EQ'], ['PlexDelay', 'Plex Delay'], ['TenTapDelay', 'Ten-Tap Delay'],
    ['RingMod', 'Ring Modulator'], ['VolPan', 'Volume/Pan'], ['PanTrem', 'Tremolo/Panner'],
    ['FeedbackSend', 'Send'], ['FeedbackReturn', 'Return'], ['Input1', 'Input'], ['Output1', 'Output'],
    ['Amp', 'Amp'], ['Multiplexer', 'Multiplexer']
  ];
  for (const [component, label] of expansions) {
    if (editorLabelFromComponent(component) !== label) fail(`editorLabelFromComponent('${component}') = '${editorLabelFromComponent(component)}', expected '${label}'`);
  }
  for (const [slug, entry] of Object.entries(EDITOR_BLOCK_LABELS)) {
    const row = roster.find((candidate) => candidate.slug === slug)!;
    if (row.labelSource === 'editor') {
      if (!entry.component) fail(`'${slug}' is editor-sourced but has no editor component`);
      for (const device of devices) if (!sets[device].has(entry.component!)) fail(`'${slug}' component '${entry.component}' is not a ${device} BlockIcon`);
      if (row.label !== editorLabelFromComponent(entry.component!)) fail(`'${slug}' label '${row.label}' is not the expansion of '${entry.component}'`);
    } else if (entry.component) {
      fail(`'${slug}' is roster-sourced but names an editor component`);
    }
  }

  for (let eid = 0; eid <= 200; eid++) {
    const got = JSON.stringify(blockRefForEid(eid) ?? null);
    const want = JSON.stringify(exp.refByEid[String(eid)] ?? null);
    if (got !== want) fail(`blockRefForEid(${eid}) = ${got}, server golden ${want}`);
    const gotSlug = slugForEffectId(eid) ?? null;
    const wantSlug = exp.slugByEid[String(eid)] ?? null;
    if (gotSlug !== wantSlug) fail(`slugForEffectId(${eid}) = ${gotSlug}, server golden ${wantSlug}`);
  }

  for (const [slug, count] of Object.entries(exp.instances)) {
    if (blockInstances(slug) !== count) fail(`blockInstances('${slug}') = ${blockInstances(slug)}, server golden ${count}`);
  }

  if (blockInstances('nonexistent') !== 4) fail('blockInstances default must be 4');

  const fm3 = listBlockTypes('Amp');
  const axe3 = listBlockTypes('Amp', MODEL_AXE_FX_III);
  const fm9 = listBlockTypes('Amp', MODEL_FM9);
  for (const [name, types, count] of [
    ['FM3', fm3, 331],
    ['Axe-Fx III', axe3, 336],
    ['FM9', fm9, 336],
  ] as const) {
    if (types.length !== count || types.some((type, i) => type.id !== i || !type.name)) {
      fail(name + ' must have a complete amp roster in ordinal order');
    }
  }
  if (fm3[173]?.name !== 'FAS Brootalz' || fm3[283]?.name !== 'Deluxe Tweed'
    || axe3[283]?.name !== 'Deluxe Tweed Bright' || axe3[335]?.name !== 'Brit JVM Crunch Red') {
    fail('amp roster is missing a previously unnamed or model-specific ordinal');
  }
  if (axe3.some((type, i) => type.name !== fm9[i]?.name)
    || fm3.some((type, i) => i !== 283 && type.name !== axe3[i]?.name)) {
    fail('amp roster labels diverged outside the documented model-specific ordinals');
  }

  // Verify the author and body decoder agree when a preset uses these ordinals.
  for (const [model, fixture, ordinal, name] of [
    [MODEL_FM3, 'preset-5.syx', 173, 'FAS Brootalz'],
    [MODEL_AXE_FX_III, '../../axe-fx-iii/fixtures/devs-gift-of-tone.syx', 283, 'Deluxe Tweed Bright'],
    [MODEL_FM9, '../../fm9/fixtures/devs-gift-of-tone.syx', 335, 'Brit JVM Crunch Red'],
  ] as const) {
    const original = new Uint8Array(readFileSync(join(FIXTURES, fixture)));
    const swap = swapBlockType(original, 'Amp', name);
    const decoded = decodeGen3PresetDump(swap.syx, model);
    const amp = decoded.blocks?.find((block) => block.block === 'Amp');
    if (swap.typeId !== ordinal || !decoded.crc_valid
      || amp?.channels?.A?.type_id !== ordinal || amp.channels.A.type !== name) {
      fail('amp type did not round-trip on model ' + model + ' at ordinal ' + ordinal);
    }
  }
}
