import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { defaultConfig } from "next/dist/server/config-shared";

import type { NextRequest } from "next/server";

export function nextWork(page: string) {
  return createWorkStore({
    page,
    deploymentId: "offline",
    buildId: "unit",
    previouslyRevalidatedTags: [],
    renderOpts: {
      waitUntil: undefined,
      onClose: () => {
        throw new Error("Unexpected request close listener");
      },
      onAfterTaskError: undefined,
      assetPrefix: "",
      cacheComponents: true,
      cacheLifeProfiles: {
        ...defaultConfig.cacheLife,
        default: { ...defaultConfig.cacheLife.default, stale: 300 },
      },
      isBuildTimePrerendering: false,
      isDraftMode: false,
      staticPageGenerationTimeout: 60,
      validationLevel: "warning",
      experimental: {
        isRoutePPREnabled: true,
        authInterrupts: false,
        useCacheTimeout: 60,
        durableUseCacheEntries: false,
      },
    },
  });
}

export function withRequestStore<T>(request: NextRequest, run: () => T) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  return workAsyncStorage.run(nextWork(request.nextUrl.pathname), () =>
    workUnitAsyncStorage.run(store, run),
  );
}

export function sessionCookie() {
  const session = {
    access_token: "offline-user",
    refresh_token: "offline-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: "bearer",
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}
