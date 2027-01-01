import type { RpcClient, RpcResponse } from "@asym/database/types";
import { toJson } from "@asym/database/types";

import type { FrozenMailSender } from "./frozen-mail";
import {
  mailboxCodeDigest,
  mailboxCodeDigests,
  newMailboxCode,
} from "./reply-mailbox-code";
import type { CheckOwner } from "./reply-mailbox-code";
import { freezeMailboxCode } from "./reply-mailbox-letter";
import { freezeRouteTest } from "./reply-route-letter";
import { readySender } from "./reply-check-sender";

export interface ReplyCheckLetters {
  readonly issueCode: (
    check: Pick<CheckOwner, "actorId" | "checkId"> & { mailbox: string },
  ) => PromiseLike<RpcResponse<"issue_reply_mailbox_check">>;
  readonly issueTest: (check: {
    checkId: string;
    mailbox: string;
    publicAddress: string;
  }) => PromiseLike<RpcResponse<"issue_reply_route_check">>;
}

export interface ReplyCheckServer {
  readonly openLetters: (tenantId: string) => Promise<ReplyCheckLetters | null>;
  readonly tryCode: (
    owner: CheckOwner,
    code: string,
  ) => PromiseLike<RpcResponse<"try_reply_mailbox_code">>;
}

export const replyCheckServer = ({
  client,
  readSender,
}: {
  client: () => RpcClient;
  readSender: (tenantId: string) => Promise<FrozenMailSender | null>;
}): ReplyCheckServer => ({
  async openLetters(tenantId) {
    const sender = readySender(await readSender(tenantId));

    return (
      sender && {
        issueCode({ checkId, actorId, mailbox }) {
          const code = newMailboxCode();

          const { keyId, digest } = mailboxCodeDigest(
            { tenantId, checkId, actorId },
            code,
          );

          return client().rpc("issue_reply_mailbox_check", {
            p_expected_tenant_id: tenantId,
            p_check_id: checkId,
            p_key_id: keyId,
            p_code_digest: `\\x${digest.toString("hex")}`,
            p_frozen: toJson(
              freezeMailboxCode({ tenantId, checkId, mailbox, code, sender }),
            ),
          });
        },
        issueTest: ({ checkId, mailbox, publicAddress }) =>
          client().rpc("issue_reply_route_check", {
            p_expected_tenant_id: tenantId,
            p_check_id: checkId,
            p_frozen: toJson(
              freezeRouteTest({
                tenantId,
                checkId,
                mailbox,
                publicAddress,
                sender,
              }),
            ),
          }),
      }
    );
  },
  tryCode: (owner, code) =>
    client().rpc("try_reply_mailbox_code", {
      p_expected_tenant_id: owner.tenantId,
      p_check_id: owner.checkId,
      p_user_id: owner.actorId,
      p_digests: mailboxCodeDigests(owner, code),
    }),
});
