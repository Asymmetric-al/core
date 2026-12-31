import { randomUUID } from "node:crypto";

import { afterEach, expect, test, vi } from "vitest";

import { createRestartTermsHandler } from "../../../../../packages/api/src/donate/guest/restart-handler";
import type { RecurringRpc } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";

const actor = {
  user_id: randomUUID(),
  email: "donor@example.test",
  email_confirmed: true,
};

const groupId = randomUUID();
const fundId = randomUUID();
const missionaryId = randomUUID();
const followerId = randomUUID();

const ASKED = { groupId };

const ready = {
  group_id: groupId,
  state: "ready",
  stopped_on: "2027-01-20",
  currency: "usd",
  cover_fees: true,
  was_anonymous: true,
  had_final_date: true,
  restarted_as: [
    {
      group_id: followerId,
      started_from: groupId,
      started_on: "2027-01-22",
      state: "running",
      targets: [fundId],
    },
  ],
  destinations: [
    { fund_id: fundId, amount_cents: 4000, open: true, label: "Clean water" },
    { missionary_id: missionaryId, amount_cents: 3500, open: false },
  ],
};

function route(options: {
  data?: unknown;
  error?: { code?: string; message: string };
  signedIn?: boolean;
  open?: boolean;
}) {
  const rpc = vi.fn<RecurringRpc>(async () => ({
    data: options.data ?? null,
    error: options.error ?? null,
  }));

  const post = createRestartTermsHandler({
    enabled: () => options.open ?? true,
    rpc: () => rpc,
    resolveActor: async () => (options.signedIn === false ? null : actor),
  });

  const ask = (
    body: unknown = ASKED,
    host = "donor.asymmetric.al",
    facts: Record<string, string> = {},
  ) =>
    post(
      new Request(`https://${host}/api/checkout/restart`, {
        method: "POST",
        headers: { host, ...facts },
        body: JSON.stringify(body),
      }),
    );

  return { ask, rpc };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

test("suggests what the old gift's own records say", async () => {
  const { ask, rpc } = route({ data: ready });
  const response = await ask();

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  await expect(response.json()).resolves.toEqual({
    state: "ready",
    groupId,
    stoppedOn: "2027-01-20",
    currency: "usd",
    coverFees: true,
    wasAnonymous: true,
    hadFinalDate: true,
    restartedAs: [
      {
        groupId: followerId,
        startedFrom: groupId,
        startedOn: "2027-01-22",
        state: "running",
        targets: [fundId],
      },
    ],
    destinations: [
      { fundId, amountCents: 4000, open: true, label: "Clean water" },
      { amountCents: 3500, open: false },
    ],
  });
  expect(rpc).toHaveBeenCalledWith("recurring_restart_terms", {
    p_group: groupId,
    p_actor: actor,
  });
});

test("says that an amount is not known instead of leaving the destination out", async () => {
  const { ask } = route({
    data: {
      ...ready,
      destinations: [
        {
          fund_id: fundId,
          amount_cents: null,
          open: true,
          label: "Clean water",
        },
      ],
    },
  });

  await expect((await ask()).json()).resolves.toMatchObject({
    destinations: [
      { fundId, amountCents: null, open: true, label: "Clean water" },
    ],
  });
});

test.each(["running", "stopping", "unresolved"])(
  "says that the old gift is %s and suggests nothing",
  async (state) => {
    const { ask } = route({ data: { group_id: groupId, state } });
    const response = await ask();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ state, groupId });
  },
);

test("gives one answer for a gift that is not the donor's and for no gift at all", async () => {
  const refused = route({
    error: { code: "P0002", message: "restart_unavailable" },
  });

  const known = await refused.ask();
  const malformed = await refused.ask({ groupId: "not-an-id" });
  const empty = await refused.ask(null);

  expect(known.status).toBe(404);
  await expect(known.json()).resolves.toEqual({ error: "restart_unavailable" });
  expect(malformed.status).toBe(404);
  await expect(malformed.json()).resolves.toEqual({
    error: "restart_unavailable",
  });
  expect(empty.status).toBe(404);
  expect(refused.rpc).toHaveBeenCalledOnce();
});

test("asks a signed-out donor to sign in before anything is read", async () => {
  const { ask, rpc } = route({ data: ready, signedIn: false });
  const response = await ask();

  expect(response.status).toBe(401);
  await expect(response.json()).resolves.toEqual({ error: "sign_in_required" });
  expect(rpc).not.toHaveBeenCalled();
});

test("answers nothing while online giving is closed, on an organization's name or after a fault", async () => {
  const closed = route({ data: ready, open: false });
  const onName = route({ data: ready });
  const broken = route({ error: { code: "57014", message: "timeout" } });
  const odd = route({ data: { ...ready, stopped_on: "yesterday" } });

  const answers = [
    await closed.ask(),
    await onName.ask({ groupId }, "give.example.org"),
    await broken.ask(),
    await odd.ask(),
  ];

  for (const response of answers) {
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "giving_unavailable",
    });
  }

  expect(closed.rpc).not.toHaveBeenCalled();
  expect(onName.rpc).not.toHaveBeenCalled();
});

test("names the address's organization, so that another organization's gift is no gift there", async () => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  const here = randomUUID();
  const own = "hope.donor.asymmetric.al";

  const { ask, rpc } = route({
    error: { code: "P0002", message: "restart_unavailable" },
  });

  const response = await ask(ASKED, own, { "x-asym-account-tenant": here });
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toEqual({
    error: "restart_unavailable",
  });
  expect(rpc).toHaveBeenLastCalledWith("recurring_restart_terms", {
    p_group: groupId,
    p_actor: { ...actor, account_organization: here },
  });

  await ask(ASKED, own, { "x-asym-account-tenant": "x" });
  expect(rpc).toHaveBeenLastCalledWith("recurring_restart_terms", {
    p_group: groupId,
    p_actor: { ...actor, account_organization: null },
  });

  vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
  await ask(ASKED, undefined, { "x-asym-account-tenant": here });
  expect(rpc).toHaveBeenLastCalledWith("recurring_restart_terms", {
    p_group: groupId,
    p_actor: actor,
  });
});
