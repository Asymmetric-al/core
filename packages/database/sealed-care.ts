import { z } from "zod";

export const SEALED_CARE_STANDINGS = ["lead", "counselor", "carer"] as const;

export const SEALED_CARE_PURPOSE_LIMIT = 200;

export const SEALED_CARE_ENTRY_LIMIT = 20_000;

export const EMERGENCY_REASON_LIMIT = 1000;

export const EMERGENCY_REASON_LETTERS = 20;

export const EMERGENCY_REVIEW_NOTE_LIMIT = 1000;

const careRoleSchema = z.enum(SEALED_CARE_STANDINGS);
const moment = z.iso.datetime({ offset: true });
const requestId = z.guid("Send this again from the page.");

function writtenText(limit: number, missing: string) {
  return z
    .string(missing)
    .refine((value) => value.trim().length > 0, missing)
    .refine(
      (value) => (value.match(/./gsu)?.length ?? 0) <= limit,
      `Use at most ${limit.toLocaleString("en-US")} characters.`,
    );
}

export function emergencyReasonLetters(reason: string): number {
  return reason.normalize("NFC").match(/\p{L}/gu)?.length ?? 0;
}

export const SEALED_CARE_REVIEW_FIRST =
  "You can change who is on this case, or close it, after somebody has reviewed your emergency access.";

export const startSealedCaseSchema = z.object({
  requestId,
  purpose: writtenText(SEALED_CARE_PURPOSE_LIMIT, "Say what this case is for."),
});

export const sealedCareEntrySchema = z.object({
  requestId,
  content: writtenText(SEALED_CARE_ENTRY_LIMIT, "Write a note first."),
  correctsNo: z.int().positive().nullable().default(null),
});

export const sealedCareParticipantSchema = z.object({
  userId: z.guid("Choose a person."),
  careRole: careRoleSchema.nullable(),
});

export const sealedCareClosedSchema = z.object({ closed: z.boolean() });

export const emergencyReasonSchema = z.object({
  requestId,
  reason: writtenText(
    EMERGENCY_REASON_LIMIT,
    "Say why you need to open these records now.",
  ).refine(
    (value) => emergencyReasonLetters(value) >= EMERGENCY_REASON_LETTERS,
    "Write a full sentence, so that the people who review this understand why.",
  ),
});

export const emergencyReviewSchema = z.object({
  note: writtenText(
    EMERGENCY_REVIEW_NOTE_LIMIT,
    "Write what you found or did.",
  ),
  sawTakeOver: z.boolean().optional(),
});

const emergencySchema = z.object({ id: z.guid(), expires_at: moment });

export const startedEmergencySchema = emergencySchema.extend({
  opened: z.int().nonnegative(),
});

const standingSchema = z.enum([...SEALED_CARE_STANDINGS, "emergency"]);

export const sealedCareCasesSchema = z.object({
  cases: z.array(
    z.object({
      id: z.guid(),
      purpose: z.string(),
      created_at: moment,
      closed_at: moment.nullable(),
      standing: standingSchema,
    }),
  ),
  emergency: startedEmergencySchema.nullable(),
});

const sealedCareEntryAnswerSchema = z.object({
  id: z.guid(),
  entry_no: z.int(),
  corrects_no: z.int().nullable(),
  author_name: z.string(),
  content: z.string(),
  created_at: moment,
});

export const sealedCareCaseSchema = z.object({
  id: z.guid(),
  personnel_id: z.guid(),
  purpose: z.string(),
  created_at: moment,
  closed_at: moment.nullable(),
  standing: standingSchema,
  can_take_over: z.boolean(),
  awaits_review: z.boolean(),
  emergency: emergencySchema.nullable(),
  people: z.array(
    z.object({
      user_id: z.guid(),
      name: z.string(),
      care_role: careRoleSchema,
      joined_at: moment,
      has_access: z.boolean(),
      is_you: z.boolean(),
    }),
  ),
  emergency_people: z.array(
    z.object({ name: z.string(), expires_at: moment, is_you: z.boolean() }),
  ),
  entries: z.array(sealedCareEntryAnswerSchema),
  next_before_no: z.int().nullable(),
});

export const SEALED_CARE_ACTIONS = [
  "case_started",
  "case_opened",
  "case_opened_in_emergency",
  "entry_added",
  "participant_added",
  "participant_changed",
  "participant_removed",
  "case_closed",
  "case_reopened",
  "case_taken_over",
  "emergency_started",
  "emergency_ended",
  "emergency_reviewed",
  "intake_transferred",
  "intake_opened",
  "intake_opened_in_emergency",
  "intake_closed",
  "intake_reopened",
  "intake_linked",
  "file_added",
  "file_opened",
  "file_opened_in_emergency",
] as const;

export const sealedCareLogSchema = z.object({
  items: z.array(
    z.object({
      id: z.guid(),
      action: z.enum(SEALED_CARE_ACTIONS),
      actor_name: z.string(),
      person_name: z.string().nullable(),
      care_role: careRoleSchema.nullable(),
      file_name: z.string().nullable(),
      logged_at: moment,
    }),
  ),
  has_more: z.boolean(),
});

export const sealedCarePeopleSchema = z.object({
  people: z.array(z.object({ user_id: z.guid(), name: z.string() })),
});

export const emergencyReviewsSchema = z.object({
  reviews: z.array(
    z.object({
      id: z.guid(),
      person_name: z.string(),
      reason: z.string(),
      started_at: moment,
      ends_at: moment,
      case_id: z.guid().nullable(),
      case_purpose: z.string().nullable(),
      taken_over: z.boolean().nullable(),
    }),
  ),
});

export const startedSealedCaseSchema = z.object({ id: z.guid() });

export const sealedCareReceiverSchema = z.object({
  userId: z.guid("Choose a person."),
  receives: z.boolean(),
});

export const sealedCareReceivingSchema = z.object({
  people: z.array(
    z.object({
      user_id: z.guid(),
      name: z.string(),
      is_you: z.boolean(),
      has_access: z.boolean(),
      receives: z.boolean(),
      named_at: moment.nullable(),
      named_by_name: z.string().nullable(),
    }),
  ),
});

export const startCaseFromIntakeSchema = startSealedCaseSchema.extend({
  personnelId: z.guid("Choose who this case is about."),
});

export const sealedCareIntakesSchema = z.object({
  receives: z.boolean(),
  has_receiver: z.boolean(),
  waiting_for_receiver: z.int().nonnegative(),
  items: z.array(
    z.object({
      id: z.guid(),
      subject: z.string(),
      sender_name: z.string().nullable(),
      sender_email: z.string().nullable(),
      transferred_at: moment,
      last_arrived_at: moment,
      new_reply: z.boolean(),
      closed_at: moment.nullable(),
      personnel_id: z.guid().nullable(),
    }),
  ),
  has_more: z.boolean(),
});

export const sealedCareCaseIntakesSchema = z.object({
  items: z.array(
    z.object({
      id: z.guid(),
      subject: z.string(),
      transferred_at: moment,
      last_arrived_at: moment,
      new_reply: z.boolean(),
    }),
  ),
});

const intakeMessageSchema = z.object({
  id: z.guid(),
  message_no: z.int().positive(),
  kind: z.enum(["received", "reply", "note", "system"]),
  author_name: z.string().nullable(),
  author_email: z.string().nullable(),
  text: z.string(),
  html: z.string().nullable(),
  posted_at: moment,
  arrived_after: z.boolean(),
  was_sent: z.boolean().nullable(),
  file_count: z.int().nonnegative().nullable(),
  file_names: z.array(z.string()),
});

export const sealedCareIntakeSchema = z.object({
  id: z.guid(),
  subject: z.string(),
  sender_name: z.string().nullable(),
  sender_email: z.string().nullable(),
  request: z
    .object({
      channel: z.enum(["phone", "in_person"]),
      callback: z.string().nullable(),
      received_at: moment.nullable(),
      received_on: z.string().nullable(),
      recorded_at: moment,
    })
    .nullish(),
  transferred_at: moment,
  source: z.enum(["support", "email"]).default("support"),
  transferred_by_name: z.string().nullable(),
  closed_at: moment.nullable(),
  standing: z.enum(["receiver", ...SEALED_CARE_STANDINGS, "emergency"]),
  case: z
    .object({
      id: z.guid(),
      personnel_id: z.guid(),
      purpose: z.string(),
    })
    .nullable(),
  people: z.array(
    z.object({
      user_id: z.guid(),
      name: z.string(),
      is_you: z.boolean(),
      until: moment.nullable(),
    }),
  ),
  messages: z.array(intakeMessageSchema),
  next_before_no: z.int().nullable(),
});

export const SEALED_CARE_FILE_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
] as const;

export const SEALED_CARE_FILE_BYTES = 15 * 1024 * 1024;

export const startSealedCareFileSchema = z.object({
  contentType: z.enum(
    SEALED_CARE_FILE_TYPES,
    "Choose a PDF, a JPEG or a PNG file.",
  ),
  byteSize: z
    .int()
    .positive("This file is empty.")
    .max(SEALED_CARE_FILE_BYTES, "This file is larger than 15 MB."),
});

export const startedSealedCareFileSchema = z.object({
  fileId: z.guid(),
  uploadUrl: z.url(),
});

export const addSealedCareFileSchema = z.object({
  fileId: z.guid(),
  fileName: z
    .string()
    .transform((name) => name.replaceAll(/\p{C}/gu, "").trim())
    .pipe(
      z
        .string()
        .min(1, "This file has no name. Rename it and try again.")
        .max(
          255,
          "The name of this file is too long. Rename it and try again.",
        ),
    ),
});

export const addedSealedCareFileSchema = z.object({ file_id: z.guid() });

export const sealedCareFilesSchema = z.object({
  filesCanBeAdded: z.boolean().default(false),
  items: z.array(
    z.object({
      id: z.guid(),
      file_name: z.string(),
      content_type: z.enum(SEALED_CARE_FILE_TYPES),
      byte_size: z.int(),
      added_by_name: z.string(),
      added_at: moment,
    }),
  ),
  has_more: z.boolean(),
});

export const sealedCareEntryReceiptSchema = z.object({ entry_no: z.int() });

export const sealedCareChangeSchema = z.object({ changed: z.boolean() });

export type SealedCareCases = z.infer<typeof sealedCareCasesSchema>;

export type SealedCareCase = z.infer<typeof sealedCareCaseSchema>;

export type SealedCareEntry = z.infer<typeof sealedCareEntryAnswerSchema>;

export type SealedCareLogItem = z.infer<
  typeof sealedCareLogSchema
>["items"][number];

export type SealedCareRole = z.infer<typeof careRoleSchema>;

export type EmergencyAccess = z.infer<typeof emergencySchema>;

export type SealedCareReceiver = z.infer<
  typeof sealedCareReceivingSchema
>["people"][number];

export type SealedCareIntakes = z.infer<typeof sealedCareIntakesSchema>;

export type SealedCareIntake = z.infer<typeof sealedCareIntakeSchema>;

export type SealedCareFile = z.infer<
  typeof sealedCareFilesSchema
>["items"][number];

export type SealedCareIntakeMessage = z.infer<typeof intakeMessageSchema>;

export type EmergencyReview = z.infer<
  typeof emergencyReviewsSchema
>["reviews"][number];
