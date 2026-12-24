import {
  sealedCareCaseSchema,
  sealedCareChangeSchema,
  sealedCareClosedSchema,
  sealedCareEntryReceiptSchema,
  sealedCareEntrySchema,
  sealedCareLogSchema,
  sealedCareParticipantSchema,
  sealedCarePeopleSchema,
} from "@asym/database/sealed-care";
import { z } from "zod";

import {
  sealedCareAnswer,
  sealedCareBody,
  sealedCareId,
  sealedCareNotFound,
} from "./sealed-care";
import { withOperation } from "../../shared/with-operation";

type CaseRoute = { params: Promise<{ id: string }> };

const CARE_ACCESS = { capability: "care.access" } as const;

const pageSchema = z.object({
  before: z.coerce.number().int().positive().max(2_147_483_647).optional(),
});

const logPageSchema = z.union([
  z.object({ before: z.iso.datetime({ offset: true }), id: z.guid() }),
  z.object({
    before: z.undefined().optional(),
    id: z.undefined().optional(),
  }),
]);

async function caseId(context: CaseRoute | undefined) {
  return sealedCareId((await context?.params)?.id);
}

export const GET = withOperation<CaseRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await caseId(context);

    const page = pageSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );

    return id === null || !page.success
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "sealed-case",
          sessionClient.rpc("sealed_care_case", {
            p_case_id: id,
            p_before_no: page.data.before ?? null,
          }),
          sealedCareCaseSchema,
          { failure: "Couldn’t load this case." },
        );
  },
  CARE_ACCESS,
);

export const PATCH = withOperation<CaseRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await caseId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, sealedCareClosedSchema);

    return input.ok
      ? await sealedCareAnswer(
          "close-sealed-case",
          sessionClient.rpc("set_sealed_care_case_closed", {
            p_case_id: id,
            p_closed: input.body.closed,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t change this case." },
        )
      : input.response;
  },
  CARE_ACCESS,
);

export const POST_ENTRY = withOperation<CaseRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await caseId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, sealedCareEntrySchema);

    return input.ok
      ? await sealedCareAnswer(
          "add-sealed-entry",
          sessionClient.rpc("add_sealed_care_entry", {
            p_case_id: id,
            p_request_id: input.body.requestId,
            p_content: input.body.content,
            p_corrects_no: input.body.correctsNo,
          }),
          sealedCareEntryReceiptSchema,
          { failure: "Couldn’t save the note.", status: 201 },
        )
      : input.response;
  },
  CARE_ACCESS,
);

export const GET_PEOPLE = withOperation<CaseRoute>(
  async ({ sessionClient }, context) => {
    const id = await caseId(context);

    return id === null
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "sealed-people",
          sessionClient.rpc("sealed_care_people", { p_case_id: id }),
          sealedCarePeopleSchema,
          { failure: "Couldn’t load the people you can add." },
        );
  },
  CARE_ACCESS,
);

export const PUT_PERSON = withOperation<CaseRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await caseId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, sealedCareParticipantSchema);

    return input.ok
      ? await sealedCareAnswer(
          "set-sealed-person",
          sessionClient.rpc("set_sealed_care_participant", {
            p_case_id: id,
            p_user_id: input.body.userId,
            p_care_role: input.body.careRole,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t change who can see this case." },
        )
      : input.response;
  },
  CARE_ACCESS,
);

export const GET_LOG = withOperation<CaseRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await caseId(context);

    const page = logPageSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );

    return id === null || !page.success
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "sealed-log",
          sessionClient.rpc("sealed_care_case_log", {
            p_case_id: id,
            p_before: page.data.before ?? null,
            p_before_id: page.data.id ?? null,
          }),
          sealedCareLogSchema,
          { failure: "Couldn’t load the log of this case." },
        );
  },
  CARE_ACCESS,
);

export const POST_TAKE_OVER = withOperation<CaseRoute>(
  async ({ sessionClient }, context) => {
    const id = await caseId(context);

    return id === null
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "take-over-sealed-case",
          sessionClient.rpc("take_over_sealed_care_case", { p_case_id: id }),
          sealedCareChangeSchema,
          { failure: "Couldn’t take over this case." },
        );
  },
  CARE_ACCESS,
);
