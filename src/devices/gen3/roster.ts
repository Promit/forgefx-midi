/**
 * Gen-3 effect-roster projections: the UI-facing views over the canonical
 * grid effect-id table (`EFFECT_BASES` in presetBody.ts) that editor servers
 * need — palette roster, eid → slug/instance resolution, and per-family
 * instance counts.
 *
 * Moved verbatim from the ForgeFX server (live-validated on FM3; goldens
 * frozen from its output under test/gen3/fm3/fixtures/roster.expected.json).
 * The slug is the editor "pack" key clients address block families by.
 */
import { EFFECT_BASES } from './presetBody.js';
import { AXE_FX_III_BLOCKS } from '../../gen3/axe-fx-iii/blockTypes.js';

// EFFECT_BASES base name → editor pack slug (lowercased pack key the client sends).
// Authoritative + complete: eid→slug does not depend on a def pack existing.
const BASE_SLUG: Record<string, string> = {
  Input: 'input', Output: 'output', Comp: 'comp', GEQ: 'geq', PEQ: 'peq', Amp: 'amp', Cab: 'cab',
  Reverb: 'reverb', Delay: 'delay', MultiTap: 'multitap', Chorus: 'chorus', Flanger: 'flanger',
  Rotary: 'rotary', Phaser: 'phaser', Wah: 'wah', Formant: 'formant', 'Vol/Pan': 'volume',
  Tremolo: 'tremolo', Pitch: 'pitch', Filter: 'filter', Drive: 'drive', Enhancer: 'enhancer',
  Mixer: 'mixer', Synth: 'synth', Megatap: 'megatap', Gate: 'gate', RingMod: 'ringmod',
  MultiComp: 'multicomp', 'Ten-Tap': 'tentap', Resonator: 'resonator', Looper: 'looper',
  'Plex Delay': 'plex', Send: 'send', Return: 'return', Multiplexer: 'multiplexer',
};

// Friendly palette names for the EFFECT_BASES base keys (else the base key is used as-is).
const PRETTY_NAME: Record<string, string> = {
  Comp: 'Compressor', MultiComp: 'Multiband Comp', PEQ: 'Parametric EQ', GEQ: 'Graphic EQ',
  'Vol/Pan': 'Volume/Pan', RingMod: 'Ring Modulator', MultiTap: 'Multitap Delay',
  Megatap: 'Megatap Delay', 'Ten-Tap': 'Ten-Tap Delay', Drive: 'Drive', Cab: 'Cab',
  Send: 'Send', Return: 'Return',
};

// Catalog groupCode → pack slug (for per-family instance counts from the v1.4 spec catalog).
const GROUP_SLUG: Record<string, string> = {
  IN: 'input', OUT: 'output', CMP: 'comp', GEQ: 'geq', PEQ: 'peq', AMP: 'amp', CAB: 'cab',
  REV: 'reverb', DLY: 'delay', MTD: 'multitap', CHO: 'chorus', FLG: 'flanger', ROT: 'rotary',
  PHA: 'phaser', WAH: 'wah', FRM: 'formant', VOL: 'volume', PTR: 'tremolo', PIT: 'pitch',
  FIL: 'filter', FUZ: 'drive', ENH: 'enhancer', MIX: 'mixer', SYN: 'synth', MGD: 'megatap',
  GAT: 'gate', RNG: 'ringmod', MBC: 'multicomp', TTD: 'tentap', RES: 'resonator', LPR: 'looper',
  PLX: 'plex', SND: 'send', RTN: 'return', MUX: 'multiplexer',
};

const INSTANCE_COUNT: Record<string, number> = (() => {
  const out: Record<string, number> = {};
  for (const b of AXE_FX_III_BLOCKS) {
    const slug = GROUP_SLUG[b.groupCode];
    if (slug) out[slug] = b.instances;
  }
  return out;
})();

/** Number of addressable instances a block family supports (default 4 if unlisted).
 *  `instance_N_id = base eid + (N-1)`; the device profile's own cap is the final arbiter. */
export const blockInstances = (slug: string): number => INSTANCE_COUNT[slug.toLowerCase()] ?? 4;

/** Quick Build group of a roster family: pinned inputs/outputs, the FX loop pair, or a normal block. */
export type RosterGroup = 'in' | 'out' | 'loop' | 'block';

/**
 * The *-Edit Quick Build labels joined onto the palette slugs. `component` is the editor's own
 * `<BlockIcon name>` (frozen per device in test/gen3/fixtures/editor-block-labels.expected.json); the
 * label is the documented expansion of it (`editorLabelFromComponent`, with the irregular terms below).
 * The editor names differ from the roster names on purpose (Multitap Delay, Volume/Pan, Return/Send,
 * Multiband Comp, Ring Modulator, Gate, Parametric EQ), so a string match is impossible — this explicit
 * table is the join. The FX loop pair gets the editor's `Feedback*` component prefix so Return/Send sort
 * as one group between Enhancer and Filter (the observed FM9-Edit order).
 *
 * `multitap` keeps the roster name and has no component: the editor's own component is `MultiDelay`,
 * which would sort before Multiplexer, but the Quick Build list places it after (verified order). It is
 * the one roster-sourced label (`labelSource: 'roster'`).
 */
export const EDITOR_BLOCK_LABELS: Record<string, { label: string; group: RosterGroup; component?: string }> = {
  input: { label: 'Input', group: 'in', component: 'Input1' },
  output: { label: 'Output', group: 'out', component: 'Output1' },
  return: { label: 'Return', group: 'loop', component: 'FeedbackReturn' },
  send: { label: 'Send', group: 'loop', component: 'FeedbackSend' },
  amp: { label: 'Amp', group: 'block', component: 'Amp' },
  cab: { label: 'Cab', group: 'block', component: 'Cab' },
  chorus: { label: 'Chorus', group: 'block', component: 'Chorus' },
  comp: { label: 'Compressor', group: 'block', component: 'Compressor' },
  delay: { label: 'Delay', group: 'block', component: 'Delay' },
  drive: { label: 'Drive', group: 'block', component: 'Drive' },
  enhancer: { label: 'Enhancer', group: 'block', component: 'Enhancer' },
  filter: { label: 'Filter', group: 'block', component: 'Filter' },
  flanger: { label: 'Flanger', group: 'block', component: 'Flanger' },
  formant: { label: 'Formant', group: 'block', component: 'Formant' },
  gate: { label: 'Gate Expander', group: 'block', component: 'GateExpander' },
  geq: { label: 'Graphic EQ', group: 'block', component: 'GraphicEQ' },
  looper: { label: 'Looper', group: 'block', component: 'Looper' },
  megatap: { label: 'Megatap Delay', group: 'block', component: 'MegaTap' },
  mixer: { label: 'Mixer', group: 'block', component: 'Mixer' },
  multicomp: { label: 'Multiband Comp', group: 'block', component: 'MultibandComp' },
  multiplexer: { label: 'Multiplexer', group: 'block', component: 'Multiplexer' },
  multitap: { label: 'Multitap Delay', group: 'block' },
  peq: { label: 'Parametric EQ', group: 'block', component: 'ParametricEQ' },
  phaser: { label: 'Phaser', group: 'block', component: 'Phaser' },
  pitch: { label: 'Pitch', group: 'block', component: 'Pitch' },
  plex: { label: 'Plex Delay', group: 'block', component: 'PlexDelay' },
  resonator: { label: 'Resonator', group: 'block', component: 'Resonator' },
  reverb: { label: 'Reverb', group: 'block', component: 'Reverb' },
  ringmod: { label: 'Ring Modulator', group: 'block', component: 'RingMod' },
  rotary: { label: 'Rotary', group: 'block', component: 'Rotary' },
  synth: { label: 'Synth', group: 'block', component: 'Synth' },
  tentap: { label: 'Ten-Tap Delay', group: 'block', component: 'TenTapDelay' },
  tremolo: { label: 'Tremolo/Panner', group: 'block', component: 'PanTrem' },
  volume: { label: 'Volume/Pan', group: 'block', component: 'VolPan' },
  wah: { label: 'Wah', group: 'block', component: 'Wah' }
};

/**
 * Irregular editor component → Quick Build label terms. Everything else expands by splitting CamelCase
 * (GateExpander → Gate Expander, GraphicEQ → Graphic EQ). Kept in the source so the table and the frozen
 * component fixture are checked against ONE documented expansion.
 */
const EDITOR_LABEL_IRREGULAR: Record<string, string> = {
  Input1: 'Input',
  Output1: 'Output',
  FeedbackReturn: 'Return',
  FeedbackSend: 'Send',
  MegaTap: 'Megatap Delay',
  RingMod: 'Ring Modulator',
  TenTapDelay: 'Ten-Tap Delay',
  PanTrem: 'Tremolo/Panner',
  VolPan: 'Volume/Pan'
};

/** The documented expansion of an editor `<BlockIcon name>` into its Quick Build label. */
export function editorLabelFromComponent(component: string): string {
  const irregular = EDITOR_LABEL_IRREGULAR[component];
  if (irregular) return irregular;
  const words = component.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*/g);
  return (words ?? [component]).join(' ');
}

/** Slugs whose label came from the roster name instead of the editor XML (see EDITOR_BLOCK_LABELS). */
const ROSTER_SOURCED_LABELS = new Set<string>(['multitap']);

/** Locale-independent sort key: lowercase, punctuation/spaces stripped (stable across machines). */
export function rosterSortKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** The Quick Build key of one label: the FX loop pair sorts as one `Feedback*` group. */
function labelSortKey(label: string, group: RosterGroup): string {
  const key = rosterSortKey(label);
  return group === 'loop' ? `feedback${key}` : key;
}

export interface EffectRosterRow {
  slug: string;
  name: string;
  page: number;
  /** The *-Edit Quick Build label. */
  label: string;
  /** Locale-independent sort key of `label` (the FX loop pair is prefixed with `feedback`). */
  sortKey: string;
  group: RosterGroup;
  /** Whether `label` came from the editor configs or fell back to the roster name. */
  labelSource: 'editor' | 'roster';
  /** The family's addressable instance count (`blockInstances`). */
  instances: number;
}

/** Full placeable-block roster from the authoritative base table, sorted by display name. The legacy
 *  `{slug,name,page}` shape is unchanged; the Quick Build fields are additive. */
export function effectRoster(): EffectRosterRow[] {
  return Object.entries(EFFECT_BASES)
    .map(([id, base]) => ({ slug: BASE_SLUG[base] ?? base.toLowerCase(), name: PRETTY_NAME[base] ?? base, page: Number(id) }))
    .filter((e) => !!e.slug)
    .map((row) => {
      const entry = EDITOR_BLOCK_LABELS[row.slug];
      const label = entry?.label ?? row.name;
      const group: RosterGroup = entry?.group ?? 'block';
      return {
        ...row,
        label,
        sortKey: labelSortKey(label, group),
        group,
        labelSource: entry && !ROSTER_SOURCED_LABELS.has(row.slug) ? 'editor' as const : 'roster' as const,
        instances: blockInstances(row.slug)
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** effect id → { slug, instance } (1-based), or null for shunts / unknown / clear (eid 0). */
export function blockRefForEid(eid: number): { slug: string; instance: number } | null {
  if (EFFECT_BASES[eid]) {
    const slug = BASE_SLUG[EFFECT_BASES[eid]!];
    return slug ? { slug, instance: 1 } : null;
  }
  for (const [baseId, name] of Object.entries(EFFECT_BASES)) {
    const d = eid - Number(baseId);
    if (d > 0 && d <= 3) {
      const slug = BASE_SLUG[name];
      return slug ? { slug, instance: d + 1 } : null;
    }
  }
  return null;
}

/** effect id (base..base+3) → editor pack slug, from the canonical base table. */
export function slugForEffectId(eid: number): string | null {
  return blockRefForEid(eid)?.slug ?? null;
}
