import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { DataToolsString } from "./copy-rules";

export const DATA_TOOLS_STRINGS: readonly DataToolsString[] = Object.values(
  OUTCOMES,
).flatMap(({ reason, nextStep }) => [{ text: reason }, { text: nextStep }]);
