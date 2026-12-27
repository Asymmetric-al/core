import { deepFreeze } from "./freeze";

import type { Capability } from "./registry";

export const AGENT_CAPABILITIES: readonly Capability[] = deepFreeze([
  "accounting.view",
]);
