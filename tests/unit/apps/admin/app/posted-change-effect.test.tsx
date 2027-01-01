// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  describe,
  expect,
  expectTypeOf,
  it,
  test,
  vi,
} from "vitest";
import type { PostedChange } from "@asym/api/admin/contribution-operations/types";

import { donorConsequence } from "../../../../../apps/admin/app/(app)/contributions/posted-change-consequence";
import { PostedGiftApprovalPanel } from "../../../../../apps/admin/app/(app)/contributions/posted-gift-approval-panel";
import type {
  ContributionSourceSurface,
  PostedChangeEffect,
} from "../../../../../packages/api/src/admin/contribution-operations/types";
import {
  askedEffect,
  donorEffect,
  onePurpose,
} from "./posted-change-effect-fixture";
import type { AskedEffect } from "./posted-change-effect-fixture";

const giftId = "10000000-0000-4000-8000-000000000001";
const requestId = "10000000-0000-4000-8000-000000000002";

const UNAVAILABLE =
  "What the donor will see can’t be shown right now, so you can’t confirm this yet.";

const REFUSAL = "If you refuse, nothing changes for the donor.";

const gift = {
  giftId,
  currency: "usd",
  imported: false,
  revision: 3,
  funds: [],
  lines: [],
  canRequest: false,
  canRefund: true,
  directActions: ["amount_correction"],
  requests: [],
};

const pending = {
  id: requestId,
  action: "amount_correction",
  proposal: { amountCents: 2500 },
  reason: "The bank statement shows less",
  status: "pending",
  decisionReason: null,
  canDecide: true,
};

type Preview = (asked: AskedEffect) => Response | Promise<Response>;

const saved = (method: string) =>
  Response.json({
    id: requestId,
    status: method === "POST" ? "applied" : "refused",
  });

function show(
  read: () => object,
  preview: Preview = (asked) => Response.json(donorEffect(asked)),
  sourceSurface?: ContributionSourceSurface,
  save: (method: string) => Response = saved,
) {
  const asked: AskedEffect[] = [];
  const sent: unknown[] = [];

  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const question = askedEffect(url, init);

    if (question) {
      asked.push(question);

      return await preview(question);
    }

    if (init?.method === "POST" || init?.method === "PATCH") {
      sent.push(init.body);

      return save(init.method);
    }

    return Response.json(read());
  });
  render(
    <QueryProvider>
      <PostedGiftApprovalPanel
        donationId={giftId}
        sourceSurface={sourceSurface}
      />
    </QueryProvider>,
  );

  return { asked, sent };
}

async function typeAmount(value: string) {
  fireEvent.change(await screen.findByLabelText("Amount (USD)"), {
    target: { value },
  });
}

const box = () => screen.getByRole("checkbox");

const locked = () => box().getAttribute("aria-disabled") === "true";

async function untilOpen() {
  await waitFor(() => expect(locked()).toBe(false), { timeout: 5000 });
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("the words for what the donor will see", () => {
  const shared = { giftId, currency: "usd", revision: 3, version: "v3" };

  const unseen = "The donor does not see this change in their giving history.";

  const split = (
    purposes: [string, number | null][],
    label = `${purposes.length} purposes`,
    feeCoverCents = 0,
  ) => ({
    label,
    purposes: purposes.map(([name, amountCents]) => ({ name, amountCents })),
    feeCoverCents,
  });

  const same = { from: 10_000, to: 10_000 };
  const NEW_RECEIPT = "A new receipt replaces the donor’s current one.";

  const cases: [string, PostedChangeEffect, string[], string, string?][] = [
    [
      "a new amount over several purposes",
      {
        ...shared,
        action: "amount_correction",
        receipt: "replaced",
        amount: { from: 10_000, to: 7500 },
        shown: {
          from: split([
            ["Clean Water", 6000],
            ["General Fund", 4000],
          ]),
          to: split([
            ["Clean Water", 4500],
            ["General Fund", 3000],
          ]),
        },
      },
      [
        "This gift shows $75.00 instead of $100.00.",
        "Clean Water: $45.00 instead of $60.00.",
        "General Fund: $30.00 instead of $40.00.",
      ],
      NEW_RECEIPT,
    ],
    [
      "a new amount that leaves one of two purposes",
      {
        ...shared,
        action: "amount_correction",
        receipt: "replaced",
        amount: { from: 10_000, to: 1 },
        shown: {
          from: split([
            ["Clean Water", 6000],
            ["General Fund", 4000],
          ]),
          to: onePurpose("Clean Water"),
        },
      },
      [
        "This gift shows $0.01 instead of $100.00.",
        "This gift shows “Clean Water” instead of “2 purposes”.",
      ],
      NEW_RECEIPT,
    ],
    [
      "a refund by itself",
      {
        ...shared,
        action: "refund",
        receipt: "replaced",
        refunded: { from: 1000, to: 9500 },
        later: null,
      },
      [
        "Once Stripe confirms the refund, this gift shows $95.00 refunded instead of $10.00.",
      ],
      "A new receipt for the amount that is left then replaces the donor’s current one.",
    ],
    [
      "a refund with another that waits and takes the rest",
      {
        ...shared,
        action: "refund",
        receipt: "replaced",
        refunded: { from: 0, to: 9500 },
        later: {
          waitingCents: 500,
          refundedCents: 10_000,
          receipt: "withdrawn",
        },
      },
      ["Once Stripe confirms the refund, this gift shows $95.00 refunded."],
      "A new receipt for the amount that is left then replaces the donor’s current one.",
      "Another $5.00 waits for Stripe. If that goes through too, this gift shows $100.00 refunded, nothing is left of it, and the donor’s receipt is taken back.",
    ],
    [
      "a refund with another that waits and leaves something",
      {
        ...shared,
        action: "refund",
        receipt: "replaced",
        refunded: { from: 0, to: 1000 },
        later: {
          waitingCents: 500,
          refundedCents: 1500,
          receipt: "replaced",
        },
      },
      ["Once Stripe confirms the refund, this gift shows $10.00 refunded."],
      "A new receipt for the amount that is left then replaces the donor’s current one.",
      "Another $5.00 waits for Stripe. If that goes through too, this gift shows $15.00 refunded, and a new receipt for the amount that is left follows.",
    ],
    [
      "a new fund",
      {
        ...shared,
        action: "fund_correction",
        receipt: "replaced",
        amount: same,
        shown: {
          from: onePurpose("General Fund"),
          to: onePurpose("Clean Water"),
        },
      },
      ["This gift shows “Clean Water” instead of “General Fund”."],
      NEW_RECEIPT,
    ],
    [
      "a new fund that makes one purpose into two",
      {
        ...shared,
        action: "fund_correction",
        receipt: "replaced",
        amount: { from: 10_100, to: 10_100 },
        shown: {
          from: split([["General Fund", 10_000]], "General Fund", 100),
          to: split(
            [
              ["General Fund", 6000],
              ["Clean Water", 4000],
            ],
            undefined,
            100,
          ),
        },
      },
      [
        "This gift shows “2 purposes” instead of “General Fund”.",
        "It lists General Fund ($60.00), Clean Water ($40.00), and Processing fee ($1.00).",
      ],
      NEW_RECEIPT,
    ],
    [
      "a new fund for one of several purposes",
      {
        ...shared,
        action: "fund_correction",
        receipt: "replaced",
        amount: same,
        shown: {
          from: split([
            ["General Fund", 6000],
            ["Relief", 4000],
          ]),
          to: split([
            ["General Fund", 6000],
            ["Clean Water", 4000],
          ]),
        },
      },
      ["It lists “Clean Water” instead of “Relief” for $40.00."],
      NEW_RECEIPT,
    ],
    [
      "a new name for one of several purposes whose amounts are not known",
      {
        ...shared,
        action: "designation_correction",
        receipt: "replaced",
        amount: same,
        shown: {
          from: split([
            ["General Fund", null],
            ["Relief", null],
          ]),
          to: split([
            ["General Fund", null],
            ["Wells", null],
          ]),
        },
      },
      ["It lists “Wells” instead of “Relief”."],
      NEW_RECEIPT,
    ],
    [
      "a fund the donor sees under the same name",
      {
        ...shared,
        action: "fund_correction",
        receipt: "unchanged",
        amount: same,
        shown: { from: onePurpose("Sam Ortiz"), to: onePurpose("Sam Ortiz") },
      },
      [unseen],
      "The donor’s receipt stays as it is.",
    ],
    [
      "a gift made anonymous",
      {
        ...shared,
        action: "anonymity_correction",
        receipt: "none",
        anonymous: { from: false, to: true },
      },
      ["This gift is marked “Given anonymously”."],
      "This gift has no receipt in Asym, so no receipt changes.",
    ],
    [
      "a gift that stays named",
      {
        ...shared,
        action: "anonymity_correction",
        receipt: "unchanged",
        anonymous: { from: false, to: false },
      },
      [unseen],
      "The donor’s receipt stays as it is.",
    ],
    [
      "a void",
      {
        ...shared,
        action: "imported_void",
        receipt: "withdrawn",
        voided: true,
      },
      ["This gift is shown as voided."],
      "The donor’s receipt is taken back.",
    ],
  ];

  it.each(cases)("%s", (_name, effect, history, receipt, later) => {
    expect(donorConsequence(effect)).toEqual({
      history,
      receipt,
      later: later ?? null,
    });
  });
});

test("a direct corrector reads the consequence before the confirmation opens", async () => {
  const answer = Promise.withResolvers<true>();

  const { asked } = show(
    () => gift,
    async (question) => {
      await answer.promise;

      return Response.json(donorEffect(question));
    },
    "donor_crm_record",
  );

  await typeAmount("25.00");
  expect(locked()).toBe(true);
  await waitFor(() => expect(asked).toHaveLength(1), { timeout: 5000 });
  expect(asked[0]).toMatchObject({
    giftId,
    revision: 3,
    action: "amount_correction",
    proposal: { amountCents: 2500 },
  });
  expect(locked()).toBe(true);
  answer.resolve(true);

  const note = await screen.findByRole("note");
  expect(note.textContent).toContain("What the donor will see");
  expect(note.textContent).toContain(
    "This gift shows $25.00 instead of $100.00.",
  );
  expect(note.textContent).toContain("The donor’s receipt stays as it is.");
  expect(note.textContent).toContain(
    "You opened this gift from the donor’s record.",
  );
  await untilOpen();
  const describedBy = box().getAttribute("aria-describedby");
  assert.isNotNull(describedBy);
  expect(
    describedBy
      .split(" ")
      .some((id) => document.querySelector(`[id="${id}"]`)?.contains(note)),
  ).toBe(true);
});

test("a requester reads what approval would bring, and that nothing changes until then", async () => {
  show(
    () => ({ ...gift, canRequest: true, directActions: [] }),
    undefined,
    "contribution_hub",
  );
  await typeAmount("25.00");

  const note = await screen.findByRole("note");
  expect(note.textContent).toContain(
    "What the donor will see if this is approved",
  );
  expect(note.textContent).toContain(
    "This gift shows $25.00 instead of $100.00.",
  );
  expect(note.textContent).toContain(
    "Nothing changes for the donor until then.",
  );
  expect(note.textContent).toContain(
    "You opened this gift from Contributions.",
  );
});

test("a decider reads the consequence of the request itself", async () => {
  const { asked } = show(
    () => ({ ...gift, directActions: [], requests: [pending] }),
    undefined,
    "donor_crm_record",
  );

  const note = await screen.findByRole("note");
  expect(note.textContent).toContain("What the donor will see if you approve");
  expect(note.textContent).toContain(
    "This gift shows $25.00 instead of $100.00.",
  );
  expect(note.textContent).toContain(
    "If you refuse, nothing changes for the donor.",
  );
  expect(note.textContent).toContain(
    "You opened this gift from the donor’s record.",
  );
  expect(asked[0]).toMatchObject({ giftId, revision: 3, requestId });
  await untilOpen();
});

test("a refund says what the donor sees once it is confirmed", async () => {
  show(() => ({ ...gift, directActions: ["refund"] }));
  await typeAmount("25.00");

  expect((await screen.findByRole("note")).textContent).toContain(
    "Once Stripe confirms the refund, this gift shows $25.00 refunded.",
  );
});

test("the sentence follows the gift, and the confirmation opens again", async () => {
  let revision = 3;

  const { sent } = show(
    () => ({ ...gift, revision }),
    (question) => {
      const effect = donorEffect(question);
      assert(effect.action === "amount_correction");

      return Response.json({
        ...effect,
        amount: { from: question.revision === 3 ? 10_000 : 8000, to: 2500 },
      });
    },
  );

  await typeAmount("25.00");
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Bank statement" },
  });
  await untilOpen();
  fireEvent.click(box());
  expect(box().getAttribute("aria-checked")).toBe("true");

  revision = 4;
  await act(async () => {
    await getQueryClient().invalidateQueries({
      queryKey: ["posted-gift-requests"],
    });
  });

  await expect(
    screen.findByText(
      "This gift shows $25.00 instead of $80.00.",
      {},
      { timeout: 5000 },
    ),
  ).resolves.toBeTruthy();
  expect(box().getAttribute("aria-checked")).toBe("false");
  expect(
    screen.getByRole("button", { name: "Apply correction" }),
  ).toHaveProperty("disabled", true);
  expect(sent).toEqual([]);
});

const CHANGED =
  "What the donor will see has changed. Read it again, then confirm.";

const NO_LONGER = "Choose a fund this gift can move to.";

describe.each([
  {
    person: "corrector",
    view: gift,
    reason: "Reason",
    button: "Apply correction",
    body: { execute: true, revision: 3 },
  },
  {
    person: "requester",
    view: { ...gift, canRequest: true, directActions: [] },
    reason: "Request reason",
    button: "Submit for approval",
    body: { revision: 3 },
  },
  {
    person: "decider",
    view: { ...gift, directActions: [], requests: [pending] },
    reason: "Decision reason",
    button: "Approve request",
    body: { requestId, decision: "approve" },
  },
])("the confirmation of a $person", ({ person, view, ...form }) => {
  const confirm = async () => {
    await untilOpen();
    fireEvent.click(box());
    fireEvent.click(screen.getByRole("button", { name: form.button }));
  };

  it("belongs to the version that was read, and a refusal brings the new sentence without the tick", async () => {
    let from = 10_000;
    let refuse = true;

    const { sent } = show(
      () => view,
      (question) => {
        const effect = donorEffect(question);
        assert(effect.action === "amount_correction");

        return Response.json({
          ...effect,
          version: `seen-${from}`,
          amount: { from, to: 2500 },
        });
      },
      undefined,
      (method) =>
        refuse
          ? Response.json({ error: CHANGED }, { status: 409 })
          : saved(method),
    );

    if (person !== "decider") {
      await typeAmount("25.00");
    }

    fireEvent.change(await screen.findByLabelText(form.reason), {
      target: { value: "Bank statement" },
    });
    await screen.findByText(/instead of \$100\.00/, {}, { timeout: 5000 });
    from = 8000;
    await confirm();

    await screen.findByText(/instead of \$80\.00/, {}, { timeout: 5000 });
    expect(screen.queryByText(CHANGED)).not.toBeNull();
    expect(screen.queryByText(/instead of \$100\.00/)).toBeNull();
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]))).toMatchObject({
      ...form.body,
      reviewedVersion: "seen-10000",
    });

    refuse = false;
    await confirm();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(JSON.parse(String(sent[1]))).toMatchObject({
      reviewedVersion: "seen-8000",
    });
  });

  it("gives way to the reason when the change can no longer be made", async () => {
    let possible = true;

    const { sent } = show(
      () => view,
      (question) =>
        possible
          ? Response.json(donorEffect(question))
          : Response.json({ error: NO_LONGER }, { status: 400 }),
      undefined,
      () => Response.json({ error: CHANGED }, { status: 409 }),
    );

    if (person !== "decider") {
      await typeAmount("25.00");
    }

    fireEvent.change(await screen.findByLabelText(form.reason), {
      target: { value: "Bank statement" },
    });
    await screen.findByText(/instead of \$100\.00/, {}, { timeout: 5000 });
    possible = false;
    await confirm();

    await expect(
      screen.findByText(NO_LONGER, {}, { timeout: 5000 }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/instead of \$100\.00/)).toBeNull();
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(sent).toHaveLength(1);
  });

  it("does not survive another version of the same revision", async () => {
    let version = "a";

    show(
      () => view,
      (question) => Response.json({ ...donorEffect(question), version }),
    );

    if (person !== "decider") {
      await typeAmount("25.00");
    }

    await untilOpen();
    fireEvent.click(box());
    expect(box().getAttribute("aria-checked")).toBe("true");

    version = "b";
    await act(async () => {
      await getQueryClient().invalidateQueries({
        queryKey: ["posted-gift-change-effect"],
      });
    });
    await waitFor(() =>
      expect(box().getAttribute("aria-checked")).toBe("false"),
    );
  });
});

const badAnswers: [string, Preview][] = [
  [
    "a server failure",
    () => Response.json({ error: "Could not load" }, { status: 500 }),
  ],
  [
    "a route that does not exist yet",
    () => new Response("Not found", { status: 404 }),
  ],
  ["no permission", () => Response.json({ error: "No" }, { status: 403 })],
  ["an empty answer", () => Response.json({})],
  [
    "an answer without its receipt",
    (asked) => Response.json({ ...donorEffect(asked), receipt: undefined }),
  ],
  [
    "an answer without its version",
    (asked) => Response.json({ ...donorEffect(asked), version: undefined }),
  ],
  [
    "an answer for another revision",
    (asked) =>
      Response.json({ ...donorEffect(asked), revision: asked.revision + 1 }),
  ],
  ["a lost connection", () => Promise.reject(new TypeError("Failed to fetch"))],
];

describe.each(["corrector", "decider"])("without an answer, a %s", (person) => {
  const view =
    person === "corrector"
      ? gift
      : { ...gift, directActions: [], requests: [pending] };

  it.each(badAnswers)("cannot confirm after %s", async (_name, preview) => {
    let broken = true;

    show(
      () => view,
      (asked) => (broken ? preview(asked) : Response.json(donorEffect(asked))),
    );

    if (person === "corrector") {
      await typeAmount("25.00");
    }

    await screen.findByText(UNAVAILABLE, {}, { timeout: 5000 });
    expect(locked()).toBe(true);
    expect(screen.queryByText(/does not see this change/)).toBeNull();
    fireEvent.click(box());
    expect(box().getAttribute("aria-checked")).toBe("false");

    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await untilOpen();
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    expect(document.activeElement?.contains(screen.getByRole("note"))).toBe(
      true,
    );
    expect(document.activeElement).not.toBe(document.body);
  });
});

test("a correction the server would refuse shows its reason and stays closed", async () => {
  show(
    () => gift,
    () =>
      Response.json(
        { error: "The amount is already $25.00." },
        { status: 400 },
      ),
  );
  await typeAmount("25.00");

  await expect(
    screen.findByText("The amount is already $25.00."),
  ).resolves.toBeTruthy();
  expect(locked()).toBe(true);
});

test("a request that can no longer be carried out can only be refused", async () => {
  const { sent } = show(
    () => ({ ...gift, directActions: [], requests: [pending] }),
    () =>
      Response.json(
        { error: "Choose a fund this gift can move to." },
        { status: 400 },
      ),
  );

  const row = within(await screen.findByRole("listitem"));
  await row.findByText("Choose a fund this gift can move to.");
  expect(row.queryByRole("button", { name: "Approve request" })).toBeNull();
  expect(row.queryByText(REFUSAL)).not.toBeNull();
  await untilOpen();
  fireEvent.change(row.getByLabelText("Decision reason"), {
    target: { value: "No longer possible" },
  });
  fireEvent.click(box());
  fireEvent.click(row.getByRole("button", { name: "Refuse request" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toContain('"decision":"reject"');
});

test("a request on a gift that changed says that a refusal changes nothing for the donor", async () => {
  const { asked } = show(() => ({
    ...gift,
    directActions: [],
    requests: [{ ...pending, giftChanged: true }],
  }));

  const row = within(await screen.findByRole("listitem"));
  expect(row.queryByText(REFUSAL)).not.toBeNull();
  expect(asked).toEqual([]);
});

test("asks nothing before the change is complete", async () => {
  const { asked } = show(() => gift);

  await expect(
    screen.findByText("Complete the change to check what the donor will see."),
  ).resolves.toBeTruthy();
  expect(locked()).toBe(true);
  expect(asked).toEqual([]);
});

test("only an action with its own proposal can be asked about", () => {
  expectTypeOf<{
    action: "refund";
    proposal: { amountCents: number };
  }>().toExtend<PostedChange>();
  expectTypeOf<{
    action: "refund";
    proposal: { anonymous: boolean };
  }>().not.toExtend<PostedChange>();
  expectTypeOf<{
    action: "anonymity_correction";
    proposal: { amountCents: number };
  }>().not.toExtend<PostedChange>();
  expectTypeOf<{
    action: "fund_correction";
    proposal: { designation: string };
  }>().not.toExtend<PostedChange>();
});
