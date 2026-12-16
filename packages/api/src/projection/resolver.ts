import { admits, reservedReceipts } from "./policy";
import { scopeSnapshot, subtract } from "./subtraction";
import {
  dataObject,
  isCallable,
  parseHumanContext,
  qualified,
  snapshotRow,
  snapshotValue,
} from "./validation";

import type { ProjectionInput, ProjectionResult } from "./types";

/** Pure synchronous policy intersection. Acquires no authority and performs no I/O. */
export function resolveProjection<
  Row extends Readonly<Record<string, unknown>>,
>(input: ProjectionInput<Row>): ProjectionResult<Row> {
  try {
    const { record: row, buildProjection } = snapshotRow(input.row);
    const auth = parseHumanContext(snapshotValue(input.auth));
    const scope = scopeSnapshot(input.scope);

    if (
      !auth ||
      !qualified({
        surface: input.surface,
        recordType: input.recordType,
        row,
        auth,
        scope,
      }) ||
      reservedReceipts.has(input.recordType)
    ) {
      return { kind: "refused" };
    }

    const { policies } = input;

    if (
      !dataObject(policies) ||
      !["surface", "recordType", "get"].every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(policies, key);

        return descriptor && "value" in descriptor;
      }) ||
      policies.surface !== input.surface ||
      policies.recordType !== input.recordType ||
      !Object.hasOwn(policies, "get") ||
      !isCallable(policies.get)
    ) {
      return { kind: "refused" };
    }

    const removed = new Set<string>();

    if (!subtract({ surface: input.surface, row, auth, scope }, removed)) {
      return { kind: "refused" };
    }

    const projection = buildProjection(
      (key) => !removed.has(key) && admits(policies, key, auth),
    );

    return { kind: "allowed", projection };
  } catch {
    return { kind: "refused" };
  }
}
