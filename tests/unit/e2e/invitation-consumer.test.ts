import { expect, test } from "vitest";

import { runInvitationConsumer } from "../../e2e/helpers/invitation-consumer";

test("loads the invitation job outside Next.js and refuses to run without the local stack", async () => {
  await expect(
    runInvitationConsumer([], {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: "https://core.example",
      RESEND_BASE_URL: "https://mail.example",
      SKIP_ENV_VALIDATION: "1",
    }),
  ).rejects.toThrow("Invitation test requires loopback auth and mail.");
}, 60_000);
