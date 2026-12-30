import { stubIdentityRequests } from "./identity-transport";
import { assert, describe, expect, it, vi } from "vitest";

import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const CONTEXT = {
  request: new Request("http://localhost:3000/auth/link/s"),
  selector: "s".repeat(43),
  path: "/auth/link/selector",
  recoveryPath: "/forgot-password",
  tenantId: "1f1e2d3c-4b5a-4968-8776-655443322110",
  nameGeneration: 7,
  surface: "donor_account" as const,
  landingId: "l".repeat(43),
  csrf: "c".repeat(43),
};

describe("AL-2671 N4 2b (ruling D4): the registration landing step", () => {
  it("is a producer of the doorway that asks, after the press, for the password the person will sign in with", async () => {
    stubIdentityRequests(
      { linkNamesGivingHistory: async () => true },
      async (input) =>
        Response.json(
          new Request(input).url.endsWith("/rpc/mail_read_tenant_sender")
            ? null
            : [{ name: "Harbor Trust" }],
        ),
    );
    const producer = doorwayProducer("registration");
    expect(producer?.kind).toBe("registration");
    assert.isDefined(producer);
    const view = await producer.landing(CONTEXT);
    expect(view.title).toBe("Finish creating your account");
    expect(view.form).toMatchObject({
      step: "password",
      button: "Create account",
      password: { label: "Password" },
    });
    const recovery = doorwayProducer("recovery");
    assert.isDefined(recovery);
    expect((await recovery.landing(CONTEXT)).form).toMatchObject({
      password: { label: "New password" },
    });
  });
});
