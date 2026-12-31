// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { DeductibilityAnswer } from "@asym/api/receipts/deductibility";
import type { GiftDeductibilityView } from "@asym/api/receipts/deductibility-answers";

import { fullContributionDetail } from "./contribution-detail-fixture";
import { invalidateContributionOperationQueries } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const DONATION = "00000000-0000-4000-8000-0000000000e1";
const LINE_ONE = "00000000-0000-4000-8000-0000000000d1";
const LINE_TWO = "00000000-0000-4000-8000-0000000000d2";
const READ_URL = `/api/admin/contributions/${DONATION}/deductibility`;
const WRITE_URL = "/api/admin/contributions/deductibility";

const DINNER = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 5000,
  quid_pro_quo: "A dinner",
} as const;

const RECEIPT = {
  receipt_number: 1042,
  version: 2,
  issued_at: "2026-12-20T15:04:05.123456+00:00",
  total_amount: 11_050,
  deductible_amount: 6050,
  uses_answers: true,
  is_before_current_answer: false,
  leaves_out_an_answer: false,
};

function view(override: DeductibilityAnswer | null): GiftDeductibilityView {
  const facts = {
    in_kind_description: null,
    goods_services_fmv: null,
    quid_pro_quo: null,
    is_deductible: true,
  };

  return {
    currency: "usd",
    deductible_total: override ? 12_050 : 17_050,
    is_confirmed: override !== null,
    lines: [
      {
        line_id: LINE_ONE,
        line_number: 1,
        amount: 15_050,
        is_fee_cover: false,
        designation_name: "Banquet",
        override,
        facts: override
          ? {
              ...facts,
              ...DINNER,
              line_id: LINE_ONE,
              deductible_amount: 10_050,
              source: "line",
              is_confirmed: true,
            }
          : {
              ...facts,
              line_id: LINE_ONE,
              deductibility_policy: "fully_deductible",
              deductible_amount: 15_050,
              source: "built_in",
              is_confirmed: false,
            },
      },
      {
        line_id: LINE_TWO,
        line_number: 2,
        amount: 2000,
        is_fee_cover: true,
        designation_name: "Processing Fee Fund",
        override: null,
        facts: {
          ...facts,
          line_id: LINE_TWO,
          deductibility_policy: "fully_deductible",
          deductible_amount: 2000,
          source: "fee_cover",
          is_confirmed: override !== null,
        },
      },
    ],
  };
}

function stub({
  read,
  write,
  may = true,
}: {
  read: () => Response;
  write?: () => Response;
  may?: boolean;
}) {
  const reads: string[] = [];
  const writes: { url: string; body: unknown }[] = [];

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "GET") {
      writes.push({ url, body: JSON.parse(z.string().parse(init?.body)) });
      assert.exists(write);

      return write();
    }

    if (url === READ_URL) {
      reads.push(url);

      return read();
    }

    return Response.json({
      requestId: "req",
      contribution: {
        ...fullContributionDetail(DONATION),
        canSetDeductibility: may,
      },
    });
  });

  render(
    <QueryProvider>
      <ContributionDetailOverlay
        donationId={DONATION}
        sourceSurface="contribution_hub"
        onClose={vi.fn<() => void>()}
      />
    </QueryProvider>,
  );

  return { reads, writes };
}

const region = () =>
  screen.findByRole("region", { name: "What the donor received" });

function type(dialog: HTMLElement, label: string, value: string) {
  fireEvent.change(within(dialog).getByLabelText(label), {
    target: { value },
  });
}

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("AL-575: what the donor received, on a gift", () => {
  it("shows each line's answer, where it comes from, and that nobody has confirmed a default", async () => {
    stub({ read: () => Response.json(view(null)) });
    const panel = within(await region());
    const [first, second] = await panel.findAllByRole("listitem");
    assert.isDefined(first);
    assert.isDefined(second);
    expect(first.textContent).toContain("Banquet");
    expect(first.textContent).toContain("Not confirmed");
    expect(first.textContent).toContain(
      "Nobody has said what the donor received.",
    );
    expect(first.textContent).toContain("Counted as fully deductible for now.");
    expect(first.textContent).not.toContain("Nothing in return");
    expect(first.textContent).toContain("$150.50");
    expect(second.textContent).toContain("Processing fee");
    expect(second.textContent).toContain("Follows the rest of the gift.");
    expect(second.textContent).toContain("Not confirmed");
  });

  it("says what new receipts do with the answers, and that refunds and corrections are not counted", async () => {
    stub({ read: () => Response.json(view(null)) });
    const panel = within(await region());
    await panel.findByText("Banquet");
    expect(
      panel.getByText(
        "New receipts use these answers for the tax-deductible amount and say what the donor received. A receipt already issued doesn’t change.",
      ),
    ).toBeTruthy();
    expect(
      panel.getByText(
        "These amounts are for the gift as first given. Refunds and corrections are not counted.",
      ),
    ).toBeTruthy();
    expect(
      panel.getByText("Deductible total of the original gift").parentElement
        ?.textContent,
    ).toContain("$170.50");
    expect(panel.queryByText("Deductible total")).toBeNull();
    expect(panel.queryByText(/Kept for later receipts/)).toBeNull();
  });

  it("shows what the current receipt states", async () => {
    stub({
      read: () => Response.json({ ...view(DINNER), receipt: RECEIPT }),
    });
    const panel = within(await region());
    await panel.findByText("Receipt 1042, version 2");
    expect(panel.getByText("Issued Dec 20, 2026")).toBeTruthy();
    expect(
      panel.getByText("Receipt total").parentElement?.textContent,
    ).toContain("$110.50");
    expect(
      panel.getByText("Tax-deductible on the receipt").parentElement
        ?.textContent,
    ).toContain("$60.50");
    expect(panel.queryByText(/differs from the current one/)).toBeNull();
    expect(panel.queryByText(/does not fully apply/)).toBeNull();
    expect(panel.queryByText(/doesn’t use these answers/)).toBeNull();
  });

  it("says when the receipt uses an answer that differs from the current one", async () => {
    stub({
      read: () =>
        Response.json({
          ...view(DINNER),
          receipt: { ...RECEIPT, is_before_current_answer: true },
        }),
    });
    const panel = within(await region());
    await expect(
      panel.findByText(
        "This receipt uses an answer that differs from the current one. A new version after a refund keeps the answer it was issued with.",
      ),
    ).resolves.toBeTruthy();
  });

  it("says that a waiting receipt is not issued yet and needs the answer, and shows it as issued after the answer", async () => {
    let isWaiting = true;

    const { writes } = stub({
      read: () =>
        Response.json({
          ...view(isWaiting ? null : DINNER),
          receipt: {
            ...RECEIPT,
            is_waiting: isWaiting,
            states_answers: !isWaiting,
            is_before_current_answer: isWaiting,
          },
        }),
      write: () => {
        isWaiting = false;

        return Response.json({ answer: DINNER, requestId: "req" });
      },
    });

    const panel = within(await region());
    await panel.findByText(/This receipt waits for your answer/);
    expect(panel.getByText("Not issued yet")).toBeTruthy();
    expect(panel.queryByText("Tax-deductible on the receipt")).toBeNull();
    expect(panel.queryByText(/differs from the current one/)).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Change: Banquet" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Nothing in return" }),
    );
    type(dialog, "Reason", "Checked with the donor");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save answer" }),
    );
    await panel.findByText("Issued Dec 20, 2026");
    expect(writes).toHaveLength(1);
    expect(panel.queryByText(/waits for your answer/)).toBeNull();
    expect(panel.getByText("Tax-deductible on the receipt")).toBeTruthy();
  });

  it.each([
    [
      "a large gift with an open line",
      { total_amount: 25_000 },
      null,
      "This receipt waits for your answer. A gift of $250 or more needs a receipt that says what the donor received. Answer each line marked “Not confirmed”, and the receipt is made by itself.",
    ],
    [
      "a small gift with an open line",
      { total_amount: 24_999, leaves_out_an_answer: true },
      null,
      "This receipt waits for your answer. Answer each line marked “Not confirmed”, and the receipt is made by itself.",
    ],
    [
      "answered lines that were changed before posting",
      { leaves_out_an_answer: true },
      DINNER,
      "The gift’s lines were changed before posting. Open each answer, check it and save it again. If the donor received one thing for the whole gift, put it on one line and answer the other lines “Nothing in return”. If a line is not deductible or is an item, do not change its answer to release the receipt: Core cannot work this receipt out yet, so it keeps waiting.",
    ],
    [
      "an answer the receipt has not taken yet",
      { leaves_out_an_answer: false },
      DINNER,
      "Every line has an answer, but this receipt has not taken it yet. A fund’s answer is taken within 30 minutes. If the receipt still waits after that, the gift was moved to another fund: choose Change and save the answer on the line.",
    ],
  ])("says what to do about %s", async (_name, receipt, answer, text) => {
    stub({
      read: () =>
        Response.json({
          ...view(answer),
          receipt: {
            ...RECEIPT,
            is_waiting: true,
            states_answers: false,
            ...receipt,
          },
        }),
    });
    const panel = within(await region());
    await expect(panel.findByText(text)).resolves.toBeTruthy();
  });

  it("says when the receipt is from before receipts said what the donor received", async () => {
    stub({
      read: () =>
        Response.json({
          ...view(DINNER),
          receipt: { ...RECEIPT, is_waiting: false, states_answers: false },
        }),
    });
    const panel = within(await region());
    await expect(
      panel.findByText(
        "This receipt doesn’t say what the donor received. Its later versions won’t either.",
      ),
    ).resolves.toBeTruthy();
  });

  it("says when an answer for one line does not fully apply to the receipt", async () => {
    stub({
      read: () =>
        Response.json({
          ...view(DINNER),
          receipt: { ...RECEIPT, leaves_out_an_answer: true },
        }),
    });
    const panel = within(await region());
    await expect(
      panel.findByText(
        "An answer given for one line of this gift does not fully apply to this receipt, because the line was changed before posting.",
      ),
    ).resolves.toBeTruthy();
  });

  it("shows the next version of the receipt after the gift's shared refresh", async () => {
    let version = 1;

    stub({
      read: () =>
        Response.json({ ...view(DINNER), receipt: { ...RECEIPT, version } }),
    });
    const panel = within(await region());
    await panel.findByText("Receipt 1042, version 1");
    version = 2;
    await invalidateContributionOperationQueries(getQueryClient());
    await expect(
      panel.findByText("Receipt 1042, version 2"),
    ).resolves.toBeTruthy();
  });

  it("lets the shared refresh succeed for a gift without lines, and fail when the answers cannot be read", async () => {
    let status = 404;

    const { reads } = stub({
      read: () => Response.json({ error: "Not read" }, { status }),
    });

    const refresh = () =>
      invalidateContributionOperationQueries(getQueryClient(), {
        throwOnError: true,
      });

    await waitFor(() => expect(reads).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "What the donor received" }),
      ).toBeNull(),
    );
    await expect(refresh()).resolves.toBeUndefined();
    expect(reads).toHaveLength(2);
    status = 500;
    await expect(refresh()).rejects.toThrow("Not read");
  });

  it("says when the receipt was issued without the answers, and when there is no receipt", async () => {
    stub({
      read: () =>
        Response.json({
          ...view(DINNER),
          receipt: { ...RECEIPT, uses_answers: false },
        }),
    });
    await expect(
      within(await region()).findByText(
        "This receipt doesn’t use these answers. Its later versions won’t either.",
      ),
    ).resolves.toBeTruthy();
    cleanup();
    getQueryClient().clear();
    stub({ read: () => Response.json({ ...view(DINNER), receipt: null }) });
    const panel = within(await region());
    await expect(
      panel.findByText("This gift has no receipt yet."),
    ).resolves.toBeTruthy();
    expect(panel.queryByText("Receipt total")).toBeNull();
  });

  it("explains a covered fee by the gift it follows, and never as something received", async () => {
    const answered = view(DINNER);
    stub({ read: () => Response.json(answered) });
    const panel = within(await region());
    const [, fee] = await panel.findAllByRole("listitem");
    expect(fee?.textContent).toContain("Counted as deductible with the gift.");
    expect(fee?.textContent).toContain("Deductible: $20.00.");
    expect(fee?.textContent).not.toContain("Nothing in return");
    expect(fee?.textContent).not.toContain("Not confirmed");
  });

  it("says that a covered fee is not deductible when nothing else in the gift is", async () => {
    const answered = view(DINNER);

    stub({
      read: () =>
        Response.json({
          ...answered,
          lines: answered.lines.map((line) =>
            line.is_fee_cover
              ? {
                  ...line,
                  facts: {
                    ...line.facts,
                    deductibility_policy: "non_deductible",
                    deductible_amount: 0,
                    is_deductible: false,
                  },
                }
              : line,
          ),
        }),
    });
    const panel = within(await region());
    const [, fee] = await panel.findAllByRole("listitem");
    expect(fee?.textContent).toContain(
      "Not deductible, because nothing else in this gift is.",
    );
  });

  it("says where the value is counted when a second line goes to the same fund", async () => {
    const answered = view(DINNER);
    const [line] = answered.lines;
    assert.isDefined(line);
    const facts = { ...line.facts, source: "fund" as const };

    stub({
      read: () =>
        Response.json({
          ...answered,
          lines: [
            { ...line, override: null, facts },
            {
              ...line,
              line_id: LINE_TWO,
              line_number: 2,
              override: null,
              facts: { ...facts, line_id: LINE_TWO, goods_services_fmv: 0 },
            },
          ],
        }),
    });
    const panel = within(await region());
    const [first, second] = await panel.findAllByRole("listitem");
    expect(first?.textContent).toContain("A dinner, worth $50.00");
    expect(second?.textContent).toContain(
      "A dinner. Its value is counted on another line of this gift.",
    );
    expect(second?.textContent).not.toContain("$0.00");
  });

  it("records goods or services for one line in whole cents with a reason, then shows what is stored", async () => {
    let stored: DeductibilityAnswer | null = null;

    const { writes } = stub({
      read: () => Response.json(view(stored)),
      write: () => {
        stored = DINNER;

        return Response.json({ answer: DINNER, requestId: "req" });
      },
    });

    const panel = within(await region());
    fireEvent.click(
      await panel.findByRole("button", { name: "Change: Banquet" }),
    );
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "Save answer" });

    fireEvent.click(save);
    expect(within(dialog).getByText("Choose an answer.")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Goods or services" }),
    );
    fireEvent.click(save);
    expect(within(dialog).getByText(/Describe what was received/)).toBeTruthy();
    expect(within(dialog).getByText(/Enter a value above zero/)).toBeTruthy();
    expect(within(dialog).getByText(/Give a reason/)).toBeTruthy();
    expect(writes).toEqual([]);

    type(dialog, "Description", " A dinner ");
    type(dialog, "Fair market value (USD)", "50");
    type(dialog, "Reason", " Came to the banquet ");
    fireEvent.click(save);

    await panel.findByText(/A dinner, worth \$50\.00/);
    expect(writes).toEqual([
      {
        url: WRITE_URL,
        body: {
          lineId: LINE_ONE,
          answer: DINNER,
          reason: "Came to the banquet",
        },
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save answer" })).toBeNull(),
    );
  });

  it("can take a line's own answer away again", async () => {
    const { writes } = stub({
      read: () => Response.json(view(DINNER)),
      write: () => Response.json({ answer: null, requestId: "req" }),
    });

    const panel = within(await region());
    fireEvent.click(
      await panel.findByRole("button", { name: "Change: Banquet" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getByRole("radio", { name: "Goods or services" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "No answer for this line" }),
    );
    type(dialog, "Reason", "Entered on the wrong gift");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save answer" }),
    );
    await waitFor(() =>
      expect(writes).toEqual([
        {
          url: WRITE_URL,
          body: {
            lineId: LINE_ONE,
            answer: null,
            reason: "Entered on the wrong gift",
          },
        },
      ]),
    );
  });

  it("keeps the dialog and says why when the save is refused", async () => {
    stub({
      read: () => Response.json(view(null)),
      write: () =>
        Response.json(
          { error: "Someone changed this at the same time." },
          { status: 409 },
        ),
    });
    const panel = within(await region());
    fireEvent.click(
      await panel.findByRole("button", { name: "Change: Banquet" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Nothing in return" }),
    );
    type(dialog, "Reason", "Checked with the donor");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save answer" }),
    );
    await expect(
      within(dialog).findByText("Someone changed this at the same time."),
    ).resolves.toBeTruthy();
  });

  it("offers a retry when the answers cannot be read", async () => {
    let broken = true;

    stub({
      read: () =>
        broken
          ? Response.json(
              { error: "The answers couldn’t be read." },
              { status: 500 },
            )
          : Response.json(view(null)),
    });
    const panel = within(await region());
    const retry = await panel.findByRole("button", { name: "Try again" });
    broken = false;
    fireEvent.click(retry);
    await expect(panel.findByText("Banquet")).resolves.toBeTruthy();
  });

  it("asks nothing and shows nothing for staff who may not set it, and for a gift without lines", async () => {
    const { reads } = stub({
      read: () => Response.json(view(null)),
      may: false,
    });

    await screen.findByRole("heading", { name: "Designations" });
    expect(reads).toEqual([]);
    expect(
      screen.queryByRole("region", { name: "What the donor received" }),
    ).toBeNull();
    cleanup();
    getQueryClient().clear();

    const none = stub({
      read: () => Response.json({ error: "Not found" }, { status: 404 }),
    });

    await waitFor(() => expect(none.reads.length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "What the donor received" }),
      ).toBeNull(),
    );
  });
});
