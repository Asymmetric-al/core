import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { readRequiredRow } from "../../../fixtures/pg-results";
import { readPgFailure } from "./harness";

const MIGRATION_PATH =
  "supabase/migrations/20270133010000_media_purge_2b_close_public_buckets.sql";

const IMAGE_LIMIT = "5242880";
const IMAGE_TYPES = ["image/gif", "image/jpeg", "image/png", "image/webp"];

const EXPECTED_AUTHENTICATED_POLICIES: [string, string, string[]][] = [
  ["Owner delete document-uploads", "DELETE", ["authenticated"]],
  ["Owner delete profiles", "DELETE", ["authenticated"]],
  ["editor images owner folder insert", "INSERT", ["authenticated"]],
  ["editor images owner folder update", "UPDATE", ["authenticated"]],
  ["editor images owner select", "SELECT", ["authenticated"]],
  ["profiles owner folder insert", "INSERT", ["authenticated"]],
  ["profiles owner folder update", "UPDATE", ["authenticated"]],
  ["profiles owner select", "SELECT", ["authenticated"]],
];

function readMigrationSql(): string {
  expect(existsSync(MIGRATION_PATH), `${MIGRATION_PATH} must exist`).toBe(true);

  return readFileSync(MIGRATION_PATH, "utf-8");
}

function stripOuterTransaction(sql: string): string {
  return sql
    .replace(/^\s*(?:--[^\n]*\r?\n|\s)*BEGIN\s*;\s*/i, "")
    .replace(/\s*COMMIT\s*;\s*(?:--[^\n]*\r?\n|\s)*$/i, "");
}

function extractCommentBlock(
  sql: string,
  startMarker: string,
  endMarker: string,
): string {
  const start = sql.indexOf(startMarker);
  const end = sql.indexOf(endMarker);
  expect(start, `missing marker ${startMarker}`).toBeGreaterThanOrEqual(0);
  expect(end, `missing marker ${endMarker}`).toBeGreaterThan(start);

  return sql
    .slice(start + startMarker.length, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*--\s?/, ""))
    .join("\n")
    .trim();
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 Media Purge PR 2b: close legacy public buckets (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function withRollback<T>(fn: () => Promise<T>): Promise<T> {
      await db.query("BEGIN");

      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function setupLegacyFixtures(id: Record<string, string>) {
      const legalEntityId = randomUUID();
      const donorPartyId = randomUUID();
      const missionaryPartyId = randomUUID();
      const donorId = randomUUID();
      const missionaryId = randomUUID();
      const postId = randomUUID();
      const commentId = randomUUID();
      const careActivityId = randomUUID();
      const careNoteId = randomUUID();

      await db.query(fixtureSql(id));
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, legal_name, country_code, currency)
         VALUES ($1, $2, 'MP2B Entity', 'MP2B Entity LLC', 'US', 'usd')`,
        [legalEntityId, id.TA],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         VALUES ($1, $2, 'MP2B Donor'), ($3, $2, 'MP2B Missionary')`,
        [donorPartyId, id.TA, missionaryPartyId],
      );
      await db.query(
        `INSERT INTO public.donors (id, tenant_id, party_id, profile_id)
         VALUES ($1, $2, $3, $4)`,
        [donorId, id.TA, donorPartyId, id.UDON],
      );
      await db.query(
        `INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, profile_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [missionaryId, id.TA, missionaryPartyId, legalEntityId, id.UDEV],
      );
      await db.query(
        `INSERT INTO public.member_care_activities (id, tenant_id, missionary_id, author_user_id, type, description)
         VALUES ($1, $2, $3, $4, 'pastoral_note', '<p>clean care activity</p>')`,
        [careActivityId, id.TA, missionaryId, id.UFC],
      );
      await db.query(
        `INSERT INTO public.member_care_private_notes (id, tenant_id, missionary_id, author_user_id, content)
         VALUES ($1, $2, $3, $4, '<p>clean private note</p>')`,
        [careNoteId, id.TA, missionaryId, id.UFC],
      );
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, ministry_assignment_id, content)
         VALUES ($1, $2, $3, '<p>clean post</p>')`,
        [postId, id.TA, missionaryId],
      );
      await db.query(
        `INSERT INTO public.post_comments (id, tenant_id, post_id, user_id, content)
         VALUES ($1, $2, $3, $4, 'clean comment')`,
        [commentId, id.TA, postId, id.UDON],
      );

      return {
        donorId,
        missionaryId,
        postId,
        commentId,
        careActivityId,
        careNoteId,
      };
    }

    async function runMigrationInSavepoint(sql: string) {
      await db.query("SAVEPOINT mp2b_run");

      try {
        await db.query(stripOuterTransaction(sql));
        await db.query("RELEASE SAVEPOINT mp2b_run");

        return {
          code: null as string | null,
          message: "",
          detail: "",
          hint: "",
        };
      } catch (error) {
        const pgError = readPgFailure(error);

        await db.query("ROLLBACK TO SAVEPOINT mp2b_run");

        return {
          code: pgError.code ?? "?",
          message: pgError.message ?? String(error),
          detail: pgError.detail ?? "",
          hint: pgError.hint ?? "",
        };
      }
    }

    async function bucketPublicMap() {
      const { rows } = await db.query<{
        id: string;
        public: boolean;
        size: string | null;
        types: string[] | null;
      }>(
        `SELECT id, public, file_size_limit::text AS size, allowed_mime_types::text[] AS types
           FROM storage.buckets
          ORDER BY id`,
      );

      return Object.fromEntries(rows.map((row) => [row.id, row]));
    }

    it("closes profiles and document-uploads at chain head while preserving email-assets public flag, bucket limits, storage.objects rows, and authenticated owner policies", async () => {
      const by = await bucketPublicMap();
      expect(by.profiles).toMatchObject({
        public: false,
        size: IMAGE_LIMIT,
      });
      expect([...(readRequiredRow(by.profiles).types ?? [])].sort()).toEqual(
        IMAGE_TYPES,
      );

      expect(by["document-uploads"]).toMatchObject({
        public: false,
        size: IMAGE_LIMIT,
      });
      expect(
        [...(readRequiredRow(by["document-uploads"]).types ?? [])].sort(),
      ).toEqual(IMAGE_TYPES);

      expect(by["email-assets"]).toMatchObject({
        public: true,
        size: IMAGE_LIMIT,
      });
      expect(
        [...(readRequiredRow(by["email-assets"]).types ?? [])].sort(),
      ).toEqual(IMAGE_TYPES);

      expect(by["eve-replay-artifacts"]).toMatchObject({ public: false });

      const { rows: policies } = await db.query<{
        policyname: string;
        cmd: string;
        roles: string[];
        permissive: string;
      }>(
        `SELECT policyname, cmd, roles::text[] AS roles, permissive
           FROM pg_catalog.pg_policies
          WHERE schemaname = 'storage'
            AND tablename = 'objects'
          ORDER BY policyname`,
      );

      expect(policies.map((p) => [p.policyname, p.cmd, p.roles])).toEqual(
        EXPECTED_AUTHENTICATED_POLICIES,
      );
      expect(
        policies.filter(
          (p) =>
            p.permissive === "PERMISSIVE" &&
            (p.cmd === "SELECT" || p.cmd === "ALL") &&
            p.roles.some((r) => r === "anon" || r === "public" || r === "-"),
        ),
      ).toEqual([]);

      const migrationSql = readMigrationSql();
      await withRollback(async () => {
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        const profileKey = `avatars/${id.TA}/${id.UDON}/${randomUUID()}.webp`;
        const editorKey = `editor/${id.TA}/${id.UFC}/${randomUUID()}.png`;
        await db.query(
          `INSERT INTO storage.objects (bucket_id, name, owner)
           VALUES ('profiles', $1, $2), ('document-uploads', $3, $4)`,
          [profileKey, id.UDON, editorKey, id.UFC],
        );
        await db.query(
          `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
        );

        const outcome = await runMigrationInSavepoint(migrationSql);
        expect(outcome.code, outcome.message).toBeNull();

        const afterBuckets = await bucketPublicMap();
        expect(readRequiredRow(afterBuckets.profiles).public).toBe(false);
        expect(readRequiredRow(afterBuckets["document-uploads"]).public).toBe(
          false,
        );
        expect(readRequiredRow(afterBuckets["email-assets"]).public).toBe(true);

        const { rows: kept } = await db.query<{
          bucket_id: string;
          name: string;
        }>(
          `SELECT bucket_id, name
             FROM storage.objects
            WHERE (bucket_id = 'profiles' AND name = $1)
               OR (bucket_id = 'document-uploads' AND name = $2)
            ORDER BY bucket_id`,
          [profileKey, editorKey],
        );

        expect(kept).toEqual([
          { bucket_id: "document-uploads", name: editorKey },
          { bucket_id: "profiles", name: profileKey },
        ]);
      });
    });

    it.each([
      [
        "public.profiles.avatar_url",
        "https://example.supabase.co/storage/v1/object/public/profiles/avatars/t/u/legacy.webp",
      ],
      [
        "public.donors.avatar_url",
        "https://example.supabase.co/storage/v1/render/image/public/profiles/avatars/t/u/legacy.png?width=128",
      ],
      [
        "public.missionaries.cover_url",
        "https://example.supabase.co/storage/v1/object/public/profiles/covers/t/u/legacy.jpg",
      ],
      [
        "public.member_care_activities.description",
        '<p>Check <img src="https://example.supabase.co/storage/v1/object/public/document-uploads/editor/t/u/care.png" /></p>',
      ],
      [
        "public.member_care_private_notes.content",
        '<p>Note <img src="https://example.supabase.co/storage/v1/render/image/public/document-uploads/editor/t/u/note.webp" /></p>',
      ],
      [
        "public.posts.content",
        '<p>Mixed-case <img src="https://example.supabase.co/STORAGE/V1/OBJECT/PUBLIC/DOCUMENT-UPLOADS/editor/t/u/post.jpg" /></p>',
      ],
      [
        "public.post_comments.content",
        "Comment https://example.supabase.co/storage/v1/render/image/public/profiles/avatars/t/u/comment.webp",
      ],
    ] as const)(
      "fails closed with ERRCODE 55000 and leaves both buckets public = true when legacy URL exists in %s",
      async (target, legacyUrl) => {
        const migrationSql = readMigrationSql();
        await withRollback(async () => {
          const id = fixtureIds();
          const refs = await setupLegacyFixtures(id);

          if (target === "public.profiles.avatar_url") {
            await db.query(
              `UPDATE public.profiles SET avatar_url = $1 WHERE id = $2`,
              [legacyUrl, id.UDON],
            );
          } else if (target === "public.donors.avatar_url") {
            await db.query(
              `UPDATE public.donors SET avatar_url = $1 WHERE id = $2`,
              [legacyUrl, refs.donorId],
            );
          } else if (target === "public.missionaries.cover_url") {
            await db.query(
              `UPDATE public.missionaries SET cover_url = $1 WHERE id = $2`,
              [legacyUrl, refs.missionaryId],
            );
          } else if (target === "public.member_care_activities.description") {
            await db.query("SET LOCAL session_replication_role = 'replica'");
            await db.query(
              `UPDATE public.member_care_activities SET description = $1 WHERE id = $2`,
              [legacyUrl, refs.careActivityId],
            );
            await db.query("SET LOCAL session_replication_role = 'origin'");
          } else if (target === "public.member_care_private_notes.content") {
            await db.query("SET LOCAL session_replication_role = 'replica'");
            await db.query(
              `UPDATE public.member_care_private_notes SET content = $1 WHERE id = $2`,
              [legacyUrl, refs.careNoteId],
            );
            await db.query("SET LOCAL session_replication_role = 'origin'");
          } else if (target === "public.posts.content") {
            await db.query(
              `UPDATE public.posts SET content = $1 WHERE id = $2`,
              [legacyUrl, refs.postId],
            );
          } else if (target === "public.post_comments.content") {
            await db.query(
              `UPDATE public.post_comments SET content = $1 WHERE id = $2`,
              [legacyUrl, refs.commentId],
            );
          }

          await db.query(
            `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
          );

          const outcome = await runMigrationInSavepoint(migrationSql);
          expect(outcome.code, target).toBe("55000");
          const combined = `${outcome.message}\n${outcome.detail}`;
          expect(combined).toContain(`${target}=1`);
          expect(outcome.hint).toContain("scripts/db/import-care-images.mjs");
          expect(outcome.hint).toContain("scripts/db/import-donor-avatars.mjs");
          expect(outcome.hint).toContain("missionaries.cover_url");
          expect(outcome.hint).toContain("posts.content");
          expect(outcome.hint).toContain("post_comments.content");
          expect(outcome.hint).toContain("GIF");
          expect(outcome.hint).toContain("unowned");
          expect(outcome.hint).toContain("render/image/public");

          const after = await bucketPublicMap();
          expect(readRequiredRow(after.profiles).public).toBe(true);
          expect(readRequiredRow(after["document-uploads"]).public).toBe(true);
        });
      },
    );

    it("reports exact counts for multiple non-zero legacy tables simultaneously on ERRCODE 55000 refusal", async () => {
      const migrationSql = readMigrationSql();
      await withRollback(async () => {
        const id = fixtureIds();
        const refs = await setupLegacyFixtures(id);
        await db.query(
          `UPDATE public.profiles SET avatar_url = 'https://example.supabase.co/storage/v1/object/public/profiles/avatars/a.webp'
            WHERE id IN ($1, $2)`,
          [id.UDON, id.UDEV],
        );
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `UPDATE public.member_care_private_notes
              SET content = '<img src="https://example.supabase.co/storage/v1/object/public/document-uploads/editor/n.png" />'
            WHERE id = $1`,
          [refs.careNoteId],
        );
        await db.query("SET LOCAL session_replication_role = 'origin'");
        await db.query(
          `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
        );

        const outcome = await runMigrationInSavepoint(migrationSql);
        expect(outcome.code).toBe("55000");
        const combined = `${outcome.message}\n${outcome.detail}`;
        expect(combined).toContain("public.profiles.avatar_url=2");
        expect(combined).toContain(
          "public.member_care_private_notes.content=1",
        );
        expect(combined).not.toContain("public.donors.avatar_url=");

        const after = await bucketPublicMap();
        expect(readRequiredRow(after.profiles).public).toBe(true);
        expect(readRequiredRow(after["document-uploads"]).public).toBe(true);
      });
    });

    it("detects JSON-escaped legacy care image URLs (\\/ and \\u002f) before closing buckets and safely ignores benign \\u0000 JSON", async () => {
      const migrationSql = readMigrationSql();
      await withRollback(async () => {
        const id = fixtureIds();
        const refs = await setupLegacyFixtures(id);
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `UPDATE public.member_care_activities
              SET description = $1
            WHERE id = $2`,
          [
            String.raw`{"type":"doc","content":[{"type":"image","attrs":{"src":"https:\/\/example.supabase.co\/storage\/v1\/object\/public\/document-uploads\/editor\/t\/u\/escaped.png"}}]}`,
            refs.careActivityId,
          ],
        );
        await db.query(
          `UPDATE public.member_care_private_notes
              SET content = $1
            WHERE id = $2`,
          [
            String.raw`{"type":"doc","content":[{"type":"image","attrs":{"src":"https:\u002f\u002fexample.supabase.co\u002fstorage\u002fv1\u002fobject\u002fpublic\u002fdocument-uploads\u002feditor\u002ft\u002fu\u002funicode.png"}}]}`,
            refs.careNoteId,
          ],
        );
        await db.query("SET LOCAL session_replication_role = 'origin'");
        await db.query(
          `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
        );

        const outcome = await runMigrationInSavepoint(migrationSql);
        expect(outcome.code).toBe("55000");
        const combined = `${outcome.message}\n${outcome.detail}`;
        expect(combined).toContain(
          "public.member_care_activities.description=1",
        );
        expect(combined).toContain(
          "public.member_care_private_notes.content=1",
        );

        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `UPDATE public.member_care_activities SET description = $1 WHERE id = $2`,
          [String.raw`{"note":"benign \u0000 text"}`, refs.careActivityId],
        );
        await db.query(
          `UPDATE public.member_care_private_notes SET content = '<p>clean</p>' WHERE id = $1`,
          [refs.careNoteId],
        );
        await db.query("SET LOCAL session_replication_role = 'origin'");

        const cleanOutcome = await runMigrationInSavepoint(migrationSql);
        expect(cleanOutcome.code, cleanOutcome.message).toBeNull();
      });
    });

    it.each([
      [
        "anon SELECT policy on profiles",
        `CREATE POLICY "mp2b_bad_anon_profiles" ON storage.objects FOR SELECT TO anon USING (bucket_id = 'profiles')`,
        "mp2b_bad_anon_profiles",
      ],
      [
        "PUBLIC SELECT policy on document-uploads",
        `CREATE POLICY "mp2b_bad_public_docs" ON storage.objects FOR SELECT TO PUBLIC USING (bucket_id = 'document-uploads')`,
        "mp2b_bad_public_docs",
      ],
      [
        "default PUBLIC SELECT policy with broad true predicate",
        `CREATE POLICY "mp2b_bad_broad_true" ON storage.objects FOR SELECT USING (true)`,
        "mp2b_bad_broad_true",
      ],
      [
        "anon ALL policy with broad non-bucket predicate",
        `CREATE POLICY "mp2b_bad_anon_all" ON storage.objects FOR ALL TO anon USING (owner IS NOT NULL)`,
        "mp2b_bad_anon_all",
      ],
      [
        "anon SELECT policy with OR disjunction bypassing bucket scoping",
        `CREATE POLICY "mp2b_bad_or_bypass" ON storage.objects FOR SELECT TO anon USING (bucket_id = 'email-assets' OR true)`,
        "mp2b_bad_or_bypass",
      ],
      [
        "anon SELECT policy with NOT negating another bucket",
        `CREATE POLICY "mp2b_bad_not_bucket" ON storage.objects FOR SELECT TO anon USING (NOT (bucket_id = 'email-assets'))`,
        "mp2b_bad_not_bucket",
      ],
      [
        "anon SELECT policy comparing bucket_id to itself",
        `CREATE POLICY "mp2b_bad_self_eq" ON storage.objects FOR SELECT TO anon USING (bucket_id = bucket_id)`,
        "mp2b_bad_self_eq",
      ],
      [
        "anon SELECT policy with bucket_id = ANY (ARRAY(SELECT id FROM storage.buckets))",
        `CREATE POLICY "mp2b_bad_any_subquery" ON storage.objects FOR SELECT TO anon USING (bucket_id = ANY (ARRAY(SELECT id FROM storage.buckets)))`,
        "mp2b_bad_any_subquery",
      ],
      [
        "anon SELECT policy with CASE WHEN true THEN true ELSE bucket_id = 'email-assets' END",
        `CREATE POLICY "mp2b_bad_case_when" ON storage.objects FOR SELECT TO anon USING (CASE WHEN true THEN true ELSE bucket_id = 'email-assets' END)`,
        "mp2b_bad_case_when",
      ],
    ] as const)(
      "fails closed with ERRCODE 55000 when unsafe storage.objects policy exists: %s",
      async (_label, createPolicySql, policyName) => {
        const migrationSql = readMigrationSql();
        await withRollback(async () => {
          await db.query(
            `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
          );
          await db.query(createPolicySql);

          const outcome = await runMigrationInSavepoint(migrationSql);
          expect(outcome.code, policyName).toBe("55000");
          expect(`${outcome.message}\n${outcome.detail}`).toContain(policyName);

          const after = await bucketPublicMap();
          expect(readRequiredRow(after.profiles).public).toBe(true);
          expect(readRequiredRow(after["document-uploads"]).public).toBe(true);
        });
      },
    );

    it("allows a strictly scoped anonymous SELECT policy on an unrelated non-target bucket (negative control)", async () => {
      const migrationSql = readMigrationSql();
      await withRollback(async () => {
        await db.query(
          `UPDATE storage.buckets SET public = true WHERE id IN ('profiles', 'document-uploads')`,
        );
        await db.query(
          `CREATE POLICY "mp2b_ok_anon_email_assets" ON storage.objects FOR SELECT TO anon USING (bucket_id = 'email-assets')`,
        );

        const outcome = await runMigrationInSavepoint(migrationSql);
        expect(outcome.code, outcome.message).toBeNull();

        const after = await bucketPublicMap();
        expect(readRequiredRow(after.profiles).public).toBe(false);
        expect(readRequiredRow(after["document-uploads"]).public).toBe(false);
        expect(readRequiredRow(after["email-assets"]).public).toBe(true);
      });
    });

    it("is idempotent when re-run clean, passes its read-only completion check, and its commented Down SQL restores public = true inside a rolled-back transaction", async () => {
      const migrationSql = readMigrationSql();

      const checkSql = extractCommentBlock(
        migrationSql,
        "-- Check begins",
        "-- Check ends",
      );

      const { rows: checkRows } = await db.query<{ committed: boolean }>(
        checkSql,
      );

      expect(checkRows).toEqual([{ committed: true }]);

      const downSql = stripOuterTransaction(
        extractCommentBlock(migrationSql, "-- Down begins", "-- Down ends"),
      );

      expect(downSql).toContain("UPDATE storage.buckets");

      await withRollback(async () => {
        const rerun = await runMigrationInSavepoint(migrationSql);
        expect(rerun.code, rerun.message).toBeNull();
        const afterRerun = await bucketPublicMap();
        expect(readRequiredRow(afterRerun.profiles).public).toBe(false);
        expect(readRequiredRow(afterRerun["document-uploads"]).public).toBe(
          false,
        );
        expect(readRequiredRow(afterRerun["email-assets"]).public).toBe(true);

        await db.query(downSql);
        const afterDown = await bucketPublicMap();
        expect(readRequiredRow(afterDown.profiles).public).toBe(true);
        expect(readRequiredRow(afterDown["document-uploads"]).public).toBe(
          true,
        );
        expect(readRequiredRow(afterDown["email-assets"]).public).toBe(true);
        expect(readRequiredRow(afterDown["eve-replay-artifacts"]).public).toBe(
          false,
        );
      });

      const restored = await bucketPublicMap();
      expect(readRequiredRow(restored.profiles).public).toBe(false);
      expect(readRequiredRow(restored["document-uploads"]).public).toBe(false);
    });
  },
);
