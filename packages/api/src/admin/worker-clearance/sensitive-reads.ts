import { answerWith, invalid } from "./answers";
import {
  sensitiveReadsAnswerSchema,
  sensitiveReadsQuerySchema,
} from "./contract";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ request, sessionClient }) => {
    const query = request.nextUrl.searchParams;

    const page = sensitiveReadsQuerySchema.safeParse({
      category: query.get("category"),
      beforeAt: query.get("beforeAt"),
      beforeId: query.get("beforeId"),
    });

    return page.success
      ? await answerWith(
          "reads",
          sessionClient.rpc("read_sensitive_reads", {
            p_category: page.data.category,
            p_before_at: page.data.beforeAt,
            p_before_id: page.data.beforeId,
          }),
          sensitiveReadsAnswerSchema,
          { failure: "Couldn’t load who opened sensitive records." },
        )
      : invalid("Unknown page of the record.");
  },
  { roleClasses: ["staff"] },
);
