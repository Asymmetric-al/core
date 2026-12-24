import { localStackProfiles as profiles } from "../../scripts/github/local-stack-suite-profiles.mjs";

const sources = {
  required: () => "1",
  apiUrl: (s) => s.NEXT_PUBLIC_SUPABASE_URL,
  databaseUrl: (s) => s.E2E_AUTH_MAIL_DB_URL,
  mailUrl: (s) => s.E2E_AUTH_MAIL_URL,
  publishableKey: (s) => s.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  anonKey: (s) => s.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  serviceRoleKey: (s) => s.SUPABASE_SERVICE_ROLE_KEY,
  storageUrl: (s) => s.LOCAL_STACK_S3_URL,
  storageRegion: (s) => s.LOCAL_STACK_S3_REGION,
  storageKeyId: (s) => s.LOCAL_STACK_S3_KEY_ID,
  storageKey: (s) => s.LOCAL_STACK_S3_KEY,
};

export function suiteEnvironment(profile, status) {
  const bindings = profiles[profile];

  if (!Object.hasOwn(profiles, profile)) {
    throw new Error(`Unknown local stack profile: ${profile}`);
  }

  return Object.fromEntries(
    Object.entries(bindings).flatMap(([key, names]) =>
      names.map((name) => [name, sources[key](status)]),
    ),
  );
}
