import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { once } from "node:events";
import { isString } from "../helpers/workflow-values";
import http from "node:http";
import { setImmediate } from "node:timers/promises";

import { Client } from "pg";

import { runLoad } from "../../perf/load";
import { planBudgets } from "../../perf/report";

type Role = "admit_public_request" | "admit_public_media";

export async function loadFixture() {
  const calls = {
    admit_public_request: 0,
    admit_public_media: 0,
    read_public_release: 0,
  };

  const fixture = {
    pageReads: 1,
    prefetchReads: 1,
    imageReads: 1,
    refusedReads: 2,
    warmReads: 1,
    pageStatus: 200,
    refusedStatus: 404,
    imageStatus: 304,
    eager: false,
    thumbnails: 24,
    withdrawn: false,
    pages: 0,
    images: 0,
    conditional: 0,
    prefetches: 0,
    hangingImage: false,
    pageDelay: 0,
    bodyDelay: 0,
    evictions: 0,
    statsReset: "2026-12-22 09:00:00+00",
    marker: "disposable",
  };

  const rows = () =>
    Object.entries(calls).map(([fn, count]) => ({
      fn,
      calls: count,
      evictions: fixture.evictions,
      stats_reset: fixture.statsReset,
    }));

  function read(fn: Role, n: number) {
    calls[fn] += n;
  }

  let hangingResponse: Promise<unknown> | undefined;

  const server = http.createServer((req, res) => {
    const path = new URL(String(req.url), "http://localhost").pathname;

    if (path === "/counter" || path === "/marker") {
      res.end(
        JSON.stringify(
          path === "/counter" ? rows() : [{ kind: fixture.marker }],
        ),
      );

      return;
    }

    if (path === "/privacy") {
      fixture.prefetches++;
      read("admit_public_request", fixture.prefetchReads);
      res.end("tree");
    } else if (path.startsWith("/api/media/")) {
      fixture.images++;

      if (req.headers["if-none-match"] === '"fixture"') {
        fixture.conditional++;
      }

      read("admit_public_media", fixture.imageReads);

      if (fixture.hangingImage) {
        hangingResponse = once(res, "close");

        return;
      }

      res.writeHead(
        req.headers["if-none-match"] === '"fixture"'
          ? fixture.imageStatus
          : 200,
        { etag: '"fixture"' },
      );
      res.end();
    } else {
      const warm = fixture.pages++ === 0;
      let reads = fixture.warmReads;

      if (!warm) {
        reads = fixture.withdrawn ? fixture.refusedReads : fixture.pageReads;
      }

      read("admit_public_request", reads);

      const respond = () => {
        let status = 200;

        if (!warm) {
          status = fixture.withdrawn
            ? fixture.refusedStatus
            : fixture.pageStatus;
        }

        res.writeHead(status);
        res.flushHeaders();

        const html = `<a href="/privacy">Privacy</a>${Array.from(
          { length: fixture.thumbnails },
          (_, i) =>
            `<img src="/api/media/${i}" loading="${fixture.eager && i === 0 ? "eager" : "lazy"}">`,
        ).join("")}`;

        if (!warm && fixture.bodyDelay) {
          setTimeout(() => {
            res.end(html);
          }, fixture.bodyDelay);
        } else {
          res.end(html);
        }
      };

      if (!warm && fixture.pageDelay) {
        setTimeout(respond, fixture.pageDelay);
      } else {
        respond();
      }
    }
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  if (address === null || isString(address)) {
    throw new Error("Expected a TCP port.");
  }

  const origin = `http://127.0.0.1:${address.port}`;
  allowUnitLoopback(origin);

  const db = Object.assign(new Client(), {
    query: async () => ({ rows: rows() }),
  });

  const options = {
    origin,
    visitors: 1,
    durationSeconds: 0.001,
    budgets: planBudgets,
  };

  return {
    fixture,
    options,
    run: (withdraw?: () => Promise<void>) => runLoad(db, options, withdraw),
    async close() {
      if (!server.listening) {
        return;
      }

      if (hangingResponse) {
        await hangingResponse;
        await setImmediate();
      }

      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
