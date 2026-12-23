import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  anon,
  database,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import { GET as getSnapshot } from "../../../../packages/api/src/missionary-portal";
import { POST as addPartner } from "../../../../packages/api/src/missionary-portal/add-partner";
import {
  PATCH,
  POST_ACTIVITY,
} from "../../../../packages/api/src/missionary-portal/donor";
import { GET as listPartners } from "../../../../packages/api/src/missionary-portal/donors";
import { GET as getTasks } from "../../../../packages/api/src/missionary-portal/tasks";

import { readOptionalColumn } from "../../../fixtures/pg-results";
import {
  fixtureSetting,
  readResponseRows,
  readResponse,
  readResponseText,
} from "./harness";

vi.hoisted(() => {
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.WP5_IDENTITY_IT_URL ?? "http://127.0.0.1:1",
  );
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.WP5_IDENTITY_IT_SERVICE_KEY ?? "no-key",
  );
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const PEOPLE = ["adder", "other"] as const;

type Person = (typeof PEOPLE)[number];

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 WP5 rest, fix round F1 and F7 (the ruling on an added partner's visibility, items 1, 4, 5 and 6, and F1 rule 7): a partner added by hand is named, with its name and phone and no e-mail, to the missionary who added it and to no one else; a restricted Party or a preference that is not false hides it again; on real tokens and a real stack",
  () => {
    const TA = randomUUID();
    const user: Partial<Record<Person, string>> = {};
    const token: Partial<Record<Person, string>> = {};
    const membership: Partial<Record<Person, string>> = {};
    const workerParty: Partial<Record<Person, string>> = {};

    const partner = {
      name: `Hand Added ${TA.slice(0, 6)}`,
      phone: "+256 700 000 001",
      type: "Individual",
      frequency: "Monthly",
      location: "Gulu",
    };

    const added = { donorId: "", partyId: "" };

    const publicEnv = {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    };

    const db = new Client({ connectionString: database });

    const api = (
      path: string,
      init: Omit<RequestInit, "headers"> & {
        key: string;
        headers?: Record<string, string>;
      },
    ) =>
      fetch(`${url}/${path}`, {
        ...init,
        headers: {
          apikey: init.key,
          Authorization: `Bearer ${init.key}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
      });

    const request = (
      who: Person,
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      readResponseText(user, who);

      const requestHeaders = {
        authorization: `Bearer ${token[who]}`,
        "sec-fetch-site": "same-origin",
        "x-asym-role-class": "missionary",
        "x-asym-tenant": TA,
        "x-asym-assignment": readResponseText(membership, who),
      };

      const hasBody = Boolean(body);

      const init = hasBody
        ? {
            method,
            headers: {
              ...requestHeaders,
              "content-type": "application/json",
              ...headers,
            },
            body: JSON.stringify(body),
          }
        : { method, headers: { ...requestHeaders, ...headers } };

      return new NextRequest(`http://localhost${path}`, init);
    };

    const withDonor = (donorId = added.donorId) => ({
      params: Promise.resolve({ donorId }),
    });

    const edit = (name: string) => ({
      name,
      phone: partner.phone,
      mobile: "",
      work_phone: "",
      preferred_contact: "phone",
      location: partner.location,
      website: "",
      organization: "",
      spouse: "",
      birthday: "",
      anniversary: "",
    });

    const rowOf = async (donorId: string) =>
      readOptionalColumn(
        (
          await db.query(
            "select to_jsonb(d) - 'updated_at' as row from public.donors d where d.id = $1",
            [donorId],
          )
        ).rows[0],
        "row",
      );

    async function listed(who: Person) {
      const response = await listPartners(
        request(who, "GET", "/api/missionary/donors"),
      );

      expect(response.status).toBe(200);

      const donors = readResponseRows(
        readResponse(await response.json()).donors,
      );

      const row = donors.find((donor) => donor.id === added.donorId);

      return row
        ? {
            name: row.name,
            email: row.email,
            phone: row.phone,
            is_anonymous: row.is_anonymous,
            has_gift_history: row.has_gift_history,
          }
        : "absent";
    }

    async function writes(who: Person) {
      const path = `/api/missionary/donors/${added.donorId}`;

      const website = await PATCH(
        request(who, "PATCH", path, {
          website: "https://wp5-rest.example.test",
        }),
        withDonor(),
      );

      const activity = await POST_ACTIVITY(
        request(who, "POST", `${path}/activities`, {
          activityType: "note",
          note: "Met after the service",
        }),
        withDonor(),
      );

      const edited = await PATCH(
        request(who, "PATCH", path, edit(partner.name)),
        withDonor(),
      );

      return {
        website: website.status,
        activity: activity.status,
        edit: edited.status,
      };
    }

    async function preparePartnerFixture() {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;

      for (const who of PEOPLE) {
        const credentials = {
          email: `wp5rest-added-${who}-${TA}@example.test`,
          password: randomUUID(),
        };

        const created = await api("auth/v1/admin/users", {
          key: service,
          method: "POST",
          body: JSON.stringify({ ...credentials, email_confirm: true }),
        });

        expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
        user[who] = readResponseText(await created.json(), "id");

        const login = await api("auth/v1/token?grant_type=password", {
          key: anon,
          method: "POST",
          body: JSON.stringify(credentials),
        });

        expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
        token[who] = readResponseText(await login.json(), "access_token");
        membership[who] = randomUUID();
        workerParty[who] = randomUUID();
      }

      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'WP5 rest added', 'wp5rest-added-' || $1::text)",
          [TA],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'A', 'US', 'usd', 'A')",
          [TA],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [Object.values(user)],
        );

        for (const who of PEOPLE) {
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role) values ($1, $2, $3, 'missionary')",
            [membership[who], user[who], TA],
          );
          await db.query(
            "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
            [workerParty[who], TA, `Worker ${who}`],
          );
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
            [TA, workerParty[who], user[who]],
          );
          await db.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
            [TA, user[who], workerParty[who]],
          );
        }

        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }

    beforeAll(preparePartnerFixture);

    async function cleanUpPartnerFixture() {
      process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnv.url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnv.key;

      try {
        await db.query("begin");

        for (const sql of [
          "delete from public.donor_activities where tenant_id = $1",
          "delete from public.crm_command_logs where tenant_id = $1",
          "delete from public.donors where tenant_id = $1",
          "delete from public.account_links where tenant_id = $1",
          "delete from public.missionaries where tenant_id = $1",
          "delete from public.parties where tenant_id = $1",
          "delete from public.legal_entities where tenant_id = $1",
          "delete from authz.memberships where tenant_id = $1",
          "delete from public.tenants where id = $1",
        ]) {
          await db.query(sql, [TA]);
        }

        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      } finally {
        await db.end();
        const failures: string[] = [];

        for (const who of PEOPLE) {
          if (user[who]) {
            const deleted = await api(`auth/v1/admin/users/${user[who]}`, {
              key: fixtureSetting(service),
              method: "DELETE",
            });

            if (!deleted.ok) {
              failures.push(`${who}: ${deleted.status}`);
            }
          }
        }

        expect(failures, "auth users the fixture could not delete").toEqual([]);
      }
    }

    afterAll(cleanUpPartnerFixture);

    it("the adding missionary adds a partner with a name and a phone and no e-mail and sees it named: its name and phone, no e-mail, not anonymous; a website, a logged activity and an edit without an e-mail succeed, and the e-mail stays empty (F7 item 1, F1 rule 7, F17 case 2; red: the route requires an e-mail, the row reads Anonymous partner with 404 on every write, and the edit requires an e-mail)", async () => {
      const response = await addPartner(
        request("adder", "POST", "/api/missionary/donors", partner, {
          "idempotency-key": randomUUID(),
        }),
      );

      expect(
        response.status,
        JSON.stringify(await response.clone().json()),
      ).toBe(201);
      Object.assign(added, await response.json());

      const stored = await db.query(
        "select email, giving_preferences from public.donors where id = $1",
        [added.donorId],
      );

      expect(stored.rows).toEqual([
        {
          email: null,
          giving_preferences: { defaultAnonymousToRecipient: false },
        },
      ]);
      await expect(listed("adder")).resolves.toEqual({
        name: partner.name,
        email: "",
        phone: partner.phone,
        is_anonymous: false,
        has_gift_history: false,
      });
      await expect(writes("adder")).resolves.toEqual({
        website: 200,
        activity: 201,
        edit: 200,
      });
      await expect(rowOf(added.donorId)).resolves.toMatchObject({
        email: null,
      });
    });

    it("a partner added with no phone has no preferred channel wherever the missionary reads it, the list and the snapshot, an empty preference sent back is refused 400, and an edit that leaves it out stores none (fix round F2 of 2859, AL-3535; red: both read email, and the edit stores email)", async () => {
      const name = `No Phone ${TA.slice(0, 6)}`;

      const response = await addPartner(
        request(
          "adder",
          "POST",
          "/api/missionary/donors",
          { ...partner, name, phone: null },
          { "idempotency-key": randomUUID() },
        ),
      );

      expect(response.status).toBe(201);
      const donorId = readResponseText(await response.json(), "donorId");

      const stored = async () =>
        readOptionalColumn(
          (
            await db.query(
              "select preferred_contact from public.donors where id = $1",
              [donorId],
            )
          ).rows[0],
          "preferred_contact",
        );

      await expect(stored()).resolves.toBeNull();

      const list = await listPartners(
        request("adder", "GET", "/api/missionary/donors"),
      );

      const row = readResponseRows(readResponse(await list.json()).donors).find(
        (donor) => donor.id === donorId,
      );

      const snapshot = await getSnapshot(
        request("adder", "GET", "/api/missionary/portal"),
      );

      const relationship = readResponseRows(
        readResponse(readResponse(await snapshot.json()).portal)
          .donorRelationships,
      ).find((donor) => donor.id === donorId);

      expect({
        list: row?.preferred_contact,
        snapshot: relationship?.preferredContact,
      }).toEqual({ list: null, snapshot: null });

      const cleared = await PATCH(
        request("adder", "PATCH", `/api/missionary/donors/${donorId}`, {
          ...edit(name),
          preferred_contact: null,
        }),
        withDonor(donorId),
      );

      expect(cleared.status).toBe(400);

      const edited = await PATCH(
        request("adder", "PATCH", `/api/missionary/donors/${donorId}`, {
          ...edit(name),
          phone: "",
          preferred_contact: undefined,
        }),
        withDonor(donorId),
      );

      expect(edited.status, await edited.clone().text()).toBe(200);
      await expect(stored()).resolves.toBeNull();
    });

    it("an edit whose body carries an e-mail is refused 400 and writes nothing, whatever the address: one the organization already holds and a fresh one (F17 cases 1 and 5; red: 409 for the held address, 200 for the fresh one)", async () => {
      expect(added.donorId).not.toBe("");
      const held = `wp5rest-held-${TA}@example.test`;
      await db.query(
        "insert into public.donors (tenant_id, party_id, name, email) values ($1, public.donor_party_for_insert($1, null, 'Held address', $2), 'Held address', $2)",
        [TA, held],
      );
      const before = await rowOf(added.donorId);
      const path = `/api/missionary/donors/${added.donorId}`;

      for (const [label, email] of [
        ["held", held],
        ["fresh", `wp5rest-fresh-${randomUUID()}@example.test`],
      ] as const) {
        const response = await PATCH(
          request("adder", "PATCH", path, { ...edit("Renamed"), email }),
          withDonor(),
        );

        expect([label, response.status]).toEqual([label, 400]);
      }

      await expect(rowOf(added.donorId)).resolves.toEqual(before);
    });

    it.each([
      ["type", "Church"],
      ["status", "At Risk"],
      ["frequency", "Quarterly"],
      ["title", "Pastor"],
      ["notes", "Met at the market"],
      ["street", "1 Main"],
      ["street2", "Unit 2"],
      ["city", "Gulu"],
      ["state", "Northern"],
      ["zip", "256"],
      ["tags", ["market"]],
    ])(
      "an edit that carries %s, which a missionary's save cannot store, is refused 400 by name and writes none of the request (AL-3535; red: 200, the other fields saved)",
      async (field, value) => {
        const before = await rowOf(added.donorId);

        const response = await PATCH(
          request("adder", "PATCH", `/api/missionary/donors/${added.donorId}`, {
            ...edit("Renamed"),
            [field]: value,
          }),
          withDonor(),
        );

        expect(response.status).toBe(400);
        expect(readResponse(await response.json()).error).toContain(field);
        await expect(rowOf(added.donorId)).resolves.toEqual(before);
      },
    );

    it("a named partner who is a real donor, with an address on file, is edited without an e-mail: 200, the name changes and the stored address does not (F17 case 3; red: the edit requires an e-mail, 400)", async () => {
      const realParty = randomUUID();
      const realDonor = randomUUID();
      const address = `wp5rest-real-${TA}@example.test`;
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Real donor')",
        [realParty, TA],
      );
      await db.query(
        "insert into public.donors (id, tenant_id, party_id, ministry_assignment_id, name, email, giving_preferences) values ($1, $2, $3, (select id from public.missionaries where tenant_id = $2 and party_id = $6), 'Real donor', $4, $5)",
        [
          realDonor,
          TA,
          realParty,
          address,
          { defaultAnonymousToRecipient: false },
          workerParty.adder,
        ],
      );

      const response = await PATCH(
        request(
          "adder",
          "PATCH",
          `/api/missionary/donors/${realDonor}`,
          edit("Real donor renamed"),
        ),
        withDonor(realDonor),
      );

      expect(response.status).toBe(200);
      await expect(rowOf(realDonor)).resolves.toMatchObject({
        name: "Real donor renamed",
        email: address,
      });
    });

    it("another missionary of the organization never holds the row: not in their partner list, snapshot or tasks, and their writes to it are 404 (F7 item 5)", async () => {
      expect(added.donorId).not.toBe("");
      await expect(listed("other")).resolves.toBe("absent");

      for (const response of [
        await getSnapshot(request("other", "GET", "/api/missionary/portal")),
        await getTasks(request("other", "GET", "/api/missionary/tasks")),
      ]) {
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(text).not.toContain(added.donorId);
        expect(text).not.toContain(partner.name);
      }

      await expect(writes("other")).resolves.toEqual({
        website: 404,
        activity: 404,
        edit: 404,
      });
    });

    it("a restricted Party wins over the preference: the adding missionary sees Anonymous partner and every write is 404 (F7 item 4)", async () => {
      expect(added.partyId).not.toBe("");
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = 'Partner in a closed country' where tenant_id = $1 and id = $2",
        [TA, added.partyId],
      );

      try {
        await expect(listed("adder")).resolves.toEqual({
          name: "Anonymous partner",
          email: "",
          phone: "",
          is_anonymous: true,
          has_gift_history: null,
        });
        await expect(writes("adder")).resolves.toEqual({
          website: 404,
          activity: 404,
          edit: 404,
        });
      } finally {
        await db.query(
          "update public.parties set security_level = 'standard', public_alias = null where tenant_id = $1 and id = $2",
          [TA, added.partyId],
        );
      }
    });

    it.each([
      ["an empty preference", {}],
      ["a preference switched on", { defaultAnonymousToRecipient: true }],
    ])(
      "%s, set in the fixture, hides the partner from the adding missionary again, and false names it again (F7 item 6: a hand-added partner has no e-mail to claim a login by)",
      async (_case, preference) => {
        expect(added.donorId).not.toBe("");
        await db.query(
          "update public.donors set giving_preferences = $2::jsonb where tenant_id = $1 and id = $3",
          [TA, preference, added.donorId],
        );

        try {
          await expect(listed("adder")).resolves.toMatchObject({
            name: "Anonymous partner",
            is_anonymous: true,
          });
          await expect(writes("adder")).resolves.toEqual({
            website: 404,
            activity: 404,
            edit: 404,
          });
        } finally {
          await db.query(
            "update public.donors set giving_preferences = $2::jsonb where tenant_id = $1 and id = $3",
            [TA, { defaultAnonymousToRecipient: false }, added.donorId],
          );
        }

        await expect(listed("adder")).resolves.toMatchObject({
          name: partner.name,
          is_anonymous: false,
        });
      },
    );
  },
);
