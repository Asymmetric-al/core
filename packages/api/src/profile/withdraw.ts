import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { NextResponse } from "next/server";
import { z } from "zod";

import { commandClient, isWorkerRecordNotSetUp } from "../posts/command-client";
import { provesRollback } from "../shared/command-outcome";
import { readJsonBodyOrNull } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const withdrawSchema = z
  .object({
    revisionId: z.guid(),
  })
  .strict();

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const parsed = withdrawSchema.safeParse(await readJsonBodyOrNull(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid profile revision." },
        { status: 400 },
      );
    }

    const { error } = await commandClient(sessionClient).rpc(
      "withdraw_own_profile_revision",
      {
        p_tenant_id: auth.tenantId,
        p_revision_id: parsed.data.revisionId,
      },
    );

    if (error && isWorkerRecordNotSetUp(error)) {
      return NextResponse.json(
        {
          error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
          code: WORKER_RECORD_NOT_SET_UP,
        },
        { status: 409 },
      );
    }

    if (error?.code === "42501") {
      return NextResponse.json(
        { error: "Profile revision not found." },
        { status: 404 },
      );
    }

    if (error?.code === "22023") {
      return NextResponse.json(
        {
          error:
            error.message ?? "That profile revision can’t be withdrawn now.",
        },
        { status: 409 },
      );
    }

    if (error && !provesRollback(error.code)) {
      return NextResponse.json(
        {
          error:
            "Couldn’t confirm whether your profile revision was withdrawn. Check your profile before trying again.",
          code: "UNCONFIRMED",
        },
        { status: 503 },
      );
    }

    if (error) {
      return NextResponse.json(
        {
          error:
            "Couldn’t withdraw that profile revision. Nothing was changed.",
        },
        { status: 500 },
      );
    }

    return NextResponse.json(
      { success: true },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { roleClasses: ["missionary"] },
);
