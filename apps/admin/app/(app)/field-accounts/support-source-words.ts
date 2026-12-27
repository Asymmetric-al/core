import type {
  SupportSource,
  SupportSourceFund,
} from "@asym/api/field-accounts/support-source-answer";

const NAMES_SHOWN = 3;

export const NOT_COUNTED_YET =
  "Nothing is counted yet. This decides what will count once Field Accounts start.";

export function namesInWords(names: readonly string[]) {
  if (names.length <= NAMES_SHOWN) {
    return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
  }

  const first = names.slice(0, NAMES_SHOWN - 1).join(", ");

  return `${first} and ${names.length - NAMES_SHOWN + 1} more`;
}

export function kindInWords({ kind, missionaryName, isOpen }: SupportSource) {
  if (kind === "missionary") {
    return isOpen ? "Missionary" : "Missionary, archived";
  }

  const fund = missionaryName ? `Fund of ${missionaryName}` : "Fund";

  return isOpen ? fund : `${fund}, closed`;
}

export function placeInWords(
  { countsFor }: Pick<SupportSourceFund, "countsFor">,
  supportAssignmentId: string,
) {
  if (!countsFor) {
    return "";
  }

  return countsFor.supportAssignmentId === supportAssignmentId
    ? ", counts here already"
    : `, counts for ${countsFor.label}`;
}
