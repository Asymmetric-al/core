import { randomBytes, randomUUID } from "node:crypto";

import { sendPreparedEmail } from "@asym/email";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  readReplyDesk,
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { deliverFrozenMail } from "../../../../packages/api/src/email/frozen-mail";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readText } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressMail } from "./support-address-mail-harness";
import type { Arrival } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import {
  ADMIN_URL,
  holdMailPart,
  IN_MIGRATE_JOB,
  MAIL_PART_WAIT_MS,
  releaseMailPart,
  serviceClient,
} from "./wp8b-3-p3-harness";

const PUBLIC = "care@church.example";

const sentSchema = z.looseObject({
  from: z.string(),
  to: z.string(),
  reply_to: z.string(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 replies from a live Support address",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { tenants, users, newDesk, agent, covers } = supportDesks(db);
    const calls: z.infer<typeof sentSchema>[] = [];

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const { rowsOf, namedInbox, save, register, activate } = addressSetups(
      db,
      () => guide,
    );

    const { arrives, route } = addressMail(db, () => ({
      owners,
      tenant: desk.tenant,
      domain,
    }));

    const service = serviceClient(ADMIN_URL);

    const worker = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      const { data, error } = await service.rpc(
        readText(/\/rpc\/(\w+)$/.exec(pathname)?.[1]),
        readRow(await new Response(init?.body).json()),
      );

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    });

    const provider = async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(sentSchema.parse(await new Response(init?.body).json()));

      return Response.json({ id: `msg_${randomUUID()}` });
    };

    async function readSender(tenantId: string) {
      const [row] = await rowsOf(
        `SELECT id, default_from_email, default_from_name, resend_api_key_encrypted
           FROM public.tenant_email_settings WHERE tenant_id = $1`,
        [tenantId],
      );

      return {
        id: readText(row?.id),
        is_connected: true,
        default_from_email: readText(row?.default_from_email),
        default_from_name: readText(row?.default_from_name),
        reply_to_email: null,
        resend_api_key_encrypted: readText(row?.resend_api_key_encrypted),
      };
    }

    const deliver = async (record: { tenantId: string; recordId: string }) => {
      await deliverFrozenMail(
        worker,
        { ...record, purpose: "support_reply" },
        {
          isEnabled: () => true,
          readSender,
          sendPreparedEmail,
          audit: async () => undefined,
        },
      );
    };

    const asAna = (): ReplyMailPorts => ({
      ...desk.ana.ports,
      isEnabled: () => true,
      readSender,
      deliver,
    });

    const sends = ({ from = domain, receives = false } = {}) =>
      db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, default_from_email, default_from_name, resend_api_key_encrypted,
            inbound_domain_proven, inbound_domain_proven_at)
         VALUES ($1, true, 'office@' || $2::text, 'Harbor Mission', $3,
                 CASE WHEN $4::boolean THEN $2::text END, CASE WHEN $4::boolean THEN now() END)`,
        [
          desk.tenant,
          from,
          encryptResendApiKey("re_fixture_not_a_key"),
          receives,
        ],
      );

    async function goesLive(setup: SupportAddressSetup) {
      await agent(desk.ana, desk.tenant);
      await covers(desk.ana, { ...desk, inbox: readText(setup.inboxId) });
      const proof = await owners.routeProof(desk.tenant, setup);

      return { live: await activate(desk.admin, setup), proof };
    }

    async function forwards() {
      await owners.mailbox(desk.tenant, PUBLIC);

      return await register(
        desk.admin,
        await save(desk.admin, {
          path: "existing",
          inboxId: bare,
          publicAddress: PUBLIC,
          mailService: "google",
        }),
      );
    }

    const receives = async (inbox = bare) =>
      await register(
        desk.admin,
        await save(desk.admin, {
          path: "new",
          inboxId: inbox,
          publicAddress: `care@${domain}`,
        }),
      );

    async function conversationOf(
      setup: SupportAddressSetup,
      arrival: Arrival = {},
    ) {
      const mail = await arrives({
        at: readText(setup.receivingAddress),
        replyTo: [],
        ...arrival,
      });

      await route(mail);

      const [row] = await rowsOf(
        "SELECT conversation_id AS id FROM public.support_messages WHERE inbound_email_id = $1",
        [mail],
      );

      return readText(row?.id);
    }

    async function targetOf(conversation: string) {
      const seen = await readReplyDesk(asAna(), conversation);

      if (!seen.enabled) {
        throw new Error("Replies are off");
      }

      return seen.target;
    }

    const problemOf = async (conversation: string) =>
      (await targetOf(conversation)).problem?.code ?? null;

    async function reviewed(conversation: string) {
      const { messageId, messagesSeen, fingerprint, ...target } =
        await targetOf(conversation);

      const to = readText(target.to);

      const { draft, review } = await saveReplyDraft(asAna(), conversation, {
        draftId: randomUUID(),
        revision: 0,
        answersMessageId: messageId,
        messagesSeen,
        fingerprint,
        to,
        body: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "It did. Thank you!" }],
            },
          ],
        },
        withSignature: false,
      });

      if (!review.ready) {
        throw new Error(review.problem.message);
      }

      return {
        draftId: draft.id,
        revision: draft.revision,
        digest: review.digest,
        to,
      };
    }

    beforeAll(async () => {
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
      await db.connect();
      await holdMailPart(db);
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    }, MAIL_PART_WAIT_MS);

    beforeEach(async () => {
      vi.stubGlobal("fetch", provider);
      calls.length = 0;
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => vi.unstubAllGlobals());

    afterAll(async () => {
      vi.unstubAllEnvs();

      try {
        await db.query(
          "DELETE FROM private.support_address_mail WHERE tenant_id = ANY ($1)",
          [tenants],
        );
        await removeTenantsAndLogins(db, { tenants, users });
        await owners.leave();
      } finally {
        await releaseMailPart(db);
        await db.end();
      }
    }, 300_000);

    it("leaves from the organization's sender and comes back to the public address", async () => {
      await sends();
      const { live } = await goesLive(await forwards());
      const conversation = await conversationOf(live);

      await expect(targetOf(conversation)).resolves.toMatchObject({
        to: "jane@writer.example",
        senderEmail: `office@${domain}`,
        problem: null,
      });

      await sendPreparedReply(
        asAna(),
        conversation,
        await reviewed(conversation),
      );

      expect(calls).toStrictEqual([
        expect.objectContaining({
          from: `Harbor Mission <office@${domain}>`,
          to: "jane@writer.example",
          reply_to: PUBLIC,
        }),
      ]);
    });

    it("stops while the proof of the route is gone, also where the older settings would let it go", async () => {
      await sends({ receives: true });
      const { live, proof } = await goesLive(await receives());
      const conversation = await conversationOf(live);
      await expect(problemOf(conversation)).resolves.toBeNull();

      await owners.losesProof(proof, "connection_changed");

      await expect(problemOf(conversation)).resolves.toBe(
        "return_route_missing",
      );

      await owners.routeProof(desk.tenant, live);

      await expect(problemOf(conversation)).resolves.toBe(
        "return_route_missing",
      );

      await activate(desk.admin, live);

      await expect(problemOf(conversation)).resolves.toBeNull();
    });

    it("counts no proof for another address", async () => {
      await sends({ receives: true });
      const { live, proof } = await goesLive(await receives());
      const conversation = await conversationOf(live);

      await owners.provesAnother(proof, `help@${domain}`);

      await expect(problemOf(conversation)).resolves.toBe(
        "return_route_missing",
      );
    });

    it("stops while the owner of the proofs is absent", async () => {
      await sends({ receives: true });
      const { live } = await goesLive(await receives());
      const conversation = await conversationOf(live);

      await owners.without(
        "private.mail_reply_proof_current(uuid, uuid)",
        async () => {
          await expect(problemOf(conversation)).resolves.toBe(
            "return_route_missing",
          );
        },
      );
    });

    it("keeps back a reply that was taken just before the proof was gone", async () => {
      await sends();
      const { live, proof } = await goesLive(await forwards());
      const conversation = await conversationOf(live);
      const records: { tenantId: string; recordId: string }[] = [];

      await sendPreparedReply(
        {
          ...asAna(),
          deliver: async (record) => {
            records.push(record);
          },
        },
        conversation,
        await reviewed(conversation),
      );
      await owners.losesProof(proof, "receiving_not_ready");

      expect(records).toHaveLength(1);

      for (const record of records) {
        await deliver(record);
      }

      expect(calls).toStrictEqual([]);
      await expect(
        rowsOf(
          "SELECT status, error_code FROM public.email_send_logs WHERE tenant_id = $1",
          [desk.tenant],
        ),
      ).resolves.toStrictEqual([
        { status: "not_sent", error_code: "return_route_missing" },
      ]);
    });

    it("never writes to an address of ours", async () => {
      await sends();
      const { live } = await goesLive(await forwards());

      for (const ours of [PUBLIC, readText(live.receivingAddress)]) {
        const conversation = await conversationOf(live, {
          replyTo: [ours.toUpperCase()],
        });

        await expect(problemOf(conversation), ours).resolves.toBe(
          "reply_address_ours",
        );
      }
    });

    it("does not count an address of ours as another person", async () => {
      await sends();
      const { live } = await goesLive(await forwards());

      const conversation = await conversationOf(live, {
        to: [PUBLIC, readText(live.receivingAddress)],
        cc: ["Husband <john@writer.example>"],
      });

      await expect(targetOf(conversation)).resolves.toMatchObject({
        others: 1,
      });
    });

    it("keeps the older way of an inbox whose setup is not finished", async () => {
      await sends({ from: "help.example.test", receives: true });
      const address = `${desk.inbox}@help.example.test`;
      await owners.mailbox(desk.tenant, address);

      const setup = await register(
        desk.admin,
        await save(desk.admin, {
          path: "existing",
          inboxId: desk.inbox,
          publicAddress: address,
          mailService: "google",
        }),
      );

      await agent(desk.ana, desk.tenant);
      await covers(desk.ana, desk);

      const mail = await arrives({ to: [address], replyTo: [] });
      await route(mail);

      const [row] = await rowsOf(
        "SELECT conversation_id AS id FROM public.support_messages WHERE inbound_email_id = $1",
        [mail],
      );

      const conversation = readText(row?.id);

      await expect(problemOf(conversation)).resolves.toBeNull();

      await owners.routeProof(desk.tenant, setup);
      await activate(desk.admin, setup);

      await expect(problemOf(conversation)).resolves.toBeNull();

      await db.query(
        "UPDATE public.tenant_email_settings SET inbound_domain_proven = NULL, inbound_domain_proven_at = NULL WHERE tenant_id = $1",
        [desk.tenant],
      );

      await expect(problemOf(conversation)).resolves.toBeNull();
    });
  },
);
