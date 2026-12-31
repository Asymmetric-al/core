export const HOSTED_LIKE_CREATE_DATABASE =
  "TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'";

export const HOSTED_LIKE_INITDB_ARGS =
  "--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8";

export const CI_SERVICE_INITDB_ARGS = `${HOSTED_LIKE_INITDB_ARGS} -c jit=off -c fsync=off -c synchronous_commit=off -c full_page_writes=off`;

export const DATABASE_LOCALE_PROBE = [
  "-- migration-target-locale-probe:v1",
  "SELECT pg_catalog.concat_ws('|', datlocprovider, coalesce(datlocale, ''), datcollate, datctype) FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database();",
].join("\n");

const HOSTED_ANSWER = "i|en-US|en_US.UTF-8|en_US.UTF-8";

const PROVIDERS = new Map([
  ["b", "builtin"],
  ["c", "libc"],
  ["i", "icu"],
]);

export function databaseLocaleProblem(answer) {
  const value = answer.trim();

  if (value === HOSTED_ANSWER) {
    return null;
  }

  const [provider, locale, collate, ctype, ...rest] = value.split("|");

  if (!PROVIDERS.has(provider) || ctype === undefined || rest.length > 0) {
    return `Could not tell how the target database sorts and compares text: the probe answered ${JSON.stringify(value.slice(0, 80))}.`;
  }

  const found = [
    locale
      ? `${PROVIDERS.get(provider)} locale ${locale}`
      : PROVIDERS.get(provider),
    `LC_COLLATE ${collate}`,
    `LC_CTYPE ${ctype}`,
  ].join(", ");

  return `Refusing to run migration verification: the target database sorts and compares text as ${found}, but both hosted databases are ICU en-US with en_US.UTF-8 (supabase/AGENTS.md, "Database collation"), so a test here would not see the order and case folding hosted gives. Create it like hosted: CREATE DATABASE <name> ${HOSTED_LIKE_CREATE_DATABASE}; or initialize the server with initdb ${HOSTED_LIKE_INITDB_ARGS} (a Docker postgres: POSTGRES_INITDB_ARGS="${HOSTED_LIKE_INITDB_ARGS}") so every new database is.`;
}
