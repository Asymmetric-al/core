import type { MailAddress } from "@asym/auth/login-mailbox";
import { serverEnv } from "@asym/env";

import type { AuthMail } from "../../auth/auth-mail";
import type { MailOutcome } from "../../email/gateway";
import { deliverAuthMail } from "../auth-mail-store";
import {
  closeOwnAccount,
  finishAccountClosure,
  issueClosureCode,
  proveClosureCode,
} from "../protected-links";
import type { ClosureOwner } from "../protected-links";

export interface ClosureMailRequest {
  tenantId: string;
  membershipId: string;
  requestId: string;
  userId: string;
  mailbox: MailAddress;
}

export interface ClosureConnection {
  issueCode: typeof issueClosureCode;
  proveCode: typeof proveClosureCode;
  closeAccount: (owner: ClosureOwner) => ReturnType<typeof closeOwnAccount>;
  finishClosure: typeof finishAccountClosure;
  mail: {
    deliver: (
      request: ClosureMailRequest,
      mail: AuthMail,
    ) => Promise<Pick<MailOutcome, "status">>;
  };
}

const isClosureOn = () => String(serverEnv.ACCOUNT_CLOSURE_ENABLED) === "true";

async function deliverClosureMail(
  { tenantId, membershipId, requestId, userId, mailbox }: ClosureMailRequest,
  mail: AuthMail,
): Promise<Pick<MailOutcome, "status">> {
  let called = false;

  try {
    const { status } = await deliverAuthMail(
      {
        purpose: "auth_account_closure",
        tenantId,
        requestId,
        recipient: { kind: "login", id: userId, email: mailbox },
      },
      mail,
      { membershipId },
      () => {
        called = true;
      },
    );

    return { status };
  } catch {
    console.error("[auth] account_closure_mail_unavailable");

    return { status: called ? "unknown" : "not_sent" };
  }
}

const connection: ClosureConnection = {
  issueCode: issueClosureCode,
  proveCode: proveClosureCode,
  closeAccount: (owner) => closeOwnAccount(owner),
  finishClosure: finishAccountClosure,
  mail: { deliver: deliverClosureMail },
};

export const closureConnection = (): ClosureConnection | null =>
  isClosureOn() ? connection : null;
