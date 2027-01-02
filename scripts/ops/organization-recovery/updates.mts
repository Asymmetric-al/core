import { z } from "zod";

import type { Database } from "./database.mts";

const id = z.guid();
const time = z.date().transform((value) => value.toISOString());

export const planSchema = z.strictObject({
  organization: id,
  updates: z.array(
    z.strictObject({
      id,
      title: z.string().nullable(),
      written: z.string().nullable(),
      deleted: z.string().nullable(),
      deletedBy: z.string().nullable(),
    }),
  ),
});

export type Plan = z.infer<typeof planSchema>;

const COUNTS = {
  "public.post_comments": "comment_count",
  "public.post_likes": "like_count",
  "public.post_prayers": "prayer_count",
  "public.post_fires": "fires_count",
} as const;

const review = z.object({
  review_state: z.string(),
  review_reason: z.string().nullable(),
  reviewed_at: z.string().nullable(),
  reviewed_by: id.nullable(),
  reviewed_by_assignment_id: id.nullable(),
});

const heldPost = review.extend({ author_user_id: id.nullable() });

const LAST_DECISION = `
  SELECT CASE action WHEN 'ministry_update.rejected' THEN 'rejected'
                     WHEN 'ministry_update.withdrawn' THEN 'withdrawn'
                     WHEN 'ministry_update.withdraw_own' THEN 'withdrawn'
                     ELSE 'submitted' END AS review_state,
         details ->> 'reason' AS review_reason, created_at::text AS reviewed_at,
         user_id AS reviewed_by, details ->> 'assignment_id' AS reviewed_by_assignment_id
    FROM public.audit_logs
   WHERE tenant_id = $1 AND resource_id = $2 AND resource_type = 'post'
     AND (action IN ('ministry_update.approved', 'ministry_update.rejected',
                     'ministry_update.withdrawn', 'ministry_update.withdraw_own')
          OR (action = 'ministry_update.submit'
              AND details ->> 'review_state' IN ('submitted', 'approved')))
   ORDER BY created_at DESC LIMIT 1`;

const NONE_AWAY = "SELECT id FROM held WHERE false";

const LOGIN_GONE = `
  SELECT id FROM held
   WHERE user_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = held.user_id)`;

const COMMENTS_AWAY = `
  ${LOGIN_GONE}
      OR EXISTS (SELECT 1 FROM public.audit_logs AS a
                  WHERE a.tenant_id = held.tenant_id
                    AND a.resource_id = held.id::text
                    AND a.resource_type = 'comment'
                    AND a.action = 'comment_deleted_by_admin')
   UNION
  SELECT reply.id FROM held AS reply JOIN away ON reply.parent_id = away.id`;

export async function requireOrganization(
  copy: Pick<Database, "rows">,
  organization: string,
) {
  const [known] = await copy.rows(
    z.object({ known: z.boolean() }),
    "SELECT EXISTS (SELECT 1 FROM public.tenants WHERE id = $1) AS known",
    [organization],
  );

  if (!known?.known) {
    throw new Error("The copy has no such organization.");
  }
}

export async function missingUpdates(
  copy: Database,
  live: Database,
  organization: string,
): Promise<Plan> {
  const held = await copy.rows(
    z.object({ id, title: z.string().nullable(), written: time.nullable() }),
    `SELECT id, title, created_at AS written FROM public.posts
      WHERE tenant_id = $1 ORDER BY created_at, id`,
    [organization],
  );

  await requireOrganization(copy, organization);

  const now = await live.rows(
    z.object({
      id,
      present: z.boolean(),
      deleted: time.nullable(),
      deletedBy: id.nullable(),
    }),
    `SELECT held.id, p.id IS NOT NULL AS present,
            a.created_at AS deleted, a.user_id AS "deletedBy"
       FROM unnest($2::uuid[]) AS held (id)
       LEFT JOIN public.posts AS p ON p.id = held.id
       LEFT JOIN LATERAL (
         SELECT created_at, user_id FROM public.audit_logs
          WHERE tenant_id = $1 AND resource_id = held.id::text
            AND resource_type = 'post' AND action = 'post_deleted'
          ORDER BY created_at DESC LIMIT 1) AS a ON true`,
    [organization, held.map((update) => update.id)],
  );

  const missing = new Map(
    now.flatMap(({ present, ...update }) =>
      present ? [] : [[update.id, update] as const],
    ),
  );

  return {
    organization,
    updates: held.flatMap((update) => {
      const deletion = missing.get(update.id);

      return deletion ? [{ ...update, ...deletion }] : [];
    }),
  };
}

async function sharedColumns(copy: Database, live: Database) {
  const copied = new Map(
    (await copy.tables()).map((table) => [table.name, table.columns]),
  );

  return new Map(
    (await live.tables()).map((table) => [
      table.name,
      table.columns
        .filter((column) => copied.get(table.name)?.includes(column))
        .join(", "),
    ]),
  );
}

async function putBackUpdate(
  copy: Database,
  live: Database,
  columns: Map<string, string>,
  organization: string,
  update: string,
) {
  const held = async (table: string, column: string) =>
    (
      await copy.rows(
        z.object({ held: z.string() }),
        `SELECT to_jsonb(t)::text AS held FROM ${table} AS t
          WHERE t.tenant_id = $1 AND t.${column} = $2`,
        [organization, update],
      )
    ).map((row) => row.held);

  const add = async (table: string, records: string[], away: string) => {
    const added = await live.rows(
      z.object({ id }),
      `WITH RECURSIVE
         held AS (SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1)),
         away AS (${away})
       INSERT INTO ${table} (${columns.get(table)})
       SELECT ${columns.get(table)} FROM held
        WHERE id NOT IN (SELECT id FROM away)
       ON CONFLICT DO NOTHING RETURNING id`,
      [`[${records.join(",")}]`],
    );

    return added.length;
  };

  const [state] = await live.rows(
    z.object({ status: z.string().nullable() }),
    "SELECT private.share_lock_tenant($1) AS status",
    [organization],
  );

  if (!state?.status) {
    throw new Error("The live database has no such organization.");
  }

  if (state.status === "closed") {
    throw new Error("The organization is closed, and it stays closed.");
  }

  const [found] = await held("public.posts", "id");

  if (!found) {
    throw new Error("The copy has no such update of this organization.");
  }

  const post = heldPost.parse(JSON.parse(found));

  if (!post.author_user_id) {
    throw new Error("Its author isn't known, so staff could not approve it.");
  }

  if ((await add("public.posts", [found], NONE_AWAY)) === 0) {
    return null;
  }

  const counts: Record<string, number> = {};
  let leftAway = 0;

  for (const [table, count] of Object.entries(COUNTS)) {
    const records = await held(table, "post_id");

    counts[count] = await add(
      table,
      records,
      table === "public.post_comments" ? COMMENTS_AWAY : LOGIN_GONE,
    );
    leftAway += records.length - counts[count];
  }

  const [last = post] = await live.rows(review, LAST_DECISION, [
    organization,
    update,
  ]);

  const hidden =
    last.review_state === "rejected" || last.review_state === "withdrawn";

  await live.rows(
    z.unknown(),
    `UPDATE public.posts AS p
        SET ${[...Object.values(COUNTS), ...Object.keys(review.shape)].map((column) => `${column} = o.${column}`).join(", ")}
       FROM jsonb_populate_record(NULL::public.posts, $3) AS o
      WHERE p.tenant_id = $1 AND p.id = $2`,
    [
      organization,
      update,
      JSON.stringify({
        ...(hidden ? last : { review_state: "submitted" }),
        ...counts,
      }),
    ],
  );
  await live.rows(
    z.unknown(),
    `INSERT INTO public.audit_logs (tenant_id, action, resource_type, resource_id, details)
     VALUES ($1, 'ministry_update.put_back', 'post', $2, $3)`,
    [organization, update, JSON.stringify({ ...counts, left_away: leftAway })],
  );

  const { comment_count: comments = 0, ...reactions } = counts;

  return {
    comments,
    reactions: Object.values(reactions).reduce((sum, count) => sum + count, 0),
    leftAway,
  };
}

export async function putBackUpdates(
  copy: Database,
  live: Database,
  { organization, updates }: Plan,
  apply: boolean,
) {
  const columns = await sharedColumns(copy, live);
  const failed: string[] = [];

  const outcome = {
    updates: 0,
    present: 0,
    comments: 0,
    reactions: 0,
    leftAway: 0,
  };

  for (const { id: update } of updates) {
    try {
      const added = await live.inTransaction(
        "READ WRITE",
        () => putBackUpdate(copy, live, columns, organization, update),
        apply ? "COMMIT" : "ROLLBACK",
      );

      outcome.updates += added ? 1 : 0;
      outcome.present += added ? 0 : 1;
      outcome.comments += added?.comments ?? 0;
      outcome.reactions += added?.reactions ?? 0;
      outcome.leftAway += added?.leftAway ?? 0;
    } catch (error) {
      failed.push(
        `- ${update}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { ...outcome, failed };
}
