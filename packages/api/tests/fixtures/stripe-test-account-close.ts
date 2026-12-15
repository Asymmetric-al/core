import type Stripe from "stripe";
import { z } from "zod";

type AppliedConfigurations =
  Stripe.V2.Core.AccountCloseParams["applied_configurations"];

export type TestAccountCloseClient = {
  v2: {
    core: {
      accounts: {
        retrieve: (
          id: string,
        ) => Promise<{ applied_configurations: AppliedConfigurations }>;
        close: (
          id: string,
          params: Stripe.V2.Core.AccountCloseParams,
        ) => Promise<Partial<Stripe.V2.Core.Account>>;
      };
    };
  };
};

type CloseStep = "retrieve" | "close";

export const DOCUMENTED_CLOSE_REFUSAL = "stripe_loss_liable_cannot_be_deleted";

const detailText = z.string().min(1);

function isDocumentedCloseRefusal(error: unknown): boolean {
  if (!(error instanceof Object)) {
    return false;
  }

  return (
    ("code" in error && error.code === DOCUMENTED_CLOSE_REFUSAL) ||
    ("rawType" in error && error.rawType === DOCUMENTED_CLOSE_REFUSAL)
  );
}

function stripeErrorDetail(error: unknown): string {
  if (!(error instanceof Object)) {
    return "";
  }

  const fields: [string, unknown][] = [
    ["type", "type" in error ? error.type : undefined],
    ["rawType", "rawType" in error ? error.rawType : undefined],
    ["code", "code" in error ? error.code : undefined],
    ["requestId", "requestId" in error ? error.requestId : undefined],
  ];

  return fields
    .flatMap(([name, value]) => {
      const detail = detailText.safeParse(value);

      return detail.success ? [`${name}=${detail.data}`] : [];
    })
    .join(" ");
}

function stepFailure(step: CloseStep, accountId: string, error: unknown) {
  const detail = stripeErrorDetail(error);

  return new Error(
    `The ${step} step for test-mode account ${accountId} failed${detail ? `: ${detail}` : ""}`,
    { cause: error },
  );
}

export async function closeStripeTestAccount(
  client: TestAccountCloseClient,
  accountId: string,
  report: (line: string) => void,
): Promise<void> {
  let appliedConfigurations: AppliedConfigurations;

  try {
    ({ applied_configurations: appliedConfigurations } =
      await client.v2.core.accounts.retrieve(accountId));
  } catch (error) {
    throw stepFailure("retrieve", accountId, error);
  }

  try {
    await client.v2.core.accounts.close(accountId, {
      applied_configurations: appliedConfigurations,
    });
  } catch (error) {
    if (!isDocumentedCloseRefusal(error)) {
      throw stepFailure("close", accountId, error);
    }

    report(
      `Stripe refused to close test-mode account ${accountId} (${DOCUMENTED_CLOSE_REFUSAL}): close it by hand in the Stripe test dashboard.`,
    );
  }
}
