import { z } from "zod";

import { receivingStatusSchema } from "./answers";
import type { ReceivingStatus } from "./answers";
import { signedAddresses } from "./signed-address";
import { isReceivingOn } from "./switch";

const known = receivingStatusSchema.shape;
const domain = known.domains.unwrap().shape.items.element.shape;
const domainRecord = domain.records.element.shape;

export const statusRowSchema = z.object({
  connected: z.boolean(),
  revision: known.revision,
  state: known.state,
  reason: known.reason,
  paused_reason: known.pausedReason,
  moved_domains: known.movedDomains,
  other_environment: z.boolean(),
  route_id: z.guid().nullable(),
  key_hint: known.keyHint,
  waiting_key_hint: known.waitingKeyHint,
  account: known.account.unwrap().shape.outcome.nullable(),
  account_checked_at: z.string().nullable(),
  address: known.address.unwrap().shape.outcome.nullable(),
  address_checked_at: z.string().nullable(),
  missing_events: z.array(z.string()),
  domains_checked_at: z.string().nullable(),
  domains_complete: z.boolean(),
  domains: z.array(
    z.object({
      name: domain.name,
      state: domain.state,
      checked_at: domain.checkedAt,
      on_shared_path: domain.isOnSharedPath,
      records: z.array(
        z.object({
          record_type: domainRecord.type,
          name: domainRecord.name,
          value: domainRecord.value,
          priority: domainRecord.priority,
          status: domainRecord.status,
        }),
      ),
    }),
  ),
  recent_message: z.boolean(),
  lookup_since: known.lookupSince,
  held_messages: known.heldMessages,
  waiting_messages: known.waitingMessages,
  last_message_at: known.lastMessageAt,
  last_refused_at: known.lastRefusedAt,
});

type StatusRow = z.infer<typeof statusRowSchema>;

const checked = <Outcome extends string>(
  outcome: Outcome | null,
  checkedAt: string | null,
) => (outcome === null || checkedAt === null ? null : { outcome, checkedAt });

function addressOf(row: StatusRow): ReceivingStatus["address"] {
  const found = checked(row.address, row.address_checked_at);

  return found && { ...found, missingEvents: row.missing_events };
}

const domainsOf = (row: StatusRow): ReceivingStatus["domains"] =>
  row.domains_checked_at === null
    ? null
    : {
        checkedAt: row.domains_checked_at,
        isComplete: row.domains_complete,
        items: row.domains.map((found) => ({
          name: found.name,
          state: found.state,
          checkedAt: found.checked_at,
          isOnSharedPath: found.on_shared_path,
          records: found.records.map(({ record_type: type, ...record }) => ({
            type,
            ...record,
          })),
        })),
      };

export function receivingStatusOf(row: StatusRow): ReceivingStatus {
  const [signedAddress = null] = signedAddresses(row.route_id);

  return {
    isOn: isReceivingOn(),
    isConnected: row.connected,
    isOtherEnvironment: row.other_environment,
    revision: row.revision,
    state: row.state,
    reason: row.reason,
    pausedReason: row.paused_reason,
    keyHint: row.key_hint,
    waitingKeyHint: row.waiting_key_hint,
    hasRecentMessage: row.recent_message,
    account: checked(row.account, row.account_checked_at),
    signedAddress,
    address: addressOf(row),
    domains: domainsOf(row),
    movedDomains: row.moved_domains,
    lookupSince: row.lookup_since,
    heldMessages: row.held_messages,
    waitingMessages: row.waiting_messages,
    lastMessageAt: row.last_message_at,
    lastRefusedAt: row.last_refused_at,
  };
}
