import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { toJsonObject } from "@asym/database/types";
import type { FileRow, Status } from "@asym/database/types";

import type {
  ImportStore,
  WorkerImports,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import {
  humanImports,
  workerImports,
} from "../../../../packages/api/src/admin/crm/imports/rpc";
import { runImports } from "../../../../packages/api/src/admin/crm/imports/run";
import { changeImport } from "../../../../packages/api/src/admin/crm/imports/service";
import { asCaller } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { asService, supabaseOver } from "./supabase-client";

export function importOffice(db: Client) {
  const files = new Map<string, Buffer>();
  const written: string[] = [];

  const database = workerImports(
    supabaseOver(async (sql, values) => await asService(db, sql, values)),
  );

  const worker: WorkerImports = {
    ...database,
    apply_import_chunk: async (args) => {
      const answer = await database.apply_import_chunk(args);
      written.push(args.p_batch_id);

      return answer;
    },
  };

  const session = (who: Staff) =>
    humanImports(
      supabaseOver(async (sql, values) => await asCaller(db, who, sql, values)),
    );

  const store: ImportStore = {
    sign: async ({ object_key: signedUrl }) =>
      await Promise.resolve({ signedUrl }),
    read: async ({ object_key: key, byte_offset: start }, maxBytes) => {
      const file = files.get(key ?? "");

      return await Promise.resolve(
        file
          ? {
              bytes: file.subarray(start, start + maxBytes),
              eof: start + maxBytes >= file.length,
            }
          : { problem: "upload_missing" },
      );
    },
    remove: async () =>
      await Promise.reject(new Error("An import removes no file")),
  };

  async function work() {
    const already = written.length;
    await runImports(worker, store);

    return written.slice(already);
  }

  const read = async (who: Staff, id: string) =>
    await session(who).read_import_batch({ p_batch_id: id, p_after: 0 });

  async function upload(
    who: Staff,
    source: string,
    rows: readonly FileRow[],
  ): Promise<string> {
    const place = await changeImport(session(who), store.sign, {
      method: "issue_import_upload",
      args: { p_request_id: randomUUID(), p_source: source },
    });

    if (!("signedUrl" in place)) {
      throw new Error("The import gives no place for its file");
    }

    files.set(
      place.signedUrl,
      Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join("")),
    );
    await changeImport(session(who), store.sign, {
      method: "start_import_dry_run",
      args: { p_batch_id: place.batch_id },
    });

    return place.batch_id;
  }

  async function confirm(who: Staff, checked: Status) {
    await changeImport(session(who), store.sign, {
      method: "commit_import",
      args: {
        p_batch_id: checked.batch_id,
        p_digest: checked.digest,
        p_expected: checked.expected && toJsonObject(checked.expected),
        p_reason: "The gifts of the old system",
      },
    });
  }

  return { upload, work, read, confirm };
}
