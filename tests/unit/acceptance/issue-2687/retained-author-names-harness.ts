import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type pg from "pg";
import { expect } from "vitest";

import { readColumn, readRow, readRowId } from "../../../fixtures/pg-results";
import { giveImportRights } from "../issue-2543/import-rights";
import { migrationBody } from "../issue-2674/harness";
import type { Org } from "../issue-2678/worker-name-sweep.fixture";
import { readRows } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest1-harness";
import { commentsForReaderSql } from "../shared/comments-for-reader";
import { accountingName } from "./erased-staff-names-harness";
import { q, uuids } from "./staff-names-harness";
import type { StaffNames } from "./staff-names-harness";

const DIRECTORY = "supabase/migrations";

export const AGENT_NAME = "Agentname Stored";

async function runFile(db: pg.Client, suffix: string, rollback: boolean) {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(suffix) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${suffix}`);
  }

  await db.query(migrationBody(`${DIRECTORY}/${name}`));
  await db.query("reset search_path");
}

export const runRetainedAuthorNames = async (
  db: pg.Client,
  rollback: boolean,
) => await runFile(db, "_al2687_retained_author_names.sql", rollback);

export const runWithheldLogins = async (db: pg.Client, rollback: boolean) =>
  await runFile(db, "_al2687_erased_staff_names.sql", rollback);

export const runRemainingStaffReaders = async (
  db: pg.Client,
  rollback: boolean,
) => await runFile(db, "_al2687_remaining_staff_readers.sql", rollback);

export async function leavesRecords(
  db: pg.Client,
  f: StaffNames,
  org: Org,
  user: string,
) {
  const { tenant, donor, staff } = f.ids[org];
  const post = randomUUID();
  await role(db, null);
  await giveImportRights(db, staff.admin.user, tenant);
  await db.query(
    `insert into public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, author_profile_id)
     values ($1, 'Kept note', 'Kept note', 'standard', $2, 'donor_profile', $3)`,
    [tenant, donor, user],
  );
  await db.query(
    `insert into public.imports_migration_imports (tenant_id, environment, id, kind, name, created_by, retention_class)
     values ($1, private.imports_environment(), $2, 'people_import', 'Kept import', $3, 'import_draft')`,
    [tenant, randomUUID(), user],
  );
  await db.query(
    "insert into public.posts (id, tenant_id, content, status, visibility) values ($1, $2, 'Kept update', 'published', 'public')",
    [post, tenant],
  );
  await db.query(
    "update public.posts set review_state = 'approved' where id = $1",
    [post],
  );
  await db.query(
    "insert into public.post_comments (post_id, user_id, content) values ($1, $2, 'Kept comment')",
    [post, user],
  );
  await db.query(
    `insert into public.support_agents (tenant_id, id, user_id, name, email, avatar_url)
     values ($1, $2, $3, $4, $5, 'https://photos.example.test/agent.png')`,
    [
      tenant,
      `agent-${randomUUID()}`,
      user,
      AGENT_NAME,
      `agent-${user}@example.test`,
    ],
  );
}

export async function inCommand(db: pg.Client, tenant: string, sql: string) {
  await role(db, null);
  await db.query("select set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");

  const { rows } = await db.query(sql);

  await role(db, null);
  await db.query("select set_config('app.current_tenant_id', '', true)");

  return readRows(rows);
}

export async function supportReply(
  db: pg.Client,
  tenant: string,
  user: string,
) {
  const [row] = await inCommand(
    db,
    tenant,
    `select name, email, avatar_url, mark from private.support_reply_author(${q(tenant)}, ${q(user)})`,
  );

  return readRow(row);
}

export async function namesShown(
  db: pg.Client,
  f: StaffNames,
  org: Org,
  user: string,
) {
  const { tenant } = f.ids[org];
  await role(db, null);

  const { rows: posts } = await db.query(
    "select id from public.posts where tenant_id = $1 and content = 'Kept update'",
    [tenant],
  );

  const ask = async (caller: Parameters<StaffNames["ask"]>[0], sql: string) => {
    const said = await f.ask(caller, sql);
    expect(said.code, said.message).toBeNull();

    return said.rows;
  };

  const admin = f.staff(org, "admin");

  const notes = await ask(
    admin,
    `select name from authz.crm_note_author_names() where profile_id = ${q(user)}`,
  );

  const [list] = await ask(
    admin,
    `select listed.item -> 'started_by_name' as by,
            coalesce((select jsonb_agg(p -> 'name') from jsonb_array_elements(answer.r -> 'people') as p), '[]') as people
       from (select public.read_data_imports(${q(tenant)}, false, null, null, null, null, null, 1, 20) as r) as answer,
            jsonb_array_elements(answer.r -> 'imports') as listed (item)`,
  );

  const comments = await ask(
    f.donor(org),
    commentsForReaderSql(readRowId(posts[0])),
  );

  expect(comments).toHaveLength(1);

  const [member] = await ask(
    admin,
    `select first_name from public.support_member_names(${q(tenant)}, ${uuids([user])})`,
  );

  const [command] = await inCommand(
    db,
    tenant,
    `select private.support_person_name(${q(tenant)}, ${q(user)}) as support,
            tenant_guard.import_person_name(${q(tenant)}, ${q(user)}) as import`,
  );

  const reply = await supportReply(db, tenant, user);

  return {
    note: readColumn(notes[0], "name"),
    importList: readColumn(list, "by"),
    importPeople: readColumn(list, "people"),
    import: readColumn(command, "import"),
    comment: readColumn(comments[0], "author_name"),
    commentPhoto: readColumn(comments[0], "author_avatar_url"),
    support: readColumn(command, "support"),
    reply: readColumn(reply, "name"),
    replyEmail: readColumn(reply, "email"),
    replyPhoto: readColumn(reply, "avatar_url"),
    replyMarked: readColumn(reply, "mark") !== null,
    member: readColumn(member, "first_name"),
    accounting: await accountingName(db, tenant, user),
  };
}

export const maskedAs = (alias: string | null) => ({
  note: alias ?? "Name withheld",
  importList: null,
  importPeople: [],
  import: null,
  comment: alias,
  commentPhoto: null,
  support: alias ?? "Name withheld",
  reply: alias,
  replyEmail: null,
  replyPhoto: null,
  replyMarked: true,
  member: alias ?? "Name withheld",
  accounting: alias ?? "Name withheld",
});

export async function mergeInto(
  db: pg.Client,
  merged: string,
  survivor: string,
) {
  await role(db, null);
  await db.query(
    "update public.parties set merged_into_party_id = $2 where id = $1",
    [merged, survivor],
  );
}
