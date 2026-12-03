import { describe, expect, it, vi } from "vitest";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../../packages/api/src/donate/guest/intake-handler";

// N5 part 2 invariant 2 and section 4 test 2 (AL-2671): on an organization's
// name, giving is guest giving only. An explicit signed-in mode or the donor
// account surface is refused before any session is read or any row written.

const ORGANIZATION = "www.hope-mission.org";
const CORE_DONOR = "give.asymmetric.al";

function intake(host: string, payload: Record<string, unknown>) {
  return new Request(`https://${host}/api/donate`, {
    method: "POST",
    headers: {
      host,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.4",
    },
    body: JSON.stringify({
      key: "browser-key-0001",
      lines: [
        { fundId: "11111111-1111-4111-8111-111111111111", amountCents: 6000 },
      ],
      coverFees: false,
      paymentMethod: "card",
      isAnonymous: false,
      contact: { email: "d@example.test", firstName: "D", lastName: "Donor" },
      challengeToken: "token-1",
      ...payload,
    }),
  });
}

function setup() {
  const rpc = vi.fn(async () => ({ data: null, error: { message: "stop" } }));
  const resolveActor = vi.fn(async () => null);
  const verifyChallenge = vi.fn(async () => ({ ok: true as const }));
  const handler = createGuestIntakeHandler({
    enabled: () => true,
    challengeSecret: () => "1x0000000000000000000000000000000AA",
    verifyChallenge,
    rpc: () => rpc as never,
    sendFirst: vi.fn(),
    clientSecret: vi.fn(),
    isHomeHost: async () => true,
    resolveActor,
  });
  return { handler, rpc, resolveActor, verifyChallenge };
}

describe("signed-in giving on an organization's name", () => {
  it.each([
    [{ mode: "signed_in" }],
    [{ mode: "signed_in", surface: "donor_account" }],
    [{ mode: "signed_in", surface: "website" }],
    [{ mode: "guest", surface: "donor_account" }],
  ])(
    "the intake refuses %j with no session read and no call",
    async (payload) => {
      const s = setup();
      const response = await s.handler(intake(ORGANIZATION, payload));
      expect(response.status).toBe(400);
      expect(s.resolveActor).not.toHaveBeenCalled();
      expect(s.rpc).not.toHaveBeenCalled();
      expect(s.verifyChallenge).not.toHaveBeenCalled();
    },
  );

  it("guest giving there is unchanged (guard)", async () => {
    const s = setup();
    await s.handler(intake(ORGANIZATION, { mode: "guest" }));
    expect(s.verifyChallenge).toHaveBeenCalled();
    expect(s.resolveActor).not.toHaveBeenCalled();
  });

  it("Core's own donor name still reads the signed-in person (guard)", async () => {
    const s = setup();
    await s.handler(intake(CORE_DONOR, { mode: "signed_in" }));
    expect(s.resolveActor).toHaveBeenCalled();
  });

  it("the config read refuses the donor account surface there and asks nothing", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    const handler = createGivingConfigHandler({
      enabled: () => true,
      publishableKey: () => "pk_test_51giving",
      rpc: () => rpc,
    });
    const response = await handler(
      new Request(`https://${ORGANIZATION}/api/checkout/config`, {
        method: "POST",
        headers: { host: ORGANIZATION, "content-type": "application/json" },
        body: JSON.stringify({
          targets: [{ fundId: "11111111-1111-4111-8111-111111111111" }],
          surface: "donor_account",
        }),
      }),
    );
    expect(response.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });
});
