import { randomUUID } from "node:crypto";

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

import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 setting up the email address of a Support inbox",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    const { tenants, users, person, newDesk, leaves, holding } = desks;
    let guide: AddressSetupService;
    let desk: Desk;
    let bare: string;

    const {
      rowsOf,
      namedInbox,
      save,
      change,
      cancel,
      setupsFor,
      refusalOf,
      historyOf,
    } = addressSetups(db, () => guide);

    beforeAll(async () => {
      await db.connect();
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, { tenants, users });
      } finally {
        await db.end();
      }
    }, 300_000);

    describe("a draft", () => {
      it("starts with the choice alone, and another administrator goes on with it", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });
        const started = await save(desk.admin, { path: "existing" });

        expect(started).toMatchObject({
          stage: "draft",
          revision: 1,
          path: "existing",
          inboxId: null,
          publicAddress: null,
          mailService: null,
          startedBy: { id: desk.admin.login, name: "Ada" },
          changedBy: { id: desk.admin.login, name: "Ada" },
        });
        await expect(setupsFor(olga)).resolves.toStrictEqual([started]);

        const saved = await change(olga, started, {
          inboxId: bare,
          publicAddress: "DonorCare+gifts@harbor.example",
          mailService: "google",
        });

        expect(saved).toMatchObject({
          id: started.id,
          revision: 2,
          inboxId: bare,
          publicAddress: "DonorCare+gifts@harbor.example",
          mailService: "google",
          startedBy: { id: desk.admin.login, name: "Ada" },
          startedAt: started.startedAt,
          changedBy: { id: olga.login, name: "Olga" },
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([saved]);
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual([
          {
            verb: "address_setup_started",
            actor_profile_id: desk.admin.login,
            metadata: { setupId: started.id, revision: 1 },
          },
          {
            verb: "address_setup_changed",
            actor_profile_id: olga.login,
            metadata: { setupId: started.id, revision: 2 },
          },
        ]);
      });

      it("keeps the newer version when two administrators change it, and shows it to the second", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });
        const started = await save(desk.admin, { path: "existing" });

        const newer = await change(olga, started, {
          publicAddress: "care@harbor.example",
        });

        await expect(
          refusalOf(
            change(desk.admin, started, {
              publicAddress: "help@harbor.example",
            }),
          ),
        ).resolves.toStrictEqual({ refusal: "changed", current: newer });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([newer]);
        await expect(historyOf(desk.tenant)).resolves.toHaveLength(2);
      });

      it("settles a lost answer by asking again, and writes nothing twice", async () => {
        const start = { requestId: randomUUID(), path: "existing" } as const;
        const started = await save(desk.admin, start);

        await expect(save(desk.admin, start)).resolves.toStrictEqual(started);

        const saved = await change(desk.admin, started, {
          publicAddress: "care@harbor.example",
        });

        await expect(save(desk.admin, start)).resolves.toStrictEqual(saved);
        await expect(historyOf(desk.tenant)).resolves.toHaveLength(2);
        await expect(
          save(desk.admin, { ...start, path: "new" }),
        ).rejects.toMatchObject({
          code: "22023",
          message: "save_support_address_setup: support_address_request_reused",
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([saved]);
      });

      it("writes nothing when nothing changed", async () => {
        const started = await save(desk.admin, {
          path: "existing",
          publicAddress: "care@harbor.example",
        });

        await expect(change(desk.admin, started, {})).resolves.toStrictEqual(
          started,
        );
        await expect(historyOf(desk.tenant)).resolves.toHaveLength(1);
      });

      it("remembers the address of each path when an administrator goes back and forth", async () => {
        const started = await save(desk.admin, {
          path: "existing",
          publicAddress: "care@harbor.example",
          mailService: "google",
        });

        const switched = await change(desk.admin, started, {
          path: "new",
          publicAddress: "care@support.harbor.example",
        });

        expect(switched).toMatchObject({
          path: "new",
          publicAddress: "care@support.harbor.example",
          mailService: "google",
          addresses: {
            existing: "care@harbor.example",
            new: "care@support.harbor.example",
          },
        });
        await expect(
          change(desk.admin, switched, {
            path: "existing",
            publicAddress: switched.addresses.existing,
          }),
        ).resolves.toMatchObject({
          publicAddress: "care@harbor.example",
          addresses: {
            existing: "care@harbor.example",
            new: "care@support.harbor.example",
          },
        });
      });
    });

    describe("what is already taken", () => {
      it("sends the administrator to the setup that already has this inbox or this address", async () => {
        const other = await namedInbox(desk.tenant, "Field Support");

        const started = await save(desk.admin, {
          path: "existing",
          inboxId: bare,
          publicAddress: "Care@harbor.example",
        });

        await expect(
          refusalOf(save(desk.admin, { inboxId: bare })),
        ).resolves.toMatchObject({
          refusal: "inbox_in_setup",
          setupId: started.id,
        });
        await expect(
          refusalOf(
            save(desk.admin, {
              path: "existing",
              inboxId: other,
              publicAddress: "care@harbor.example",
            }),
          ),
        ).resolves.toMatchObject({
          refusal: "address_in_setup",
          setupId: started.id,
        });

        const second = await save(desk.admin, { inboxId: other });

        await expect(
          refusalOf(change(desk.admin, second, { inboxId: bare })),
        ).resolves.toMatchObject({
          refusal: "inbox_in_setup",
          setupId: started.id,
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([
          second,
          started,
        ]);
      });

      it("names the inbox that already uses the address, and keeps the address an inbox has", async () => {
        const known = `${desk.inbox}@help.example.test`;

        await expect(
          refusalOf(
            save(desk.admin, {
              path: "existing",
              inboxId: bare,
              publicAddress: known
                .toUpperCase()
                .replace(/@.*/, (domain) => domain.toLowerCase()),
            }),
          ),
        ).resolves.toMatchObject({
          refusal: "address_in_use",
          inboxId: desk.inbox,
        });
        await expect(
          refusalOf(
            save(desk.admin, {
              path: "existing",
              inboxId: desk.inbox,
              publicAddress: "care@harbor.example",
            }),
          ),
        ).resolves.toMatchObject({ refusal: "inbox_has_address" });
        await expect(
          save(desk.admin, {
            path: "existing",
            inboxId: desk.inbox,
            publicAddress: known,
          }),
        ).resolves.toMatchObject({
          inboxId: desk.inbox,
          publicAddress: known,
        });
      });

      it("refuses an inbox that is not there, in this organization or in another", async () => {
        const elsewhere = await newDesk("B");

        await expect(
          refusalOf(save(desk.admin, { inboxId: "inbox-nowhere" })),
        ).resolves.toMatchObject({ refusal: "inbox_gone" });
        await expect(
          refusalOf(save(desk.admin, { inboxId: elsewhere.inbox })),
        ).resolves.toMatchObject({ refusal: "inbox_gone" });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([]);
      });

      it("says nothing about a draft in another organization", async () => {
        const elsewhere = await newDesk("B");

        const theirs = await save(elsewhere.admin, {
          path: "existing",
          publicAddress: "care@harbor.example",
        });

        await expect(
          save(desk.admin, {
            path: "existing",
            publicAddress: "care@harbor.example",
          }),
        ).resolves.toMatchObject({ publicAddress: "care@harbor.example" });
        await expect(
          change(desk.admin, theirs, { publicAddress: "help@harbor.example" }),
        ).rejects.toMatchObject({ code: "P0002" });
        await expect(setupsFor(elsewhere.admin)).resolves.toStrictEqual([
          theirs,
        ]);
      });

      it("stops at 20 unfinished setups", async () => {
        const first = await save(desk.admin);
        await db.query(
          "INSERT INTO private.support_address_setups (tenant_id, id) SELECT $1, gen_random_uuid() FROM generate_series(1, 19)",
          [desk.tenant],
        );

        await expect(refusalOf(save(desk.admin))).resolves.toMatchObject({
          refusal: "too_many",
        });
        await expect(
          change(desk.admin, first, { path: "new" }),
        ).resolves.toMatchObject({ path: "new" });
      });

      it("lets only one of two administrators start with the same inbox at the same moment", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });

        const answers = await Promise.allSettled([
          save(desk.admin, { inboxId: bare }),
          save(olga, { inboxId: bare }),
        ]);

        const [winner] = answers.flatMap((answer) =>
          answer.status === "fulfilled" ? [answer.value] : [],
        );

        const refused = answers.filter(({ status }) => status === "rejected");

        expect(refused).toMatchObject([
          {
            reason: {
              code: "setup_inbox_in_setup",
              details: { setupId: winner?.id },
            },
          },
        ]);
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([winner]);
      });
    });

    describe("ending a setup", () => {
      it("ends it for everybody, and frees the inbox and the address", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });

        const started = await save(desk.admin, {
          path: "existing",
          inboxId: bare,
          publicAddress: "care@harbor.example",
        });

        await expect(cancel(olga, started)).resolves.toMatchObject({
          id: started.id,
          stage: "canceled",
          revision: 2,
          publicAddress: "care@harbor.example",
          changedBy: { id: olga.login, name: "Olga" },
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([]);
        await expect(
          refusalOf(change(desk.admin, started, { path: "new" })),
        ).resolves.toMatchObject({
          refusal: "ended",
          current: { id: started.id, stage: "canceled" },
        });
        await expect(
          save(desk.admin, {
            path: "existing",
            inboxId: bare,
            publicAddress: "care@harbor.example",
          }),
        ).resolves.toMatchObject({ stage: "draft", inboxId: bare });
      });

      it("ends it once, however often it is asked", async () => {
        const started = await save(desk.admin, { path: "new" });
        const requestId = randomUUID();
        const canceled = await cancel(desk.admin, started, requestId);

        await expect(
          cancel(desk.admin, started, requestId),
        ).resolves.toStrictEqual(canceled);
        await expect(cancel(desk.admin, started)).resolves.toStrictEqual(
          canceled,
        );
        await expect(historyOf(desk.tenant)).resolves.toStrictEqual([
          {
            verb: "address_setup_started",
            actor_profile_id: desk.admin.login,
            metadata: { setupId: started.id, revision: 1 },
          },
          {
            verb: "address_setup_canceled",
            actor_profile_id: desk.admin.login,
            metadata: { setupId: started.id, revision: 2 },
          },
        ]);
      });

      it("does not end a setup that somebody changed in the meantime", async () => {
        const started = await save(desk.admin, { path: "new" });
        const newer = await change(desk.admin, started, { inboxId: bare });

        await expect(
          refusalOf(cancel(desk.admin, started)),
        ).resolves.toMatchObject({ refusal: "changed", current: newer });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([newer]);
      });
    });

    describe("while the switch is off", () => {
      it("starts and changes nothing, and still shows and ends what was begun", async () => {
        const started = await save(desk.admin, { path: "new" });
        const off = await loadAddressSetup("false");

        for (const wanted of [
          { setupId: null, expectedRevision: null },
          { setupId: started.id, expectedRevision: started.revision },
        ]) {
          await expect(
            off.saveAddressSetup(desk.admin.ports, {
              requestId: randomUUID(),
              ...wanted,
              inboxId: bare,
              path: "existing",
              publicAddress: null,
              mailService: null,
            }),
          ).rejects.toMatchObject({ code: "address_setup_off" });
        }

        await expect(
          off.readAddressSetups(desk.admin.ports),
        ).resolves.toMatchObject({
          allowed: true,
          canStart: false,
          setups: [started],
        });
        await expect(
          off.cancelAddressSetup(desk.admin.ports, {
            requestId: randomUUID(),
            setupId: started.id,
            expectedRevision: started.revision,
          }),
        ).resolves.toMatchObject({ id: started.id, stage: "canceled" });
        await expect(
          guide.readAddressSetups(desk.admin.ports),
        ).resolves.toMatchObject({ canStart: true, setups: [] });
      });
    });

    describe("who may set up an address", () => {
      it("shows other staff nothing and lets them change nothing", async () => {
        const started = await save(desk.admin, {
          path: "existing",
          publicAddress: "care@harbor.example",
        });

        await expect(
          guide.readAddressSetups(desk.ana.ports),
        ).resolves.toMatchObject({
          allowed: false,
        });
        await expect(
          change(desk.ana, started, { path: "new" }),
        ).rejects.toMatchObject({
          code: "42501",
          message:
            "save_support_address_setup: support_settings_need_tenant_administrator",
        });
        await expect(
          guide.cancelAddressSetup(desk.ana.ports, {
            requestId: randomUUID(),
            setupId: started.id,
            expectedRevision: started.revision,
          }),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([started]);
      });

      it("keeps out donors, missionaries and somebody whose access ended", async () => {
        const donor = await person(desk.tenant, "Dora", { role: "donor" });

        const worker = await person(desk.tenant, "Will", {
          role: "missionary",
        });

        const olga = await person(desk.tenant, "Olga", { admin: true });
        const started = await save(olga, { path: "new" });
        await leaves(olga);

        for (const outsider of [donor, worker, olga]) {
          await expect(
            guide.readAddressSetups(outsider.ports),
          ).rejects.toMatchObject({ code: "42501" });
          await expect(save(outsider)).rejects.toMatchObject({ code: "42501" });
        }

        await expect(setupsFor(desk.admin)).resolves.toMatchObject([
          { id: started.id, startedBy: { id: olga.login } },
        ]);
      });

      it("refuses a save whose administrator loses the right while it waits", async () => {
        const olga = await person(desk.tenant, "Olga", { admin: true });

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "UPDATE authz.memberships SET is_tenant_admin = false WHERE user_id = $1",
            [olga.login],
          );

          const attempt = save(olga, { path: "new" }).catch(
            (error: unknown) => error,
          );

          await waitedFor();
          await holder.query("COMMIT");
          await expect(attempt).resolves.toMatchObject({ code: "42501" });
        });
        await expect(setupsFor(desk.admin)).resolves.toStrictEqual([]);
      });

      it("gives a signed-in browser and the server key no way around the commands", async () => {
        await expect(
          rowsOf(
            `SELECT DISTINCT held.grantee::regrole::text AS holder
               FROM pg_class AS c
               JOIN pg_attribute AS a ON a.attrelid = c.oid
              CROSS JOIN LATERAL (
                SELECT grantee FROM aclexplode(c.relacl) UNION SELECT grantee FROM aclexplode(a.attacl)) AS held
              WHERE c.oid IN ('private.support_address_setups'::regclass, 'private.support_address_requests'::regclass)
                AND held.grantee <> c.relowner`,
          ),
        ).resolves.toStrictEqual([{ holder: "tenant_guard" }]);
        await expect(
          rowsOf(
            `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
              WHERE oid IN ('private.support_address_setups'::regclass, 'private.support_address_requests'::regclass)
              ORDER BY relname`,
          ),
        ).resolves.toStrictEqual([
          {
            relname: "support_address_requests",
            relrowsecurity: true,
            relforcerowsecurity: true,
          },
          {
            relname: "support_address_setups",
            relrowsecurity: true,
            relforcerowsecurity: true,
          },
        ]);
      });
    });
  },
);
