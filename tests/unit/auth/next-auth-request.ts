import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { appendMutableCookies } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import { NextRequest } from "next/server";
import { assert } from "vitest";

interface ResponseTasks {
  close: (() => void)[];
  initialListeners: number;
  pending: Promise<unknown>[];
  failures: unknown[];
}

export function createAuthRequests({ keepsCookies = false } = {}) {
  const responses: ResponseTasks[] = [];

  function inRequest(
    input: Request,
    handle: (request: Request) => Promise<Response>,
    headers: HeadersInit = input.headers,
  ) {
    const request = new NextRequest(input.url, { headers });

    const store = createRequestStoreForAPI(
      request,
      request.nextUrl,
      { tags: [], expirationsByCacheKind: new Map() },
      undefined,
      undefined,
      undefined,
    );

    const close: (() => void)[] = [];
    const pending: Promise<unknown>[] = [];
    const failures: unknown[] = [];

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
        waitUntil(task) {
          pending.push(task);
        },
        onClose(notifyClose) {
          close.push(notifyClose);
        },
        onAfterTaskError(error) {
          failures.push(error);
        },
      },
    });

    responses.push({
      close,
      initialListeners: close.length,
      pending,
      failures,
    });

    return workAsyncStorage.run(work, () =>
      workUnitAsyncStorage.run(store, async () => {
        const answer = await handle(input);

        if (!keepsCookies) {
          return answer;
        }

        const kept = new Response(answer.body, answer);
        appendMutableCookies(kept.headers, store.mutableCookies);

        return kept;
      }),
    );
  }

  function scheduled() {
    return responses.filter(
      ({ close, initialListeners, pending }) =>
        close.length > initialListeners || pending.length > 0,
    );
  }

  async function settle() {
    for (const { close, pending, failures } of responses.splice(0)) {
      for (const notifyClose of close) {
        notifyClose();
      }

      while (pending.length > 0) {
        await Promise.all(pending.splice(0));
      }

      assert.deepEqual(failures, []);
    }
  }

  return { inRequest, scheduled, settle };
}
