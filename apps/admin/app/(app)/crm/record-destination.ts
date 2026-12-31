import { rememberCrmRecord } from "@asym/database/hooks";
import type { MouseEvent } from "react";
import { workersHref } from "../../../features/mission-control/workers/worker-view";

export type CrmRecordTarget = {
  id: string;
  donorId?: string | null;
  workerId?: string | null;
};

export type CrmRecordDestination =
  | { kind: "donor"; donorId: string; href: string }
  | { kind: "worker"; workerId: string; href: string }
  | { kind: "relationships"; partyId: string; href: string };

export function crmRecordDestination(
  record: CrmRecordTarget,
): CrmRecordDestination {
  if (record.donorId) {
    return {
      kind: "donor",
      donorId: record.donorId,
      href: `/crm?donor=${encodeURIComponent(record.donorId)}`,
    };
  }

  if (record.workerId) {
    return {
      kind: "worker",
      workerId: record.workerId,
      href: workersHref("all", record.workerId),
    };
  }

  return {
    kind: "relationships",
    partyId: record.id,
    href: `/crm/relationships?party=${encodeURIComponent(record.id)}`,
  };
}

export function crmRecordHref(record: CrmRecordTarget): string {
  return crmRecordDestination(record).href;
}

export function rememberRecordLinkProps(partyId: string) {
  return {
    onClick: () => {
      rememberCrmRecord(partyId);
    },
    onAuxClick: (event: MouseEvent<HTMLElement>) => {
      if (event.button === 1) {
        rememberCrmRecord(partyId);
      }
    },
  };
}
