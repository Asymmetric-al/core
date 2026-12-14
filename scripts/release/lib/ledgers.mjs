// Reads the two migration ledgers of a target database: Supabase's
// supabase_migrations.schema_migrations and Payload's cms.payload_migrations.
// A missing ledger reads as empty.
import { queryJson } from "./postgres.mjs";

const EXISTENCE_SQL = `
SELECT json_build_object(
  'supabase', to_regclass('supabase_migrations.schema_migrations') IS NOT NULL,
  'payload', to_regclass('cms.payload_migrations') IS NOT NULL
)::text;`;

const SUPABASE_EXISTS_SQL = `
SELECT (to_regclass('supabase_migrations.schema_migrations') IS NOT NULL)::text;`;

const SUPABASE_SQL = `
SELECT coalesce(json_agg(version ORDER BY version), '[]'::json)::text
FROM supabase_migrations.schema_migrations;`;

// Batch -1 named 'dev' is the marker Payload writes after a schema push.
const PAYLOAD_SQL = `
SELECT json_build_object(
  'names', coalesce(
    (SELECT json_agg(name ORDER BY name) FROM cms.payload_migrations
      WHERE NOT (batch = -1 AND name = 'dev')),
    '[]'::json),
  'devMarker', EXISTS (
    SELECT 1 FROM cms.payload_migrations WHERE batch = -1 AND name = 'dev')
)::text;`;

function ledgerFailureReason(error) {
  const code = error?.code;

  if (code === "42501") {
    return "The database refused the read.";
  }

  if (code === "55P03" || code === "ETIMEDOUT") {
    return "The read timed out.";
  }

  if (
    (typeof code === "string" && /^08[A-Z0-9]{3}$/.test(code)) ||
    ["ECONNREFUSED", "ECONNRESET", "EPIPE", "57P01", "57P02", "57P03"].includes(
      code,
    )
  ) {
    return "The connection failed.";
  }

  return "The read failed.";
}

function ledgerQuery(query, databaseUrl, sql, label) {
  let reason;

  try {
    return query({ databaseUrl, sql, label, sqlStateErrors: true });
  } catch (error) {
    reason = ledgerFailureReason(error);
  }

  throw new Error(`Could not ${label}. ${reason}`);
}

function supabaseVersions(query, databaseUrl, exists) {
  return exists
    ? ledgerQuery(query, databaseUrl, SUPABASE_SQL, "read the Supabase ledger")
    : [];
}

export function readSupabaseLedger({ databaseUrl, query = queryJson }) {
  const exists = ledgerQuery(
    query,
    databaseUrl,
    SUPABASE_EXISTS_SQL,
    "check for the Supabase ledger",
  );

  return supabaseVersions(query, databaseUrl, exists);
}

export function readAppliedMigrations({ databaseUrl, query = queryJson }) {
  const exists = ledgerQuery(
    query,
    databaseUrl,
    EXISTENCE_SQL,
    "check for the migration ledgers",
  );

  const supabase = supabaseVersions(query, databaseUrl, exists.supabase);

  const payload = exists.payload
    ? ledgerQuery(query, databaseUrl, PAYLOAD_SQL, "read the Payload ledger")
    : { names: [], devMarker: false };

  return {
    supabase,
    payload: payload.names,
    payloadDevMarker: payload.devMarker === true,
  };
}
