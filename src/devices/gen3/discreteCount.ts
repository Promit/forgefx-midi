/**
 * Discrete-ordinal classification for one gen-3 param (the second float-row-selector admission, META-68).
 *
 * The catalog's ROW cannot tell "a 0..1 toggle the device stores as an ordinal" from "a continuous 0..1
 * control": both are float rows over 0..1. Each device's discrete overlay records the LARGEST ordinal that
 * device stores for a firmware symbol (III and FM9 from their own hardware roundtrip, FM3 by family-join),
 * so a max ordinal of 1 proves the row is exactly the two states 0 and 1.
 *
 * Pure data + a lookup; browser-safe (no catalogue import at runtime beyond the committed tables).
 */
import { FM3_PARAMS_BY_FAMILY, FM3_FAMILY_JOIN_DISCRETE } from '../../gen3/fm3/index.js';
import { FM9_PARAMS_BY_FAMILY, FM9_ROUNDTRIP_DISCRETE } from '../../gen3/fm9/index.js';
import { PARAMS_BY_FAMILY as AXE3_PARAMS_BY_FAMILY, III_ROUNDTRIP_DISCRETE } from '../../gen3/axe-fx-iii/index.js';
import {
  AXE_FX_III_MODEL_ID,
} from '../../gen3/axe-fx-iii/index.js';

/** SysEx model bytes the gen-3 discrete overlays cover (VP4's discrete SET shape is undecoded). */
const FM3_MODEL_ID = 0x11;
const FM9_MODEL_ID = 0x12;

interface ParamNameRow {
  readonly name: string;
}

const CATALOGS: Readonly<Record<number, Readonly<Record<string, readonly ParamNameRow[]>>>> = {
  [AXE_FX_III_MODEL_ID]: AXE3_PARAMS_BY_FAMILY as unknown as Readonly<Record<string, readonly ParamNameRow[]>>,
  [FM3_MODEL_ID]: FM3_PARAMS_BY_FAMILY as unknown as Readonly<Record<string, readonly ParamNameRow[]>>,
  [FM9_MODEL_ID]: FM9_PARAMS_BY_FAMILY as unknown as Readonly<Record<string, readonly ParamNameRow[]>>,
};

const OVERLAYS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  [AXE_FX_III_MODEL_ID]: III_ROUNDTRIP_DISCRETE,
  [FM3_MODEL_ID]: FM3_FAMILY_JOIN_DISCRETE,
  [FM9_MODEL_ID]: FM9_ROUNDTRIP_DISCRETE,
};

/**
 * The discrete ordinal bound the `model` device stores for the param `name` of `family`, or undefined when
 * that device's overlay does not class the param discrete (or the catalog does not list the symbol in that
 * family). `1` means a two-state (0..1) ordinal row.
 */
export function discreteCount(model: number, family: string, name: string): number | undefined {
  const overlay = OVERLAYS[model];
  if (!overlay) return undefined;
  const rows = CATALOGS[model]?.[family];
  if (!rows?.some((p) => p.name === name)) return undefined;
  return Object.prototype.hasOwnProperty.call(overlay, name) ? overlay[name] : undefined;
}
