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
import { addressJourneys } from "./support-address-journeys";
import { addressMail } from "./support-address-mail-harness";
import { addressOwners } from "./support-address-owners";
import type { AddressOwners } from "./support-address-owners";
import { supportDesks } from "./support-desk-harness";
import type { Desk } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const SIGNS_IN = { refusal: "address_signs_in" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 a Support address with which somebody signs in",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    const { tenants, users, newDesk, leaves, agent } = desks;
    let guide: AddressSetupService;
    let owners: AddressOwners;
    let desk: Desk;
    let bare: string;
    let domain: string;

    const setups = addressSetups(db, () => guide);
    const { namedInbox, save, activate, refusalOf } = setups;
    const place = () => ({ owners, desk, bare, domain });

    const { receives, readied } = addressJourneys(
      db,
      {
        desks,
        setups,
        mail: addressMail(db, () => ({ owners, tenant: desk.tenant, domain })),
      },
      place,
    );

    const address = () => `care@${domain}`;

    const tries = (publicAddress = address()) =>
      save(desk.admin, { path: "new", inboxId: bare, publicAddress });

    const signsInWith = (login: string, email = address()) =>
      db.query(
        "UPDATE auth.users SET email = $2, email_confirmed_at = now() WHERE id = $1",
        [login, email],
      );

    async function givesWith(tenant: string, mailbox: string) {
      const login = randomUUID();
      const loginAddress = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
      users.push(login);
      await db.query("BEGIN");
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [login, loginAddress],
      );
      await db.query(
        "INSERT INTO private.donor_logins (tenant_id, mailbox, login_address, user_id) VALUES ($1, $2, $3, $4)",
        [tenant, mailbox, loginAddress, login],
      );
      await db.query(
        "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'donor')",
        [login, tenant],
      );
      await db.query("COMMIT");

      return login;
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
      await agent(desk.ana, desk.tenant);
      await owners.connects(desk.tenant, { domains: { [domain]: "ready" } });
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, { tenants, users });
        await owners.leave();
      } finally {
        await db.end();
      }
    }, 300_000);

    it("is refused for somebody on staff, in any capitals", async () => {
      await signsInWith(desk.ben.login);

      for (const spelled of [address(), `Care@${domain}`]) {
        await expect(refusalOf(tries(spelled))).resolves.toStrictEqual(
          SIGNS_IN,
        );
      }
    });

    it("is refused for a donor of this organization", async () => {
      await givesWith(desk.tenant, address());

      await expect(refusalOf(tries())).resolves.toStrictEqual(SIGNS_IN);
    });

    it("is refused for the other login of somebody on staff", async () => {
      const elsewhere = await newDesk("B");
      const own = `ben-${randomUUID()}@home.example`;
      const other = await givesWith(elsewhere.tenant, address());
      await signsInWith(desk.ben.login, own);
      await db.query(
        "UPDATE private.donor_logins SET known_logins = ARRAY[$2::uuid] WHERE user_id = $1",
        [other, desk.ben.login],
      );

      await expect(refusalOf(tries())).resolves.toStrictEqual(SIGNS_IN);
    });

    it("says nothing about the account of somebody without access here", async () => {
      const elsewhere = await newDesk("B");
      await signsInWith(elsewhere.ana.login);
      await givesWith(elsewhere.tenant, `gifts@${domain}`);

      const other = await namedInbox(desk.tenant, "Gifts");
      await expect(tries()).resolves.toMatchObject({
        publicAddress: address(),
      });
      await expect(
        save(desk.admin, {
          path: "new",
          inboxId: other,
          publicAddress: `gifts@${domain}`,
        }),
      ).resolves.toMatchObject({ publicAddress: `gifts@${domain}` });
    });

    it("can be used once that person has left", async () => {
      await signsInWith(desk.ben.login);
      await leaves(desk.ben);

      await expect(tries()).resolves.toMatchObject({
        publicAddress: address(),
      });
    });

    it("cannot be registered when somebody began to sign in with it after the draft", async () => {
      const draft = await tries();
      await signsInWith(desk.ben.login);

      await expect(
        refusalOf(setups.register(desk.admin, draft)),
      ).resolves.toStrictEqual(SIGNS_IN);
    });

    it("cannot go live when somebody began to sign in with it meanwhile", async () => {
      const setup = await receives();
      await readied(setup);
      await signsInWith(desk.ben.login);

      await expect(
        refusalOf(activate(desk.admin, setup)),
      ).resolves.toStrictEqual({
        refusal: "not_ready",
        unmet: [{ outcome: "address_signs_in" }],
      });
    });

    it("answers only about the organization that asks", async () => {
      await signsInWith(desk.ben.login);
      const other = await newDesk("B");

      await expect(
        setups.asGuard(
          other.tenant,
          "SELECT private.support_address_signs_in($1, $2) AS known",
          [desk.tenant, address()],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    });
  },
);
