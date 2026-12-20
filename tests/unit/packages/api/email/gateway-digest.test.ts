import { describe, expect, it, vi } from "vitest";

import {
  refuseMail,
  requestDigest,
} from "../../../../../packages/api/src/email/gateway";
import type {
  MailRefusal,
  MailRpcClient,
} from "../../../../../packages/api/src/email/gateway";

const refusal: MailRefusal = {
  tenantId: "tenant",
  purpose: "receipt",
  source: { kind: "staged_gift", id: "gift" },
  stagedGiftId: "gift",
  recipient: {
    kind: "donor",
    id: "donor",
    email: "donor@example.test",
    name: null,
    donorId: "donor",
  },
  submissionKey: "receipt/gift",
  metadata: {},
};

async function openRefusal(source: MailRefusal["source"]) {
  const rpc = vi.fn<MailRpcClient["rpc"]>(async () => ({
    data: { id: "log", created: true, status: "suppressed" },
    error: null,
  }));

  await refuseMail(
    { rpc },
    { ...refusal, source },
    {
      readSender: vi.fn(),
      sendEmail: vi.fn(),
      evaluateConsent: async () => ({
        allowed: false,
        reason: "do_not_contact",
        suppression_type: null,
        flags: { donor_found: true, do_not_contact: true, do_not_email: false },
        suppressions: [],
        message_type: "transactional",
        rule_version: "test",
      }),
    },
  );

  return rpc.mock.calls;
}

describe("mail request digests", () => {
  it("preserves the ordinary refusal and the unsigned request without a recipient name", async () => {
    await expect(openRefusal(refusal.source)).resolves.toMatchObject([
      [
        "mail_delivery_open_anchored",
        {
          p_request: {
            request_digest:
              "0c34266163120fcaced086aa66f801cb46b367dd6d87a01e876e037fa2b4aaac",
          },
        },
      ],
    ]);

    const content = {
      subject: "Receipt",
      html: "<p>Thanks</p>",
      text: "Thanks",
    };

    expect(
      requestDigest(
        { ...refusal, followUp: false, content: () => content },
        null,
        content,
      ),
    ).toBe("2535be4771ce6ce4fcd9f6590643fb8af900dcb4c702dcc51d584721696f987a");
  });

  it("includes enumerable source fields, with sorted keys and undefined represented as null", async () => {
    const expected =
      "326945c20fa5bc7859d7e9cbb1eda4f2424a876b98b6496a581dc276ddc59968";

    const first = {
      ...refusal.source,
      missing: undefined,
      extra: { z: false, a: [1, undefined] },
    };

    const second = {
      extra: { a: [1, null], z: false },
      missing: null,
      id: refusal.source.id,
      kind: refusal.source.kind,
    };

    for (const source of [first, second]) {
      await expect(openRefusal(source)).resolves.toMatchObject([
        [
          "mail_delivery_open_anchored",
          { p_request: { request_digest: expected } },
        ],
      ]);
    }
  });
});
