import { givingConfigDeps } from "./config-deps";
import {
  askGivingConfig,
  openGiving,
  type GivingConfigDeps,
  type GivingTarget,
} from "./config-handler";

const MOST_TOGETHER = 99;

const targetId = (target: GivingTarget) =>
  "fund_id" in target ? target.fund_id : target.missionary_id;

export async function acceptedGivingTargets(
  host: string,
  targets: readonly GivingTarget[],
  deps: GivingConfigDeps = givingConfigDeps,
): Promise<Set<string>> {
  const asked = host.trim();
  if (!asked || targets.length === 0) return new Set();
  const open = openGiving(deps);
  if (!open) return new Set();
  const takes = async (some: readonly GivingTarget[]) =>
    (await askGivingConfig(open, {
      host: asked,
      targets: some,
      surface: "website",
      sourceSiteId: null,
    })) !== null;
  if (
    targets.length > 1 &&
    targets.length <= MOST_TOGETHER &&
    (await takes(targets))
  )
    return new Set(targets.map(targetId));
  const answers = await Promise.all(targets.map((target) => takes([target])));
  return new Set(targets.filter((_, index) => answers[index]).map(targetId));
}
