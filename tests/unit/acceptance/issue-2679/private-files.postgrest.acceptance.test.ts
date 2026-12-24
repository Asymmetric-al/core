import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";

import type { Database } from "@asym/database/types";

const API = process.env.WP6_MEDIA_IT_URL ?? "";
const DATABASE = process.env.WP6_MEDIA_IT_DATABASE_URL ?? "";
const ANON = process.env.WP6_MEDIA_IT_ANON_KEY ?? "";
const SERVICE = process.env.WP6_MEDIA_IT_SERVICE_KEY ?? "";
const READY = Boolean(API && DATABASE && ANON && SERVICE);

const isLocalStack = () =>
  isLoopbackDatabaseUrl(DATABASE) &&
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(API).hostname);

const CONTENTS = `al3552-private-file-${randomUUID()}`;
const NEIGHBOUR_CONTENTS = `al3552-neighbour-file-${randomUUID()}`;
const organization = randomUUID();
const otherOrganization = randomUUID();
const file = randomUUID();

const PRIVATE_FILES = {
  "cms-media": { path: `${organization}/${file}`, type: "image/jpeg" },
  "core-imports": {
    path: `${organization}/${file}/input.ndjson`,
    type: "application/x-ndjson",
  },
  "document-uploads": {
    path: `editor/${organization}/${randomUUID()}/${file}.jpg`,
    type: "image/jpeg",
  },
  "eve-replay-artifacts": {
    path: `${organization}/${file}.json`,
    type: "application/json",
  },
  "gift-files": {
    path: `${organization}/${file}.pdf`,
    type: "application/pdf",
  },
  "private-files": {
    path: `${organization}/${file}`,
    type: "application/pdf",
  },
  profiles: {
    path: `avatars/${organization}/${randomUUID()}/${file}.jpg`,
    type: "image/jpeg",
  },
};

const PEOPLE = {
  "a donor": [organization, "donor", null, false],
  "a missionary": [organization, "missionary", null, false],
  "Finance staff": [organization, "staff", "finance", false],
  "Member Care staff": [organization, "staff", "member_care", false],
  "an organization administrator": [organization, "staff", "hr", true],
  "another organization's administrator": [
    otherOrganization,
    "staff",
    "hr",
    true,
  ],
};

const files = Object.entries(PRIVATE_FILES).map(([bucket, stored]) => ({
  bucket,
  ...stored,
  neighbour: stored.path.replace(organization, otherOrganization),
}));

test.runIf(process.env.GITHUB_JOB === "local-supabase" && !READY)(
  "local-supabase supplies the Storage stack (fails, never skips)",
  () => expect(READY).toBe(true),
);

describe.skipIf(!READY)(
  "AL-3552: a private file the server stored leaves Storage only through the server (real Storage API, real sessions)",
  () => {
    if (READY && !isLocalStack()) {
      throw new Error("Refusing to use a Supabase stack that is not local");
    }

    const db = new Client({ connectionString: DATABASE });
    let accepted = false;
    const people: string[] = [];
    const tokens = new Map<string, string>();

    function storageAs(key: string, bearer = key) {
      return createClient<Database>(API, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${bearer}` } },
      }).storage;
    }

    function storageOf(person: string) {
      const token = tokens.get(person);

      if (!token) {
        throw new Error(`${person} has no session`);
      }

      return storageAs(ANON, token);
    }

    async function signIn(person: string) {
      const email = `al3552-${randomUUID()}@example.test`;
      const password = randomUUID();

      const admin = createClient<Database>(API, SERVICE, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const created = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });

      const id = created.data.user?.id;

      if (!id) {
        throw new Error(`${person} has no account`);
      }

      people.push(id);

      const session = await createClient<Database>(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.signInWithPassword({ email, password });

      const token = session.data.session?.access_token;

      if (!token) {
        throw new Error(`${person} could not sign in`);
      }

      tokens.set(person, token);

      return id;
    }

    async function whatComesOut(
      storage: ReturnType<typeof storageAs>,
      { bucket, path }: (typeof files)[number],
    ) {
      const folder = path.slice(0, path.lastIndexOf("/"));
      const download = await storage.from(bucket).download(path);
      const listed = await storage.from(bucket).list(folder);
      const signed = await storage.from(bucket).createSignedUrl(path, 60);

      return {
        contents: download.data ? await download.data.text() : null,
        names: (listed.data ?? []).map(({ name }) => name),
        signedLink: signed.data !== null,
      };
    }

    beforeAll(async () => {
      await db.connect();

      const marker = await db.query<{ kind: string }>(
        "select kind from platform.environment",
      );

      if (marker.rows[0]?.kind !== "disposable") {
        throw new Error("Refusing to seed a database that is not disposable");
      }

      accepted = true;

      await db.query(
        `insert into public.tenants (id, name, slug, status)
         select id, 'AL-3552 files', 'al3552-files-' || id, 'active'
           from unnest($1::uuid[]) id`,
        [[organization, otherOrganization]],
      );

      for (const [person, membership] of Object.entries(PEOPLE)) {
        const id = await signIn(person);

        await db.query("delete from authz.memberships where user_id = $1", [
          id,
        ]);
        await db.query(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, $3, $4, $5)`,
          [id, ...membership],
        );
      }

      for (const { bucket, path, neighbour, type } of files) {
        for (const [place, contents] of [
          [path, CONTENTS],
          [neighbour, NEIGHBOUR_CONTENTS],
        ] as const) {
          const stored = await storageAs(SERVICE)
            .from(bucket)
            .upload(place, new Blob([contents], { type }), {
              contentType: type,
            });

          if (stored.error) {
            throw stored.error;
          }
        }
      }
    });

    async function removeEverythingOwned() {
      const { admin } = createClient<Database>(API, SERVICE, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth;

      const steps = [
        ...files.map(({ bucket, path, neighbour }) => async () => {
          const { error } = await storageAs(SERVICE)
            .from(bucket)
            .remove([path, neighbour]);

          if (error) {
            throw error;
          }
        }),
        async () => {
          await db.query(
            "delete from authz.memberships where user_id = any($1)",
            [people],
          );
        },
        async () => {
          await db.query("delete from public.tenants where id = any($1)", [
            [organization, otherOrganization],
          ]);
        },
        ...people.map((id) => async () => {
          const { error } = await admin.deleteUser(id);

          if (error) {
            throw error;
          }
        }),
      ];

      const failures: unknown[] = [];

      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          "The clean-up left something behind",
        );
      }
    }

    afterAll(async () => {
      try {
        if (accepted) {
          await removeEverythingOwned();
        }
      } finally {
        await db.end();
      }
    });

    it("knows every private bucket, and email pictures are the only public one", async () => {
      const buckets = await db.query<{ id: string; public: boolean }>(
        `select id, public from storage.buckets order by id collate "C"`,
      );

      expect(
        buckets.rows.filter((row) => !row.public).map(({ id }) => id),
      ).toEqual(Object.keys(PRIVATE_FILES).toSorted());
      expect(
        buckets.rows.filter((row) => row.public).map(({ id }) => id),
      ).toEqual(["email-assets"]);
    });

    it.each(files)("holds the $bucket file for the server", async (stored) => {
      await expect(whatComesOut(storageAs(SERVICE), stored)).resolves.toEqual({
        contents: CONTENTS,
        names: [stored.path.slice(stored.path.lastIndexOf("/") + 1)],
        signedLink: true,
      });
    });

    it.each(files)(
      "refuses the $bucket file at the public address",
      async ({ bucket, path }) => {
        for (const address of ["object/public", "render/image/public"]) {
          const answer = await fetch(
            `${API}/storage/v1/${address}/${bucket}/${path}`,
          );

          expect([400, 404], address).toContain(answer.status);
          await expect(answer.text(), address).resolves.not.toContain(CONTENTS);
        }
      },
    );

    it.each(files)(
      "gives the $bucket file to no visitor and to nobody who is signed in",
      async (stored) => {
        const nothing = { contents: null, names: [], signedLink: false };

        await expect(whatComesOut(storageAs(ANON), stored)).resolves.toEqual(
          nothing,
        );

        for (const person of Object.keys(PEOPLE)) {
          await expect(
            whatComesOut(storageOf(person), stored),
            person,
          ).resolves.toEqual(nothing);
        }
      },
    );

    it.each(files)(
      "opens a link to the $bucket file only for the file it was signed for",
      async ({ bucket, path, neighbour }) => {
        const signed = await storageAs(SERVICE)
          .from(bucket)
          .createSignedUrl(path, 60);

        const link = new URL(signed.data?.signedUrl ?? "");
        const opened = await fetch(link);
        await expect(opened.text()).resolves.toBe(CONTENTS);

        const beside = await storageAs(SERVICE)
          .from(bucket)
          .download(neighbour);

        await expect(beside.data?.text()).resolves.toBe(NEIGHBOUR_CONTENTS);

        link.pathname = `/storage/v1/object/sign/${bucket}/${neighbour}`;
        const moved = await fetch(link);
        expect(moved.status).toBe(400);
        await expect(moved.text()).resolves.not.toContain(NEIGHBOUR_CONTENTS);
      },
    );
  },
);
