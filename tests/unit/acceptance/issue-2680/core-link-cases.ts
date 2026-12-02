/**
 * AL-2680 WP7 3b, items 12 and 17: one table of link cases that both link
 * readers must agree on, TypeScript's `readCoreLinkTargets`
 * (`packages/lib/payments/checkout-designations.ts`) and SQL's
 * `private.extract_core_links_from_body`.
 *
 * Each row is read as a link on an organization's own site whose only Core
 * hosts are the shared ones: a link to another host reads as nothing. A
 * path whose first segment is shaped like a language code is read twice, as
 * written and without that segment, so a link to an existing page is never
 * read as a link to another page only.
 */
export const LINK_WORKER = "0d7c2a52-3b1e-4f8a-9c11-2a7f5e9b1c01";
export const LINK_FUND = "8e1b4c63-7d2a-4e9f-b0c2-5f6a7b8c9d02";

export type CoreLinkCase = {
  href: string;
  pagePaths: string[];
  workerIds: string[];
  fundIds: string[];
};

const none = { pagePaths: [], workerIds: [], fundIds: [] };

export const CORE_LINK_CASES: CoreLinkCase[] = [
  { href: "/jl", pagePaths: ["/", "/jl"], workerIds: [], fundIds: [] },
  {
    href: "/in-asia/jl",
    pagePaths: ["/in-asia/jl", "/jl"],
    workerIds: [],
    fundIds: [],
  },
  {
    href: "/in-asia",
    pagePaths: ["/", "/in-asia"],
    workerIds: [],
    fundIds: [],
  },
  { href: "/jl/", pagePaths: ["/", "/jl"], workerIds: [], fundIds: [] },
  { href: "/team", pagePaths: ["/team"], workerIds: [], fundIds: [] },
  {
    href: "/en/team",
    pagePaths: ["/en/team", "/team"],
    workerIds: [],
    fundIds: [],
  },
  { href: "/", pagePaths: ["/"], workerIds: [], fundIds: [] },
  { href: "/home", pagePaths: ["/"], workerIds: [], fundIds: [] },
  { href: "/en", pagePaths: ["/", "/en"], workerIds: [], fundIds: [] },
  { href: "/home/x", ...none },
  { href: " /team ", pagePaths: ["/team"], workerIds: [], fundIds: [] },
  { href: "/Team%2Dx", pagePaths: ["/team-x"], workerIds: [], fundIds: [] },
  { href: "https:/x", pagePaths: ["/x"], workerIds: [], fundIds: [] },
  { href: "https:x", pagePaths: ["/x"], workerIds: [], fundIds: [] },
  { href: "HTTPS:/Team", pagePaths: ["/team"], workerIds: [], fundIds: [] },
  { href: "http:/partner.example/team", ...none },
  { href: "https://partner.example/workers/" + LINK_WORKER, ...none },
  { href: "//partner.example/team", ...none },
  { href: "\\\\partner.example/team", ...none },
  {
    href: "https://asymmetric.al/workers/" + LINK_WORKER,
    pagePaths: [],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: "https://asymmetric.al/",
    pagePaths: ["/"],
    workerIds: [],
    fundIds: [],
  },
  {
    href: "/workers/" + LINK_WORKER,
    pagePaths: [],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: "/en/workers/" + LINK_WORKER,
    pagePaths: ["/en/workers/" + LINK_WORKER],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: "/projects/" + LINK_FUND,
    pagePaths: [],
    workerIds: [],
    fundIds: [LINK_FUND],
  },
  {
    href: "/checkout?workerId=" + LINK_WORKER,
    pagePaths: [],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: "/give?fund_id=" + LINK_FUND,
    pagePaths: ["/give"],
    workerIds: [],
    fundIds: [LINK_FUND],
  },
  {
    href: "/team?missionary_id=" + LINK_WORKER.toUpperCase(),
    pagePaths: ["/team"],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  { href: "mailto:someone@example.com", ...none },
  { href: "#section", ...none },
  { href: "/a/b/c/d/e/f/g/h/i/j/k", ...none },
];
