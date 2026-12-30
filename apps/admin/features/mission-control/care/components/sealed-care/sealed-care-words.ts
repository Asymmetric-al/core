import type {
  SealedCareLogItem,
  SealedCareRole,
} from "@asym/database/sealed-care";
import type { ZodType } from "zod";

export const CARE_ROLE_LABELS: Record<SealedCareRole, string> = {
  lead: "Lead",
  counselor: "Counselor",
  carer: "Carer",
};

export const CARE_ROLE_HINT =
  "A lead can add and remove people, close the case and read its log. Counselors and carers read and write notes.";

const LOG_WORDS: Record<
  SealedCareLogItem["action"],
  (person: string, careRole: string, file: string) => string
> = {
  case_started: () => "started this case",
  case_opened: () => "opened this case",
  case_opened_in_emergency: () => "opened this case with emergency access",
  entry_added: () => "added a note",
  participant_added: (person, careRole) => `added ${person}${careRole}`,
  participant_changed: (person, careRole) =>
    `changed the role of ${person}${careRole}`,
  participant_removed: (person) => `removed ${person}`,
  case_closed: () => "closed this case",
  case_reopened: () => "reopened this case",
  case_taken_over: () => "took over this case with emergency access",
  emergency_started: () => "started emergency access",
  emergency_ended: () => "ended emergency access",
  emergency_reviewed: () => "reviewed emergency access",
  intake_transferred: () => "handed over a conversation from Support",
  intake_opened: () => "opened the conversation from Support",
  intake_opened_in_emergency: () =>
    "opened the conversation from Support with emergency access",
  intake_closed: () => "closed the conversation from Support",
  intake_reopened: () => "reopened the conversation from Support",
  intake_linked: () => "started this case from the conversation",
  file_added: (person, careRole, file) => `added ${file}`,
  file_opened: (person, careRole, file) => `opened ${file}`,
  file_opened_in_emergency: (person, careRole, file) =>
    `opened ${file} with emergency access`,
};

export function logSentence(item: SealedCareLogItem): string {
  const careRole = item.care_role
    ? ` as ${CARE_ROLE_LABELS[item.care_role].toLowerCase()}`
    : "";

  const file = item.file_name ? `the file “${item.file_name}”` : "a file";

  return `${item.actor_name} ${LOG_WORDS[item.action](item.person_name ?? "somebody", careRole, file)}`;
}

export function problemIn<Input>(
  schema: ZodType<unknown, Input>,
  input: Input,
): string | null {
  const parsed = schema.safeParse(input);

  return parsed.success
    ? null
    : (parsed.error.issues[0]?.message ?? "Check what you wrote.");
}

export function sealedCaseHref(caseId: string): string {
  return `/care/cases/${caseId}`;
}

export function sealedIntakeHref(intakeId: string): string {
  return `/care/intakes/${intakeId}`;
}

export function timeLeft(expiresAt: string, now: number): string {
  const minutes = Math.ceil((Date.parse(expiresAt) - now) / 60_000);

  if (minutes <= 0) {
    return "Ended";
  }

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ")
    .concat(" left");
}
