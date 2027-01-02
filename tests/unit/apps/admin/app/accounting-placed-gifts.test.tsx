// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DonorTermsSection } from "../../../../../apps/admin/app/(app)/accounting/donor-terms";
import { kindWords } from "../../../../../apps/admin/app/(app)/accounting/restrictions-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  PLACED_GIFTS_CHANGED,
  PLACED_GIFTS_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/placed-gifts-answer";
import type {
  PlacedFund,
  PlacedGift,
  PlacedGifts,
} from "../../../../../packages/api/src/admin/accounting/placed-gifts-answer";
import type { TermsDecision } from "../../../../../packages/api/src/admin/accounting/terms-answer";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const RELIEF = "f1000000-0000-4000-8000-000000000002";
const PROGRAM = "f2000000-0000-4000-8000-000000000003";
const ROUTE = "/api/admin/accounting/terms/placed";
const REASON = "The donor asked for this by e-mail.";

const HIDDEN_REASON =
  "A reason is saved. It isn’t shown here, because it could name a missionary.";

const keyOf = (place: number, prefix = "") =>
  `${prefix}line:${String(place).padStart(8, "0")}-0000-4000-8000-000000000000`;

const relief: PlacedFund = {
  fundId: RELIEF,
  fundName: "Relief",
  fundState: "open",
  towardMissionaries: false,
  toDecide: 2,
  waiting: [{ currency: "usd", gifts: 2, amount: 6500 }],
  decided: 0,
};

const giftAt = (
  place: number,
  extra: Partial<PlacedGift> = {},
): PlacedGift => ({
  termsKey: keyOf(place),
  contributionId: `c0000000-0000-4000-8000-${String(place).padStart(12, "0")}`,
  giftDate: `2026-09-${String(place).padStart(2, "0")}`,
  amount: 4000,
  giftAmount: 10_000,
  currency: "usd",
  placed: "changed_in_review",
  waiting: true,
  inBooks: false,
  donorLinesKind: "given",
  donorLines: [
    {
      fundName: "General Fund",
      towardMissionary: false,
      isFeeCover: false,
      amount: 10_000,
      words: "Where it’s needed most\n<b>Thank you</b>",
      wordsState: "shown",
    },
  ],
  steps: [
    {
      step: "changed",
      at: "2026-09-11T10:00:00Z",
      byName: "Ada Staff",
      reason: null,
      reasonState: "not_kept",
    },
  ],
  decisions: [],
  ...extra,
});

const first = giftAt(1);

const second = giftAt(2, {
  amount: 2500,
  giftAmount: 2500,
  placed: "chosen_by_staff",
  donorLinesKind: null,
  donorLines: [],
  steps: [
    {
      step: "taken_in",
      at: "2026-09-12T10:00:00Z",
      byName: null,
      reason: "The donor paid by our old link",
      reasonState: "shown",
    },
  ],
});

const decision: TermsDecision = {
  version: 1,
  donorRestriction: "with_donor_restrictions",
  supportCondition: "unconditional",
  heldAs: "own",
  endsBy: "purpose",
  endsOn: null,
  reason: REASON,
  reasonKeptBack: false,
  decidedAt: "2026-12-23T10:00:00Z",
  decidedByName: "Cy Finance",
};

type Answer = (url: URL) => Response | Promise<Response>;

const found = (extra: Partial<PlacedGifts>) =>
  Response.json({
    state: "found",
    found: {
      legalEntityId: ENTITY,
      waitingSince: null,
      funds: [relief],
      more: false,
      lines: [],
      ...extra,
    },
  });

const listing =
  (funds: PlacedFund[], lines: PlacedGift[]): Answer =>
  ({ searchParams }) =>
    found({ funds, lines: searchParams.has("fundId") ? lines : [] });

const refused = (code: string, error: string, status: number) =>
  Response.json(
    { code, error },
    { status, headers: { "x-asym-route-refusal": "1" } },
  );

const applied = (keys: string[]) =>
  Response.json({
    outcome: "applied",
    legalEntityId: ENTITY,
    fundId: RELIEF,
    lines: keys.map((termsKey) => ({
      termsKey,
      version: 1,
      decidedAt: "2026-12-24T10:00:00Z",
    })),
  });

interface Answers {
  read: Answer;
  write: () => Response | Promise<Response>;
}

const answers: Answers = {
  read: listing([relief], [first, second]),
  write: () => applied([keyOf(1)]),
};

const ANY_ID: unknown = expect.any(String);

const sentSchema = z.looseObject({ commandId: z.uuid() });
const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();
const asked = vi.fn<(query: string) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  answers.read = listing([relief], [first, second]);
  answers.write = () => applied([keyOf(1)]);
  sent.mockReset();
  asked.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const url = new URL(address, "https://admin.example.test");

    if (init?.method === "POST") {
      sent(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await answers.write();
    }

    if (url.pathname === ROUTE) {
      asked(url.search);

      return await answers.read(url);
    }

    return Response.json({
      state: "found",
      terms: {
        legalEntityId: ENTITY,
        waitingSince: null,
        sets: [],
        otherWaiting: [],
      },
    });
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = (canDecide = true) =>
  render(
    <QueryClientProvider client={client}>
      <DonorTermsSection canDecide={canDecide} keptInAsym />
    </QueryClientProvider>,
  );

async function placed(canDecide = true) {
  const region = await show(canDecide).findByRole("region", {
    name: "Gifts your team placed",
  });

  return within(region);
}

type View = Awaited<ReturnType<typeof placed>>;

async function opened(canDecide = true, name = "Show the gifts in Relief") {
  const view = await placed(canDecide);
  fireEvent.click(view.getByRole("button", { name }));
  await view.findByRole("list", { name: /^Gifts your team placed in /u });

  return view;
}

const tick = (view: View, name: RegExp | string) =>
  fireEvent.click(view.getByRole("checkbox", { name }));

const decideOn = (view: View) =>
  fireEvent.click(
    view.getByRole("button", { name: /^(?:Decide|Change decision)$/u }),
  );

function answerAll(
  view: View,
  restriction = "No, your organization placed it here",
) {
  fireEvent.click(view.getByRole("radio", { name: restriction }));
  fireEvent.click(view.getByRole("radio", { name: "No, it’s unconditional" }));
  fireEvent.click(view.getByRole("radio", { name: "Your organization’s own" }));
  fireEvent.change(view.getByRole("textbox"), { target: { value: REASON } });
}

const save = (view: View) =>
  fireEvent.click(view.getByRole("button", { name: "Save decision" }));

describe("AL-3702: Accounting asks about each gift that staff placed", () => {
  it("announces which gifts are loading", async () => {
    const view = await placed();
    answers.read = () => Promise.withResolvers<Response>().promise;
    fireEvent.click(
      view.getByRole("button", { name: "Show the gifts in Relief" }),
    );
    expect(
      view.getByRole("status", { name: "Loading gifts in Relief" }),
    ).toBeTruthy();
  });

  it("lists the gifts by fund, says why it asks, and shows what the donor gave as text", async () => {
    const view = await opened();
    expect(view.getByText("2 to decide")).toBeTruthy();
    expect(view.getByText("2 to decide: $65.00.")).toBeTruthy();
    expect(
      view.getByText(
        "Your team changed where this gift goes, so what the donor accepted no longer describes this money.",
      ),
    ).toBeTruthy();
    expect(view.getByText("$100.00 to General Fund")).toBeTruthy();
    expect(view.getByText(/<b>Thank you<\/b>/u)).toBeTruthy();
    expect(view.getByText(/^Changed in review/u).textContent).toMatch(
      /by Ada Staff\. Contributions doesn’t keep the reason/u,
    );
    expect(view.getByText(/^Taken in/u).textContent).toContain(
      "Why: The donor paid by our old link",
    );
    expect(
      view
        .getByRole("link", {
          name: "Open the gift of September 1, 2026, $40.00 of a gift of $100.00 (00000001)",
        })
        .getAttribute("href"),
    ).toContain(`/contributions/${first.contributionId}`);
    expect(asked.mock.calls).toStrictEqual([[""], [`?fundId=${RELIEF}`]]);
  });

  it("sends somebody to Contributions when it can’t name who changed a gift", async () => {
    answers.read = listing(
      [relief],
      [
        giftAt(1, {
          steps: [
            {
              step: "changed",
              at: "2026-09-11T10:00:00Z",
              byName: null,
              reason: null,
              reasonState: "not_kept",
            },
          ],
        }),
      ],
    );
    const view = await opened();
    const step = view.getByText(/^Changed in review/u).textContent;
    expect(step).toMatch(/\. Check the gift in Contributions\.$/u);
    expect(step).not.toMatch(/Ask the person| by /u);
  });

  it("counts the lines that wait, also when two of them are one gift", async () => {
    answers.read = listing(
      [{ ...relief, waiting: [{ currency: "usd", gifts: 1, amount: 6500 }] }],
      [first, second],
    );
    const view = await opened();
    expect(view.getByText("2 to decide: $65.00.")).toBeTruthy();
    expect(view.queryByText(/1 gift/u)).toBeNull();
  });

  it("ticks only what isn’t decided, and says so when the list shows both", async () => {
    answers.read = listing(
      [{ ...relief, decided: 1 }],
      [first, second, giftAt(3, { waiting: false, decisions: [decision] })],
    );
    const view = await opened();
    expect(view.getByText("2 to decide: $65.00. 1 decided.")).toBeTruthy();
    tick(view, "Tick both above that aren’t decided");
    expect(view.getByText("2 ticked: $65.00")).toBeTruthy();
  });

  it("says at the top of Donor terms how much waits in both lists, and never that all is decided before", async () => {
    let answer = () => {};

    answers.read = () =>
      new Promise((resolve) => {
        answer = () => resolve(found({ funds: [relief] }));
      });
    const page = show();
    await waitFor(() => expect(asked).toHaveBeenCalledWith(""));
    expect(page.queryByText("All terms decided")).toBeNull();
    expect(
      page.queryByText("There are no donor terms to decide yet."),
    ).toBeNull();
    answer();
    await page.findByRole("region", { name: "Gifts your team placed" });
    expect(page.getAllByText("2 to decide")).toHaveLength(2);
    expect(page.queryByText("All terms decided")).toBeNull();
    expect(
      page.queryByText("There are no donor terms to decide yet."),
    ).toBeNull();
  });

  it("says at the top that all terms are decided once nothing waits in either list", async () => {
    answers.read = listing(
      [{ ...relief, toDecide: 0, waiting: [], decided: 2 }],
      [],
    );
    const page = show();
    await expect(page.findByText("All terms decided")).resolves.toBeTruthy();
    expect(
      page.queryByText("There are no donor terms to decide yet."),
    ).toBeNull();
  });

  it("gives each gift the mark that Restrictions and Transfers show", async () => {
    const view = await opened();
    expect(
      view.getByRole("checkbox", {
        name: "September 2, 2026, $25.00 (00000002)",
      }),
    ).toBeTruthy();
    expect(kindWords(keyOf(2), null)).toContain("(00000002)");
    expect(
      view.getByText(/Restrictions and transfers show the same mark/u),
    ).toBeTruthy();
  });

  it.each([
    ["given", "What the donor gave", "What the donor signed up for"],
    ["signed_up", "What the donor signed up for", "What the donor gave"],
  ] as const)(
    "names the donor’s own lines by what they are and never by who placed the gift (%s)",
    async (donorLinesKind, title, other) => {
      answers.read = listing(
        [relief],
        [giftAt(1, { placed: "chosen_by_staff", donorLinesKind })],
      );
      const view = await opened();
      expect(view.getByRole("list", { name: title })).toBeTruthy();
      expect(view.queryByText(other)).toBeNull();
    },
  );

  it("answers nothing beforehand, and offers no decision before a gift is ticked", async () => {
    const view = await opened();
    const button = view.getByRole("button", { name: "Decide" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(view.getByText("Tick what gets the same answer.")).toBeTruthy();

    tick(view, /September 1, 2026/u);
    expect(view.getByText("1 ticked: $40.00")).toBeTruthy();
    decideOn(view);
    expect(
      view.getByRole("heading", {
        name: "How should your books treat the one you ticked in Relief?",
      }),
    ).toBe(document.activeElement);

    for (const radio of view.getAllByRole("radio")) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }

    expect(
      view.getByText(/covers only the one you ticked, nothing else/u),
    ).toBeTruthy();
  });

  it("gives several gifts the same answer in one command, and says that it is saved", async () => {
    const view = await opened();
    tick(view, "Tick both above");
    expect(view.getByText("2 ticked: $65.00")).toBeTruthy();
    decideOn(view);
    answerAll(view);
    answers.read = listing(
      [{ ...relief, toDecide: 0, waiting: [], decided: 2 }],
      [first, second].map((gift) => ({
        ...gift,
        decisions: [
          {
            ...decision,
            donorRestriction: "without_donor_restrictions",
            endsBy: null,
          },
        ],
      })),
    );
    save(view);
    await expect(
      view.findByText("Your decision is saved"),
    ).resolves.toBeTruthy();
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      commandId: ANY_ID,
      legalEntityId: ENTITY,
      fundId: RELIEF,
      lines: [
        { termsKey: keyOf(1), expectedVersion: 0 },
        { termsKey: keyOf(2), expectedVersion: 0 },
      ],
      donorRestriction: "without_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      endsBy: null,
      endsOn: null,
      reason: REASON,
    });
    expect(view.getByText("All of these decided")).toBeTruthy();
    expect(view.getByText("2 decided.")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Save decision" })).toBeNull();
    expect(view.getByRole("heading", { name: "Relief" })).toBe(
      document.activeElement,
    );
  });

  it("changes a decision by the version it was read at, and never saves the same answers again", async () => {
    answers.read = listing(
      [{ ...relief, toDecide: 0, waiting: [], decided: 1 }],
      [{ ...first, waiting: false, inBooks: true, decisions: [decision] }],
    );

    const view = await opened();
    expect(view.getByText(/stays there as it is/u)).toBeTruthy();
    tick(view, /September 1, 2026/u);
    fireEvent.click(view.getByRole("button", { name: "Change decision" }));
    answerAll(view, "Yes, the donor asked for this");
    fireEvent.click(
      view.getByRole("radio", {
        name: "When you spend it for what the donor asked",
      }),
    );
    save(view);
    expect(
      view.getAllByText(PLACED_GIFTS_REFUSED.nothing_changed).length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    answerAll(view);
    save(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          lines: [{ termsKey: keyOf(1), expectedVersion: 1 }],
        }),
      );
    });
  });

  it("keeps the answers when a decision is refused, and says why", async () => {
    answers.write = () =>
      refused("reason_not_plain", PLACED_GIFTS_REFUSED.reason_not_plain, 422);
    const view = await opened();
    tick(view, /September 1, 2026/u);
    decideOn(view);
    answerAll(view);
    save(view);
    await expect(
      view.findByText(PLACED_GIFTS_REFUSED.reason_not_plain),
    ).resolves.toBeTruthy();
    expect(view.getByRole("textbox")).toHaveProperty("value", REASON);
  });

  it("closes the form and says so when a gift was decided in the meantime", async () => {
    const view = await opened();
    tick(view, "Tick both above");
    decideOn(view);
    answerAll(view);
    answers.write = () => refused("stale", PLACED_GIFTS_CHANGED, 409);
    answers.read = listing(
      [{ ...relief, toDecide: 1, decided: 1 }],
      [second, { ...first, decisions: [decision] }],
    );
    save(view);
    const note = await view.findByText(PLACED_GIFTS_CHANGED);
    await waitFor(() => {
      expect(view.queryByRole("button", { name: "Save decision" })).toBeNull();
    });
    expect(document.activeElement?.contains(note)).toBe(true);
    expect(view.getByText("1 ticked: $25.00")).toBeTruthy();
  });

  it("tries a lost answer again with the same command", async () => {
    answers.write = () => Promise.reject(new TypeError("Failed to fetch"));
    const view = await opened();
    tick(view, /September 1, 2026/u);
    decideOn(view);
    answerAll(view);
    save(view);
    await expect(
      view.findByText("Your decision isn’t confirmed"),
    ).resolves.toBeTruthy();
    answers.write = () => applied([keyOf(1)]);
    save(view);
    await expect(
      view.findByText("Your decision is saved"),
    ).resolves.toBeTruthy();
    const [one, two] = sent.mock.calls;
    expect(one).toStrictEqual(two);
  });

  it("goes back to the button when somebody cancels, and keeps what was ticked", async () => {
    const view = await opened();
    tick(view, /September 1, 2026/u);
    decideOn(view);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: "Decide" }),
      );
    });
    expect(view.getByText("1 ticked: $40.00")).toBeTruthy();
  });

  it("keeps the ordinary fund visible when the words and decision name a withheld worker", async () => {
    answers.read = listing(
      [relief],
      [
        giftAt(1, {
          donorLines: [
            {
              fundName: "General Fund",
              towardMissionary: false,
              isFeeCover: false,
              amount: 10_000,
              words: null,
              wordsState: "hidden",
            },
          ],
          decisions: [{ ...decision, reason: null, reasonKeptBack: true }],
        }),
      ],
    );

    const view = await opened();
    expect(view.getByText("$100.00 to General Fund")).toBeTruthy();
    expect(view.getByText("The donor’s words aren’t shown here.")).toBeTruthy();
    expect(view.getByText("The reason isn’t shown here.")).toBeTruthy();
    expect(view.queryByText(HIDDEN_REASON)).toBeNull();
  });

  it("names no missionary, no fund the donor chose and no reason for a gift toward a missionary", async () => {
    answers.read = listing(
      [{ ...relief, fundId: PROGRAM, towardMissionaries: true, toDecide: 1 }],
      [
        giftAt(3, {
          termsKey: keyOf(3, "missionary:"),
          donorLines: [
            {
              fundName: null,
              towardMissionary: true,
              isFeeCover: false,
              amount: 10_000,
              words: null,
              wordsState: "hidden",
            },
          ],
          steps: [
            {
              step: "taken_in",
              at: "2026-09-11T10:00:00Z",
              byName: "Ada Staff",
              reason: null,
              reasonState: "hidden",
            },
          ],
          decisions: [{ ...decision, reason: null }],
        }),
      ],
    );

    const view = await opened(
      true,
      "Show the gifts in Relief: gifts toward missionaries",
    );

    expect(asked).toHaveBeenLastCalledWith(
      `?fundId=${PROGRAM}&toward=missionaries`,
    );
    expect(view.getByText("$100.00 toward a missionary")).toBeTruthy();
    expect(view.getByText(/^Taken in/u).textContent).toContain(HIDDEN_REASON);
    expect(view.getByText(HIDDEN_REASON)).toBeTruthy();
    expect(view.queryByText(/Why:/u)).toBeNull();
    tick(view, /September 3, 2026/u);
    decideOn(view);
    expect(view.getByText(/Choosing a missionary is a wish/u)).toBeTruthy();
  });

  it("takes up to 100 gifts in one decision and shows the later ones on request", async () => {
    const many = Array.from({ length: 101 }, (_, place) =>
      giftAt(1, { termsKey: keyOf(place + 1) }),
    );

    answers.read = ({ searchParams }) =>
      found({
        funds: [{ ...relief, toDecide: 101 }],
        ...(searchParams.has("skip")
          ? { lines: many.slice(100) }
          : { lines: many.slice(0, 100), more: true }),
      });
    const view = await opened();
    tick(view, "Tick all 100 above");
    fireEvent.click(view.getByRole("button", { name: "Show more gifts" }));
    await waitFor(() => {
      expect(view.getAllByRole("listitem").length).toBeGreaterThan(300);
    });
    expect(asked).toHaveBeenLastCalledWith(`?fundId=${RELIEF}&skip=100`);

    const boxes = view.getAllByRole("checkbox", { name: /September 1, 2026/u });
    expect(boxes).toHaveLength(101);
    const last = boxes.at(-1);

    if (!last) {
      throw new Error("Expected the last gift");
    }

    const first100 = view.getByRole("checkbox", {
      name: "Tick the first 100 that aren’t decided",
    });

    expect(first100.getAttribute("aria-checked")).toBe("true");
    expect(last.getAttribute("aria-checked")).toBe("false");
    expect(view.queryByText(/Tick all/u)).toBeNull();
    fireEvent.click(last);
    expect(view.getByText(/up to 100 at once/u)).toBeTruthy();
    expect(
      view
        .getByRole("button", { name: "Decide" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("lets somebody who may only look read everything and decide nothing", async () => {
    const view = await opened(false);
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
    expect(view.queryAllByRole("checkbox")).toStrictEqual([]);
    expect(view.queryByRole("button", { name: "Decide" })).toBeNull();
  });

  it("takes no decision for a fund that is a missionary's now", async () => {
    answers.read = listing(
      [{ ...relief, fundName: null, fundState: "missionary" }],
      [first],
    );

    const view = await opened(true, "Show the gifts in A missionary’s fund");
    expect(view.getByText(/nothing more can be decided/u)).toBeTruthy();
    expect(view.queryAllByRole("checkbox")).toStrictEqual([]);
  });

  it("doesn’t say there are no terms to decide when the placed list is blocked", async () => {
    answers.read = () =>
      Response.json({ state: "blocked", reason: "setup_not_started" });
    const page = show();
    await page.findByText("The gifts your team placed couldn’t load");
    expect(page.queryByText("All terms decided")).toBeNull();
    expect(
      page.queryByText("There are no donor terms to decide yet."),
    ).toBeNull();
  });

  it("keeps a blocked fund’s gifts out of the decision form and offers a retry", async () => {
    answers.read = ({ searchParams }) =>
      searchParams.has("fundId")
        ? Response.json({ state: "blocked", reason: "setup_not_started" })
        : found({ funds: [relief] });
    const view = await placed();
    fireEvent.click(
      view.getByRole("button", { name: "Show the gifts in Relief" }),
    );
    await view.findByText("These gifts couldn’t load.");
    expect(view.queryByRole("button", { name: "Decide" })).toBeNull();
    answers.read = listing([relief], [first]);
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(
      view.findByRole("list", { name: /^Gifts your team placed in /u }),
    ).resolves.toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("says nothing when no gift was placed by staff, and offers another try when they can't load", async () => {
    answers.read = listing([], []);
    const page = show();
    await page.findByText("There are no donor terms to decide yet.");
    await waitFor(() => {
      expect(asked).toHaveBeenCalledOnce();
    });
    expect(page.queryByText("Gifts your team placed")).toBeNull();
    page.unmount();
    client.clear();

    answers.read = () => refused("unavailable", "Try again.", 503);
    const failing = show();
    await failing.findByText("The gifts your team placed couldn’t load");
    answers.read = listing([relief], [first]);
    fireEvent.click(failing.getByRole("button", { name: "Try again" }));
    await expect(
      failing.findByRole("region", { name: "Gifts your team placed" }),
    ).resolves.toBeTruthy();
  });
});
