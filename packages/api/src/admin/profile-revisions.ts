import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { readWorkerRows, rpcClient } from "./workers/contract";
import { normalizesToNothing } from "./workers/safety-text";
import { commandClient } from "../posts/command-client";
import { provesRollback } from "../shared/command-outcome";
import { readJsonBodyOrNull } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import { REVIEW_STATES } from "./moderation-answers";
import type {
  ModerationReceipt,
  ProfileRevisionsAnswer,
} from "./moderation-answers";

const reviewStateSchema = z.enum(REVIEW_STATES);

const pageSize = 20;

const decisionSchema = z
  .object({
    revisionId: z.guid(),
    decision: z.enum(["approve", "reject", "withdraw"]),
    reason: z.string().max(500).optional(),
  })
  .strict();

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .max(2_000_000_000)
      .safeParse(new URL(request.url).searchParams.get("offset") ?? 0);

    if (!offset.success) {
      return NextResponse.json({ error: "Invalid page." }, { status: 400 });
    }

    const { data, error } = await sessionClient
      .from("ministry_profile_revisions")
      .select(
        "id, ministry_assignment_id, display_name, story, tagline, photo_asset_id, review_state, submitted_at",
      )
      .eq("tenant_id", auth.tenantId)
      .order("submitted_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset.data, offset.data + pageSize);

    if (error) {
      throw error;
    }

    const rows = data ?? [];
    const page = rows.slice(0, pageSize);

    if (page.length === 0) {
      return NextResponse.json(
        { revisions: [], hasMore: false } satisfies ProfileRevisionsAnswer,
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const workersResult = await readWorkerRows(rpcClient(sessionClient), null);

    if (!workersResult.ok) {
      if (workersResult.error instanceof Error) {
        throw workersResult.error;
      }

      throw new Error(
        "Could not load worker identities.",
        workersResult.error ? { cause: workersResult.error } : undefined,
      );
    }

    const workersByAssignment = new Map(
      workersResult.rows.map((row) => [
        row.assignment_id.toLowerCase(),
        {
          display_name: row.display_name,
          public_alias: row.public_alias,
          security_level: row.security_level,
          security_level_source: row.security_level_source,
          do_not_publish: row.do_not_publish,
        },
      ]),
    );

    const revisions = page.map((revision) => ({
      ...revision,
      review_state: reviewStateSchema.parse(revision.review_state),
      worker:
        workersByAssignment.get(
          revision.ministry_assignment_id.toLowerCase(),
        ) ?? null,
    }));

    return NextResponse.json(
      {
        revisions,
        hasMore: rows.length > pageSize,
      } satisfies ProfileRevisionsAnswer,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { capability: "updates.review" },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const parsed = decisionSchema.safeParse(await readJsonBodyOrNull(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid profile decision." },
        { status: 400 },
      );
    }

    const { revisionId, decision, reason } = parsed.data;

    if (decision !== "approve" && (!reason || normalizesToNothing(reason))) {
      return NextResponse.json({ error: "Give a reason." }, { status: 400 });
    }

    const { error } = await commandClient(sessionClient).rpc(
      "review_profile_revision",
      rpcArgs("review_profile_revision", {
        p_tenant_id: auth.tenantId,
        p_revision_id: revisionId,
        p_decision: decision,
        p_reason: reason ?? null,
      }),
    );

    if (error?.code === "42501") {
      return NextResponse.json(
        { error: "You can’t review this profile." },
        { status: 403 },
      );
    }

    if (error?.code === "22023") {
      return NextResponse.json(
        { error: "This revision can’t be reviewed now. Reload the list." },
        { status: 409 },
      );
    }

    if (error && !provesRollback(error.code)) {
      return NextResponse.json(
        {
          error: "Check the revision before you try again.",
          code: "UNCONFIRMED",
        },
        { status: 503 },
      );
    }

    if (error) {
      return NextResponse.json(
        { error: "The profile decision failed." },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true } satisfies ModerationReceipt);
  },
  { capability: "updates.review" },
);
