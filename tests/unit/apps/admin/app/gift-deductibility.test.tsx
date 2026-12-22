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
    is_confirmed: false,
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
        designation_name: null,
        override: null,
        facts: {
          ...facts,
          line_id: LINE_TWO,
          deductibility_policy: "fully_deductible",
          deductible_amount: 2000,
          source: "tenant",
          is_confirmed: true,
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
    expect(second.textContent).toContain("From the organization’s default");
    expect(second.textContent).not.toContain("Not confirmed");
    expect(
      panel.getByText(/A receipt already issued does not change/),
    ).toBeTruthy();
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
