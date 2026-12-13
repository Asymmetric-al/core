import { createRequire } from "node:module";

import { serveUnderPathsBuildEnv } from "../../../scripts/release/serve-under-paths.mjs";

const root = process.cwd();
const databaseRequire = createRequire(root + "/packages/database/package.json");
const outdir = process.argv[2];

if (!outdir) {
  throw new Error("An isolated output directory is required.");
}

const result = await Bun.build({
  entrypoints: [
    process.argv[3] ??
      root + "/tests/e2e/fixtures/react-cleanup-contributions.tsx",
  ],
  outdir,
  target: "browser",
  format: "iife",
  define: {
    "process.env.NODE_ENV": '"production"',
    ...Object.fromEntries(
      Object.entries(serveUnderPathsBuildEnv("admin", {})).map(
        ([name, value]) => [`process.env.${name}`, JSON.stringify(value)],
      ),
    ),
    "process.env": "{}",
  },
  plugins: [
    {
      name: "isolated-gift-boundaries",
      setup(build) {
        build.onResolve({ filter: /^@tanstack\/react-query$/ }, () => ({
          path: databaseRequire
            .resolve("@tanstack/react-query")
            .replace(/\.cjs$/, ".js"),
        }));
        build.onResolve({ filter: /^@asym\/database\/hooks$/ }, () => ({
          path: "keys",
          namespace: "fixture",
        }));
        build.onResolve({ filter: /^@asym\/api\/eve\/admin-memory$/ }, () => ({
          path: root + "/packages/api/src/eve/admin-memory/types.ts",
        }));
        build.onResolve({ filter: /^@asym\/env$/ }, () => ({
          path: "env",
          namespace: "fixture",
        }));
        build.onResolve({ filter: /^next\/image$/ }, () => ({
          path: "image",
          namespace: "fixture",
        }));
        build.onResolve({ filter: /^next\/link$/ }, () => ({
          path: "link",
          namespace: "fixture",
        }));
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({
          path: "navigation",
          namespace: "fixture",
        }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
          loader: "tsx",
          contents:
            path === "image"
              ? 'import React from "react";export default function Image({fill,priority,sizes,loader,unoptimized,...props}){return <img {...props}/>;}'
              : path === "keys"
                ? 'export const ADMIN_CRM_RECORD_DETAIL_QUERY_KEY=["admin","crm","records","detail"], ADMIN_CRM_RECORDS_QUERY_KEY=["admin","crm","records"], MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY=["admin","mission-control","needs-attention"];'
                : path === "env"
                  ? "export const clientEnv={NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED:false};"
                  : path === "navigation"
                    ? 'export function useRouter(){return{push(){},replace(){}}};export function usePathname(){return"/fixture"};export function useSearchParams(){return new URLSearchParams()}'
                    : `import React from "react";export default function Link({href,prefetch,replace,scroll,as,children,...props}) {return <a {...props} href={typeof href==="string"?href:href.pathname}>{children}</a>;}`,
        }));
      },
    },
  ],
});

if (!result.success) {
  throw new Error(result.logs.join("\n"));
}

console.log(
  "Isolated real-component browser fixture built; " +
    result.outputs.length +
    " file(s).",
);
