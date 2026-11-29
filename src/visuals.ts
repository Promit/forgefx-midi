/**
 * Block visuals — which read-only display ("graph") a gen-3 block can show, and which of the
 * block's own parameters feed it.
 *
 * A visual is a small descriptor `{ key, kind, title, mode?, roles }`. `roles` maps a ROLE (a
 * named input of the display math, e.g. `threshold`, `rate`) to the wire `paramId` of the device's
 * own catalog parameter that plays it. A client draws the visual from the values it already holds
 * for those paramIds; it never needs a catalog symbol. Everything here is pure data + pure
 * functions (no catalog import, browser-safe); `blockVisuals()` in `devices/gen3` binds it to each
 * device's catalog.
 *
 * Design rules:
 *   - Role tables are keyed by catalog SYMBOL (e.g. `COMP_THRESH`) and resolved by NAME against the
 *     device's own catalog, because paramIds differ per device (FM3 / FM9 / Axe-Fx III). Never
 *     hard-code a paramId here.
 *   - A visual is offered only when one of its `requires` groups resolves completely; optional roles
 *     are simply left out when missing. A caller may pass the paramIds present for the block
 *     (e.g. the ids it serves); roles whose param is not present are dropped before that check
 *     (monitor roles excepted: a read-only monitor is a block property, not a variant control).
 *   - A caller may also pass the paramIds the block's CURRENT layout variant shows; roles are then
 *     strictly narrowed to them (monitors excepted): a sustain-only compressor type shows SUSTAIN but
 *     no THRESH → gain reduction only; a comb-filter type shows neither FREQ nor LFO controls →
 *     neither visual. (A server that knows a variant merely adds pages to a default variant passes
 *     the union of both.)
 *   - The tables only say WHICH parameter feeds WHICH input. The display math (curve laws, LFO
 *     shapes, filter prototypes, ...) is the client's own and uses standard public formulas; nothing
 *     in this module encodes a measured or fitted curve.
 *
 * Role semantics per kind (values are the parameter's own display values):
 *   dynamics/compressor  threshold (dB), ratio, knee (enum label), level (dB), mix (%),
 *                        autoMakeup (enum OFF/ON), threshold2 (dB, variants without a ratio),
 *                        sustain (variants without threshold/ratio), gainReduction (read-only
 *                        monitor). A transfer curve is only meaningful when BOTH `threshold` and
 *                        `ratio` resolve (see DYNAMICS_CURVE_ROLES); otherwise the visual is a
 *                        gain-reduction display (title 'Gain reduction').
 *   dynamics/gate        threshold (dB), ratio, range (dB attenuation floor), knee, level, mix,
 *                        gainReduction (monitor). Some gate types have a range but no ratio.
 *   lfo                  rate (Hz), tempo (tempo-division enum, 'NONE' = free rate), shape (LFO
 *                        type enum), depth, duty (%), skew (beta/shape %), phase (deg, stereo
 *                        offset), hicut (Hz), quantize (enum, 'OFF' or 2..32), run (enum, a
 *                        STOP/OFF label means not running); tremolo mode adds nothing, panner mode
 *                        uses width (%) and center (%) instead of depth.
 *   response/filter      freq (Hz), q, gain (dB), order (enum), lowCut / highCut (Hz); the filter
 *                        TYPE comes from the block's type label, not from a role.
 *   response/wah         freqStart / freqStop (Hz), q, control (0..10), taper (enum).
 *   decay                time (s), predelay (ms), earlyLevel (dB).
 *   echo                 time (ms), tempo (division enum), feedback (%), masterFeedback (%),
 *                        routing (MONO/STEREO/PING-PONG/... enum), timeRatio (%), timeR (ms),
 *                        tempoR (division enum), feedbackR (%), spread.
 *   adsr                 attack / decay / sustainTime / release (ms), sustainLevel (%),
 *                        threshold (dB), curve (EXPONENTIAL/LINEAR enum), mode (ONCE/LOOP/SUST).
 *   cabAlign             delay1, delay2 (the two aligned slots' delay, in the param's own display
 *                        unit; the client chooses the axis span itself).
 *   eq                   bands, each with its own freq / q / gain roles as paramIds. The SHAPE of a band
 *                        is a protocol fact: a band with a TYPE selector carries `shapes` (one shape per
 *                        type ordinal, mapped from the device's own enum labels — `opts.enumLabels`), a
 *                        band without one carries a static `shape`. Cut bands may add `slope` +
 *                        `slopeDbPerOct`; graphic bands carry `centerHz` (exact or `centerEstimated`).
 *                        A visual may add `enable` (the EQ on/off enum and its "off" ordinals) and
 *                        `qScale` (Master Q, which scales a graphic band's nominal Q).
 */
import type { EditorLayoutControl, EditorLayoutPage } from './editorLayouts.js';

/** Visual families the client knows how to draw. */
export type VisualKind = 'dynamics' | 'lfo' | 'response' | 'decay' | 'echo' | 'adsr' | 'cabAlign' | 'eq' | 'dynaCab';

/** Stable visual keys (unique per block). The client prefixes them, e.g. `graph:dynamics`. */
export type VisualKey =
  | 'dynamics'
  | 'lfo'
  | 'lfo1'
  | 'lfo2'
  | 'response'
  | 'decay'
  | 'echo'
  | 'adsr1'
  | 'adsr2'
  | 'cabAlign'
  | 'dynaCab'
  | 'dynaCab2'
  | 'inputEq'
  | 'outputEq'
  | 'reverbEq'
  | 'sidechainEq'
  | 'delayEq'
  /** A block's own EQ (PEQ / GEQ): the graph slot graph_peq / the family's page carries it. */
  | 'eq'
  /** AMP (DISTORT) Speaker page: the illustrative cabinet impedance curve. */
  | 'speaker';

/**
 * Normalised key of a layout graph slot: a {@link VisualKey}, or `'eq'` for the parametric-EQ
 * slots a client renders with its own EQ display (no served visual backs it).
 */
export type GraphSlotKey = VisualKey | 'eq';

/** Sub-variant of a kind that changes the display law. */
export type VisualMode = 'compressor' | 'gate' | 'mod' | 'tremolo' | 'panner' | 'filter' | 'wah' | 'parametric' | 'graphic' | 'impedance';

/** Every role name a visual may carry (see the module header for per-kind semantics). */
export type VisualRole =
  // dynamics
  | 'threshold'
  | 'ratio'
  | 'knee'
  | 'level'
  | 'mix'
  | 'autoMakeup'
  | 'threshold2'
  | 'sustain'
  | 'range'
  | 'gainReduction'
  // lfo
  | 'rate'
  | 'tempo'
  | 'shape'
  | 'depth'
  | 'duty'
  | 'skew'
  | 'phase'
  | 'hicut'
  | 'quantize'
  | 'run'
  | 'width'
  | 'center'
  // response
  | 'freq'
  | 'filterType'
  | 'q'
  | 'gain'
  | 'order'
  | 'lowCut'
  | 'highCut'
  | 'freqStart'
  | 'freqStop'
  | 'control'
  | 'taper'
  // decay / echo
  | 'time'
  | 'predelay'
  | 'earlyLevel'
  | 'feedback'
  | 'masterFeedback'
  | 'routing'
  | 'timeRatio'
  | 'timeR'
  | 'tempoR'
  | 'feedbackR'
  | 'spread'
  // adsr
  | 'attack'
  | 'decay'
  | 'sustainTime'
  | 'release'
  | 'sustainLevel'
  | 'curve'
  | 'mode'
  // cabAlign
  | 'delay1'
  | 'delay2'
  // dynaCab: the mic on the cab (position 0..1 along the cone, distance 0..1 from it), the selected
  // cab and mic names
  | 'position'
  | 'distance'
  | 'cabType'
  | 'mic'
  // speaker impedance: the cabinet's low-frequency resonance and high-frequency rolloff. Deliberately
  // not the filter roles above: this is a physical speaker model, not an EQ stage (see `impedance`).
  | 'lowFreq'
  | 'lowReso'
  | 'lowQ'
  | 'highFreq'
  | 'highReso'
  | 'highSlope'
  /** The selected speaker model (a numeric enum): a caption, never part of `requires`. */
  | 'model';

/** The shape an EQ band's curve takes. */
export type EqShape = 'bell' | 'lowshelf' | 'highshelf' | 'lowcut' | 'highcut' | 'tilt';

/** Which end of the spectrum a side-less TYPE label ("Shelving", "Blocking") refers to. */
export type EqSide = 'low' | 'high';

/** An EQ on/off enum: the ordinals whose label is OFF / BYPASS(ED) mean the EQ is off. */
export interface VisualEqEnable {
  /** The on/off enum's paramId. */
  param: number;
  /** Ordinals that mean "off". */
  off: number[];
}

/** A resolved visual for one block on one device (the wire shape a server serves). */
export interface VisualEqBand {
  key: string;
  /** The selected layout's band caption, including non-frequency positions such as "Low Mid". */
  label?: string;
  gain?: number;
  freq?: number;
  q?: number;
  /** The band TYPE enum's paramId (omitted for a band without a type selector). */
  type?: number;
  /** Shape per TYPE ordinal; null = a label the shape table does not map. */
  shapes?: (EqShape | null)[];
  /** The side a side-less TYPE label resolves to (Shelving / Blocking). */
  side?: EqSide;
  /** The cut SLOPE enum's paramId. */
  slope?: number;
  /** dB/oct per SLOPE ordinal. */
  slopeDbPerOct?: (number | null)[];
  centerHz?: number;
  /** True when the label names no frequency and the centre is an even (log-spaced) estimate. */
  centerEstimated?: true;
  /** The static shape of a band WITHOUT a type selector. */
  shape?: EqShape;
}

export interface BlockVisual {
  key: VisualKey;
  kind: VisualKind;
  /** Short human title, e.g. 'Compressor curve', 'LFO 1'. */
  title: string;
  /** Sub-variant of the kind, where the display law depends on it. */
  mode?: VisualMode;
  /** role → wire paramId in THIS device's id space. Only resolved (and present) roles appear. */
  roles: Partial<Record<VisualRole, number>>;
  bands?: VisualEqBand[];
  /** The EQ on/off enum, when the block has one (an off ordinal dims the curve). */
  enable?: VisualEqEnable;
  /** Master Q: a client scales a graphic band's nominal Q by this value. */
  qScale?: number;
}

/** Title/mode override applied when its condition holds (first matching rule wins). */
export interface VisualRefinement {
  /** Every one of these roles must have resolved. */
  has?: readonly VisualRole[];
  /** At least one of these roles must be missing. */
  lacksAny?: readonly VisualRole[];
  title?: string;
  mode?: VisualMode;
}

/** One visual a block family can offer: the role table, keyed by catalog symbol. */
export interface VisualDef {
  key: VisualKey;
  kind: VisualKind;
  title: string;
  mode?: VisualMode;
  /** role → catalog parameter symbol (resolved by name against the device's catalog). */
  roles: Readonly<Partial<Record<VisualRole, string>>>;
  /** Read-only monitor roles (resolved by name like `roles`, never filtered by variant presence). */
  monitorRoles?: Readonly<Partial<Record<VisualRole, string>>>;
  /** Any-of groups: the visual is offered iff at least one group resolves completely. */
  requires: readonly (readonly VisualRole[])[];
  /** Title/mode refinements by which roles resolved. */
  refine?: readonly VisualRefinement[];
}

/** The two roles a compressor/gate transfer curve needs; without both only gain reduction is shown. */
export const DYNAMICS_CURVE_ROLES: readonly VisualRole[] = ['threshold', 'ratio'];

export const VISUAL_KINDS: readonly VisualKind[] = ['dynamics', 'lfo', 'response', 'decay', 'echo', 'adsr', 'cabAlign', 'eq', 'dynaCab'];
export const VISUAL_KEYS: readonly VisualKey[] = [
  'dynamics', 'lfo', 'lfo1', 'lfo2', 'response', 'decay', 'echo', 'adsr1', 'adsr2', 'cabAlign', 'dynaCab', 'dynaCab2', 'inputEq', 'outputEq', 'reverbEq', 'sidechainEq', 'delayEq', 'speaker',
];

/** A CONTROLLERS LFO (n = 1 | 2). */
function controllersLfo(n: 1 | 2): VisualDef {
  const p = `CONTROLLERS_LFO${n}`;
  return {
    key: n === 1 ? 'lfo1' : 'lfo2',
    kind: 'lfo',
    mode: 'mod',
    title: `LFO ${n}`,
    roles: {
      rate: `${p}FREQ`,
      tempo: `${p}TEMPO`,
      shape: `${p}TYPE`,
      depth: `${p}DEPTH`,
      duty: `${p}DUTY`,
      skew: `${p}BETA`,
      phase: `${p}PHASE`,
      hicut: `${p}HICUT`,
      quantize: `${p}QUANTIZE`,
      run: `${p}RUN`,
    },
    requires: [['rate']],
  };
}

/** A CONTROLLERS ADSR envelope (n = 1 | 2). */
function controllersAdsr(n: 1 | 2): VisualDef {
  const p = `CONTROLLERS_ADSR${n}`;
  return {
    key: n === 1 ? 'adsr1' : 'adsr2',
    kind: 'adsr',
    title: `ADSR ${n}`,
    roles: {
      attack: `${p}ATTACK`,
      decay: `${p}DECAY`,
      sustainTime: `${p}SUSTAIN`,
      release: `${p}RELEASE`,
      sustainLevel: `${p}LEVEL`,
      threshold: `${p}THRESH`,
      curve: `${p}_TYPE`,
      mode: `${p}MODE`,
    },
    requires: [['attack', 'decay', 'sustainTime', 'release']],
  };
}

/** A simple modulation-block LFO (chorus / flanger / phaser). */
function blockLfo(title: string, roles: VisualDef['roles']): VisualDef {
  return { key: 'lfo', kind: 'lfo', mode: 'mod', title, roles, requires: [['rate']] };
}

/**
 * Role tables per catalog family. Shared by FM3 / FM9 / Axe-Fx III (the symbols are common; the
 * paramIds are not — resolve with {@link resolveBlockVisuals}).
 */
export const BLOCK_VISUAL_DEFS: Readonly<Record<string, readonly VisualDef[]>> = {
  COMP: [
    {
      key: 'dynamics',
      kind: 'dynamics',
      mode: 'compressor',
      title: 'Compressor curve',
      roles: {
        threshold: 'COMP_THRESH',
        ratio: 'COMP_RATIO',
        knee: 'COMP_KNEE',
        level: 'COMP_LEVEL',
        mix: 'COMP_MIX',
        autoMakeup: 'COMP_AUTO',
        threshold2: 'COMP_THRESH2',
        sustain: 'COMP_SUSTAIN',
      },
      monitorRoles: { gainReduction: 'COMP_GAINMONITOR' },
      // a full curve, or a gain-reduction display for the threshold2-only / sustain-only types
      requires: [['threshold', 'ratio'], ['threshold2'], ['sustain']],
      refine: [{ lacksAny: DYNAMICS_CURVE_ROLES, title: 'Gain reduction' }],
    },
  ],
  GATE: [
    {
      key: 'dynamics',
      kind: 'dynamics',
      mode: 'gate',
      title: 'Gate curve',
      roles: {
        threshold: 'GATE_THRESH',
        ratio: 'GATE_RATIO',
        range: 'GATE_RANGE',
        knee: 'GATE_KNEE',
        level: 'GATE_LEVEL',
        mix: 'GATE_MIX',
      },
      monitorRoles: { gainReduction: 'GATE_GAINMONITOR' },
      requires: [['threshold', 'ratio'], ['threshold', 'range']],
    },
  ],
  CHORUS: [
    blockLfo('Chorus LFO', {
      rate: 'CHORUS_RATE',
      tempo: 'CHORUS_TEMPO',
      shape: 'CHORUS_LFOTYPE',
      depth: 'CHORUS_DEPTH',
      phase: 'CHORUS_LFOPHASE',
    }),
  ],
  FLANGER: [
    blockLfo('Flanger LFO', {
      rate: 'FLANGER_RATE',
      tempo: 'FLANGER_TEMPO',
      shape: 'FLANGER_LFOTYPE',
      depth: 'FLANGER_DEPTH',
      phase: 'FLANGER_LFOPHASE',
      hicut: 'FLANGER_LFOFILTER',
      quantize: 'FLANGER_LFOQUANTIZE',
    }),
  ],
  PHASER: [
    blockLfo('Phaser LFO', {
      rate: 'PHASER_RATE',
      tempo: 'PHASER_TEMPO',
      shape: 'PHASER_LFOTYPE',
      skew: 'PHASER_LFOBETA',
      depth: 'PHASER_DEPTH',
      phase: 'PHASER_LFOPHASE',
      hicut: 'PHASER_LFOLPF',
      quantize: 'PHASER_LFOQUANTIZE',
    }),
  ],
  TREMOLO: [
    {
      key: 'lfo',
      kind: 'lfo',
      mode: 'tremolo',
      title: 'Tremolo LFO',
      roles: {
        rate: 'TREMOLO_RATE',
        tempo: 'TREMOLO_TEMPO',
        shape: 'TREMOLO_LFOTYPE',
        duty: 'TREMOLO_DUTY',
        skew: 'TREMOLO_BETA',
        depth: 'TREMOLO_DEPTH',
        phase: 'TREMOLO_PHASE',
        width: 'TREMOLO_WIDTH',
        center: 'TREMOLO_CENTER',
      },
      requires: [['rate']],
      // the panner type shows width/center instead of depth
      refine: [{ has: ['width'], lacksAny: ['depth'], mode: 'panner', title: 'Panner LFO' }],
    },
  ],
  FILTER: [
    {
      key: 'response',
      kind: 'response',
      mode: 'filter',
      title: 'Filter response',
      roles: {
        freq: 'FILTER_FREQ',
        q: 'FILTER_Q',
        gain: 'FILTER_GAIN',
        order: 'FILTER_ORDER',
        lowCut: 'FILTER_LOWCUT',
        highCut: 'FILTER_HICUT',
      },
      requires: [['freq']],
    },
    {
      key: 'lfo',
      kind: 'lfo',
      mode: 'mod',
      title: 'Filter LFO',
      roles: {
        rate: 'FILTER_LFOFREQ',
        tempo: 'FILTER_TEMPO',
        shape: 'FILTER_LFOTYPE',
        duty: 'FILTER_LFODUTY',
        quantize: 'FILTER_QUANTIZE',
        run: 'FILTER_LFOENABLE',
      },
      requires: [['rate']],
    },
  ],
  WAH: [
    {
      key: 'response',
      kind: 'response',
      mode: 'wah',
      title: 'Wah response',
      roles: {
        freqStart: 'WAH_FSTART',
        freqStop: 'WAH_FSTOP',
        q: 'WAH_Q',
        control: 'WAH_CONTROL',
        taper: 'WAH_TAPER',
      },
      requires: [['freqStart', 'freqStop']],
    },
  ],
  REVERB: [
    {
      key: 'decay',
      kind: 'decay',
      title: 'Reverb decay',
      roles: { time: 'REVERB_TIME', predelay: 'REVERB_PREDELAY', earlyLevel: 'REVERB_EARLYLEVEL' },
      requires: [['time']],
    },
  ],
  DELAY: [
    {
      key: 'echo',
      kind: 'echo',
      title: 'Echo train',
      roles: {
        time: 'DELAY_TIME',
        tempo: 'DELAY_TEMPO',
        feedback: 'DELAY_FEED',
        masterFeedback: 'DELAY_MSTRFDBK',
        routing: 'DELAY_TYPE',
        timeRatio: 'DELAY_RATIO',
        timeR: 'DELAY_TIMER',
        tempoR: 'DELAY_TEMPOR',
        feedbackR: 'DELAY_FEEDR',
        spread: 'DELAY_SPREAD',
      },
      requires: [['time']],
    },
  ],
  DISTORT: [
    {
      key: 'speaker',
      kind: 'response',
      mode: 'impedance',
      title: 'Speaker impedance',
      // The AMP block's Speaker page: the cabinet's LF resonance (freq / reso / Q) and HF rolloff
      // (freq / reso / slope), plus the selected speaker model for the caption (a numeric enum; it is
      // NOT in `requires`, so a variant without it still draws the curve).
      roles: {
        lowFreq: 'DISTORT_SPKRLFREQ',
        lowReso: 'DISTORT_SPKRLFGAIN',
        lowQ: 'DISTORT_SPKRLFQ',
        highFreq: 'DISTORT_SPKRHFREQ',
        highReso: 'DISTORT_SPKRHFGAIN',
        highSlope: 'DISTORT_SPKRHFQ',
        model: 'DISTORT_SPKRMODEL',
      },
      requires: [['lowFreq', 'lowReso']],
    },
  ],
  CONTROLLERS: [controllersLfo(1), controllersLfo(2), controllersAdsr(1), controllersAdsr(2)],
  CABINET: [
    {
      key: 'cabAlign',
      kind: 'cabAlign',
      title: 'Cab alignment',
      // CABINET_ZOOM is deliberately not a role: no gen-3 device serves it as a knob or selector (a
      // float row under the 'enum' unit), so the client fits the axis to the two delays itself.
      roles: { delay1: 'CABINET_DELAY1', delay2: 'CABINET_DELAY2' },
      requires: [['delay1', 'delay2']],
    },
    {
      key: 'dynaCab',
      kind: 'dynaCab',
      title: 'DynaCab mic',
      // Slot 1's DynaCab controls: the mic's position on the cone (R) and its distance from it (Z), with
      // the selected cab and mic for the caption. The client draws a cab silhouette with the mic on it.
      roles: {
        position: 'CABINET_DYNACAB_R1',
        distance: 'CABINET_DYNACAB_Z1',
        cabType: 'CABINET_DYNACAB_TYPE1',
        mic: 'CABINET_DYNACAB_MIC1',
      },
      requires: [['position', 'distance']],
    },
    {
      // The Cab page's second column is an independent cab: its own DynaCab position / distance and names.
      // A page that serves only column 1 (or only column 2) degrades to that one slot.
      key: 'dynaCab2',
      kind: 'dynaCab',
      title: 'DynaCab mic 2',
      roles: {
        position: 'CABINET_DYNACAB_R2',
        distance: 'CABINET_DYNACAB_Z2',
        cabType: 'CABINET_DYNACAB_TYPE2',
        mic: 'CABINET_DYNACAB_MIC2',
      },
      requires: [['position', 'distance']],
    },
  ],
};

/**
 * These slots describe a static filter selected by a parameter, separate from the block's own type.
 * `keyCarrier` marks an entry that only names the slot's key: its visual is built elsewhere (the packed
 * DELAY `delayEq` bands), so the resolver's def loop must not emit it.
 */
const PAGE_FILTERS: Readonly<Record<string, { tokens: readonly string[]; visual: VisualDef; keyCarrier?: boolean }>> = {
  COMP: {
    tokens: ['graph_eq'],
    visual: {
      key: 'sidechainEq', kind: 'response', mode: 'filter', title: 'Sidechain EQ',
      roles: { filterType: 'COMP_EQTYPE', freq: 'COMP_FREQ', q: 'COMP_Q', gain: 'COMP_GAIN', lowCut: 'COMP_LOWCUT', highCut: 'COMP_HIGHCUT' },
      requires: [['filterType', 'freq']]
    }
  },
  MULTITAP: {
    tokens: ['graph3'],
    visual: {
      key: 'response', kind: 'response', mode: 'filter', title: 'Multitap EQ',
      roles: { filterType: 'MULTITAP_FILTER_TYPE', freq: 'MULTITAP_FREQ', q: 'MULTITAP_Q', gain: 'MULTITAP_GAIN', lowCut: 'MULTITAP_LOWCUT', highCut: 'MULTITAP_HIGHCUT' },
      requires: [['filterType', 'freq']]
    }
  },
  PLEX: {
    tokens: ['graph4'],
    visual: {
      key: 'response', kind: 'response', mode: 'filter', title: 'Plex filter',
      roles: { filterType: 'PLEX_FILTERTYPE', freq: 'PLEX_FILTERFREQ', q: 'PLEX_FILTERQ', gain: 'PLEX_FILTERGAIN' },
      requires: [['filterType', 'freq']]
    }
  },
  DYNDIST: {
    tokens: ['graph_filter'],
    visual: {
      key: 'response', kind: 'response', mode: 'filter', title: 'Filter response',
      roles: { filterType: 'DYNDIST_BQTYPE', freq: 'DYNDIST_FREQ', q: 'DYNDIST_Q', gain: 'DYNDIST_GAIN' },
      requires: [['filterType', 'freq']]
    }
  },
  // The key carrier only: the two peaks and the cuts of the EQ page are resolved by the packed
  // `delayEq` builder in resolveBlockVisuals (a `response` visual would drop band 2).
  DELAY: {
    tokens: ['graph_eq', 'graph3'],
    keyCarrier: true,
    visual: { key: 'delayEq', kind: 'eq', mode: 'parametric', title: 'Delay EQ', roles: {}, requires: [] }
  }
};

/**
 * Families whose layout has no slot of its own for one of its visuals: the visual is offered on the
 * first page that carries its inputs, with the token that says where it belongs. (Which families a
 * graph widget means differs per family: GATE / GEQ / FILTER / PHASER / TREMOLO keep their own rules.)
 */
const FALLBACK_SLOTS: Readonly<Record<string, { key: VisualKey; rawWidget: string }>> = {
  CHORUS: { key: 'lfo', rawWidget: 'graph_lfo' },
  COMP: { key: 'dynamics', rawWidget: 'graph_comp_studio' },
  WAH: { key: 'response', rawWidget: 'graph_filter' },
  REVERB: { key: 'decay', rawWidget: 'graph_reverb' },
  DELAY: { key: 'echo', rawWidget: 'graph_delay' },
};

function controlsOn(page: EditorLayoutPage): readonly EditorLayoutPage['rows'][number]['controls'][number][] {
  return [...page.rows.flatMap((r) => r.controls), ...(page.pageControls ?? [])];
}

/** The minimal catalog row shape the resolver needs. */
export interface VisualCatalogParam {
  readonly paramId: number;
  readonly name: string;
}

function toSet(ids: Iterable<number> | null | undefined): ReadonlySet<number> | null {
  if (ids == null) return null;
  return ids instanceof Set ? (ids as ReadonlySet<number>) : new Set(ids);
}

function refinementApplies(r: VisualRefinement, has: (role: VisualRole) => boolean): boolean {
  if (r.has && !r.has.every(has)) return false;
  if (r.lacksAny && r.lacksAny.length > 0 && r.lacksAny.every(has)) return false;
  return true;
}

/** Optional inputs of {@link resolveBlockVisuals} beyond the present set. */
export interface ResolveVisualsOptions {
  /**
   * The paramIds the block's CURRENT layout variant shows (see {@link layoutParamIds}). Every
   * (non-monitor) role must be among them, in addition to the present set: a role the variant does
   * not show is dropped, and a visual whose required roles it does not show is not offered.
   * Omitted/null = no layout (a block whose family ships none): no narrowing. A caller that knows a
   * variant only adds pages to a default one passes the union of both.
   */
  layoutParamIds?: Iterable<number> | null;
  /** Selected pages provide fixed EQ frequencies and variant-specific bands. */
  pages?: readonly EditorLayoutPage[];
  /**
   * The device's enum labels for one paramId (the served selector's value names, ordinal = index).
   * EQ band SHAPES and slope tables are protocol facts carried by those labels, so a caller that has
   * them (a server binding the catalog) passes them in; `blockVisuals()` defaults to each device's
   * own enum tables. Omitted = no shape / slope tables (ids still resolve).
   */
  enumLabels?: (paramId: number) => readonly string[] | undefined;
}

/** The shape a band's TYPE label names. Uppercased, whitespace collapsed; first matching rule wins. */
export function eqShapeForLabel(label: string | null | undefined, side?: EqSide): EqShape | null {
  const text = (label ?? '').toUpperCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;
  if (/\bTILT\b/.test(text)) return 'tilt';
  if (/\b(HIGH|HI) ?SHEL/.test(text)) return 'highshelf';
  if (/\bLOW ?SHEL/.test(text)) return 'lowshelf';
  if (/\bLOW ?CUT\b|\bHIGH ?PASS\b|\bHPF\b/.test(text)) return 'lowcut';
  if (/\b(HIGH|HI) ?CUT\b|\bLOW ?PASS\b|\bLPF\b/.test(text)) return 'highcut';
  if (/^BLOCK/.test(text)) return side === 'low' ? 'lowcut' : side === 'high' ? 'highcut' : null;
  if (/^SHEL/.test(text)) return side === 'low' ? 'lowshelf' : side === 'high' ? 'highshelf' : null;
  if (/^(PEAK|BELL)/.test(text)) return 'bell';
  return null;
}

/** The dB/oct a slope label names ("12 dB/OCT"), or null. */
export function slopeDbPerOctFromLabel(label: string | null | undefined): number | null {
  const match = /(\d+(?:\.\d+)?)\s*dB\s*\/\s*oct/i.exec(label ?? '');
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Even log-spaced band centres from 100 Hz to 6400 Hz (the graphic-EQ fallback for named bands). */
export function estimatedBandCenters(n: number): number[] {
  if (!Number.isFinite(n) || n <= 0) return [];
  if (n === 1) return [800];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.round(100 * 64 ** (i / (n - 1))));
  return out;
}

/** A band caption as the client labels it: '\n' -> ' ', whitespace collapsed and trimmed. */
function bandCaption(label: string | null | undefined): string | undefined {
  const text = (label ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : undefined;
}

/** A band's centre from its caption (see {@link graphicBandCenters}). */
interface GraphicBandCenter {
  centerHz?: number;
  centerEstimated?: true;
}

/**
 * Centres for a bank of graphic bands, from their captions: all parse → those exact frequencies; all
 * present but none parses (named bands such as "Low Mid") → even log-spaced estimates, marked
 * `centerEstimated`; otherwise each band keeps its own parse (or nothing).
 */
function graphicBandCenters(labels: readonly (string | null | undefined)[]): GraphicBandCenter[] {
  const n = labels.length;
  if (n === 0) return [];
  const parsed = labels.map((label) => labelHz(label));
  if (parsed.every((hz) => hz != null)) return parsed.map((hz) => ({ centerHz: hz }));
  const allNamed = labels.every((label) => (label ?? '').trim().length > 0);
  if (allNamed && parsed.every((hz) => hz == null)) {
    return estimatedBandCenters(n).map((hz) => ({ centerHz: hz, centerEstimated: true as const }));
  }
  return parsed.map((hz) => (hz != null ? { centerHz: hz } : {}));
}

/** Enum-label readers an EQ builder needs; each is undefined when the labels are absent or map nothing. */
interface EqLabelTools {
  typeShapes(pid: number | undefined, side?: EqSide): (EqShape | null)[] | undefined;
  slopeTable(pid: number | undefined): (number | null)[] | undefined;
  enableOf(pid: number | undefined): VisualEqEnable | undefined;
}

function eqLabelTools(enumLabels?: (paramId: number) => readonly string[] | undefined): EqLabelTools {
  const labelsOf = (pid: number | undefined): readonly string[] | undefined => (pid != null ? enumLabels?.(pid) : undefined);
  return {
    typeShapes(pid, side) {
      const labels = labelsOf(pid);
      if (!labels) return undefined;
      const shapes = labels.map((label) => eqShapeForLabel(label, side));
      return shapes.some((shape) => shape != null) ? shapes : undefined;
    },
    slopeTable(pid) {
      const labels = labelsOf(pid);
      if (!labels) return undefined;
      const table = labels.map((label) => slopeDbPerOctFromLabel(label));
      return table.some((value) => value != null) ? table : undefined;
    },
    enableOf(pid) {
      const labels = labelsOf(pid);
      if (!labels || pid == null) return undefined;
      const off: number[] = [];
      labels.forEach((label, ordinal) => {
        if (/^\s*(off|bypass(ed)?)\s*$/i.test(label)) off.push(ordinal);
      });
      return off.length > 0 ? { param: pid, off } : undefined;
    },
  };
}

/**
 * PEQ band sides are a protocol table: bands 1 and 5 own the slopes, band 3 has no shelf option and acts
 * as the pivot, which makes band 2 low and band 4 high.
 */
const PEQ_BAND_SIDE: Readonly<Record<number, EqSide | undefined>> = { 1: 'low', 2: 'low', 4: 'high', 5: 'high' };
const PEQ_BAND_SLOPE: Readonly<Record<number, string | undefined>> = { 1: 'PEQ_LOWSLOPE', 5: 'PEQ_HIGHSLOPE' };

/**
 * Resolve a family's visuals against ONE device's catalog rows for that family.
 *
 * @param params           the device's catalog rows for `family` (first row per name wins)
 * @param family           catalog family symbol, e.g. `'COMP'`
 * @param presentParamIds  optional: the paramIds present for the block (e.g. the ids a server
 *                         serves for it). Omitted/null = every catalog param counts as present.
 * @param opts             optional: the layout variant's paramIds, for per-visual narrowing, plus the
 *                         device's enum labels for the EQ shape / slope tables.
 */
export function resolveBlockVisuals(
  params: readonly VisualCatalogParam[] | undefined,
  family: string,
  presentParamIds?: Iterable<number> | null,
  opts: ResolveVisualsOptions = {},
): BlockVisual[] {
  const tools = eqLabelTools(opts.enumLabels);
  const pageFilter = PAGE_FILTERS[family];
  const defs = [...(BLOCK_VISUAL_DEFS[family] ?? [])];
  if (pageFilter && !pageFilter.keyCarrier && opts.pages?.some((p) => controlsOn(p).some((c) => c.graphKey === pageFilter.visual.key))) defs.push(pageFilter.visual);
  if (!params || params.length === 0) return [];
  const byName = new Map<string, number>();
  for (const p of params) if (!byName.has(p.name)) byName.set(p.name, p.paramId);
  const present = toSet(presentParamIds);
  const inLayout = toSet(opts.layoutParamIds);
  const out: BlockVisual[] = [];
  for (const def of defs) {
    const resolved: [VisualRole, number][] = [];
    for (const [role, symbol] of Object.entries(def.roles) as [VisualRole, string][]) {
      const id = byName.get(symbol);
      if (id != null) resolved.push([role, id]);
    }
    const roles: Partial<Record<VisualRole, number>> = {};
    for (const [role, id] of resolved) {
      if (present && !present.has(id)) continue;
      if (inLayout && !inLayout.has(id)) continue;
      roles[role] = id;
    }
    for (const [role, symbol] of Object.entries(def.monitorRoles ?? {}) as [VisualRole, string][]) {
      const id = byName.get(symbol);
      if (id != null) roles[role] = id;
    }
    const has = (role: VisualRole) => roles[role] != null;
    if (!def.requires.some((group) => group.every(has))) continue;
    let title = def.title;
    let mode = def.mode;
    const rule = def.refine?.find((r) => refinementApplies(r, has));
    if (rule) {
      title = rule.title ?? title;
      mode = rule.mode ?? mode;
    }
    out.push({ key: def.key, kind: def.kind, title, ...(mode ? { mode } : {}), roles });
  }
  if (family === 'DISTORT') out.push(...ampEqVisuals(byName, present, inLayout, opts.pages, tools));
  /** A symbol as this device's own paramId, when it resolves and passes the presence + layout filters. */
  const id = (symbol: string) => {
    const resolved = byName.get(symbol);
    return resolved != null && (!present || present.has(resolved)) && (!inLayout || inLayout.has(resolved)) ? resolved : undefined;
  };
  /** A cut band's slope id + its dB/oct table (each omitted when the layout has no slope control). */
  const cutSlope = (symbol: string): Pick<VisualEqBand, 'slope' | 'slopeDbPerOct'> => {
    const slope = id(symbol);
    if (slope == null) return {};
    const table = tools.slopeTable(slope);
    return { slope, ...(table ? { slopeDbPerOct: table } : {}) };
  };
  if (family === 'REVERB' && opts.pages?.some((p) => controlsOn(p).some((c) => c.graphKey === 'reverbEq'))) {
    const bands: VisualEqBand[] = [];
    for (const n of [1, 2]) {
      const freq = id(`REVERB_FREQ${n}`);
      const gain = id(`REVERB_GAIN${n}`);
      if (freq != null && gain != null) bands.push({ key: `peak${n}`, shape: 'bell', freq, gain, q: id(`REVERB_Q${n}`) });
    }
    const low = id('REVERB_LOWCUT');
    const high = id('REVERB_HICUT');
    if (low != null) bands.push({ key: 'lowCut', shape: 'lowcut', freq: low, q: id('REVERB_LOWQ'), ...cutSlope('REVERB_LOWSLOPE') });
    if (high != null) bands.push({ key: 'highCut', shape: 'highcut', freq: high, q: id('REVERB_HIGHQ'), ...cutSlope('REVERB_HIGHSLOPE') });
    if (bands.length) out.push({ key: 'reverbEq', kind: 'eq', title: 'Reverb EQ', mode: 'parametric', roles: {}, bands });
  }
  // DELAY: the EQ page's two peaks and its cuts, built like reverbEq (a `response` visual would drop band 2).
  // The two cuts share one filter Q (`DELAY_FILTERQ`), each with its own slope/order enum.
  if (family === 'DELAY' && opts.pages?.some((p) => controlsOn(p).some((c) => c.graphKey === 'delayEq'))) {
    const bands: VisualEqBand[] = [];
    for (const n of [1, 2]) {
      const freq = id(`DELAY_FREQ${n}`);
      const gain = id(`DELAY_GAIN${n}`);
      if (freq != null && gain != null) bands.push({ key: `peak${n}`, shape: 'bell', freq, gain, q: id(`DELAY_Q${n}`) });
    }
    const low = id('DELAY_LOCUT');
    const high = id('DELAY_HICUT');
    const filterQ = id('DELAY_FILTERQ');
    const q = filterQ != null ? { q: filterQ } : {};
    if (low != null) bands.push({ key: 'lowCut', shape: 'lowcut', freq: low, ...q, ...cutSlope('DELAY_HPF_ORDER') });
    if (high != null) bands.push({ key: 'highCut', shape: 'highcut', freq: high, ...q, ...cutSlope('DELAY_LPF_ORDER') });
    if (bands.length) out.push({ key: 'delayEq', kind: 'eq', title: 'Delay EQ', mode: 'parametric', roles: {}, bands });
  }
  // PEQ: five bands with their own freq / Q / gain / type params. A band's shape comes from its TYPE label
  // (the label lists differ per band, so the table is per band and mapped by label), and bands 1 / 5 own
  // the low / high slope enums.
  if (family === 'PEQ') {
    const bands: VisualEqBand[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const freq = id(`PEQ_FREQ${n}`);
      const gain = id(`PEQ_GAIN${n}`);
      if (freq == null || gain == null) continue;
      const type = id(`PEQ_TYPE${n}`);
      const side = PEQ_BAND_SIDE[n];
      const shapes = tools.typeShapes(type, side);
      const slopeSymbol = PEQ_BAND_SLOPE[n];
      bands.push({
        key: `band${n}`, freq, gain, q: id(`PEQ_Q${n}`),
        ...(type != null ? { type } : {}),
        ...(side ? { side } : {}),
        ...(shapes ? { shapes } : {}),
        ...(slopeSymbol ? cutSlope(slopeSymbol) : {}),
      });
    }
    if (bands.length) out.push({ key: 'eq', kind: 'eq', title: 'EQ', mode: 'parametric', roles: {}, bands });
  }
  // GEQ: the graphic bands the selected type shows (a 10-band model shows ten, a passive one three...);
  // each band's caption on the layout page names its centre ("1k", or "Low Mid" for a named band). Every
  // label in a named bank is estimated at even log spacing; Master Q scales the nominal band Q.
  if (family === 'GEQ') {
    const labels = new Map<string, string>();
    for (const page of opts.pages ?? []) {
      for (const ctl of controlsOn(page)) {
        const name = ctl.paramName ?? '';
        if (!/^GEQ_GAIN\d+$/.test(name) || ctl.crossBlock) continue;
        const caption = bandCaption(ctl.label);
        if (caption != null && !labels.has(name)) labels.set(name, caption);
      }
    }
    const bands: VisualEqBand[] = [];
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const gain = id(`GEQ_GAIN${n}`);
      if (gain == null) continue;
      const label = labels.get(`GEQ_GAIN${n}`);
      bands.push({ key: `band${n}`, gain, ...(label ? { label } : {}), shape: 'bell' });
    }
    if (bands.length) {
      const centers = graphicBandCenters(bands.map((b) => b.label));
      bands.forEach((band, i) => {
        const center = centers[i];
        if (center?.centerHz != null) band.centerHz = center.centerHz;
        if (center?.centerEstimated) band.centerEstimated = true;
      });
      const qScale = id('GEQ_MASTERQ');
      out.push({ key: 'eq', kind: 'eq', title: 'EQ', mode: 'graphic', roles: {}, bands, ...(qScale != null ? { qScale } : {}) });
    }
  }
  // FUZZ (Drive): the Graphic EQ page's ten fixed-frequency sliders are the block's own EQ, just like the
  // GEQ's ten bands. The catalog rows give the symbols; the selected layout's page labels are the centres
  // (100 … 6400 Hz), so the client draws the same curve a GEQ / PEQ gets. The EQ's on/off enum dims it.
  if (family === 'FUZZ') {
    const centers = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const page of opts.pages ?? []) {
      for (const ctl of controlsOn(page)) {
        const name = ctl.paramName ?? '';
        if (!/^FUZZ_EQ\d+$/.test(name) || ctl.crossBlock) continue;
        const hz = labelHz(ctl.label);
        if (hz != null && !centers.has(name)) centers.set(name, hz);
        const caption = bandCaption(ctl.label);
        if (caption != null && !labels.has(name)) labels.set(name, caption);
      }
    }
    const bands: VisualEqBand[] = [];
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const key = `FUZZ_EQ${n}`;
      const gain = id(key);
      if (gain == null) continue;
      const centerHz = centers.get(key);
      // A band whose layout label does not parse has no centre: the client would pin it at its default
      // and stack the curve there, so leave it out. If none parse, there is no visual at all and the
      // page keeps its faders.
      if (centerHz == null) continue;
      const label = labels.get(key);
      bands.push({ key, gain, centerHz, ...(label ? { label } : {}), shape: 'bell' });
    }
    if (bands.length) {
      const enable = tools.enableOf(id('FUZZ_EQON'));
      out.push({ key: 'eq', kind: 'eq', title: 'EQ', mode: 'graphic', roles: {}, bands, ...(enable ? { enable } : {}) });
    }
  }
  return out;
}

/** Families with at least one visual definition. */
export function visualFamilies(): string[] {
  return Object.keys(BLOCK_VISUAL_DEFS);
}

// ── layout graph slots ────────────────────────────────────────────────────

/** Where a graph slot sits, for tokens whose meaning depends on it (CONTROLLERS, FILTER). */
export interface GraphSlotContext {
  /** Name of the page the slot is on. */
  page?: string;
  /** Parameter symbols of the other controls in the same row (null for decorative ones). */
  rowParamNames?: readonly (string | null)[];
}

const MODULATION_PAGE = /^(lfo|modulation)\b/i;

/** CONTROLLERS LFO/ADSR slot → its instance (1 | 2) from the row's params, else an unambiguous page name. */
function controllersInstance(which: 'LFO' | 'ADSR', ctx: GraphSlotContext): 1 | 2 | null {
  const re = new RegExp(`^CONTROLLERS_${which}([12])`);
  for (const name of ctx.rowParamNames ?? []) {
    const m = name ? re.exec(name) : null;
    if (m) return m[1] === '1' ? 1 : 2;
  }
  const pm = ctx.page ? new RegExp(`${which}\\s*([12])\\b`, 'i').exec(ctx.page) : null;
  if (pm && !/\+/.test(ctx.page!)) return pm[1] === '1' ? 1 : 2;
  return null;
}

function familyHasVisual(family: string, key: VisualKey): boolean {
  return (BLOCK_VISUAL_DEFS[family] ?? []).some((d) => d.key === key);
}

/**
 * Normalise a layout graph slot's raw widget token to the visual key it should show, or null when
 * the slot has no visual in this library (yet). Tokens without a visual today: `graph_eq` on a
 * non-EQ family, `graph_megatap`, `graph_modifier`, `graph_rta`, `graph_eqMatch*`. `graph_peq` maps
 * to `'eq'`; a PAGE_FILTERS family maps its own EQ/filter tokens (DELAY: `graph_eq` / `graph3`).
 *
 * A key names the visual the slot is FOR, not a promise that one is served: the block's current
 * variant may lack the visual's required params (a comb-filter type has a `response` slot but no
 * frequency), and `'eq'` never has a served visual. A client treats a key without a served visual
 * as an empty slot.
 */
export function graphSlotKey(
  family: string,
  rawWidget: string | null | undefined,
  ctx: GraphSlotContext = {},
): GraphSlotKey | null {
  const tok = (rawWidget ?? '').trim().toLowerCase();
  if (!tok.startsWith('graph')) return null;
  if (tok === 'graph_peq') return 'eq';
  const pageFilter = PAGE_FILTERS[family];
  if (pageFilter?.tokens.includes(tok)) return pageFilter.visual.key;
  if (family === 'REVERB' && (tok === 'graph_eq' || tok === 'graph_reverb')) return 'reverbEq';
  if (family === 'DISTORT' && tok === 'graph4' && ctx.rowParamNames?.some((n) => n?.startsWith('DISTORT_INEQ'))) return 'inputEq';
  let key: VisualKey | null = null;
  if (tok === 'graph_comp_studio') key = 'dynamics';
  else if (tok === 'graph_lfo' || tok === 'graph_phaser' || tok === 'graph_trem') {
    if (family === 'CONTROLLERS') {
      const n = controllersInstance('LFO', ctx);
      key = n === 1 ? 'lfo1' : n === 2 ? 'lfo2' : null;
    } else key = 'lfo';
  } else if (tok === 'graph_adsr' || tok === 'graph_adsr_marker') {
    const n = family === 'CONTROLLERS' ? controllersInstance('ADSR', ctx) : null;
    key = n === 1 ? 'adsr1' : n === 2 ? 'adsr2' : null;
  } else if (tok === 'graph_filter') key = ctx.page && MODULATION_PAGE.test(ctx.page) ? 'lfo' : 'response';
  else if (tok.startsWith('graph_cab')) key = 'cabAlign';
  // The AMP's `graph4` is two different displays: the Input EQ page's EQ curve (handled above, first)
  // and the Speaker page's impedance curve. The row's params decide it (all three gen-3 devices carry
  // either `DISTORT_INEQ*` or `DISTORT_SPKR*` in that row); the page name is the fallback for a row
  // whose params the server does not name.
  else if (family === 'DISTORT' && tok === 'graph4' &&
    (ctx.rowParamNames?.some((n) => n?.startsWith('DISTORT_SPKR')) || (ctx.page != null && /^\s*speaker\s*$/i.test(ctx.page)))) key = 'speaker';
  return key && familyHasVisual(family, key) ? key : null;
}

/**
 * Stamp every graph slot of a (resolved) layout's pages with its normalised `graphKey`
 * ({@link graphSlotKey}). Copy-on-write: untouched pages/rows/controls keep their identity; slots
 * without a key are left as they are, and a slot that already carries one keeps it (stamping is
 * idempotent). A page ends up with at most one slot per key: a repeat is dropped, with the row it
 * leaves empty. Pages may each show the same visual (a block whose pages repeat the LFO); a client
 * anchors the visual at the first one in page order.
 */
/** Fixed-frequency band labels of an Amp Output EQ page ("62", "1K", "6.6k Hz", "1600"). */
const isAmpOutputEqPage = (page: EditorLayoutPage): boolean => /^\s*output\s*eq\s*$/i.test(page.name);

/** Drop the later of two graph slots that repeat a key already anchored on the same page. A slot whose
 *  `visibleIf` condition differs from the one already kept is NOT a repeat: it is the same display for
 *  another value of a controlling parameter (the Cab Align page's Zoom pair), so both survive to the
 *  client, which shows the matching one. */
function dedupeGraphSlots(page: EditorLayoutPage): EditorLayoutPage {
  const seen = new Set<string>();
  const keep = (controls: EditorLayoutPage['rows'][number]['controls']) => {
    const kept = controls.filter((c) => {
      if (c.widget !== 'graph' || !c.graphKey) return true;
      // The identity of a slot is its key PLUS its visibility condition: `cabAlign` twice with different
      // `visibleIf` is the zoom pair, `cabAlign` twice without a condition is a duplicate twin.
      const id = `${c.graphKey}|${c.visibleIf ? JSON.stringify(c.visibleIf) : ''}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return kept.length === controls.length ? controls : kept;
  };
  const rows = page.rows.flatMap((row) => {
    const controls = keep(row.controls);
    if (controls === row.controls) return [row];
    return controls.length > 0 ? [{ ...row, controls }] : []; // a row the dedupe emptied leaves no gap
  });
  const pageControls = page.pageControls ? keep(page.pageControls) : undefined;
  const changed = rows.length !== page.rows.length || rows.some((r, i) => r !== page.rows[i]) ||
    (pageControls != null && pageControls !== page.pageControls);
  return changed ? { ...page, rows, ...(pageControls ? { pageControls } : {}) } : page;
}

/** A graph slot `stampGraphKeys` adds itself: marked synthetic and keyed by the page id. */
function syntheticSlot(
  page: EditorLayoutPage,
  slot: Omit<EditorLayoutControl, 'synthetic' | 'oid'> & { graphKey: GraphSlotKey },
): EditorLayoutControl {
  return { ...slot, synthetic: true, oid: `${page.id ?? 'page'}/syn.${slot.graphKey}` };
}

export function stampGraphKeys(family: string, pages: readonly EditorLayoutPage[]): EditorLayoutPage[] {
  const stamped = pages.map((page) => {
    const stamp = (controls: EditorLayoutPage['rows'][number]['controls']) => {
      const rowParamNames = controls.map((c) => c.paramName);
      return controls.map((c) => {
        if (c.widget !== 'graph' || c.graphKey != null) return c;
        const key = graphSlotKey(family, c.rawWidget, { page: page.name, rowParamNames });
        return key ? { ...c, graphKey: key } : c;
      });
    };
    const rows = page.rows.map((row) => {
      const controls = stamp(row.controls);
      return controls.some((c, i) => c !== row.controls[i]) ? { ...row, controls } : row;
    });
    let pageControls = page.pageControls ? stamp(page.pageControls) : undefined;
    // The Amp's Output EQ page has faders but no graph slot. A fader bank also works on choices
    // that carry band names instead of frequencies.
    const hasBands = rows.some((r) => r.controls.some((c) => /^DISTORT_EQ\d+$/.test(c.paramName ?? '') && !c.crossBlock));
    if (family === 'DISTORT' && isAmpOutputEqPage(page) && hasBands &&
        ![...rows.flatMap((r) => r.controls), ...(pageControls ?? [])].some((c) => c.graphKey === 'outputEq')) {
      pageControls = [...(pageControls ?? []), syntheticSlot(page, {
        label: 'Output EQ', paramName: null, paramId: null, widget: 'graph', rawWidget: 'graph_eq', graphKey: 'outputEq',
      })];
    }
    const changed = rows.some((r, i) => r !== page.rows[i]) || pageControls?.some((c, i) => c !== page.pageControls?.[i]);
    return dedupeGraphSlots(changed ? { ...page, rows, ...(pageControls ? { pageControls } : {}) } : page);
  });
  // CABINET: the DynaCab page has no graph widget of its own (the device draws the mic on the cab in a
  // special control); give each DynaCab column its mic graphic slot where that column's controls are, so
  // the client can draw the cab with the mic on it. One slot per column (slot 1 / slot 2), independently:
  // a page that serves only one column gets only that column's slot, and a key a real graph already
  // carries is never duplicated.
  if (family === 'CABINET') {
    for (const key of ['dynaCab', 'dynaCab2'] as const) {
      const dyna = BLOCK_VISUAL_DEFS.CABINET?.find((d) => d.key === key);
      if (!dyna) continue;
      if (stamped.some((page) => controlsOn(page).some((c) => c.graphKey === key))) continue;
      const index = stamped.findIndex((page) => {
        const names = new Set(controlsOn(page).map((c) => c.paramName));
        return dyna.requires.some((group) => group.every((role) => names.has(dyna.roles[role] ?? null)));
      });
      if (index < 0) continue;
      const page = stamped[index]!;
      stamped[index] = {
        ...page,
        pageControls: [...(page.pageControls ?? []), syntheticSlot(page, {
          label: dyna.title, paramName: null, paramId: null, widget: 'graph', rawWidget: 'graph_cab', graphKey: key,
        })],
      };
    }
  }
  // Some models/variants do not have an explicit visual slot. Offer these displays on the page
  // with their inputs, without assuming page names or adding a second copy beside a real slot. Only
  // these families: another family's graph widget is a different display, not this visual's slot.
  const fallback = FALLBACK_SLOTS[family];
  if (!fallback) return stamped;
  const visual = BLOCK_VISUAL_DEFS[family]?.find((d) => d.key === fallback.key);
  if (!visual) return stamped;
  if (stamped.some((page) => controlsOn(page).some((c) => c.graphKey === visual.key))) return stamped;
  const index = stamped.findIndex((page) => {
    const names = new Set(controlsOn(page).filter((c) => c.paramId != null && !c.crossBlock).map((c) => c.paramName));
    return visual.requires.some((group) => group.every((role) => names.has(visual.roles[role] ?? null)));
  });
  if (index < 0) return stamped;
  const page = stamped[index]!;
  stamped[index] = {
    ...page,
    pageControls: [...(page.pageControls ?? []), syntheticSlot(page, {
      label: visual.title, paramName: null, paramId: null, widget: 'graph',
      rawWidget: fallback.rawWidget,
      graphKey: visual.key
    })]
  };
  return stamped;
}

/**
 * The block's own paramIds that a resolved layout's pages show (cross-block references and
 * decorative controls excluded) — the natural `presentParamIds` for {@link resolveBlockVisuals}.
 */
export function layoutParamIds(pages: readonly EditorLayoutPage[]): Set<number> {
  const out = new Set<number>();
  for (const page of pages) {
    for (const c of controlsOn(page))
      if (c.paramId != null && !c.crossBlock) out.add(c.paramId);
  }
  return out;
}


/** Amp EQ bindings are resolved from symbols; fixed frequencies come from the selected layout. */
function labelHz(label: string | null | undefined): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(k)?(?:hz)?\s*$/i.exec(label ?? '');
  if (!match) return undefined;
  const hz = Number(match[1]) * (match[2] ? 1000 : 1);
  return Number.isFinite(hz) && hz > 0 ? hz : undefined;
}

function ampEqVisuals(
  byName: ReadonlyMap<string, number>,
  present: ReadonlySet<number> | null,
  inLayout: ReadonlySet<number> | null,
  pages: readonly EditorLayoutPage[] | undefined,
  tools: EqLabelTools,
): BlockVisual[] {
  const id = (name: string): number | undefined => {
    const n = byName.get(name);
    return n != null && (!present || present.has(n)) && (!inLayout || inLayout.has(n)) ? n : undefined;
  };
  const out: BlockVisual[] = [];
  const freq = id('DISTORT_INEQFREQ'), gain = id('DISTORT_INEQGAIN');
  if (freq != null && gain != null) {
    const type = id('DISTORT_INEQTYPE');
    const shapes = tools.typeShapes(type);
    const bands: VisualEqBand[] = [{
      key: 'peak', freq, gain, q: id('DISTORT_INEQQ'),
      ...(type != null ? { type } : {}),
      ...(shapes ? { shapes } : {}),
    }];
    const low = id('DISTORT_HPFREQ'), high = id('DISTORT_HICUT');
    if (low != null) bands.push({ key: 'lowCut', freq: low, shape: 'lowcut' });
    if (high != null) bands.push({ key: 'highCut', freq: high, shape: 'highcut' });
    out.push({ key: 'inputEq', kind: 'eq', title: 'Input EQ', mode: 'parametric', roles: {}, bands });
  }
  let best: VisualEqBand[] = [];
  for (const page of pages ?? []) {
    if (!isAmpOutputEqPage(page)) continue;
    const bands: VisualEqBand[] = [];
    for (const row of page.rows) for (const ctl of row.controls) {
      if (!/^DISTORT_EQ\d+$/.test(ctl.paramName ?? '') || ctl.crossBlock) continue;
      const gain = id(ctl.paramName!);
      const label = bandCaption(ctl.label);
      if (gain != null && !bands.some((b) => b.gain === gain)) {
        bands.push({ key: ctl.paramName!, gain, ...(label ? { label } : {}), shape: 'bell' });
      }
    }
    // The faders name their frequency ("1K") or their position ("Low Mid"); named banks are estimated.
    const centers = graphicBandCenters(bands.map((b) => b.label));
    bands.forEach((band, i) => {
      const center = centers[i];
      if (center?.centerHz != null) band.centerHz = center.centerHz;
      if (center?.centerEstimated) band.centerEstimated = true;
    });
    if (bands.length > best.length) best = bands;
  }
  if (best.length) {
    const enable = tools.enableOf(id('DISTORT_EQONOFF'));
    out.push({ key: 'outputEq', kind: 'eq', title: 'Output EQ', mode: 'graphic', roles: {}, bands: best, ...(enable ? { enable } : {}) });
  }
  return out;
}