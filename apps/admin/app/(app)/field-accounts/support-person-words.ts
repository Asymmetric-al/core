import type {
  SupportAccessBlock,
  SupportAssociationEndReason,
  SupportPerson,
  SupportPersonSaved,
} from "@asym/api/field-accounts/answer";

export const ASSOCIATED = "Associated with this support balance";
export const MAY_USE = "Can use the Support Workspace";
export const NO_ACCESS = "No workspace access";

export const NO_SIGN_IN =
  "This person has no sign-in yet. An administrator can give them one from Workers. You can associate them now and give access later.";

export const LAST_LINE = "No balance moves. No closed history changes.";

export const END_REASONS: Record<SupportAssociationEndReason, string> = {
  no_longer_takes_part: "No longer takes part",
  recorded_in_error: "Recorded in error",
};

const BLOCKED: Record<SupportAccessBlock, string> = {
  no_login:
    "This person has no active missionary sign-in here, so access wasn’t given.",
  several_logins:
    "This person has more than one missionary sign-in here, so access wasn’t given. Ask an administrator to revoke the one they don’t use in Members, then give access.",
  own_access: "You can’t give yourself access. Ask another finance user.",
};

export type ObservedPerson = SupportPerson & { observedAt: string };

export type Association = SupportPerson["associations"][number];

export function associationsOf(person: SupportPerson, observedAt: string) {
  const now = Date.parse(observedAt);

  const open = person.associations.filter(
    ({ startsAt, endsAt }) =>
      endsAt === null ||
      (Date.parse(endsAt) > now && Date.parse(endsAt) > Date.parse(startsAt)),
  );

  return {
    open,
    present: open.some(({ startsAt }) => Date.parse(startsAt) <= now),
    later: open.some(({ startsAt }) => Date.parse(startsAt) > now),
    unended: open.some(({ endsAt }) => endsAt === null),
  };
}

export type SavedTime = "now" | "chosen" | "never" | "recorded";

export function endTime(
  start: number,
  observedAt: string,
  endsAt?: Date,
): SavedTime {
  if (endsAt) {
    return endsAt.getTime() === start ? "never" : "chosen";
  }

  return start < Date.parse(observedAt) ? "now" : "recorded";
}

const ENDED: Record<SavedTime, (name: string) => string> = {
  recorded: (name) => `The end of ${name}’s association was recorded.`,
  now: (name) => `The association of ${name} has ended.`,
  chosen: (name) => `The association of ${name} ends at the time you chose.`,
  never: (name) => `The planned association of ${name} won’t start.`,
};

export function savedWords(
  name: string,
  { outcome, association, access, accessProblem }: SupportPersonSaved,
  time: SavedTime,
) {
  if (outcome === "exact_replay") {
    const previous =
      access === "blocked"
        ? `Your earlier request recorded the association for ${name} without granting workspace access.`
        : `Your earlier request for ${name} was recorded.`;

    return `${previous} Check the latest People & access list for current details.`;
  }

  const words: string[] = [];

  if (association === "started") {
    words.push(
      time === "chosen"
        ? `${name} will be associated with this support balance from the time you chose.`
        : `${name} is associated with this support balance.`,
    );
  } else if (association === "ended") {
    words.push(ENDED[time](name));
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
