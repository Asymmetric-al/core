import { expect, test } from "vitest";

import { directoryPrefetchCost } from "../../perf/browser-prefetch.mjs";

test("counts tree and segment requests for the observed link when estimating reads per directory view", () => {
  const origin = "http://fixture.localhost";

  const requests = [
    { url: `${origin}/privacy?_rsc=tree`, prefetch: "1" },
    { url: `${origin}/privacy?_rsc=segment`, prefetch: "3" },
    { url: `${origin}/privacy`, prefetch: undefined },
    { url: `${origin}/terms`, prefetch: "1" },
  ];

  expect(directoryPrefetchCost(requests, `${origin}/privacy`, 3, 1)).toEqual({
    link: "/privacy",
    linksPerView: 3,
    requestsPerLink: 2,
    readsPerRequest: 1,
    admissionReadsPerDirectoryView: 6,
  });
});
