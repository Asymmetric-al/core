// @vitest-environment jsdom

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import {
  DocumentScopeProvider,
  retireDocumentScope,
} from "@asym/database/document-scope";
import { QueryProvider } from "@asym/database/providers";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, assert, expect, test, vi } from "vitest";

import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";

const GIFT_A = "00000000-0000-4000-8000-0000000000a1";
const GIFT_B = "00000000-0000-4000-8000-0000000000b2";
const TENANT = "00000000-0000-4000-8000-000000000001";

const scope = {
  userId: "00000000-0000-4000-8000-0000000000e1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-0000000000d1",
  addressPrefix: `/${TENANT}`,
};

function detailAnswer(giftId: string) {
  const base = fullContributionDetail(giftId);

  return Response.json({
    requestId: "req-retired",
    contribution: {
      ...base,
      shared: {
        ...base.shared,
        donationId: giftId,
        donorName: giftId === GIFT_A ? "Ada Early" : "Ben Later",
      },
      actionAvailability: [
        {
          actionType: "refund",
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "high",
        },
      ],
    },
  });
}

function page(donationId: string | null) {
  return (
    <>
      <DocumentScopeProvider scope={scope}>
        <QueryProvider>
          <ContributionOperationShell
            open={donationId !== null}
            onClose={vi.fn<() => void>()}
            operation={OPERATION_DEFINITIONS.refund}
            donationId={donationId}
            sourceSurface="donor_crm_record"
          />
        </QueryProvider>
      </DocumentScopeProvider>
      <Toaster theme="light" />
    </>
  );
}

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});

test("leaves no late gift message on a page whose person has changed, and raises none after it (ISM-06)", async () => {
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/actions")) {
        return await new Promise<Response>((resolve) => {
          answers.push(resolve);
        });
      }

      return detailAnswer(url.includes(GIFT_B) ? GIFT_B : GIFT_A);
    }),
  );
  const view = render(page(null));

  const send = async (giftId: string, count: number) => {
    view.rerender(page(giftId));
    await waitFor(() =>
      expect(view.getByLabelText("Amount (USD)")).not.toHaveProperty(
        "value",
        "",
      ),
    );
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Donor asked" },
    });
    fireEvent.click(view.getByRole("checkbox"));
    fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
    await waitFor(() => expect(answers).toHaveLength(count));
    view.rerender(page(null));
  };

  const reply = async (index: number) => {
    const answer = answers[index];
    assert.isDefined(answer);
    await act(async () => {
      answer(Response.json({ error: "Refused." }, { status: 422 }));
    });
  };

  await send(GIFT_A, 1);
  await reply(0);
  await expect(view.findByText(/Ada Early/)).resolves.toBeTruthy();
  await send(GIFT_B, 2);

  act(() => retireDocumentScope());
  await waitFor(() => expect(view.queryByText(/Ada Early/)).toBeNull());

  await reply(1);
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  });
  expect(toast.getToasts()).toEqual([]);
  expect(view.queryByText(/Ben Later/)).toBeNull();
}, 20_000);
