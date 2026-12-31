import type { JsonBodyObject } from "../../lib/value-guards";
import { isJsonBodyArray, isJsonBodyRecord } from "../../lib/value-guards";

export const FORM_PUBLICATION_REFUSAL =
  "This page has a form that can't receive messages yet. Remove the form to publish the page, or keep the page as a draft.";

export function firstFormSection(
  version: JsonBodyObject | { layout?: readonly object[] | null } | undefined,
) {
  const index =
    isJsonBodyRecord(version) && isJsonBodyArray(version.layout)
      ? version.layout.findIndex(
          (block) => isJsonBodyRecord(block) && block.blockType === "form",
        )
      : -1;

  return index === -1 ? undefined : index;
}
