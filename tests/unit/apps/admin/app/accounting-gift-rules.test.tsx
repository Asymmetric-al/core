// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GiftRules } from "../../../../../apps/admin/app/(app)/accounting/gift-rules";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  POLICY_EVENTS,
  POLICY_NOT_COVERED,
  policyChoicesSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { PolicyChoices } from "../../../../../packages/api/src/admin/accounting/answer";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";

const WITHIN = "within_contribution_income";

const SEPARATE = "separate_reduction_line";

const START: PolicyChoices = { refunds: WITHIN, lostDisputes: WITHIN };

const ACCEPTANCE = "We confirm these rules for our gifts.";

const digestOf = ({ refunds, lostDisputes }: PolicyChoices) =>
  `${refunds === WITHIN ? "a" : "b"}${lostDisputes === WITHIN ? "a" : "b"}`.padEnd(
    64,
    "0",
  );

const rules = (choices: PolicyChoices) => ({
  choices,
  events: POLICY_EVENTS.map((event) => ({
    event,
    entry: { debit: "processor_clearing", credit: "contribution_income" },
  })),
  notCovered: POLICY_NOT_COVERED,
  acceptance: ACCEPTANCE,
  contentSha256: digestOf(choices),
});

interface Stored {
  choices: PolicyChoices;
  reason: string | null;
}

interface Server {
  versions: Stored[];
  readable: boolean;
  write: () => Response | null;
}

const server: Server = { versions: [], readable: true, write: () => null };

const commandSchema = z.strictObject({
  legalEntityId: z.string(),
  choices: policyChoicesSchema,
  expectedVersion: z.number(),
  contentSha256: z.string(),
  accepted: z.literal(true),
  reason: z.string().nullable(),
  commandId: z.uuid(),
});

const sent: z.infer<typeof commandSchema>[] = [];

function answer(search: URLSearchParams) {
  const asked = policyChoicesSchema.safeParse(Object.fromEntries(search));
  const current = server.versions.at(-1);

  return Response.json({
    state: "found",
    setup: {
      legalEntityId: ENTITY,
      version: server.versions.length,
      proposed: rules(asked.success ? asked.data : (current?.choices ?? START)),
      versions: server.versions
        .map(({ choices, reason }, index) => ({
          ...rules(choices),
          version: index + 1,
          reason,
          effectiveFrom: `2026-12-2${index}T10:00:00Z`,
          confirmedByName: "Ada Finance",
        }))
        .toReversed(),
    },
  });
}

function store(body: z.infer<typeof commandSchema>) {
  server.versions.push({ choices: body.choices, reason: body.reason });

  return Response.json({
    outcome: "applied",
    legalEntityId: ENTITY,
    version: server.versions.length,
    effectiveFrom: "2026-12-23T10:00:00Z",
  });
}

let client: QueryClient;

beforeEach(() => {
  server.versions = [];
  server.readable = true;
  server.write = () => null;
  sent.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const address = new URL(url, "https://admin.example.test");

    if (address.pathname !== "/api/admin/accounting/policy") {
      throw new Error(`Unexpected request ${url}`);
    }

    if (init?.method === "POST") {
      const body = commandSchema.parse(JSON.parse(z.string().parse(init.body)));

      sent.push(body);

      return Promise.resolve(server.write() ?? store(body));
    }

    return Promise.resolve(
      server.readable
        ? answer(address.searchParams)
        : Response.json({ error: "No" }, { status: 503 }),
    );
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = (canConfirm = true) =>
  render(
    <QueryClientProvider client={client}>
      <GiftRules canConfirm={canConfirm} />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof show>;

const confirmButton = (view: View) =>
  view.findByRole("button", { name: "Confirm rules" });

const choose = (view: View, group: RegExp, answerName: string) => {
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: group })).getByRole("radio", {
      name: answerName,
    }),
  );
};

describe("AL-1052: the rules for gifts on the Accounting page", () => {
  it("shows the suggested rules in plain words, with both starting answers chosen and nothing accepted", async () => {
    const view = show();
    await confirmButton(view);
    expect(view.getByText("Not confirmed yet")).toBeTruthy();

    for (const group of [/show refunds/u, /disputes you lose/u]) {
      expect(
        within(view.getByRole("radiogroup", { name: group }))
          .getByRole("radio", { name: "Inside contribution income" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    }

    expect(view.getByText(/A refund lowers contribution income/u)).toBeTruthy();
    expect(view.getByText("Gifts toward a missionary")).toBeTruthy();
    expect(view.getByText("Gifts dated before your books begin")).toBeTruthy();
    expect(
      view.getByText("Gifts dated in a period you’ve already closed"),
    ).toBeTruthy();
    expect(
      view.getByText(
        "A refund or a lost dispute first lowers what you still owe on that gift, then income, and last a promise it had paid, which the donor then owes again. Only the income part is covered so far. Anything else waits.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Asym never works out one of these from the other: a gift or a payment for something, a gift with or without a condition, a donor’s restriction or your own designation, an expense’s type or its purpose.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        /Asym won’t record a lost dispute until it also has a rule for open ones/u,
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Asym never adds imported gifts, the ones marked “Recorded outside Asym”, to your books by itself.",
      ),
    ).toBeTruthy();
    expect(view.getAllByText(/what it lowered goes back up/u)).toHaveLength(2);
    expect(
      view
        .getByRole("checkbox", { name: ACCEPTANCE })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(view.queryByLabelText(/Why are the rules changing/u)).toBeNull();
    expect(view.container.textContent).not.toMatch(
      /posted_|_income|clearing|debit|credit|GAAP|phase|digest/iu,
    );
  });

  it("does not send without the acceptance, and takes the person to the box", async () => {
    const view = show();
    fireEvent.click(await confirmButton(view));
    const summary = await view.findByText("The rules aren’t confirmed yet");
    await waitFor(() =>
      expect(document.activeElement?.contains(summary)).toBe(true),
    );
    fireEvent.click(view.getByRole("link", { name: /Tick the box/u }));
    expect(document.activeElement).toBe(
      view.getByRole("checkbox", { name: ACCEPTANCE }),
    );
    expect(sent).toEqual([]);
  });

  it("sends the digest of the rules shown for the chosen answers, and clears the acceptance when an answer changes", async () => {
    const view = show();
    await confirmButton(view);
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    choose(view, /show refunds/u, "On a line of their own");
    await view.findByText(/A refund goes on a line of its own/u);
    const box = view.getByRole("checkbox", { name: ACCEPTANCE });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    const choices = { refunds: SEPARATE, lostDisputes: WITHIN } as const;
    expect(sent).toMatchObject([
      {
        legalEntityId: ENTITY,
        choices,
        expectedVersion: 0,
        contentSha256: digestOf(choices),
        reason: null,
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "How your books record gifts",
      ),
    );
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
  });

  it("asks for a reason and says what changes when it replaces rules", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Nothing changes/u)).toBeTruthy();
    choose(view, /disputes you lose/u, "On a line of their own");
    await view.findByText(/A dispute you lose goes on a line of its own/u);
    expect(view.getByText(/Lost disputes: from/u).textContent).toContain(
      "“Inside contribution income” to “On a line of their own”",
    );
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    fireEvent.click(await confirmButton(view));
    fireEvent.click(
      await view.findByRole("link", { name: /Say why the rules change/u }),
    );
    const reason = view.getByLabelText(/Why are the rules changing/u);
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: "  New accountant  " } });
    fireEvent.click(await confirmButton(view));
    const earlier = await view.findByRole("list", { name: "Earlier versions" });
    expect(earlier.textContent).toContain("Version 1");
    expect(earlier.textContent).not.toContain("New accountant");
    expect(view.getByText("Why it changed: New accountant")).toBeTruthy();
    expect(sent).toMatchObject([
      { expectedVersion: 1, reason: "New accountant" },
    ]);
  });

  it("keeps the current rules when the person changes nothing", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.click(view.getByRole("button", { name: "Keep current rules" }));
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it("shows people who can only look the rules and who can confirm them", async () => {
    const view = show(false);
    await view.findByText(/administrators of this organization can confirm/u);
    expect(view.getByText("Suggested rules")).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("shows the newer rules when somebody else confirmed first", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions = [
        {
          choices: { refunds: SEPARATE, lostDisputes: SEPARATE },
          reason: null,
        },
      ];

      return Response.json(
        { code: "stale", error: "The rules changed.", currentVersion: 1 },
        { status: 409 },
      );
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("The rules changed.");
    await view.findByText(/A refund goes on a line of its own/u);
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
  });

  it("tries again with the same request after an unknown outcome, and with a new one after a refusal", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => Response.json({ error: "No" }, { status: 503 });
    fireEvent.click(await confirmButton(view));
    await view.findByText("We don’t know if the rules were confirmed");
    server.write = () =>
      Response.json(
        { error: "Confirm your identity to continue." },
        { status: 403 },
      );
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirm your identity to continue.");
    server.write = () => null;
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    const ids = sent.map(({ commandId }) => commandId);
    expect(ids).toHaveLength(3);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("finds out by itself that an unanswered confirmation was made", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions = [{ choices: START, reason: null }];

      return Response.json({ error: "No" }, { status: 503 });
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(
      view.queryByText("We don’t know if the rules were confirmed"),
    ).toBeNull();
  });

  it.each([
    {
      whose: "other rules",
      first: { choices: { refunds: SEPARATE, lostDisputes: SEPARATE } },
      later: [],
    },
    {
      whose: "other rules, followed by the ones this person sent",
      first: { choices: { refunds: SEPARATE, lostDisputes: SEPARATE } },
      later: [{ choices: START, reason: null }],
    },
  ])(
    "says that the rules weren’t confirmed when a colleague confirmed $whose and the answer never came",
    async ({ first, later }) => {
      const view = show();
      fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
      server.write = () => {
        server.versions = [{ ...first, reason: null }, ...later];

        return Response.json({ error: "No" }, { status: 503 });
      };

      fireEvent.click(await confirmButton(view));
      const alert = await view.findByRole("alert");
      expect(alert.textContent).toContain("The rules weren’t confirmed");
      expect(alert.textContent).toContain(
        "The rules changed since you opened this page. Check them again before you confirm.",
      );
      expect(document.activeElement?.textContent).not.toBe(
        "How your books record gifts",
      );
    },
  );

  it("keeps the form open when a colleague replaced the rules for another reason", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.change(view.getByLabelText(/Why are the rules changing/u), {
      target: { value: "Mine" },
    });
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions.push({ choices: START, reason: "Theirs" });

      return Response.json({ error: "No" }, { status: 503 });
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("The rules weren’t confirmed");
    expect(view.getByText("Why it changed: Theirs")).toBeTruthy();
    expect(view.getByRole("button", { name: "Confirm rules" })).toBeTruthy();
  });

  it("shows the confirmation although the page cannot be read again", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.readable = false;
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(view.getByText("These rules may be out of date")).toBeTruthy();
  });

  it("offers to try again when the rules cannot load, and shows no rule meanwhile", async () => {
    server.readable = false;
    const view = show();
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText(/contribution income/u)).toBeNull();
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    server.readable = true;
    fireEvent.click(again);
    await confirmButton(view);
  });
});
