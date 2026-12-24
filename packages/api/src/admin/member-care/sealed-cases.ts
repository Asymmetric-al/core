import {
  sealedCareCasesSchema,
  startSealedCaseSchema,
  startedSealedCaseSchema,
} from "@asym/database/sealed-care";

import {
  sealedCareAnswer,
  sealedCareBody,
  sealedCareId,
  sealedCareNotFound,
} from "./sealed-care";
import { withOperation } from "../../shared/with-operation";

type WorkerRoute = { params: Promise<{ id: string }> };

export const GET = withOperation<WorkerRoute>(
  async ({ sessionClient }, context) => {
    const personnelId = sealedCareId((await context?.params)?.id);

    return personnelId === null
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "sealed-cases",
          sessionClient.rpc("sealed_care_cases", {
            p_personnel_id: personnelId,
          }),
          sealedCareCasesSchema,
          { failure: "Couldn’t load sealed cases." },
        );
  },
  { capability: "care.access" },
);

export const POST = withOperation<WorkerRoute>(
  async ({ request, sessionClient }, context) => {
    const personnelId = sealedCareId((await context?.params)?.id);

    if (personnelId === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, startSealedCaseSchema);

    return input.ok
      ? await sealedCareAnswer(
          "start-sealed-case",
          sessionClient.rpc("start_sealed_care_case", {
            p_personnel_id: personnelId,
            p_request_id: input.body.requestId,
            p_purpose: input.body.purpose,
          }),
          startedSealedCaseSchema,
          { failure: "Couldn’t start the sealed case.", status: 201 },
        )
      : input.response;
  },
  { capability: "care.access" },
);
