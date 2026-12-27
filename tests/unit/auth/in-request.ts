import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import type { NextRequest } from "next/server";
import { vi } from "vitest";

export function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, read),
  );
}
