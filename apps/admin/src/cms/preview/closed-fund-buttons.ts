import {
  inspectCoreAddressCandidate,
  readCoreLinkTargets,
  readPublicLinkAddress,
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

  function mapItem(item: JsonBodyValue): JsonBodyValue {
    if (!isJsonBodyRecord(item)) {
      return item;
    }

    const changed = BUTTON_ADDRESSES.flatMap((field) => {
      const href = item[field];

      return isString(href) ? [[field, change(href)] as const] : [];
    });

    return { ...item, ...Object.fromEntries(changed) };
  }

  return layout.map((block: JsonBodyValue) => {
    if (
      isJsonBodyRecord(block) &&
      block.blockType === "cards" &&
      isJsonBodyArray(block.items)
    ) {
      return { ...block, items: block.items.map(mapItem) };
    }

    return mapItem(block);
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
    .filter(
      ({ href, candidate }) =>
        candidate.fundIds.length > 0 &&
        (candidate.host !== null ||
          readPublicLinkAddress(href)?.startsWith("/")),
    );

  if (addresses.length === 0) {
    return { layout, fundsChecked: true };
  }

  try {
    const session = await openCoreSession(req);

    if (!session) {
      return { layout, fundsChecked: false };
    }

    const noHosts = new Set<string>();

    const ownHosts = addresses.some(({ candidate }) => candidate.host !== null)
      ? await readPublishHosts(session).catch(() => null)
      : noHosts;

    const fundsByHref = new Map<string, readonly string[]>();

    for (const { href } of addresses) {
      const targets = readCoreLinkTargets(href, ownHosts ?? noHosts);

      fundsByHref.set(href, targets.fundIds);
    }

    const fundIds = new Set([...fundsByHref.values()].flat());

    const funds = await Promise.all(
      [...fundIds].map(async (id) => ({
        id,
        fund: await readFund(session, id),
      })),
    );

    const closed = new Set(funds.flatMap(({ id, fund }) => (fund ? [] : [id])));

    return {
      layout: mapButtonAddresses(layout, (href) =>
        fundsByHref.get(href)?.some((id) => closed.has(id)) ? null : href,
      ),
      fundsChecked: ownHosts !== null,
    };
  } catch {
    return { layout, fundsChecked: false };
  }
}
