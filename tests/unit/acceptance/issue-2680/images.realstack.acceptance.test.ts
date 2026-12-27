import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  approveSql,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  rejectSql,
  reviewedAsStandardSql,
  versionOf,
  who,
  withdrawOwnSql,
  withdrawSql,
} from "./harness";
import { UPDATE_IMAGE_FIXTURES } from "./update-image-fixtures";
import {
  asCommentAuthors,
  commentsForReaderSql,
} from "../shared/comments-for-reader";

import type { Ids, Who } from "./harness";
import {
  readBoolean,
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NO_AUTHORITY =
  "tenant_guard: the caller does not hold the authority this command requires";

const NOT_OWN_UPLOAD = "tenant_guard: the upload is not the caller's own";
const NOT_OWN_IMAGE = "An image in this update is not one of your own";

const imageNode = (asset: string) => ({
  type: "image",
  attrs: { src: `/api/media/${asset}`, alt: null, title: null, width: "100%" },
});

const docWith = (title: string, assets: string[]) =>
  JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: title }] },
      ...assets.map(imageNode),
    ],
  });

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 2a: images of missionary updates in custody (invariants 6, 7 and 8; issue 2850 item 12)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const queryAs = asRole(db, id);
    const writeAs = keepAs(db, id);

    const missionary = who(id, "UM", "mM", "TA");
    const missionaryAsStaff = who(id, "UM", "mMS", "TA");
    const missionaryInB = who(id, "UM", "mMB", "TB");
    const secondMissionary = who(id, "UM2", "mM2", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");
    const follower = who(id, "UDA", "mDA", "TA");
    const nonFollower = who(id, "UD2", "mD2", "TA");
    const staffB = who(id, "UBS", "mBS", "TB");

    const staffBnamingA: Who = {
      sub: "UBS",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mBS },
    };

    const missionaryOfBnamingA: Who = {
      sub: "UMBO",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mMBO },
    };

    const revokedAsMissionary = who(id, "UMR", "mMR", "TA");
    const revokedAsDonor = who(id, "UMR", "mMRD", "TA");

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const read = (caller: Who | null, sql: string) =>
      caller ? queryAs("authenticated", caller, sql) : queryAs("anon", {}, sql);

    const act = (caller: Who, sql: string) =>
      writeAs("authenticated", caller, sql);

    const inSavepoint = async (body: () => Promise<void>) => {
      await db.query("savepoint s");

      try {
        await body();
      } finally {
        await db.query("rollback to savepoint s");
      }
    };

    const startSql = (tenant: string, size = 1000, mime = "image/png") =>
      `select public.start_own_media_upload(${lit(tenant)}, ${size}, ${lit(mime)}) as r`;

    const admitSql = (tenant: string, asset: string) =>
      `select public.admit_own_media_finalize(${lit(tenant)}, ${lit(asset)})`;

    const start = async (caller: Who = missionary, tenant: string = id.TA) => {
      const r = await act(caller, startSql(tenant));
      expect(r.code, r.message).toBeNull();

      return readText(readColumn(r.rows[0], "r", "asset_id"));
    };

    const ready = async (asset: string) => {
      await db.query(
        `update public.media_assets
            set status = 'ready', mime_type = 'image/png',
                content_hash = encode(sha256(id::text::bytea), 'hex'),
                master_key = 'test/' || id::text, byte_size = 1000, width = 10, height = 10
          where id = $1`,
        [asset],
      );

      return asset;
    };

    const ownImage = async (caller: Who = missionary, tenant = id.TA) =>
      await ready(await start(caller, tenant));

    const cmsImage = async () => {
      const r = await db.query(
        `insert into public.media_assets (tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height, created_by)
         values ($1, 'ready', 1000, 'image/png', 'image/png', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'cms/' || gen_random_uuid()::text, 1000, 10, 10, $2)
         returning id::text as id`,
        [id.TA, id.US],
      );

      return readRowId(r.rows[0]);
    };

    const submitSqlWith = (
      tenant: string,
      title: string,
      options: {
        post?: string;
        content?: string[];
        media?: string[] | null;
        visibility?: string;
        publish?: boolean;
        command?: "submit_ministry_update" | "save_ministry_update";
      },
    ) => {
      const media =
        options.media === null
          ? null
          : JSON.stringify(
              (options.media ?? []).map((asset) => ({
                url: `/api/media/${asset}`,
                type: "image",
              })),
            );

      return `select public.${options.command ?? "submit_ministry_update"}(${lit(tenant)}, ${options.post ? `${lit(options.post)}::uuid` : "null::uuid"}, ${lit(title)}, ${lit(docWith(title, options.content ?? []))}, ${media === null ? "null" : lit(media)}::jsonb, ${lit(options.visibility ?? "public")}, null, ${options.publish ?? true}, null::timestamptz, false) as id`;
    };

    const submit = async (
      title: string,
      options: Parameters<typeof submitSqlWith>[2] = {},
      caller: Who = missionary,
    ) => {
      const r = await act(caller, submitSqlWith(id.TA, title, options));
      expect(r.code, r.message).toBeNull();

      return readRowId(r.rows[0]);
    };

    const approve = async (post: string) => {
      const r = await act(
        reviewer,
        approveSql(id.TA, post, readInteger(await versionOf(db, post))),
      );

      expect(r.code, r.message).toBeNull();
    };

    const command = (sql: string) =>
      act(admin, sql).then((r) => expect(r.code, r.message).toBeNull());

    const restrict = (party: string, level: string) =>
      command(
        level === "standard"
          ? `select public.lift_worker_restriction(${lit(id.TA)}, ${lit(party)}, 'standard', false, 'Returned home') as r`
          : `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(party)}, ${lit(level)}, 'Cedar', null, 'Threat reported') as r`,
      );

    const uses = async (asset?: string) =>
      (
        await db.query<{
          asset_id: string;
          post_id: string | null;
          content_version: number | null;
        }>(
          `select asset_id::text, post_id::text, content_version
             from public.media_uses
            where tenant_id = $1 and ($2::uuid is null or asset_id = $2::uuid)
            order by asset_id, content_version`,
          [id.TA, asset ?? null],
        )
      ).rows;

    const written = async () =>
      (
        await db.query<{
          assets: number;
          uploads: number;
          uses: number;
          posts: number;
        }>(
          `select (select count(*)::int from public.media_assets where tenant_id = $1) assets,
                  (select count(*)::int from public.ministry_media_uploads where tenant_id = $1) uploads,
                  (select count(*)::int from public.media_uses where tenant_id = $1) uses,
                  (select count(*)::int from public.posts where tenant_id = $1) posts`,
          [id.TA],
        )
      ).rows[0];

    const tenantOf = async (caller: Who | null, asset: string) => {
      const r = caller
        ? await queryAs(
            "authenticated",
            { sub: caller.sub },
            `select tenant_id::text from public.resolve_signed_in_media_tenant(${lit(asset)})`,
          )
        : await queryAs(
            "anon",
            {},
            `select tenant_id::text from public.resolve_signed_in_media_tenant(${lit(asset)})`,
          );

      return r;
    };

    const served = async (caller: Who, asset: string) => {
      const tenant = await tenantOf(caller, asset);
      expect(tenant.code, tenant.message).toBeNull();

      if (tenant.rows.length === 0) {
        return false;
      }

      expect(tenant.rows).toEqual([{ tenant_id: id.TA }]);

      const r = await read(
        caller,
        `select public.resolve_signed_in_media_access(${lit(asset)}) as ok`,
      );

      expect(r.code, r.message).toBeNull();

      return readBoolean(readColumn(r.rows[0], "ok"));
    };

    it("the two upload commands take no owner, assignment, Party or profile argument", async () => {
      const r = await db.query(
        `select p.oid::regprocedure::text as fn, pg_catalog.pg_get_function_identity_arguments(p.oid) as args
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'tenant_guard')
            and p.proname in ('start_own_media_upload', 'admit_own_media_finalize')
          order by 1`,
      );

      expect(r.rows).toEqual([
        {
          fn: "admit_own_media_finalize(uuid,uuid)",
          args: "p_tenant_id uuid, p_asset_id uuid",
        },
        {
          fn: "start_own_media_upload(uuid,bigint,text)",
          args: "p_tenant_id uuid, p_byte_size bigint, p_mime_type text",
        },
        {
          fn: "tenant_guard.admit_own_media_finalize(uuid,uuid)",
          args: "p_tenant_id uuid, p_asset_id uuid",
        },
        {
          fn: "tenant_guard.start_own_media_upload(uuid,bigint,text)",
          args: "p_tenant_id uuid, p_byte_size bigint, p_mime_type text",
        },
      ]);
    });

    it("an own upload start records created_by and the caller's own ministry; every other caller is refused (42501) and nothing is written; a size or type outside the limits is refused (22023)", () =>
      inSavepoint(async () => {
        const asset = await start();
        expect(
          (
            await db.query(
              `select a.status, a.created_by::text, u.ministry_assignment_id::text, u.created_by::text as uploader
                 from public.media_assets a
                 join public.ministry_media_uploads u on u.tenant_id = a.tenant_id and u.asset_id = a.id
                where a.id = $1 and a.tenant_id = $2`,
              [asset, id.TA],
            )
          ).rows,
        ).toEqual([
          {
            status: "uploading",
            created_by: id.UM,
            ministry_assignment_id: id.mA,
            uploader: id.UM,
          },
        ]);
        const before = await written();

        const callers: [string, Who][] = [
          ...STAFF_ROLES.map(
            (r) =>
              [`staff ${r}`, who(id, `U_${r}`, `m_${r}`, "TA")] satisfies [
                string,
                Who,
              ],
          ),
          ["the administrator", admin],
          ["the missionary's own staff assignment", missionaryAsStaff],
          ["a donor of A", follower],
          ["a missionary of B naming A", missionaryOfBnamingA],
          ["B's staff naming A", staffBnamingA],
          ["a revoked missionary", revokedAsMissionary],
          ["a revoked missionary as a donor", revokedAsDonor],
        ];

        for (const [label, caller] of callers) {
          const r = await act(caller, startSql(id.TA));
          expect(r.code, `${label}: ${r.message}`).toBe("42501");
        }

        for (const role of ["anon", "service_role"]) {
          const r = await queryAs(role, {}, startSql(id.TA));
          expect(r.code, role).toBe("42501");
          expect(r.message).toMatch(/^permission denied for function /);
        }

        for (const [size, mime] of [
          [0, "image/png"],
          [15_728_641, "image/png"],
          [1000, "image/gif"],
        ] as const) {
          const r = await act(missionary, startSql(id.TA, size, mime));
          expect(r.code, `${size} ${mime}`).toBe("22023");
        }

        await expect(written()).resolves.toEqual(before);
      }));

    it("finalize admits only the upload's created_by with a live missionary assignment in their own ministry: another missionary, staff, a donor, B's missionary naming A and the author once revoked are refused (42501); a Web Studio upload is not the missionary's", () =>
      inSavepoint(async () => {
        const asset = await start();
        const own = await act(missionary, admitSql(id.TA, asset));
        expect(own.code, own.message).toBeNull();
        await ready(asset);
        const again = await act(missionary, admitSql(id.TA, asset));
        expect(again.code, again.message).toBeNull();

        const other = await act(secondMissionary, admitSql(id.TA, asset));
        expect(other.code).toBe("42501");
        expect(other.message).toBe(NOT_OWN_UPLOAD);

        for (const caller of [
          reviewer,
          admin,
          follower,
          missionaryAsStaff,
          revokedAsDonor,
        ]) {
          const r = await act(caller, admitSql(id.TA, asset));
          expect(r.code, r.message).toBe("42501");
          expect(r.message).toBe(NO_AUTHORITY);
        }

        expect(
          (await act(missionaryOfBnamingA, admitSql(id.TA, asset))).code,
        ).toBe("42501");
        const inB = await start(missionaryInB, id.TB);
        expect((await act(missionary, admitSql(id.TA, inB))).code).toBe(
          "42501",
        );
        const cms = await cmsImage();
        const cmsAdmit = await act(missionary, admitSql(id.TA, cms));
        expect(cmsAdmit.code).toBe("42501");
        expect(cmsAdmit.message).toBe(NOT_OWN_UPLOAD);

        await db.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [id.mM],
        );
        const revoked = await act(missionary, admitSql(id.TA, asset));
        expect(revoked.code).toBe("42501");
      }));

    it("an update names only its author's own ready images: another missionary's image, a Web Studio image, one still uploading or one of another organization is refused (22023) and nothing is written", () =>
      inSavepoint(async () => {
        const mine = await ownImage();
        const theirs = await ownImage(secondMissionary);
        const cms = await cmsImage();
        const uploading = await start();
        const inB = await ownImage(missionaryInB, id.TB);
        const before = await written();

        for (const [label, asset] of [
          ["another missionary's", theirs],
          ["Web Studio's", cms],
          ["still uploading", uploading],
          ["of another organization", inB],
        ] as const) {
          for (const where of ["content", "media"] as const) {
            const r = await act(
              missionary,
              submitSqlWith(
                id.TA,
                `Names ${label}`,
                where === "content" ? { content: [asset] } : { media: [asset] },
              ),
            );

            expect(r.code, `${label} in ${where}: ${r.message}`).toBe("22023");
            expect(r.message).toBe(NOT_OWN_IMAGE);
          }
        }

        await expect(written()).resolves.toEqual(before);

        const post = await submit("Names my own", {
          content: [mine],
          media: [mine],
        });

        expect(post).toMatch(/^[0-9a-f-]{36}$/);

        const edit = await act(
          missionary,
          submitSqlWith(id.TA, "Edited to name theirs", {
            post,
            content: [theirs],
          }),
        );

        expect(edit.code).toBe("22023");
      }));

    it.each(["submit_ministry_update", "save_ministry_update"] as const)(
      "%s drops the previous legacy image and attachments when the author saves the displayed custody media",
      (commandName) =>
        inSavepoint(async () => {
          const post = await submit("Previous update", { publish: false });
          await db.query(
            "update public.posts set image_url = $2, media = $3::jsonb where id = $1",
            [
              post,
              "https://example.org/legacy.jpg",
              JSON.stringify([
                { url: "https://example.org/attachment.jpg", type: "image" },
              ]),
            ],
          );
          const asset = await ownImage();

          const result = await act(
            missionary,
            submitSqlWith(id.TA, "Edited", {
              command: commandName,
              post,
              media: [asset],
              publish: false,
            }),
          );

          expect(result.code, result.message).toBeNull();

          const stored = await db.query(
            "select image_url, media from public.posts where id = $1",
            [post],
          );

          expect(stored.rows).toEqual([
            {
              image_url: null,
              media: [{ type: "image", url: `/api/media/${asset}` }],
            },
          ]);
        }),
    );

    it("counts only image nodes and image attachments as custody images", async () => {
      const path = (asset: string) => `/api/media/${asset}`;

      const content = JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", attrs: { src: path(id.mB) } },
          {
            type: "blockquote",
            content: [imageNode(id.mA)],
          },
        ],
      });

      const media = [
        { type: "video", url: path(id.mR) },
        { type: "image", url: path(id.mA) },
      ];

      const sql =
        "select authz.ministry_update_asset_ids($1, $2::jsonb) as ids";

      for (const [doc, attachments] of [
        [content, "[]"],
        ["", JSON.stringify(media)],
      ]) {
        const { rows } = await db.query(sql, [doc, attachments]);
        expect.soft(readColumn(rows[0], "ids")).toEqual([id.mA]);
      }
    });

    it("extracts decoded image addresses from stored content and attachments", async () => {
      const asset = id.mA;

      const variants = [
        `/missionary/api/media/${asset}`,
        `/ADMIN/API/MEDIA/${asset}?variant=W960`,
      ];

      for (const url of variants) {
        const content = JSON.stringify({
          type: "doc",
          content: [{ type: "image", attrs: { src: url } }],
        });

        for (const [doc, media] of [
          [content.replaceAll("/", "\\/"), "[]"],
          [content.replaceAll("/", "\\u002f"), "[]"],
          ["plain text", JSON.stringify([{ type: "image", url }])],
        ]) {
          const r = await db.query(
            "select authz.ministry_update_asset_ids($1, $2::jsonb) as ids",
            [doc, media],
          );

          expect(readColumn(r.rows[0], "ids")).toEqual([asset]);
        }
      }
    });

    it.each(["submit_ministry_update", "save_ministry_update"] as const)(
      "%s preserves only custody attachments when media is omitted",
      (commandName) =>
        inSavepoint(async () => {
          const asset = await ownImage();

          const post = await submit("Existing", {
            media: [asset],
            publish: false,
          });

          await db.query(
            "update public.posts set media = media || $2::jsonb where id = $1",
            [
              post,
              JSON.stringify([
                { type: "image", url: "https://example.test/legacy.jpg" },
              ]),
            ],
          );

          for (const media of [null, []]) {
            const r = await act(
              missionary,
              submitSqlWith(id.TA, "Edited", {
                post,
                command: commandName,
                media,
                publish: false,
              }),
            );

            expect(r.code, r.message).toBeNull();

            const stored = await db.query(
              "select media from public.posts where id = $1",
              [post],
            );

            expect(readColumn(stored.rows[0], "media")).toEqual(
              media ?? [{ type: "image", url: `/api/media/${asset}` }],
            );
          }
        }),
    );

    it("save_ministry_update refuses another ministry's image before it writes", () =>
      inSavepoint(async () => {
        const foreign = await ownImage(secondMissionary);
        const before = await written();

        const result = await act(
          missionary,
          submitSqlWith(id.TA, "Foreign image", {
            command: "save_ministry_update",
            content: [foreign],
          }),
        );

        expect(result.code).toBe("22023");
        await expect(written()).resolves.toEqual(before);
      }));

    it("save_ministry_update records automatically approved images and returns the stored revision even with a null expectation", () =>
      inSavepoint(async () => {
        const asset = await ownImage();
        await command(reviewedAsStandardSql(id.TA, id.pMA));
        await command(
          `select public.set_publication_policy(${lit(id.TA)}, ${lit(id.mA)}, 'update', 'automatic', 'Trusted writer')`,
        );

        const result = await act(
          missionary,
          submitSqlWith(id.TA, "Automatic image", {
            command: "save_ministry_update",
            media: [asset],
          }),
        );

        expect(result.code, result.message).toBeNull();
        const record = readRow(readColumn(result.rows[0], "id"));

        const saved = {
          id: readRowId(record),
          revision: readText(record.revision),
        };

        const revision = await db.query(
          "select updated_at = $2::timestamptz as matches from public.posts where id = $1",
          [saved.id, saved.revision],
        );

        expect(revision.rows).toEqual([{ matches: true }]);
        const assetUses = await uses(asset);
        const contentVersion = await versionOf(db, saved.id);
        expect(assetUses).toEqual([
          {
            asset_id: asset,
            post_id: saved.id,
            content_version: contentVersion,
          },
        ]);
      }));

    it("media uses: none at a submit under review; one per image at approval, at the approved version; reject, withdraw, restrict, lift and a re-edit change none; the next approval appends; under automatic the submit writes them in its own transaction", () =>
      inSavepoint(async () => {
        const [x, y, z] = [
          await ownImage(),
          await ownImage(),
          await ownImage(),
        ];

        const post = await submit("With two images", {
          content: [x],
          media: [y],
        });

        await expect(uses()).resolves.toEqual([]);
        await approve(post);
        const v1 = readInteger(await versionOf(db, post));

        const firstUses = [
          { asset_id: x, post_id: post, content_version: v1 },
          { asset_id: y, post_id: post, content_version: v1 },
        ].sort((a, b) => a.asset_id.localeCompare(b.asset_id));

        await expect(uses()).resolves.toEqual(firstUses);

        await restrict(id.pMA, "restricted");
        await expect(uses()).resolves.toEqual(firstUses);
        await restrict(id.pMA, "standard");
        await expect(uses()).resolves.toEqual(firstUses);

        await submit("Now only the third", { post, content: [z] });
        await expect(uses()).resolves.toEqual(firstUses);
        await approve(post);
        const v2 = readInteger(await versionOf(db, post));
        expect(v2).toBeGreaterThan(v1);
        await expect(uses(z)).resolves.toEqual([
          { asset_id: z, post_id: post, content_version: v2 },
        ]);
        await expect(uses(x)).resolves.toEqual([
          { asset_id: x, post_id: post, content_version: v1 },
        ]);
        const afterSecond = await uses();

        const pulled = await act(
          reviewer,
          withdrawSql(id.TA, post, "Names a village"),
        );

        expect(pulled.code, pulled.message).toBeNull();
        await expect(uses()).resolves.toEqual(afterSecond);

        const rejected = await submit("To be rejected", { content: [x] });

        const reject = await act(
          reviewer,
          rejectSql(
            id.TA,
            rejected,
            readInteger(await versionOf(db, rejected)),
            "No",
          ),
        );

        expect(reject.code, reject.message).toBeNull();
        const own = await submit("Withdrawn by its author", { content: [y] });
        const withdrawn = await act(missionary, withdrawOwnSql(id.TA, own));
        expect(withdrawn.code, withdrawn.message).toBeNull();
        await expect(uses()).resolves.toEqual(afterSecond);

        await command(
          `select public.set_publication_policy(${lit(id.TA)}, ${lit(id.mA)}, 'update', 'automatic', 'Trusted writer')`,
        );

        const automatic = await submit("Approved by the policy", {
          content: [z],
        });

        const byPost = (rows: Awaited<ReturnType<typeof uses>>) =>
          [...rows].sort((a, b) =>
            readText(a.post_id).localeCompare(readText(b.post_id)),
          );

        expect(byPost(await uses(z))).toEqual(
          byPost([
            { asset_id: z, post_id: post, content_version: v2 },
            {
              asset_id: z,
              post_id: automatic,
              content_version: readInteger(await versionOf(db, automatic)),
            },
          ]),
        );

        const draft = await submit("A draft under automatic", {
          content: [x],
          publish: false,
        });

        expect((await uses()).filter((u) => u.post_id === draft)).toEqual([]);
      }));

    it("media uses are append-only: no signed-in caller, service_role or the command role changes or removes one, and none inserts one outside a command", () =>
      inSavepoint(async () => {
        const asset = await ownImage();
        const post = await submit("One image", { content: [asset] });
        await approve(post);
        const before = await uses();

        for (const sql of [
          "delete from public.media_uses",
          "update public.media_uses set content_version = content_version + 1",
          `insert into public.media_uses (tenant_id, asset_id, post_id, content_version, created_by) values (${lit(id.TA)}, ${lit(asset)}, ${lit(post)}, 99, ${lit(id.UM)})`,
        ]) {
          for (const caller of [missionary, reviewer, admin]) {
            const r = await act(caller, sql);
            expect(r.code, `${sql}: ${r.message}`).toBe("42501");
          }

          for (const role of ["anon", "service_role", "tenant_guard"]) {
            const r = await writeAs(role, {}, sql);
            expect(r.code, `${role} ${sql}: ${r.message}`).toBe("42501");
          }
        }

        await expect(uses()).resolves.toEqual(before);
      }));

    it("the signed-in media path serves an update's image exactly to those who may read the update, for every kind of update and every kind of caller", () =>
      inSavepoint(async () => {
        const image = {
          waiting: await ownImage(),
          public: await ownImage(),
          partners: await ownImage(),
          rejected: await ownImage(),
          withdrawn: await ownImage(),
          draft: await ownImage(),
          unused: await ownImage(),
        };

        await submit("Waiting", { content: [image.waiting] });
        await approve(await submit("Public", { content: [image.public] }));
        await approve(
          await submit("Partners", {
            content: [image.partners],
            visibility: "partners_only",
          }),
        );

        const rejected = await submit("Rejected", {
          content: [image.rejected],
        });

        expect(
          (
            await act(
              reviewer,
              rejectSql(
                id.TA,
                rejected,
                readInteger(await versionOf(db, rejected)),
                "No",
              ),
            )
          ).code,
        ).toBeNull();

        const withdrawn = await submit("Withdrawn", {
          content: [image.withdrawn],
        });

        await approve(withdrawn);
        expect(
          (await act(reviewer, withdrawSql(id.TA, withdrawn, "Names a place")))
            .code,
        ).toBeNull();
        await submit("Draft", { content: [image.draft], publish: false });

        const callers: [string, Who][] = [
          ["author", missionary],
          ["another missionary", secondMissionary],
          ["follower", follower],
          ["non-following donor", nonFollower],
          ["reviewer", reviewer],
          ["member of another organization", staffB],
          ["revoked missionary keeping a donor row", revokedAsDonor],
        ];

        const expected: Record<keyof typeof image, string[]> = {
          waiting: ["author", "reviewer"],
          public: [
            "author",
            "another missionary",
            "follower",
            "non-following donor",
            "reviewer",
            "revoked missionary keeping a donor row",
          ],
          partners: ["author", "follower", "reviewer"],
          rejected: ["author", "reviewer"],
          withdrawn: ["author", "reviewer"],
          draft: ["author"],
          unused: ["author"],
        };

        const table: Record<string, string[]> = {};

        for (const [kind, asset] of Object.entries(image)) {
          table[kind] = [];

          for (const [label, caller] of callers) {
            if (await served(caller, asset)) {
              table[kind].push(label);
            }
          }
        }

        expect(table).toEqual(expected);

        for (const asset of Object.values(image)) {
          const anon = await tenantOf(null, asset);
          expect(anon.code).toBe("42501");

          const named = await read(
            staffBnamingA,
            `select public.resolve_signed_in_media_access(${lit(asset)}) as ok`,
          );

          expect(named.code === "42501" || named.rows[0]?.ok === false).toBe(
            true,
          );
        }
      }));

    it("a restricted worker's approved update image is refused to every reader next request, kept for its author and Mission Control's reviewer, and served again after a lift with no new approval", () =>
      inSavepoint(async () => {
        const asset = await ownImage();
        await approve(await submit("Before restriction", { content: [asset] }));
        await expect(served(follower, asset)).resolves.toBe(true);
        await restrict(id.pMA, "restricted");

        for (const caller of [
          follower,
          nonFollower,
          secondMissionary,
          revokedAsDonor,
        ]) {
          await expect(served(caller, asset)).resolves.toBe(false);
        }

        await expect(served(missionary, asset)).resolves.toBe(true);
        await expect(served(reviewer, asset)).resolves.toBe(true);
        await restrict(id.pMA, "standard");
        await expect(served(follower, asset)).resolves.toBe(true);
      }));

    it("the answer changes on the next request: an unfollow refuses a partners-only image, an approval serves a waiting one, a withdrawal refuses an approved one", () =>
      inSavepoint(async () => {
        const partners = await ownImage();
        await approve(
          await submit("Partners", {
            content: [partners],
            visibility: "partners_only",
          }),
        );
        await expect(served(follower, partners)).resolves.toBe(true);
        await db.query("delete from public.follows where id = $1", [id.fA]);
        await expect(served(follower, partners)).resolves.toBe(false);

        const waiting = await ownImage();
        const post = await submit("Waiting", { content: [waiting] });
        await expect(served(nonFollower, waiting)).resolves.toBe(false);
        await approve(post);
        await expect(served(nonFollower, waiting)).resolves.toBe(true);
        expect(
          (await act(reviewer, withdrawSql(id.TA, post, "Names a place"))).code,
        ).toBeNull();
        await expect(served(nonFollower, waiting)).resolves.toBe(false);
      }));

    it("an image an approved update dropped is refused unless another live use keeps it", () =>
      inSavepoint(async () => {
        const [kept, dropped] = [await ownImage(), await ownImage()];
        const post = await submit("Two images", { content: [kept, dropped] });
        await approve(post);
        await approve(await submit("Keeps one", { content: [kept] }));
        await submit("Drops both", { post, content: [] });
        await approve(post);
        await expect(served(nonFollower, dropped)).resolves.toBe(false);
        await expect(served(nonFollower, kept)).resolves.toBe(true);
      }));

    it("selects the reviewer assignment when a reviewer also works in finance", () =>
      inSavepoint(async () => {
        await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1,$2,'staff','finance',true)",
          [id.UST, id.TA],
        );
        const asset = await ownImage();
        await submit("For review", { media: [asset] });

        const result = await queryAs(
          "authenticated",
          { sub: "UST" },
          `select reviewer_assignment_id from public.resolve_signed_in_media_tenant(${lit(asset)})`,
        );

        expect(result.code, result.message).toBeNull();
        expect(result.rows).toHaveLength(1);

        const selected = await db.query(
          "select 'updates.review' = any(authz.assignment_capabilities($1)) as can_review",
          [readColumn(result.rows[0], "reviewer_assignment_id")],
        );

        expect(selected.rows).toEqual([{ can_review: true }]);
      }));

    it("keeps an unused image on the missionary assignment when its uploader also has a donor assignment", () =>
      inSavepoint(async () => {
        const member = await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1,$2,'donor',true) returning id",
          [id.UM, id.TA],
        );

        const asset = await ownImage();

        const donor: Who = {
          sub: "UM",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": readRowId(member.rows[0]),
          },
        };

        await expect(served(missionary, asset)).resolves.toBe(true);
        await expect(served(donor, asset)).resolves.toBe(false);
      }));

    it("the staff path keeps to Web Studio's assets: a missionary's image is not served through it, a Web Studio image still is", () =>
      inSavepoint(async () => {
        const asset = await ownImage();
        await approve(await submit("Public", { content: [asset] }));
        const cms = await cmsImage();

        const staffRead = (assetId: string) =>
          queryAs(
            "authenticated",
            { sub: "UST" },
            `select tenant_id::text from public.resolve_staff_media_access(${lit(assetId)})`,
          );

        const ministry = await staffRead(asset);
        expect(ministry.code, ministry.message).toBeNull();
        expect(ministry.rows).toEqual([]);
        const studio = await staffRead(cms);
        expect(studio.code, studio.message).toBeNull();
        expect(studio.rows).toEqual([{ tenant_id: id.TA }]);
      }));

    it("scopes the image and commenter helpers to the caller's organization and update audience", () =>
      inSavepoint(async () => {
        const asset = await ownImage();

        const post = await submit("For partners", {
          visibility: "partners_only",
          content: [asset],
        });

        await approve(post);
        await db.query(
          "select public.atomic_add_post_comment($1, $2, $3, 'Praying')",
          [post, id.UDA, id.TA],
        );
        const candidates = `select exists(select 1 from authz.media_asset_candidates(${lit(asset)})) as visible`;
        const names = `select exists(select 1 from public.post_comments_for_reader(${lit(post)})) as visible`;

        for (const [caller, sql, visible] of [
          [follower, candidates, true],
          [staffB, candidates, false],
          [follower, names, true],
          [nonFollower, names, false],
        ] as const) {
          const result = await read(caller, sql);
          expect(result.code, result.message).toBeNull();
          expect(result.rows).toEqual([{ visible }]);
        }
      }));

    it("keeps a ministry asset ready when a Web Studio editor tries to delete it", () =>
      inSavepoint(async () => {
        const asset = await ownImage();

        const result = await act(
          who(id, "U_finance", "m_finance", "TA"),
          `select public.delete_media_asset(${lit(id.TA)}, ${lit(asset)})`,
        );

        expect(result.code).toBe("P0002");

        const stored = await db.query(
          "select status from public.media_assets where id = $1",
          [asset],
        );

        expect(stored.rows).toEqual([{ status: "ready" }]);
      }));

    const commentAuthors = async (caller: Who | null, post: string) =>
      await asCommentAuthors(
        db,
        await read(caller, commentsForReaderSql(post)),
        ["user_id", "display_name"],
      );

    it("item 12: whoever may read an approved partners-only update reads its commenters' names; nobody else does (AL-2671: through post_comments_for_reader, so the update's worker and its reviewer, who may read a waiting update, read its comments with no name)", () =>
      inSavepoint(async () => {
        const partners = await submit("For partners", {
          visibility: "partners_only",
        });

        await approve(partners);

        const waiting = await submit("Waiting for partners", {
          visibility: "partners_only",
        });

        const pub = await submit("For everyone");
        await approve(pub);
        await db.query(
          "update public.profiles set display_name = 'Ana Lee' where id = $1",
          [id.UDA],
        );

        for (const target of [partners, waiting, pub]) {
          await db.query(
            "select public.atomic_add_post_comment($1, $2, $3, 'Praying')",
            [target, id.UDA, id.TA],
          );
        }

        for (const caller of [follower, missionary, reviewer]) {
          const r = await commentAuthors(caller, partners);
          expect(r.code, r.message).toBeNull();
          expect(r.rows).toEqual([
            { user_id: id.UDA, display_name: "Ana Lee" },
          ]);
        }

        for (const caller of [
          nonFollower,
          secondMissionary,
          staffB,
          staffBnamingA,
          revokedAsDonor,
        ]) {
          const r = await commentAuthors(caller, partners);
          expect(r.code, r.message).toBeNull();
          expect(r.rows).toEqual([]);
        }

        const notYet = await commentAuthors(follower, waiting);
        expect(notYet.code, notYet.message).toBeNull();
        expect(notYet.rows).toEqual([]);

        for (const caller of [missionary, reviewer]) {
          const r = await commentAuthors(caller, waiting);
          expect(r.code, r.message).toBeNull();
          expect(r.rows).toEqual([{ user_id: id.UDA, display_name: null }]);
        }

        const r = await commentAuthors(nonFollower, pub);
        expect(r.rows).toEqual([{ user_id: id.UDA, display_name: "Ana Lee" }]);
        expect((await commentAuthors(null, partners)).code).toBe("42501");
        await db.query("delete from public.follows where id = $1", [id.fA]);
        expect((await commentAuthors(follower, partners)).rows).toEqual([]);
      }));

    it("item 12: the names keep develop's rules for a worker who comments on a partners-only update", () =>
      inSavepoint(async () => {
        const partners = await submit("For partners", {
          visibility: "partners_only",
        });

        await approve(partners);
        await db.query(
          "update public.profiles set display_name = 'Login Name', avatar_url = 'https://example.test/w.png' where id = $1",
          [id.UM2],
        );
        await db.query(
          "select public.atomic_add_post_comment($1, $2, $3, 'From the field')",
          [partners, id.UM2, id.TA],
        );
        await restrict(id.pM2, "restricted");

        const r = await asCommentAuthors(
          db,
          await read(follower, commentsForReaderSql(partners)),
        );

        expect(r.code, r.message).toBeNull();
        expect(r.rows).toEqual([
          { user_id: id.UM2, display_name: "Cedar", avatar_url: null },
        ]);
      }));

    it("item 41 (R5): SQL counts only rendered image nodes in content arrays, never image-typed objects in attrs, marks or other keys, so a waiting profile photo hidden in attrs is never recorded or served", () =>
      inSavepoint(async () => {
        for (const fixture of UPDATE_IMAGE_FIXTURES) {
          const { rows } = await db.query(
            "select authz.ministry_update_asset_ids($1, '[]'::jsonb) as ids",
            [fixture.content(id.mA, id.mB)],
          );

          expect(readColumn(rows[0], "ids"), fixture.label).toEqual(
            fixture.expected(id.mA, id.mB),
          );
        }

        const waitingPhoto = await ownImage();

        const submittedProfile = await act(
          missionary,
          `select public.submit_profile_revision(${lit(id.TA)}, 'Waiting story', 'Serving', 'Field Name', ${lit(waitingPhoto)}) as id`,
        );

        expect(submittedProfile.code, submittedProfile.message).toBeNull();
        await expect(served(follower, waitingPhoto)).resolves.toBe(false);

        const crafted = JSON.stringify({
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: {
                x: {
                  type: "image",
                  attrs: { src: `/api/media/${waitingPhoto}` },
                },
              },
              content: [{ type: "text", text: "Pray for our team" }],
            },
          ],
        });

        const update = await act(
          missionary,
          `select public.submit_ministry_update(${lit(id.TA)}, null::uuid, 'Crafted update', ${lit(crafted)}, '[]'::jsonb, 'public', null, true, null::timestamptz, false) as id`,
        );

        expect(update.code, update.message).toBeNull();
        const postId = readRowId(update.rows[0]);
        await approve(postId);

        await expect(uses(waitingPhoto)).resolves.toEqual([]);
        await expect(served(follower, waitingPhoto)).resolves.toBe(false);
        await expect(served(nonFollower, waitingPhoto)).resolves.toBe(false);
      }));
  },
);
