export const LINK_WORKER = "0d7c2a52-3b1e-4f8a-9c11-2a7f5e9b1c01";
export const LINK_FUND = "8e1b4c63-7d2a-4e9f-b0c2-5f6a7b8c9d02";

export type CoreLinkCase = {
  href: string;
  pagePaths: string[];
  workerIds: string[];
  fundIds: string[];
  unreadable?: boolean;
};

const none = { pagePaths: [], workerIds: [], fundIds: [] };
const unreadable = { ...none, unreadable: true };
const toWorker = { pagePaths: [], workerIds: [LINK_WORKER], fundIds: [] };

export const CORE_LINK_CASES: CoreLinkCase[] = [
  { ...none, href: "/index", pagePaths: ["/"] },
  { ...none, href: "/index?section=1#top", pagePaths: ["/"] },
  { ...none, href: "/index/child", pagePaths: ["/index/child"] },
  { ...none, href: "/%69ndex", pagePaths: ["/index"] },
  { ...none, href: "/Index", pagePaths: ["/index"] },
  { ...none, href: "/en/index", pagePaths: ["/en/index", "/index"] },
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
  { href: `https://partner.example/workers/${LINK_WORKER}`, ...none },
  { href: "//partner.example/team", ...none },
  { href: "\\\\partner.example/team", ...none },
  {
    href: `https://asymmetric.al/workers/${LINK_WORKER}`,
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
    href: `/workers/${LINK_WORKER}`,
    pagePaths: [],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: `/en/workers/${LINK_WORKER}`,
    pagePaths: [`/en/workers/${LINK_WORKER}`],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: `/projects/${LINK_FUND}`,
    pagePaths: [],
    workerIds: [],
    fundIds: [LINK_FUND],
  },
  {
    href: `/checkout?workerId=${LINK_WORKER}`,
    pagePaths: [],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  {
    href: `/give?fund_id=${LINK_FUND}`,
    pagePaths: ["/give"],
    workerIds: [],
    fundIds: [LINK_FUND],
  },
  { href: "/give/monthly", ...none },
  { ...none, href: "/missionaries", pagePaths: ["/missionaries"] },
  { ...none, href: "/Missionaries/", pagePaths: ["/missionaries"] },
  {
    ...none,
    href: "/en/missionaries",
    pagePaths: ["/en/missionaries", "/missionaries"],
  },
  { ...none, href: "/missionaries/x" },
  { ...toWorker, href: `/missionaries/${LINK_WORKER}` },
  {
    ...toWorker,
    href: `/en/missionaries/${LINK_WORKER}`,
    pagePaths: [`/en/missionaries/${LINK_WORKER}`],
  },
  { ...none, href: "/donate", pagePaths: ["/donate"] },
  { ...none, href: "/donate/monthly", pagePaths: ["/donate/monthly"] },
  {
    href: `/team?missionary_id=${LINK_WORKER.toUpperCase()}`,
    pagePaths: ["/team"],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
  { href: "mailto:someone@example.com", ...none },
  { href: "#section", ...none },
  { href: "/a/b/c/d/e/f/g/h/i/j/k", ...none },
  { href: `https://asymmetric.al:/workers/${LINK_WORKER}`, ...unreadable },
  { href: "https://asymmetric.al.:/jl", ...unreadable },
  { href: `https://asymmetric%2eal/workers/${LINK_WORKER}`, ...unreadable },
  { href: `https://ASYMMETRIC.AL/workers/${LINK_WORKER}`, ...toWorker },
  { href: `https://asymmetric。al/workers/${LINK_WORKER}`, ...unreadable },
  { href: `https:\\\\asymmetric.al\\workers\\${LINK_WORKER}`, ...toWorker },
  { href: `ht\ttps://asymmetric.al/workers/${LINK_WORKER}`, ...toWorker },
  { href: `https://asym\nmetric.al/workers/${LINK_WORKER}`, ...toWorker },
  {
    href: "https://asymmetric.al\r\n/jl",
    pagePaths: ["/", "/jl"],
    workerIds: [],
    fundIds: [],
  },
  { href: `https://user@asymmetric.al/workers/${LINK_WORKER}`, ...unreadable },
  { href: "https://asymmetric.al@partner.example/team", ...unreadable },
  { href: `//asymmetric.al:/workers/${LINK_WORKER}`, ...unreadable },
  { href: "https://partner.example:/team", ...unreadable },
  { href: `https://asymmetric.al:443/workers/${LINK_WORKER}`, ...toWorker },
  { href: `https://asymmetric.al:65536/workers/${LINK_WORKER}`, ...unreadable },
  { href: "https://[::1]/team", ...unreadable },
  {
    href: "/team//../story",
    pagePaths: ["/team/story"],
    workerIds: [],
    fundIds: [],
  },
  { href: `/workers//../${LINK_WORKER}`, ...toWorker },
  { href: `https://asymmetric.al/workers//../${LINK_WORKER}`, ...toWorker },
  { href: `/workers/%20/../${LINK_WORKER}`, ...toWorker },
  {
    href: `/team?workerId%20=${LINK_WORKER}`,
    pagePaths: ["/team"],
    workerIds: [],
    fundIds: [],
  },
  { href: "https://core-relative.invalid/team", ...none },
  { href: `/workers/${LINK_WORKER}%09`, ...toWorker },
  { href: `/workers/%20/${LINK_WORKER}`, ...toWorker },
  {
    href: `/team?workerId=%C2%A0${LINK_WORKER}`,
    pagePaths: ["/team"],
    workerIds: [LINK_WORKER],
    fundIds: [],
  },
];
