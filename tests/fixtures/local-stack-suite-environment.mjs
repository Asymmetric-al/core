const sources = {
  required: () => "1",
  API_URL: (s) => s.NEXT_PUBLIC_SUPABASE_URL,
  DB_URL: (s) => s.E2E_AUTH_MAIL_DB_URL,
  MAILPIT_URL: (s) => s.E2E_AUTH_MAIL_URL,
  ANON_KEY: (s) => s.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SERVICE_ROLE_KEY: (s) => s.SUPABASE_SERVICE_ROLE_KEY,
};
const profiles = {
  missionary: {
    API_URL: ["MISSIONARY_IT_SUPABASE_URL"],
    DB_URL: ["MISSIONARY_IT_ADMIN_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["MISSIONARY_IT_SERVICE_ROLE_KEY"],
  },
  tenant: {
    API_URL: ["WP3_TENANT_IT_URL"],
    DB_URL: ["WP3_TENANT_IT_DATABASE_URL"],
    ANON_KEY: ["WP3_TENANT_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP3_TENANT_IT_SERVICE_KEY"],
  },
  identity: {
    API_URL: ["WP5_IDENTITY_IT_URL"],
    DB_URL: ["WP5_IDENTITY_IT_DATABASE_URL"],
    ANON_KEY: ["WP5_IDENTITY_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP5_IDENTITY_IT_SERVICE_KEY"],
  },
  workerGift: {
    API_URL: ["WP5_IDENTITY_IT_URL"],
    DB_URL: ["WP5_IDENTITY_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP5_IDENTITY_IT_SERVICE_KEY"],
  },
  field: {
    required: ["FIELD_POLICY_IT_REQUIRED"],
    API_URL: ["FIELD_POLICY_IT_SUPABASE_URL", "APP_HEALTH_IT_SUPABASE_URL"],
    ANON_KEY: ["FIELD_POLICY_IT_ANON_KEY", "APP_HEALTH_IT_ANON_KEY"],
  },
  crm: {
    required: ["CRM_READ_IT_REQUIRED"],
    API_URL: ["CRM_READ_IT_SUPABASE_URL"],
    DB_URL: ["CRM_READ_IT_ADMIN_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["CRM_READ_IT_AUDIT_KEY"],
    ANON_KEY: ["CRM_READ_IT_ANON_KEY"],
  },
  care: {
    required: ["MEMBER_CARE_IT_REQUIRED"],
    API_URL: ["MEMBER_CARE_IT_SUPABASE_URL"],
    DB_URL: ["MEMBER_CARE_IT_ADMIN_DATABASE_URL"],
    ANON_KEY: ["MEMBER_CARE_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["MEMBER_CARE_IT_SERVICE_ROLE_KEY"],
  },
  demoCare: {
    required: ["DEMO_CARE_IT_REQUIRED"],
    API_URL: ["DEMO_CARE_IT_SUPABASE_URL"],
    DB_URL: ["DEMO_CARE_IT_ADMIN_DATABASE_URL"],
    ANON_KEY: ["DEMO_CARE_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["DEMO_CARE_IT_SERVICE_ROLE_KEY"],
  },
  database: {
    DB_URL: ["TENANT_GUARD_IT_ADMIN_DATABASE_URL"],
  },
  media: {
    API_URL: ["WP6_MEDIA_IT_URL"],
    DB_URL: ["WP6_MEDIA_IT_DATABASE_URL"],
    ANON_KEY: ["WP6_MEDIA_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP6_MEDIA_IT_SERVICE_KEY"],
  },
  contributions: {
    API_URL: ["WP8A_REST_IT_URL"],
    DB_URL: ["WP8A_REST_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP8A_REST_IT_SERVICE_KEY"],
    ANON_KEY: ["WP8A_REST_IT_ANON_KEY"],
  },
  authority: {
    API_URL: ["WP2C_REST_IT_URL"],
    DB_URL: ["WP2C_REST_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP2C_REST_IT_SERVICE_KEY"],
    ANON_KEY: ["WP2C_REST_IT_ANON_KEY"],
  },
  operator: {
    required: ["OPERATOR_MFA_REQUIRED"],
    API_URL: ["OPERATOR_MFA_API_URL"],
    DB_URL: ["OPERATOR_MFA_DB_URL"],
    MAILPIT_URL: ["OPERATOR_MFA_MAIL_URL"],
    ANON_KEY: ["OPERATOR_MFA_ANON_KEY"],
    SERVICE_ROLE_KEY: ["OPERATOR_MFA_SERVICE_KEY"],
  },
  signIn: {
    required: ["N4_SIGN_IN_IT_REQUIRED"],
    API_URL: ["N4_SIGN_IN_IT_URL"],
    DB_URL: ["N4_SIGN_IN_IT_DATABASE_URL"],
    MAILPIT_URL: ["N4_SIGN_IN_IT_MAIL_URL"],
    ANON_KEY: ["N4_SIGN_IN_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["N4_SIGN_IN_IT_SERVICE_KEY"],
  },
};

export function suiteEnvironment(profile, status) {
  const bindings = profiles[profile];
  if (!Object.hasOwn(profiles, profile))
    throw new Error(`Unknown local stack profile: ${profile}`);
  return Object.fromEntries(
    Object.entries(bindings).flatMap(([key, names]) =>
      names.map((name) => [name, sources[key](status)]),
    ),
  );
}

export const localStackProfiles = Object.keys(profiles);
