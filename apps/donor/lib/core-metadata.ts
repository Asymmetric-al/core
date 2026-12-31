import { isCoreName } from "@asym/auth/core-names";
import { siteConfig } from "@asym/config/site";
import { headers } from "next/headers";

import { CORE_DEFAULT_METADATA, organizationMetadata } from "./brand-metadata";
import { readRequestOrganization } from "./auth/address-organization";
import { publicRequestHost } from "./public-release-request";

import type { Metadata } from "next";

export function coreLeafMetadata(leaf: {
  title: string;
  description: string;
}): Metadata {
  return {
    ...CORE_DEFAULT_METADATA,
    title: `${leaf.title} | ${siteConfig.name}`,
    description: leaf.description,
  };
}

export async function hostDefaultMetadata(): Promise<Metadata> {
  const organization = await readRequestOrganization();

  if (organization !== null) {
    return organizationMetadata(organization);
  }

  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);

  return !host || isCoreName(host) ? CORE_DEFAULT_METADATA : {};
}

export async function hostLeafMetadata(leaf: {
  title: string;
  description: string;
}): Promise<Metadata> {
  const organization = await readRequestOrganization();

  if (organization !== null) {
    return {
      ...organizationMetadata(organization),
      title: `${leaf.title} | ${organization}`,
      description: leaf.description,
    };
  }

  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);

  return !host || isCoreName(host)
    ? coreLeafMetadata(leaf)
    : { title: leaf.title, description: leaf.description };
}
