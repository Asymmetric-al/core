import { hasContextCapability } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  WORKERS_CAPABILITY,
  assignmentIdOf,
  readWorkerRows,
  refusal,
  rpcClient,
  toWorker,
  workerError,
  workersFailure,
} from "./contract";
import type { RpcError } from "./contract";
import {
  aliasWarningRowsSchema,
  fundNameRowsSchema,
  legalEntitySchema,
} from "./envelopes";
import { readAllPages } from "../../shared/read-all-pages";
import { withOperation } from "../../shared/with-operation";
import { withNoStore } from "../sites/contract";

const STAFF = { roleClasses: ["staff"] as const };

const codeOf = (error: RpcError | null) => error?.code ?? null;

export const GET = withNoStore(
  withOperation(async ({ sessionClient, requestId }) => {
    const read = await readWorkerRows(rpcClient(sessionClient), null);

    if (!read.ok) {
      return await workersFailure("list", codeOf(read.error), requestId);
    }

    return NextResponse.json({ workers: read.rows.map(toWorker) });
  }, STAFF),
);

export const GET_UNREVIEWED_COUNT = withNoStore(
  withOperation(async ({ sessionClient, requestId }) => {
    const { error, count } = await rpcClient(sessionClient).rpc(
      "unreviewed_worker_security_levels",
      {},
      { count: "exact", head: true },
    );

    if (error) {
      return await workersFailure("count", codeOf(error), requestId);
    }

    if (count === null || !Number.isInteger(count) || count < 0) {
      return await workersFailure("count", null, requestId);
    }

    return NextResponse.json({ count });
  }, STAFF),
);

export const GET_ALIAS_WARNINGS = withNoStore(
  withOperation(
    async ({ sessionClient, requestId }) => {
      const client = rpcClient(sessionClient);
      let failed: RpcError | null = null;

      const read = await readAllPages(async (from, to) => {
        const page = await client
          .rpc("worker_alias_warnings", {})
          .order("assignment_id")
          .range(from, to);

        failed = page.error;
        const rows = aliasWarningRowsSchema.safeParse(page.data);

        return rows.success
          ? { data: rows.data, error: null }
          : { data: null, error: { message: "worker_alias_warnings page" } };
      }).catch(() => null);

      if (read === null) {
        return await refusal("aliasWarnings", failed ?? {}, requestId);
      }

      return NextResponse.json({
        warnings: read.map((row) => ({
          assignmentId: row.assignment_id,
          sources: row.sources,
        })),
      });
    },
    { capability: WORKERS_CAPABILITY },
  ),
);

export const GET_FUND_NAMES = withNoStore(
  withOperation(
    async ({ sessionClient, requestId }) => {
      const client = rpcClient(sessionClient);
      let failed: RpcError | null = null;

      const read = await readAllPages(async (from, to) => {
        const page = await client
          .rpc("fund_names_to_review", {})
          .order("fund_id")
          .range(from, to);

        failed = page.error;
        const rows = fundNameRowsSchema.safeParse(page.data);

        return rows.success
          ? { data: rows.data, error: null }
          : { data: null, error: { message: "fund_names_to_review page" } };
      }).catch(() => null);

      if (read === null) {
        return await refusal("fundNames", failed ?? {}, requestId);
      }

      return NextResponse.json({
        funds: read.map((row) => ({
          id: row.fund_id,
          name: row.fund_name,
          code: row.fund_code,
          visibility: row.public_visibility,
          isActive: row.is_active,
          inName: row.in_name,
          inPublicNote: row.in_public_note,
          assignmentIds: row.assignment_ids,
        })),
      });
    },
    { capability: WORKERS_CAPABILITY },
  ),
);

export const GET_RECORD = withNoStore(
  withOperation(async ({ auth, sessionClient, requestId }, context) => {
    const assignmentId = await assignmentIdOf(context);

    if (!assignmentId) {
      return workerError("NOT_FOUND");
    }

    const read = await readWorkerRows(rpcClient(sessionClient), assignmentId);

    if (!read.ok) {
      return await workersFailure("record", codeOf(read.error), requestId);
    }

    const [row] = read.rows;

    if (!row || read.rows.length !== 1) {
      return workerError("NOT_FOUND");
    }

    if (!hasContextCapability(auth, WORKERS_CAPABILITY)) {
      return NextResponse.json({ worker: toWorker(row) });
    }

    let countryHold = false;

    if (row.do_not_publish) {
      const hold = await rpcClient(sessionClient).rpc(
        "worker_has_country_hold",
        { p_party_id: row.party_id },
      );

      if (hold.error) {
        return await refusal("record", hold.error, requestId);
      }

      const answer = z.boolean().safeParse(hold.data);

      if (!answer.success) {
        return await workersFailure("record", null, requestId);
      }

      countryHold = answer.data;
    }

    return NextResponse.json({ worker: { ...toWorker(row), countryHold } });
  }, STAFF),
);

export const GET_LEGAL_ENTITIES = withNoStore(
  withOperation(
    async ({ auth, sessionClient, requestId }) => {
      let failed: RpcError | null = null;

      const data = await readAllPages(async (from, to) => {
        const page = await sessionClient
          .from("legal_entities")
          .select("id, name")
          .eq("tenant_id", auth.tenantId)
          .order("name", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);

        failed = page.error;

        return page;
      }).catch(() => null);

      if (data === null) {
        return await workersFailure("entities", codeOf(failed), requestId);
      }

      const parsed = legalEntitySchema.array().safeParse(data);

      if (!parsed.success) {
        return await workersFailure("entities", null, requestId);
      }

      return NextResponse.json({ legalEntities: parsed.data });
    },
    { capability: WORKERS_CAPABILITY },
  ),
);
