import { withOperation } from "../../shared/with-operation";
import { readProcessorMoney } from "./processor-money-service";
import { answerFound, scopeOf } from "./responses";

export const GET = withOperation(
  async ({ auth, request, sessionClient }) =>
    answerFound(
      "admin.accounting.read_provider_money",
      await readProcessorMoney(
        auth,
        sessionClient,
        scopeOf(request.nextUrl.searchParams),
      ),
      "The money at your payment processor couldn’t be read. Try again.",
    ),
  { capability: "accounting.view", roleClasses: ["staff"] },
);
