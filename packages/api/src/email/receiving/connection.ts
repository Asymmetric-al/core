import { NextResponse } from "next/server";
import { z } from "zod";

import { receivingCaller } from "./administrator";
import {
  RECEIVING_CHANGES,
  receivingKeySchema,
  receivingImpactSchema,
} from "./answers";
import type {
  ReceivingChangeAnswer,
  ReceivingCheckAnswer,
  ReceivingKeyAnswer,
  ReceivingStatus,
} from "./answers";
import { domainNameSchema } from "./domain-name";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { receivingMail } from "../sender-secrets";

const revision = z.int().min(0);

const checkRequestSchema = z.object({ revision: revision.optional() });

const keyRequestSchema = z.object({ revision, key: receivingKeySchema });

const changeRequestSchema = z.discriminatedUnion("change", [
  z.object({
    revision,
    change: z.literal("move_domain"),
    domain: domainNameSchema,
  }),
  z
    .object({
      revision,
      impact: receivingImpactSchema,
      change: z.enum(RECEIVING_CHANGES).extract(["stop_secrets", "remove"]),
    })
    .transform((wanted) => ({ ...wanted, domain: null })),
  z
    .object({
      revision,
      change: z
        .enum(RECEIVING_CHANGES)
        .exclude(["move_domain", "stop_secrets", "remove"]),
    })
    .transform((wanted) => ({ ...wanted, domain: null })),
]);

const ADMINISTRATOR = { tenantAdministrator: true } as const;

const PROVED_ADMINISTRATOR = { ...ADMINISTRATOR, freshProof: true } as const;

export const GET = withOperation(async ({ auth }) => {
  const status = await receivingMail.status(receivingCaller(auth));

  return NextResponse.json(status satisfies ReceivingStatus);
}, ADMINISTRATOR);

export const SAVE_KEY = withOperation(async ({ auth, request }) => {
  const wanted = keyRequestSchema.parse(await ensureJsonBody(request));
  const answer = await receivingMail.saveKey(receivingCaller(auth), wanted);

  return NextResponse.json(answer satisfies ReceivingKeyAnswer);
}, PROVED_ADMINISTRATOR);

export const CHECK = withOperation(async ({ auth, request }) => {
  const wanted = checkRequestSchema.parse(
    request.body === null ? {} : await ensureJsonBody(request),
  );

  const answer = await receivingMail.check(
    receivingCaller(auth),
    wanted.revision,
  );

  return NextResponse.json(answer satisfies ReceivingCheckAnswer);
}, ADMINISTRATOR);

export const CHANGE = withOperation(async ({ auth, request }) => {
  const wanted = changeRequestSchema.parse(await ensureJsonBody(request));
  const answer = await receivingMail.change(receivingCaller(auth), wanted);

  return NextResponse.json(answer satisfies ReceivingChangeAnswer);
}, PROVED_ADMINISTRATOR);
