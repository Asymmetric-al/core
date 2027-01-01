import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type {
  readReceivingAccount,
  readReceivingDomain,
} from "@asym/email/resend";
import { z } from "zod";

import {
  accountCheck,
  accountContextSchema,
  accountQuestion,
  foundDomain,
} from "./account-check";
import { administratorAnswer, personOf } from "./administrator";
import type { ReceivingCaller } from "./administrator";
import { receivingDomainStateSchema } from "./answers";
import type {
  ReceivingChange,
  ReceivingChangeAnswer,
  ReceivingCheckAnswer,
  ReceivingDomainAnswer,
  ReceivingImpact,
  ReceivingKeyAnswer,
  ReceivingStatus,
} from "./answers";
import { openReceivingKey } from "./keys";
import { sealNewSecret, storedSecretSchema } from "./sealing";
import type { StoredSecret } from "./sealing";
import { receivingStatusOf, statusRowSchema } from "./status";
import { isReceivingOn, receivingEnvironment } from "./switch";
import { ApiHttpError } from "../../shared/api-http-error";
import { decryptResendApiKey, fingerprintOf } from "../crypto";

export interface ReceivingPorts {
  client: () => AdminSupabaseClient;
  readDomain: typeof readReceivingDomain;
  readAccount: typeof readReceivingAccount;
  readSender: (
    tenantId: string,
  ) => Promise<{ resend_api_key_encrypted: string | null } | null>;
}

export interface ReceivingOperations {
  status: (caller: ReceivingCaller) => Promise<ReceivingStatus>;
  saveKey: (
    caller: ReceivingCaller,
    wanted: { revision: number; key: string },
  ) => Promise<ReceivingKeyAnswer>;
  check: (
    caller: ReceivingCaller,
    revision?: number,
  ) => Promise<ReceivingCheckAnswer>;
  change: (
    caller: ReceivingCaller,
    wanted: {
      revision: number;
      change: ReceivingChange;
      impact?: ReceivingImpact;
      domain: string | null;
    },
  ) => Promise<ReceivingChangeAnswer>;
  checkDomain: (
    caller: ReceivingCaller,
    name: string,
  ) => Promise<ReceivingDomainAnswer>;
  isReceivingKey: (caller: ReceivingCaller, key: string) => Promise<boolean>;
}

const STARTS_RECEIVING: ReadonlySet<ReceivingChange> = new Set([
  "resume",
  "move_domain",
]);

const savedKeySchema = z.object({
  outcome: z.enum([
    "saved",
    "not_connected",
    "other_environment",
    "key_stopped",
    "stale",
  ]),
});

const recordedCheckSchema = z.object({
  outcome: z.enum(["recorded", "stale"]),
});

const changedSchema = z.object({
  outcome: z.enum([
    "changed",
    "not_needed",
    "not_ready",
    "other_environment",
    "stale",
  ]),
});

const domainContextSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("ready"),
    asked_at: z.string(),
    key: storedSecretSchema,
  }),
  z.object({
    outcome: z.enum(["no_key", "other_environment", "key_unproved", "wait"]),
  }),
]);

const recordedDomainSchema = z.union([
  z.object({ outcome: z.literal("stale") }),
  z.object({
    outcome: z.literal("recorded"),
    found: z.literal("read"),
    domain: z.object({
      name: z.string(),
      state: receivingDomainStateSchema,
      checked_at: z.string(),
    }),
  }),
  z.object({
    outcome: z.literal("recorded"),
    found: z.enum([
      "missing",
      "not_receiving",
      "in_use",
      "unavailable",
      "key_refused",
      "key_sends_only",
    ]),
  }),
]);

function openKey({ tenantId }: ReceivingCaller, stored: StoredSecret): string {
  const key = openReceivingKey(stored, tenantId);

  if (key === null) {
    throw new ApiHttpError(500, "The stored receiving key cannot be opened.");
  }

  return key;
}

export function receivingOperations({
  client,
  readDomain,
  readAccount,
  readSender,
}: ReceivingPorts): ReceivingOperations {
  return {
    async status(caller) {
      return receivingStatusOf(
        administratorAnswer(
          statusRowSchema,
          await client().rpc("mail_receiving_status", personOf(caller)),
        ),
      );
    },

    async saveKey(caller, { revision, key }) {
      if (!isReceivingOn()) {
        return { outcome: "off" };
      }

      const person = personOf(caller);
      const { tenantId } = caller;
      const sender = await readSender(tenantId);

      const sealedSender = sender?.resend_api_key_encrypted ?? null;

      if (
        sealedSender !== null &&
        decryptResendApiKey(sealedSender).trim() === key.trim()
      ) {
        return { outcome: "same_key" };
      }

      const { outcome } = administratorAnswer(
        savedKeySchema,
        await client().rpc("mail_receiving_save_key", {
          ...person,
          p_revision: revision,
          p_key: {
            ...sealNewSecret(key, {
              tenantId,
              environment: receivingEnvironment(),
              purpose: "receiving_key",
            }),
            hint: key.slice(-4),
            compared_with: sealedSender,
          },
        }),
      );

      if (outcome === "saved") {
        return { outcome, revision: revision + 1 };
      }

      return { outcome: outcome === "stale" ? "changed" : outcome };
    },

    async check(caller, revision) {
      if (!isReceivingOn()) {
        return { outcome: "off" };
      }

      const person = personOf(caller);

      const context = administratorAnswer(
        accountContextSchema,
        await client().rpc("mail_receiving_check_context", person),
      );

      if (context.outcome !== "ready") {
        return { outcome: context.outcome };
      }

      if (revision !== undefined && context.revision !== revision) {
        return { outcome: "changed" };
      }

      const key = openKey(caller, context.key);
      const sendingKey = decryptResendApiKey(context.sending_key);

      const answer =
        key === sendingKey
          ? { outcome: "same_key" as const }
          : await readAccount(key, accountQuestion(context, sendingKey));

      const { outcome } = administratorAnswer(
        recordedCheckSchema,
        await client().rpc("mail_receiving_record_check", {
          ...person,
          p_revision: context.revision,
          p_check: accountCheck(context, caller.tenantId, sendingKey, answer),
        }),
      );

      return { outcome: outcome === "stale" ? "changed" : "checked" };
    },

    async change(caller, { revision, change, domain, impact }) {
      if (STARTS_RECEIVING.has(change) && !isReceivingOn()) {
        return { outcome: "off" };
      }

      const { outcome } = administratorAnswer(
        changedSchema,
        await client().rpc("mail_receiving_change", {
          ...personOf(caller),
          p_revision: revision,
          p_change: change,
          ...(impact && { p_impact: impact }),
          p_domain: domain,
        }),
      );

      if (outcome === "changed") {
        return { outcome: "done" };
      }

      return { outcome: outcome === "stale" ? "changed" : outcome };
    },

    async checkDomain(caller, name) {
      if (!isReceivingOn()) {
        return { outcome: "off" };
      }

      const person = personOf(caller);

      const context = administratorAnswer(
        domainContextSchema,
        await client().rpc("mail_receiving_domain_context", person),
      );

      if (context.outcome !== "ready") {
        return { outcome: context.outcome };
      }

      const read = await readDomain(openKey(caller, context.key), name);

      const recorded = administratorAnswer(
        recordedDomainSchema,
        await client().rpc("mail_receiving_record_domain", {
          ...person,
          p_check: {
            key_id: context.key.id,
            asked_at: context.asked_at,
            name,
            outcome: read.outcome,
            item: read.outcome === "read" ? foundDomain(read.domain) : null,
          },
        }),
      );

      if (recorded.outcome === "stale") {
        return { outcome: "changed" };
      }

      if (
        recorded.found === "key_refused" ||
        recorded.found === "key_sends_only"
      ) {
        return { outcome: "key_unproved" };
      }

      if (recorded.found !== "read") {
        return { outcome: recorded.found };
      }

      const { state, checked_at } = recorded.domain;

      return {
        outcome: "checked",
        domain: { name: recorded.domain.name, state, checkedAt: checked_at },
      };
    },

    async isReceivingKey(caller, key) {
      const known = administratorAnswer(
        z.guid().nullable(),
        await client().rpc("mail_receiving_key_known", {
          ...personOf(caller),
          p_fingerprint: fingerprintOf(key.trim()),
        }),
      );

      return known !== null;
    },
  };
}
