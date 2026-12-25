import { NextResponse } from "next/server";
import { z } from "zod";

import {
  PUBLICATION_MODES,
  PUBLICATION_PATHS,
  publicationPolicySchema,
} from "./moderation-answers";
import { normalizesToNothing } from "./workers/safety-text";
import { commandClient } from "../posts/command-client";
import { provesRollback } from "../shared/command-outcome";
import { readJsonBodyOrNull } from "../shared/http-errors";
import { newestFirst } from "../shared/newest-first";
import { readAllAfterId } from "../shared/read-all-pages";
import { withOperation } from "../shared/with-operation";

import type {
  ModerationReceipt,
  PublicationPoliciesAnswer,
} from "./moderation-answers";

const storedPoliciesSchema = z.array(
  publicationPolicySchema.extend({ set_at: z.string() }),
);

const policyBodySchema = z.object({
  ministryAssignmentId: z.uuid(),
  path: z.enum(PUBLICATION_PATHS),
  mode: z.enum(PUBLICATION_MODES),
  reason: z.string().max(500),
});

export const GET = withOperation(
  async ({ auth, sessionClient }) => {
    const rows = await readAllAfterId((afterId, pageSize) => {
      const query = sessionClient
        .from("publication_policies")
        .select("id, ministry_assignment_id, path, mode, reason, set_at")
        .eq("tenant_id", auth.tenantId)
        .order("id", { ascending: true })
        .limit(pageSize);

      return afterId === null ? query : query.gt("id", afterId);
    }).catch(() => null);

    const policies = storedPoliciesSchema.safeParse(
      rows?.sort(newestFirst("set_at")),
    );

    if (!policies.success) {
      return NextResponse.json(
        { error: "Couldn’t load the publication policies." },
        { status: 500 },
      );
    }

    return NextResponse.json(
      { policies: policies.data } satisfies PublicationPoliciesAnswer,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { capability: "updates.review" },
);

export const PUT = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = policyBodySchema.safeParse(await readJsonBodyOrNull(request));

    if (!body.success) {
      return NextResponse.json({ error: "Invalid policy" }, { status: 400 });
    }

    const { ministryAssignmentId, path, mode, reason } = body.data;

    if (normalizesToNothing(reason)) {
      return NextResponse.json({ error: "Give a reason." }, { status: 400 });
    }

    const { error } = await commandClient(sessionClient).rpc(
      "set_publication_policy",
      {
        p_tenant_id: auth.tenantId,
        p_ministry_assignment_id: ministryAssignmentId,
        p_path: path,
        p_mode: mode,
        p_reason: reason,
      },
    );

    if (error?.code === "42501") {
      return NextResponse.json(
        { error: "You can’t change this missionary’s publication policy." },
        { status: 403 },
      );
    }

    if (error?.code === "22023") {
      return NextResponse.json(
        { error: error.message ?? "Invalid policy" },
        { status: 400 },
      );
    }

    if (error && !provesRollback(error.code)) {
      return NextResponse.json(
        {
          error:
            "Couldn’t confirm whether that went through. Check the policy before you try again.",
          code: "UNCONFIRMED",
        },
        { status: 503 },
      );
    }

    if (error) {
      return NextResponse.json(
        { error: "Something went wrong. Nothing was changed." },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true } satisfies ModerationReceipt);
  },
  { capability: "safety.restrict_publication" },
);
