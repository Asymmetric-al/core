import type {
  SupportAccessBlock,
  SupportAssociationEndReason,
  SupportPerson,
  SupportPersonSaved,
} from "@asym/api/field-accounts/answer";

export const ASSOCIATED = "Associated with this support balance";
export const MAY_USE = "Can use the Support Workspace";
export const NO_ACCESS = "No workspace access";
export const NO_SIGN_IN = "This person has no sign-in yet";
export const LAST_LINE = "No balance moves. No closed history changes.";

export const END_REASONS: Record<SupportAssociationEndReason, string> = {
  no_longer_takes_part: "No longer takes part",
  recorded_in_error: "Recorded in error",
};

const BLOCKED: Record<SupportAccessBlock, string> = {
  no_login: `${NO_SIGN_IN}, so access wasn’t given.`,
  several_logins:
    "This person has more than one sign-in here, so access wasn’t given.",
  own_access: "You can’t give yourself access. Ask another finance user.",
};

export type Association = SupportPerson["associations"][number];

export function associationsOf(person: SupportPerson, observedAt: string) {
  const now = Date.parse(observedAt);

  const open = person.associations.filter(
    ({ endsAt }) => endsAt === null || Date.parse(endsAt) > now,
  );

  return {
    open: open.length > 0,
    present: open.some(({ startsAt }) => Date.parse(startsAt) <= now),
    later: open.some(({ startsAt }) => Date.parse(startsAt) > now),
    unended: open.find(({ endsAt }) => endsAt === null),
  };
}

export function savedWords(
  name: string,
  { association, access, accessProblem }: SupportPersonSaved,
  onDate: boolean,
) {
  const words: string[] = [];

  if (association === "started") {
    words.push(
      onDate
        ? `${name} will be associated with this support balance from the time you chose.`
        : `${name} is associated with this support balance.`,
    );
  } else if (association === "ended") {
    words.push(
      onDate
        ? `The association of ${name} ends at the time you chose.`
        : `The association of ${name} has ended.`,
    );
  }

  if (access === "given") {
    words.push(`${name} can use the Support Workspace.`);
  } else if (access === "withdrawn") {
    words.push(`${name} can’t use the Support Workspace any more.`);
  }

  if (accessProblem) {
    words.push(BLOCKED[accessProblem]);
  }

  return words.join(" ") || "Nothing needed to change.";
}
