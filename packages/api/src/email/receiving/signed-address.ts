import { withAppBasePath } from "@asym/database/app-base-path";

import { coreSurfaceOrigin } from "../../shared/core-surface-origin";

const SIGNED_PATH = "/api/email/webhooks/resend/connection";

export function signedAddresses(routeId: string | null): string[] {
  const origin = coreSurfaceOrigin("admin");

  if (routeId === null || origin === null) {
    return [];
  }

  const path = `${SIGNED_PATH}?id=${routeId}`;

  return [...new Set([withAppBasePath(path), path])].map(
    (served) => `${origin}${served}`,
  );
}
