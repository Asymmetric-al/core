import { setCacheBustingSearchParam } from "next/dist/client/components/router-reducer/set-cache-busting-search-param";

import { directoryPath } from "./directory";
import { directoryLinks } from "./directory-links.mjs";
import { countResponse, emptyCounts, makeReport } from "./report";
import type { Budgets, Samples } from "./report";
import { publicReadCounts } from "../e2e/helpers/public-release";

import type pg from "pg";

export type LoadOptions = {
  origin: string;
  visitors: number;
  durationSeconds: number;
  budgets: Budgets;
};

const prefetchHeaders = {
  rsc: "1",
  "next-router-prefetch": "1",
  "next-router-segment-prefetch": "/_tree",
  "next-url": directoryPath,
} as const;

async function get(
  url: URL,
  headers: Record<string, string> = {},
  html = false,
) {
  const signal = AbortSignal.timeout(15_000);
  const start = performance.now();

  try {
    const response = await fetch(url, { headers, redirect: "manual", signal });
    const ttfb = performance.now() - start;
    const body = html ? await response.text() : null;

    if (!html) {
      await response.arrayBuffer();
    }

    return {
      status: response.status,
      ttfb,
      etag: response.headers.get("etag"),
      body,
    };
  } catch {
    return {
      status: signal.aborted ? ("timeout" as const) : ("network" as const),
      ttfb: null,
      etag: null,
      body: null,
    };
  }
}

export async function runLoad(
  db: pg.Client,
  options: LoadOptions,
  withdraw?: () => Promise<void>,
) {
  const { origin, visitors, durationSeconds, budgets } = options;
  const page = new URL(directoryPath, origin);
  const prefetch = new URL("/privacy", origin);
  await setCacheBustingSearchParam(prefetch, prefetchHeaders);

  const samples: Samples = {
    visitors,
    durationSeconds,
    elapsedSeconds: 0,
    thumbnails: 0,
    pageMs: [],
    imageMs: [],
    counts: emptyCounts(),
    pages: 0,
    refused: 0,
    refusedReads: 0,
    prefetches: 0,
    pageReads: 0,
    images: 0,
    imageReads: 0,
    prefetchReads: 0,
  };

  const request = async (
    url: URL,
    expected: number,
    headers?: Record<string, string>,
    html = false,
  ) => {
    const response = await get(url, headers, html);
    countResponse(samples.counts, response.status, expected);

    return response;
  };

  const reads = () =>
    publicReadCounts(db, ["admit_public_request", "admit_public_media"]);

  const beforeWarm = await reads();
  const warm = await request(page, 200, {}, true);

  if (warm.status !== 200 || !warm.body) {
    return makeReport(samples, budgets);
  }

  if ((await reads()).admit_public_request <= beforeWarm.admit_public_request) {
    return makeReport(samples, budgets, [
      "warm page: no admission read observed",
    ]);
  }

  const links = directoryLinks(warm.body);

  const media = links.images
    .map(({ src, lazy }) => ({ url: new URL(src, page), lazy }))
    .filter(({ url }) => url.pathname.startsWith("/api/media/"));

  samples.thumbnails = media.length;

  if (
    !media.length ||
    media.some(({ url }) => url.origin !== page.origin) ||
    new Set(media.map(({ url }) => url.href)).size !== media.length ||
    !links.hasPrivacyLink
  ) {
    return makeReport(samples, budgets);
  }

  const invalidThumbnails = media.some(({ lazy }) => !lazy);

  if (invalidThumbnails || media.length > budgets.thumbnails) {
    return makeReport(
      samples,
      budgets,
      invalidThumbnails ? ["thumbnail is not lazy"] : [],
    );
  }

  const images: { url: URL; headers: { "if-none-match": string } }[] = [];

  for (const { url } of media) {
    const response = await request(url, 200);

    if (response.status !== 200 || !response.etag) {
      return makeReport(samples, budgets);
    }

    images.push({ url, headers: { "if-none-match": response.etag } });
  }

  if ((await request(prefetch, 200, prefetchHeaders)).status !== 200) {
    return makeReport(samples, budgets);
  }

  const cohort = (visit: () => Promise<void>) =>
    Promise.all(Array.from({ length: visitors }, visit));

  async function phase(seconds: number, withdrawn: boolean) {
    const until = performance.now() + seconds * 1000;
    let before = await reads();

    do {
      await cohort(async () => {
        if (withdrawn) {
          samples.refused++;
        } else {
          samples.pages++;
        }

        const response = await request(page, withdrawn ? 404 : 200);

        if (withdrawn || response.status !== 200) {
          return;
        }

        samples.pageMs.push(response.ttfb!);

        for (const image of images) {
          samples.images++;
          const result = await request(image.url, 304, image.headers);

          if (result.status === 304) {
            samples.imageMs.push(result.ttfb!);
          }
        }
      });
      const afterPages = await reads();

      const pageReads =
        afterPages.admit_public_request - before.admit_public_request;

      if (withdrawn) {
        samples.refusedReads += pageReads;
      } else {
        samples.pageReads += pageReads;
      }

      samples.imageReads +=
        afterPages.admit_public_media - before.admit_public_media;
      before = afterPages;

      if (!withdrawn) {
        await cohort(async () => {
          samples.prefetches++;
          await request(prefetch, 200, prefetchHeaders);
        });
        before = await reads();
        samples.prefetchReads +=
          before.admit_public_request - afterPages.admit_public_request;
      }
    } while (performance.now() < until);
  }

  const started = performance.now();
  await phase(withdraw ? durationSeconds / 2 : durationSeconds, false);

  if (withdraw) {
    await withdraw();
    await phase(durationSeconds / 2, true);
  }

  samples.elapsedSeconds = (performance.now() - started) / 1000;

  return makeReport(samples, budgets);
}
