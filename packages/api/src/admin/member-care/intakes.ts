import {
  sealedCareCaseIntakesSchema,
  sealedCareChangeSchema,
  sealedCareClosedSchema,
  sealedCareIntakeSchema,
  sealedCareIntakesSchema,
  sealedCareReceiverSchema,
  sealedCareReceivingSchema,
  startCaseFromIntakeSchema,
  startedSealedCaseSchema,
} from "@asym/database/sealed-care";
import { z } from "zod";

import {
  sealedCareAnswer,
  sealedCareBody,
  sealedCareId,
  sealedCareNotFound,
} from "./sealed-care";
import { withOperation } from "../../shared/with-operation";

type IdRoute = { params: Promise<{ id: string }> };

const CARE_ACCESS = { capability: "care.access" } as const;

const listPageSchema = z.object({
  closed: z.stringbool().default(false),
  before: z.iso.datetime({ offset: true }).optional(),
  intake_id: z.guid().optional(),
});

const messagePageSchema = z.object({
  before: z.coerce.number().int().positive().max(2_147_483_647).optional(),
});

async function routeId(context: IdRoute | undefined) {
  return sealedCareId((await context?.params)?.id);
}

export const GET_RECEIVING = withOperation(
  async ({ sessionClient }) =>
    await sealedCareAnswer(
      "receiving-carers",
      sessionClient.rpc("sealed_care_receiving"),
      sealedCareReceivingSchema,
      { failure: "Couldn’t load who receives conversations from Support." },
    ),
  CARE_ACCESS,
);

export const PUT_RECEIVER = withOperation(
  async ({ request, sessionClient }) => {
    const input = await sealedCareBody(request, sealedCareReceiverSchema);

    return input.ok
      ? await sealedCareAnswer(
          "set-receiving-carer",
          sessionClient.rpc("set_sealed_care_receiver", {
            p_user_id: input.body.userId,
            p_receives: input.body.receives,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t change who receives conversations." },
        )
      : input.response;
  },
  CARE_ACCESS,
);

export const GET_LIST = withOperation(async ({ request, sessionClient }) => {
  const page = listPageSchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );

  return page.success
    ? await sealedCareAnswer(
        "intakes",
        sessionClient.rpc("sealed_care_intakes", {
          p_closed: page.data.closed,
          p_before: page.data.before ?? null,
          p_before_id: page.data.intake_id ?? null,
        }),
        sealedCareIntakesSchema,
        { failure: "Couldn’t load the conversations from Support." },
      )
    : sealedCareNotFound();
}, CARE_ACCESS);

export const GET_OF_CASE = withOperation<IdRoute>(
  async ({ sessionClient }, context) => {
    const id = await routeId(context);

    return id === null
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "case-intakes",
          sessionClient.rpc("sealed_care_case_intakes", { p_case_id: id }),
          sealedCareCaseIntakesSchema,
          { failure: "Couldn’t load the conversations of this case." },
        );
  },
  CARE_ACCESS,
);

export const GET = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await routeId(context);

    const page = messagePageSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );

    return id === null || !page.success
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "intake",
          sessionClient.rpc("sealed_care_intake", {
            p_intake_id: id,
            p_before_no: page.data.before ?? null,
          }),
          sealedCareIntakeSchema,
          { failure: "Couldn’t load this conversation." },
        );
  },
  CARE_ACCESS,
);

export const PATCH = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await routeId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, sealedCareClosedSchema);

    return input.ok
      ? await sealedCareAnswer(
          "close-intake",
          sessionClient.rpc("set_sealed_care_intake_closed", {
            p_intake_id: id,
            p_closed: input.body.closed,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t change this conversation." },
        )
      : input.response;
  },
  CARE_ACCESS,
);

export const POST_CASE = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await routeId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, startCaseFromIntakeSchema);

    return input.ok
      ? await sealedCareAnswer(
          "start-case-from-intake",
          sessionClient.rpc("start_sealed_care_case_from_intake", {
            p_intake_id: id,
            p_personnel_id: input.body.personnelId,
            p_request_id: input.body.requestId,
            p_purpose: input.body.purpose,
          }),
          startedSealedCaseSchema,
          { failure: "Couldn’t start the sealed case.", status: 201 },
        )
      : input.response;
  },
  CARE_ACCESS,
);
