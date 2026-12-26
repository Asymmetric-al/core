import {
  inspectCoreAddressCandidate,
  readCoreLinkTargets,
} from "@asym/lib/payments/checkout-designations";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";
import {
  openCoreSession,
  readFund,
  readPublishHosts,
} from "../tenancy/core-session";

import type { WebStudioPreviewDocument } from "./serialize-published-page";
import type { JsonBodyValue } from "../../../lib/value-guards";
import type { PayloadRequest } from "payload";

type PreviewLayout = WebStudioPreviewDocument["layout"];

type PreviewButtons = { layout: PreviewLayout; fundsChecked: boolean };

const BUTTON_ADDRESSES = ["primaryCtaHref", "buttonHref"] as const;

function mapButtonAddresses(
  layout: PreviewLayout,
  change: (href: string) => string | null,
): PreviewLayout {
  if (!isJsonBodyArray(layout)) {
    return layout;
  }

  return layout.map((block: JsonBodyValue) => {
    if (!isJsonBodyRecord(block)) {
      return block;
    }

    const changed = BUTTON_ADDRESSES.flatMap((field) => {
      const href = block[field];

      return isString(href) ? [[field, change(href)] as const] : [];
    });

    return { ...block, ...Object.fromEntries(changed) };
  });
}

function buttonAddresses(layout: PreviewLayout): string[] {
  const addresses: string[] = [];

  mapButtonAddresses(layout, (href) => {
    addresses.push(href);

    return href;
  });

  return addresses;
}

export async function hideClosedFundButtons(
  layout: PreviewLayout,
  req: PayloadRequest,
): Promise<PreviewButtons> {
  const addresses = buttonAddresses(layout)
    .map((href) => ({ href, candidate: inspectCoreAddressCandidate(href) }))
    .filter(({ candidate }) => candidate.fundIds.length > 0);

  if (addresses.length === 0) {
    return { layout, fundsChecked: true };
  }

  try {
    const session = await openCoreSession(req);

    if (!session) {
      return { layout, fundsChecked: false };
    }

    const ownHosts = addresses.some(({ candidate }) => candidate.host !== null)
      ? await readPublishHosts(session)
      : new Set<string>();

    const fundIds = new Set(
      addresses.flatMap(
        ({ href }) => readCoreLinkTargets(href, ownHosts).fundIds,
      ),
    );

    const funds = await Promise.all(
      [...fundIds].map(async (id) => ({
        id,
        fund: await readFund(session, id),
      })),
    );

    const closed = new Set(funds.flatMap(({ id, fund }) => (fund ? [] : [id])));

    return {
      layout: mapButtonAddresses(layout, (href) =>
        readCoreLinkTargets(href, ownHosts).fundIds.some((id) => closed.has(id))
          ? null
          : href,
      ),
      fundsChecked: true,
    };
  } catch {
    return { layout, fundsChecked: false };
  }
}
