import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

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

import { readRows, readText } from "../../../fixtures/pg-results";
import { UNCLAIMED_MAIL_INDEX } from "../issue-1133/field-files";
import { statements } from "../shared/migration-sql";
import { migrationBody } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { addressSetups, loadAddressSetup } from "./support-address-harness";
import type { AddressSetupService } from "./support-address-harness";
import { addressMail } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const FILES = [
  "20270357366828_al1806_support_address_setup.sql",
  "20270357366829_al1806_support_address_registration.sql",
  "20270357366830_al1806_support_address_custody.sql",
  "20270357366831_al1806_support_address_activation.sql",
  "20270357366858_al1806_mail_ends.sql",
];

const up = (file: string) => migrationBody(`supabase/migrations/${file}`);

const down = (file: string) =>
  migrationBody(`supabase/migrations/rollback_${file}`);

const ADDED_FUNCTIONS = FILES.flatMap((file) =>
  Array.from(
    readFileSync(`supabase/migrations/${file}`, "utf-8").matchAll(
      /^CREATE FUNCTION ((?:private|public|tenant_guard)\.\w+)/gm,
    ),
    ([, name]) => `function ${name}(`,
  ),
);

const GIVEN_BACK = {
  "20270357366781_al1743_support_reply.sql": [
    "support_reply_target",
    "support_response_address",
    "support_return_address",
  ],
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the Support address setup goes back",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { tenants, users, newDesk, agent, covers } = supportDesks(db);

    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const { namedInbox, save, register, activate } = addressSetups(
      db,
      () => guide,
    );

    const { arrives, route } = addressMail(db, () => ({
      owners,
      tenant: desk.tenant,
      domain,
    }));

    async function undone(work: () => Promise<void>) {
      await db.query("BEGIN");

      try {
        await work();
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function asked(file: string) {
      await db.query("SAVEPOINT asked");

      try {
        await db.query(down(file));
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT asked");
      }
    }

    const catalog = async () =>
      readRows(
        (
          await db.query(
            `SELECT 'function' AS kind, p.oid::regprocedure::text AS name,
                    concat_ws(' ', md5(p.prosrc), p.proowner::regrole, p.prosecdef, p.provolatile, p.proacl,
                              p.proconfig, obj_description(p.oid, 'pg_proc')) AS text
               FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
              WHERE n.nspname IN ('public', 'private', 'tenant_guard')
              UNION ALL
             SELECT 'column', a.attrelid::regclass || '.' || a.attname,
                    concat_ws(' ', a.atttypid::regtype, a.attnotnull, a.attacl, pg_get_expr(d.adbin, d.adrelid))
               FROM pg_attribute AS a
               JOIN pg_class AS c ON c.oid = a.attrelid AND c.relkind = 'r'
               JOIN pg_namespace AS n ON n.oid = c.relnamespace AND n.nspname IN ('public', 'private')
               LEFT JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE a.attnum > 0 AND NOT a.attisdropped
              UNION ALL
             SELECT 'constraint', c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid)
               FROM pg_constraint AS c JOIN pg_namespace AS n ON n.oid = c.connamespace
              WHERE n.nspname IN ('public', 'private')
              UNION ALL
             SELECT 'index', i.indexrelid::regclass::text, pg_get_indexdef(i.indexrelid)
               FROM pg_index AS i JOIN pg_class AS c ON c.oid = i.indexrelid
               JOIN pg_namespace AS n ON n.oid = c.relnamespace
              WHERE n.nspname IN ('public', 'private')
              UNION ALL
             SELECT 'trigger', t.tgrelid::regclass || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text
               FROM pg_trigger AS t WHERE NOT t.tgisinternal
              UNION ALL
             SELECT 'policy', p.polrelid::regclass || '.' || p.polname,
                    concat_ws(' ', p.polcmd, p.polroles::regrole[], pg_get_expr(p.polqual, p.polrelid),
                              pg_get_expr(p.polwithcheck, p.polrelid))
               FROM pg_policy AS p
              ORDER BY 1, 2, 3`,
          )
        ).rows,
      ).map(
        ({ kind, name, text }) =>
          `${readText(kind)} ${readText(name)}: ${text === null ? "" : readText(text)}`,
      );

    async function registers() {
      return await register(
        desk.admin,
        await save(desk.admin, {
          path: "new",
          inboxId: bare,
          publicAddress: `care@${domain}`,
        }),
      );
    }

    beforeAll(async () => {
      await db.connect();
      owners = await addressOwners(db);
      guide = await loadAddressSetup("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      bare = await namedInbox(desk.tenant, "Donor Care");
      domain = `${randomUUID().slice(0, 8)}.harbor.example`;
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
      try {
        await db.query(
          "DELETE FROM private.support_address_mail WHERE tenant_id = ANY ($1)",
          [tenants],
        );
        await removeTenantsAndLogins(db, { tenants, users });
        await owners.leave();
      } finally {
        await db.end();
      }
    }, 300_000);

    it("rebuilds the unclaimed mail index outside the rollback transaction", async () => {
      const index = async () =>
        readRows(
          (
            await db.query(
              `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS definition
             FROM pg_index AS i
            WHERE i.indexrelid = to_regclass('public.email_inbound_unclaimed_receipt')`,
            )
          ).rows,
        );

      const before = await index();
      expect(before).toMatchObject([{ valid: true }]);

      try {
        await db.query(
          readFileSync(
            `supabase/migrations/rollback_${UNCLAIMED_MAIL_INDEX}`,
            "utf-8",
          ),
        );
        await expect(index()).resolves.toEqual([]);
      } finally {
        const forward = readFileSync(
          `supabase/migrations/${UNCLAIMED_MAIL_INDEX}`,
          "utf-8",
        );

        for (const statement of statements(forward)) {
          await db.query(statement);
        }
      }

      await expect(index()).resolves.toEqual(before);
    });

    it("starts with the newest file", () =>
      undone(async () => {
        const [setup, registration, custody, activation, ends] = FILES;

        await expect(asked(setup ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366829 first",
        });
        await expect(asked(registration ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366830 first",
        });
        await expect(asked(custody ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366858 first",
        });

        await expect(asked(activation ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366858 first",
        });

        await db.query(down(ends ?? ""));

        await expect(asked(custody ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366831 first",
        });

        await db.query(down(activation ?? ""));

        await expect(asked(registration ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "al1806: roll back 20270357366830 first",
        });
      }));

    it("stays while an address is live, and while mail is kept", async () => {
      const setup = await registers();
      const mail = await arrives({ at: `care@${domain}` });
      await expect(route(mail)).resolves.toMatchObject({ status: "kept" });
      await agent(desk.ana, desk.tenant);
      await covers(desk.ana, { ...desk, inbox: bare });
      await db.query(
        `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name)
         VALUES ($1, true, 'office@harbor.example', 'Harbor Mission')`,
        [desk.tenant],
      );
      await owners.routeProof(desk.tenant, setup);

      await undone(async () => {
        await db.query(down(FILES[4] ?? ""));
        await db.query(down(FILES[3] ?? ""));

        await expect(asked(FILES[2] ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "support_mail_is_still_kept",
        });
      });

      await activate(desk.admin, setup);

      await undone(async () => {
        await db.query(down(FILES[4] ?? ""));

        await expect(asked(FILES[3] ?? "")).rejects.toMatchObject({
          code: "55000",
          message: "support_address_is_live",
        });
      });
    });

    it("leaves nothing behind and can run again", async () => {
      await db.query(
        "DELETE FROM private.support_address_mail WHERE tenant_id = ANY ($1)",
        [tenants],
      );
      await db.query(
        `UPDATE private.support_address_setups
            SET state = 'open', activated_by = NULL, activated_at = NULL, route_proof_id = NULL,
                address_installed = false
          WHERE tenant_id = ANY ($1)`,
        [tenants],
      );

      await undone(async () => {
        await db.query("SET LOCAL search_path = ''");
        const before = await catalog();

        expect(
          ADDED_FUNCTIONS.filter(
            (name) => !before.some((line) => line.startsWith(name)),
          ),
        ).toStrictEqual([]);

        for (const file of FILES.toReversed()) {
          await db.query(down(file));
        }

        const left = await catalog();

        expect(
          ADDED_FUNCTIONS.filter((name) =>
            left.some((line) => line.startsWith(name)),
          ),
        ).toStrictEqual([]);
        expect(
          left.filter((line) =>
            /support_address_(?!reserved)|support_mail_(?!visib)|support_held_mail|support_owns_address|address_in_setup|live_support_address/.test(
              line,
            ),
          ),
        ).toStrictEqual([]);

        for (const [file, names] of Object.entries(GIVEN_BACK)) {
          const original = readFileSync(`supabase/migrations/${file}`, "utf-8");

          for (const name of names) {
            const { rows } = await db.query(
              "SELECT prosrc FROM pg_proc WHERE proname = $1",
              [name],
            );

            expect(original, name).toContain(
              readText(readRows(rows)[0]?.prosrc),
            );
          }
        }

        for (const file of FILES) {
          await db.query(up(file));
        }

        await expect(catalog()).resolves.toStrictEqual(before);
      });
    });
  },
);
