import { answerWith, bodyOf } from "./answers";
import {
  clearanceAnswerSchema,
  clearanceRoleAnswerSchema,
  clearanceRoleBodySchema,
} from "./contract";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ sessionClient }) =>
    await answerWith(
      "clearance",
      sessionClient.rpc("read_security_clearance"),
      clearanceAnswerSchema,
      { failure: "Couldn’t load who has Security Clearance." },
    ),
  { roleClasses: ["staff"] },
);

export const PUT_ROLE = withOperation(
  async ({ request, sessionClient }) => {
    const input = await bodyOf(request, clearanceRoleBodySchema);

    return input.ok
      ? await answerWith(
          "set-role",
          sessionClient.rpc("set_security_clearance_role", {
            p_role: input.body.role,
            p_holds: input.body.holds,
            p_reason: input.body.reason,
          }),
          clearanceRoleAnswerSchema,
          { failure: "Couldn’t change Security Clearance." },
        )
      : input.response;
  },
  { capability: "people.manage_members", freshProof: true },
);
