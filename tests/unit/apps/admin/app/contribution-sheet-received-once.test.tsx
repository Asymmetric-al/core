// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  installContributionTestDom,
  restoreContributionTestDom,
} from "./contribution-test-dom";
import type { ContributionTestDom } from "./contribution-test-dom";

type SheetModule =
  typeof import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet");

type DataModule =
  typeof import("../../../../../apps/admin/app/(app)/contributions/data");

const GIFT = "00000000-0000-4000-8000-0000000000e1";
const UNANSWERED = "Nobody has said what the donor received.";

let testDom: ContributionTestDom | undefined;
let Sheet: SheetModule["ContributionDetailSheet"];
let contribution: DataModule["boneyardContributionsFixture"][number];
let answered = false;

function deductibility() {
  return {
    receipt: null,
    currency: "usd",
    deductible_total: answered ? 0 : 11_400,
    is_confirmed: answered,
    lines: [
      {
        line_id: "line-1",
        line_number: 1,
        amount: 11_400,
        is_fee_cover: false,
        designation_name: "General Fund",
        override: null,
        facts: {
          line_id: "line-1",
          deductibility_policy: answered
            ? "non_deductible"
            : "fully_deductible",
          deductible_amount: answered ? 0 : 11_400,
          goods_services_fmv: null,
          quid_pro_quo: null,
          in_kind_description: null,
          is_deductible: !answered,
          source: answered ? "line" : "built_in",
          is_confirmed: answered,
        },
      },
    ],
  };
}

beforeAll(async () => {
  testDom = installContributionTestDom();
  Sheet = (
    await import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet")
  ).ContributionDetailSheet;

  const [first] = (
    await import("../../../../../apps/admin/app/(app)/contributions/data")
  ).boneyardContributionsFixture;

  assert.isDefined(first);
  contribution = first;
});

beforeEach(() => {
  answered = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) =>
      String(input instanceof Request ? input.url : input).includes(
        "/deductibility",
      )
        ? Response.json(deductibility())
        : Response.json({ error: "Not found" }, { status: 404 }),
    ),
  );
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  restoreContributionTestDom(testDom);
  testDom = undefined;
});

function sheet(posted: boolean, amountNet: number) {
  return (
    <Sheet
      contribution={{ ...contribution, amountNet }}
      onClose={() => undefined}
      deductibilityIntakeId={posted ? GIFT : null}
      postedChangeIntakeId={posted ? GIFT : null}
    />
  );
}

describe("AL-2671 A-1: the gift sheet says what the donor received once", () => {
  it("keeps one panel however often the sheet renders again (red: 1, 1, 2, 2, 3, 4 panels)", () => {
    const errors = vi.spyOn(console, "error").mockReturnValue(undefined);
    const view = render(sheet(false, 1), { wrapper: QueryProvider });
    const shown: number[] = [];

    for (const [index, posted] of [
      true,
      false,
      true,
      false,
      true,
      true,
    ].entries()) {
      view.rerender(sheet(posted, index + 2));
      shown.push(
        view.queryAllByRole("heading", { name: "What the donor received" })
          .length,
      );
    }

    expect(shown).toEqual([1, 0, 1, 0, 1, 1]);
    expect(
      errors.mock.calls.filter(([message]) =>
        String(message).includes("same key"),
      ),
    ).toEqual([]);
  });

  it("shows only the new answer after it changed (red: an older copy still says that nobody answered)", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    const view = render(sheet(true, 1), { wrapper: QueryProvider });

    await waitFor(() => {
      expect(view.getAllByText(UNANSWERED)).not.toHaveLength(0);
    });

    view.rerender(sheet(false, 2));
    view.rerender(sheet(true, 3));
    answered = true;
    await getQueryClient().invalidateQueries();
    view.rerender(sheet(true, 4));

    await waitFor(() => {
      expect(view.getAllByText(/Deductible: \$0\.00/)).toHaveLength(1);
    });
    expect(view.queryAllByText(UNANSWERED)).toEqual([]);
    expect(
      view.getAllByRole("heading", { name: "What the donor received" }),
    ).toHaveLength(1);
  });
});
