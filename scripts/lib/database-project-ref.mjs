import {
  SUPABASE_POOLER_HOST,
  databaseUrlProblem,
} from "../../packages/env/src/database-url.mjs";

export const PRODUCTION_CANDIDATE_PROJECT_REF = /** @type {string | null} */ (
  null
);

export const KNOWN_PROJECT_REFS = Object.freeze({
  development: "pnmlrbgjiqzzsthsoikm",
  preview: "btewedpsxwsjczvmegby",
});

const REF = /^[a-z0-9]{20}$/;

export function isProjectRef(value) {
  return typeof value === "string" && REF.test(value);
}

export function databaseProjectRef(databaseUrl) {
  if (databaseUrlProblem(databaseUrl) !== null) {
    return null;
  }

  const url = new URL(databaseUrl);

  const direct = /^db\.([^.]+)\.supabase\.co$/.exec(url.hostname)?.[1];

  const pooled = SUPABASE_POOLER_HOST.test(url.hostname)
    ? /^[^.%]+\.([^.%]+)$/.exec(url.username)?.[1]
    : undefined;

  const ref = direct ?? pooled;

  return isProjectRef(ref) ? ref : null;
}
