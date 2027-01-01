import { NextResponse } from "next/server";
import { z } from "zod";

import { receivingCaller } from "./administrator";
import type { ReceivingDomainAnswer } from "./answers";
import { domainNameSchema } from "./domain-name";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { receivingMail } from "../sender-secrets";

const requestSchema = z.object({ domain: domainNameSchema });

export const POST = withOperation(
  async ({ auth, request }) => {
    const { domain } = requestSchema.parse(await ensureJsonBody(request));

    const answer = await receivingMail.checkDomain(
      receivingCaller(auth),
      domain,
    );

    return NextResponse.json(answer satisfies ReceivingDomainAnswer);
  },
  { tenantAdministrator: true },
);
