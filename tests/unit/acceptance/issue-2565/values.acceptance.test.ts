import { describe } from "vitest";

import { memoryWorld } from "../issue-2557/memory-world";
import { valueScenarios } from "./value-scenarios";

describe("#2565 the values of a column in memory", () => {
  valueScenarios(async () => await Promise.resolve(memoryWorld()));
});
