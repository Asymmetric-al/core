import { items, signedInCare, url } from "./sealed-care.postgrest-fixture";
import type { Name } from "./sealed-care.postgrest-fixture";
import { randomUUID } from "node:crypto";

import { serverEnv } from "@asym/env";
import { NextRequest } from "next/server";
import { afterAll, afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  GET_FILE as getFile,
  GET_OF_CASE as getFiles,
  POST_START as startFile,
  POST_TO_CASE as addFile,
} from "../../../../packages/api/src/admin/member-care/case-files";
import { GET_LOG as getLog } from "../../../../packages/api/src/admin/member-care/sealed-case";
import { createBearerSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { checkPrivateFile } from "../../../../packages/api/src/storage/media-store";
import { readRows, readText } from "../../../fixtures/pg-results";

vi.hoisted(() => {
  vi.stubEnv("UNSCANNED_FILE_UPLOADS_ENABLED", "true");
});

const FILE_NAME = "Lantern-letter from Zoë.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.7\nLantern-bytes\n%%EOF\n");

describe.skipIf(!url && process.env.MEMBER_CARE_IT_REQUIRED !== "1")(
  "AL-2899: files shared by participants in a sealed case (PostgREST)",
  () => {
    const {
      actor,
      ask,
      clear,
      clearCases,
      db,
      ok,
      openCaseWithCounselor,
      privileged,
      respond,
      serviceKey,
      sharedRows,
      tenant,
    } = signedInCare(
      (path) =>
        path === "/rest/v1/rpc/record_checked_file" ||
        path === "/rest/v1/rpc/discard_file" ||
        path.startsWith("/storage/v1/"),
    );

    afterEach(() => clearCases("private.sealed_care_files"));

    afterAll(async () => {
      const stored = await db.query(
        "select name from storage.objects where bucket_id = 'private-files' and name like $1::text || '/%'",
        [tenant],
      );

      for (const row of readRows(stored.rows)) {
        await fetch(
          `${url}/storage/v1/object/private-files/${readText(row.name)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${serviceKey}` },
          },
        );
      }

      await db.query("begin");

      try {
        await db.query(
          "alter table private.stored_files disable trigger stored_file_is_kept",
        );
        await clear("private.stored_files");
        await db.query(
          "alter table private.stored_files enable always trigger stored_file_is_kept",
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");

        throw error;
      }

      await clear("private.file_removals");
    }, 60_000);

    it("carries a file from one participant to another through Core, and answers everybody else as for no file", async () => {
      const caseId = await openCaseWithCounselor();
      const shared = await sharedRows();

      async function upload(name: Name, bytes = BYTES) {
        const { fileId, uploadUrl } = await ok(name, startFile, {
          method: "POST",
          body: { contentType: "application/pdf", byteSize: bytes.byteLength },
        });

        const sent = await fetch(readText(uploadUrl), {
          method: "PUT",
          headers: { "content-type": "application/pdf" },
          body: bytes,
        });

        expect(sent.status).toBe(200);

        return readText(fileId);
      }

      const add = (fileId: string) => ({
        id: caseId,
        method: "POST",
        body: { fileId, fileName: FILE_NAME },
      });

      const fileId = await upload("lead");
      await expect(
        ask("counselor", addFile, add(fileId)),
      ).resolves.toMatchObject({ status: 404 });

      for (let times = 0; times < 2; times += 1) {
        await expect(ask("lead", addFile, add(fileId))).resolves.toMatchObject({
          status: 201,
          answer: { file_id: fileId },
        });
      }

      const list = await ok("counselor", getFiles, { id: caseId });
      expect(list.filesCanBeAdded).toBe(true);
      expect(items(list.items)).toMatchObject([
        {
          id: fileId,
          file_name: FILE_NAME,
          byte_size: BYTES.byteLength,
          added_by_name: "lead Fixture",
        },
      ]);

      const unchecked = await upload("lead");

      const closed = vi
        .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
        .mockReturnValue(false);

      try {
        await expect(
          ok("counselor", getFiles, { id: caseId }),
        ).resolves.toEqual({ ...list, filesCanBeAdded: false });

        for (const response of [
          await ask("lead", startFile, {
            method: "POST",
            body: {
              contentType: "application/pdf",
              byteSize: BYTES.byteLength,
            },
          }),
          await ask("lead", addFile, add(unchecked)),
        ]) {
          expect(response.status).toBe(409);
          expect(response.answer.code).toBe("file_uploads_closed");
        }

        await expect(ask("lead", addFile, add(fileId))).resolves.toMatchObject({
          status: 201,
          answer: { file_id: fileId },
        });
        await expect(
          ask("lead", addFile, {
            ...add(fileId),
            body: { fileId, fileName: "Another letter.pdf" },
          }),
        ).resolves.toMatchObject({
          status: 409,
          answer: { code: "SEALED_CARE_REQUEST_REUSED" },
        });
        const outside = await ask("outsider", addFile, add(fileId));
        expect(outside.status).toBe(404);
        expect(outside).toEqual(
          await ask("outsider", addFile, { ...add(fileId), id: randomUUID() }),
        );
        const kept = await respond("counselor", getFile, { id: fileId });
        expect(new Uint8Array(await kept.arrayBuffer())).toEqual(BYTES);
      } finally {
        closed.mockRestore();
      }

      const opened = await respond("counselor", getFile, { id: fileId });
      expect(new Uint8Array(await opened.arrayBuffer())).toEqual(BYTES);
      expect(opened.headers.get("cache-control")).toBe("private, no-store");
      expect(opened.headers.get("content-type")).toBe("application/pdf");
      expect(opened.headers.get("content-disposition")).toContain(
        "filename*=UTF-8''Lantern-letter%20from%20Zo%C3%AB.pdf",
      );

      const log = await ok("lead", getLog, { id: caseId });
      expect(items(log.items).slice(0, 3)).toMatchObject([
        { action: "file_opened", file_name: FILE_NAME },
        { action: "file_opened", file_name: FILE_NAME },
        { action: "file_added", file_name: FILE_NAME },
      ]);

      const own = await upload("outsider");

      for (const [handler, there, nowhere] of [
        [getFile, { id: fileId }, { id: randomUUID() }],
        [getFiles, { id: caseId }, { id: randomUUID() }],
        [addFile, add(own), { ...add(own), id: randomUUID() }],
      ] as const) {
        const sealed = await ask("outsider", handler, there);
        expect(sealed.status).toBe(404);
        await expect(ask("outsider", handler, nowhere)).resolves.toEqual(
          sealed,
        );
        await expect(
          ask("administrator", handler, there),
        ).resolves.toMatchObject({ status: 403 });
      }

      const disguised = await upload(
        "lead",
        new TextEncoder().encode("<html>not a letter</html>"),
      );

      await expect(ask("lead", addFile, add(disguised))).resolves.toMatchObject(
        {
          status: 422,
        },
      );
      const after = await ok("lead", getFiles, { id: caseId });
      expect(items(after.items)).toHaveLength(1);
      const checked = await upload("lead");
      const lead = actor("lead");

      const session = createBearerSessionClient(
        new NextRequest(new URL("/api/admin/x", url), {
          headers: { authorization: `Bearer ${lead.token}` },
        }),
        { tenantId: tenant, assignmentId: lead.assignment },
      );

      assert.isNotNull(session);
      await checkPrivateFile(session, "sealed_care_file", checked);

      const paused = vi
        .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
        .mockReturnValue(false);

      try {
        await expect(ask("lead", addFile, add(checked))).resolves.toMatchObject(
          {
            status: 201,
            answer: { file_id: checked },
          },
        );
        const saved = await ok("counselor", getFiles, { id: caseId });
        expect(items(saved.items).map((item) => item.id)).toEqual([
          checked,
          fileId,
        ]);
      } finally {
        paused.mockRestore();
      }

      await expect(sharedRows()).resolves.toEqual(shared);
      expect(privileged).not.toHaveBeenCalled();
    }, 60_000);
  },
);
