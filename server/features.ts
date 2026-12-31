import { FEATURE_IDS, type FeatureId, type Features } from "../src/online/features";

/** testers — видно только тем, у кого в базе accounts.tester. */
export type Switch = "on" | "testers" | "off";
export type Switches = Record<FeatureId, Switch>;

const isFeature = (id: string): id is FeatureId => FEATURE_IDS.some((f) => f === id);
const isSwitch = (v: string): v is Switch => v === "on" || v === "testers" || v === "off";

/** Разобрать FEATURES: «rooms=testers,quick=off». Неназванное включено. */
export function readSwitches(text: string): Switches {
  const out = Object.fromEntries(FEATURE_IDS.map((id) => [id, "on"])) as Switches;
  for (const part of text.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [id, value = ""] = part.split("=").map((p) => p.trim());
    if (!isFeature(id) || !isSwitch(value)) throw new Error(`FEATURES: не понимаю «${part}». Бывает ${FEATURE_IDS.join(", ")} и on, testers, off.`);
    out[id] = value;
  }
  return out;
}

export const featuresFor = (switches: Switches, tester: boolean): Features =>
  Object.fromEntries(FEATURE_IDS.map((id) => [id, switches[id] === "on" || (switches[id] === "testers" && tester)])) as Features;
