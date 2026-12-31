-- Deterministic demo seed for Supabase
-- - Repeatable on a disposable database containing only these fixtures. Other
--   referencing rows can block tenant deletion under RESTRICT; reset first.
-- - Two tenants (AL-2675): the demo organization, which holds the demo
--   dataset, and a second organization as a fixture, so every suite and the
--   seeded application have two tenants
-- - Relationally valid across all public app tables

BEGIN;
SET LOCAL timezone = 'UTC';

-- ---------------------------------------------------------------------------
-- 0) Reset public app tables in dependency order.
-- ---------------------------------------------------------------------------
-- An agent keeps its owner's membership and its organization (AL-2310); its
-- grants go with it. Its connections, their tokens and the counts of its
-- requests keep the agent (AL-2898).
-- A schema migrated only up to an earlier release has no such tables.
DO $agents$
BEGIN
  IF to_regclass('private.agent_request_counts') IS NOT NULL THEN
    DELETE FROM private.agent_request_counts;
  END IF;
  IF to_regclass('authz.agent_connections') IS NOT NULL THEN
    DELETE FROM authz.agent_tokens;
    DELETE FROM authz.agent_connections;
  END IF;
  IF to_regclass('authz.agent_authorization_requests') IS NOT NULL THEN
    DELETE FROM authz.agent_authorization_requests;
  END IF;
  IF to_regclass('authz.service_accounts') IS NOT NULL THEN
    DELETE FROM authz.service_accounts;
  END IF;
  IF to_regclass('private.donor_logins') IS NOT NULL THEN
    DELETE FROM private.donor_logins;
  END IF;
END
$agents$;
DELETE FROM authz.memberships;
DELETE FROM public.contribution_approval_policies;
DELETE FROM public.notification_queue;
DELETE FROM public.pledge_charge_attempts;
DELETE FROM public.audit_logs;
DELETE FROM public.assets;
DELETE FROM public.pdf_templates;
DELETE FROM public.missionary_tasks;
DELETE FROM public.follower_requests;
DELETE FROM public.member_care_private_notes;
DELETE FROM public.member_care_requirements;
DELETE FROM public.member_care_goals;
DELETE FROM public.member_care_activities;
DELETE FROM public.donor_activities;
DELETE FROM public.donor_feed_preferences;
DELETE FROM public.follows;
DELETE FROM public.post_comments;
DELETE FROM public.post_fires;
DELETE FROM public.post_prayers;
DELETE FROM public.post_likes;
DELETE FROM public.donations;
DELETE FROM public.campaigns;
DELETE FROM public.posts;
DELETE FROM public.donor_pledges;
-- K9: a target that a lock names cannot be deleted; a reset removes the
-- permanent locks first, as their owner, on a disposable database only.
DELETE FROM public.giving_target_entity_locks;
DELETE FROM public.external_identifiers;
DELETE FROM public.account_links;
DELETE FROM public.account_claim_requests;
DELETE FROM private.party_restricted;
DELETE FROM public.funds;
-- Each donor has a giving row from its creation (RESTRICT). A schema migrated
-- only up to an earlier release has no giving table, and the seed leaves it so.
-- The monthly giving buckets name their organization (RESTRICT) and go first.
-- So do the marks of organizations whose CRM giving rows are not filled yet.
DO $donor_giving$
BEGIN
  IF to_regclass('private.giving_month') IS NOT NULL THEN
    DELETE FROM private.giving_month;
  END IF;
  IF to_regclass('private.donor_giving') IS NOT NULL THEN
    DELETE FROM private.donor_giving;
  END IF;
  IF to_regclass('private.crm_duplicate_scans') IS NOT NULL THEN
    DELETE FROM private.crm_duplicate_scans;
  END IF;
  IF to_regclass('private.crm_donor_giving_pending') IS NOT NULL THEN
    DELETE FROM private.crm_donor_giving_pending;
  END IF;
END
$donor_giving$;
DO $relationships$
BEGIN
  IF to_regclass('public.crm_relationships') IS NOT NULL THEN
    DELETE FROM public.crm_relationships;
  END IF;
  IF to_regclass('public.households') IS NOT NULL THEN
    DELETE FROM public.org_contacts;
    DELETE FROM public.household_members;
    DELETE FROM public.org_profiles;
    DELETE FROM public.households;
  END IF;
END;
$relationships$;
DELETE FROM public.donor_merge_candidates;
DELETE FROM public.donors;
DELETE FROM public.missionaries;
DELETE FROM public.parties;
DELETE FROM public.payment_account_bindings;
DELETE FROM public.legal_entities;
DELETE FROM public.locations;
DELETE FROM public.profiles;
-- A brand names its home record, and a home record names a claimed name
-- (RESTRICT); a Site's primary domain is checked at commit.
DELETE FROM public.donor_account_brands;
DELETE FROM public.donor_portal_hosts;
DELETE FROM public.site_domains;
DELETE FROM public.sites;
DELETE FROM public.tenants;

-- Remove prior fixture auth users so the seed always lands on the same profiles.
DELETE FROM auth.users
WHERE email LIKE '%@givehope.test'
   OR email LIKE '%@harborlight.test'
   OR email LIKE '%@donors.test'
   OR email LIKE '%@partners.test';

-- ---------------------------------------------------------------------------
-- 1) Tenant + single auth/profile identity
-- ---------------------------------------------------------------------------
INSERT INTO public.tenants (
  id,
  name,
  slug,
  org_post_visibility,
  org_settings,
  billing_email,
  default_timezone,
  locale,
  created_at,
  updated_at
)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  'GiveHope Demo Organization',
  'give-hope-demo',
  'all_donors',
  '{"demo":true,"theme":"zinc"}'::jsonb,
  'ops@givehope.test',
  'America/Chicago',
  'en-US',
  '2025-11-01T09:00:00Z'::timestamptz,
  '2026-02-16T09:00:00Z'::timestamptz
);

INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change,
  last_sign_in_at,
  raw_app_meta_data,
  raw_user_meta_data,
  is_super_admin,
  created_at,
  updated_at,
  phone_change,
  phone_change_token,
  email_change_token_current,
  email_change_confirm_status,
  reauthentication_token,
  is_sso_user,
  is_anonymous
)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  '00000000-0000-0000-0000-000000000000',
  'authenticated',
  'authenticated',
  'demo-owner@givehope.test',
  extensions.crypt('demo-password'::text, extensions.gen_salt('bf'::text)),
  '2025-11-01T09:00:00Z'::timestamptz,
  '',
  '',
  '',
  '',
  '2025-11-01T09:00:00Z'::timestamptz,
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{"first_name":"Jordan","last_name":"Hale","full_name":"Jordan Hale","display_name":"Jordan Hale","role":"admin","avatar_url":"https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&h=400&q=80"}'::jsonb,
  false,
  '2025-11-01T09:00:00Z'::timestamptz,
  '2026-02-16T09:00:00Z'::timestamptz,
  '',
  '',
  '',
  0,
  '',
  false,
  false
)
ON CONFLICT (id) DO UPDATE
SET
  instance_id = EXCLUDED.instance_id,
  email = EXCLUDED.email,
  encrypted_password = EXCLUDED.encrypted_password,
  email_confirmed_at = EXCLUDED.email_confirmed_at,
  confirmation_token = EXCLUDED.confirmation_token,
  recovery_token = EXCLUDED.recovery_token,
  email_change_token_new = EXCLUDED.email_change_token_new,
  email_change = EXCLUDED.email_change,
  last_sign_in_at = EXCLUDED.last_sign_in_at,
  raw_app_meta_data = EXCLUDED.raw_app_meta_data,
  raw_user_meta_data = EXCLUDED.raw_user_meta_data,
  is_super_admin = EXCLUDED.is_super_admin,
  updated_at = EXCLUDED.updated_at,
  phone_change = EXCLUDED.phone_change,
  phone_change_token = EXCLUDED.phone_change_token,
  email_change_token_current = EXCLUDED.email_change_token_current,
  email_change_confirm_status = EXCLUDED.email_change_confirm_status,
  reauthentication_token = EXCLUDED.reauthentication_token,
  is_sso_user = EXCLUDED.is_sso_user,
  is_anonymous = EXCLUDED.is_anonymous;

INSERT INTO auth.identities (
  id,
  provider_id,
  user_id,
  identity_data,
  provider,
  last_sign_in_at,
  created_at,
  updated_at
)
VALUES (
  '22222222-2222-2222-2222-222222222222',
  '11111111-1111-1111-1111-111111111111',
  '11111111-1111-1111-1111-111111111111',
  '{"sub":"11111111-1111-1111-1111-111111111111","email":"demo-owner@givehope.test","email_verified":true,"phone_verified":false}'::jsonb,
  'email',
  '2025-11-01T09:00:00Z'::timestamptz,
  '2025-11-01T09:00:00Z'::timestamptz,
  '2026-02-16T09:00:00Z'::timestamptz
)
ON CONFLICT (provider_id, provider) DO UPDATE
SET
  user_id = EXCLUDED.user_id,
  identity_data = EXCLUDED.identity_data,
  last_sign_in_at = EXCLUDED.last_sign_in_at,
  updated_at = EXCLUDED.updated_at;

-- Trigger-backed profile row: the demo owner, who owns the demo dataset.
INSERT INTO public.profiles (
  id,
  user_id,
  email,
  first_name,
  last_name,
  full_name,
  display_name,
  phone,
  avatar_url,
  role,
  tenant_id,
  created_at,
  updated_at
)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  '11111111-1111-1111-1111-111111111111',
  'demo-owner@givehope.test',
  'Jordan',
  'Hale',
  'Jordan Hale',
  'Jordan Hale',
  '+1-555-0100',
  'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&h=400&q=80',
  'admin',
  '00000000-0000-0000-0000-000000000001',
  '2025-11-01T09:00:00Z'::timestamptz,
  '2026-02-16T09:00:00Z'::timestamptz
)
ON CONFLICT (id) DO UPDATE
SET
  email = EXCLUDED.email,
  first_name = EXCLUDED.first_name,
  last_name = EXCLUDED.last_name,
  full_name = EXCLUDED.full_name,
  display_name = EXCLUDED.display_name,
  phone = EXCLUDED.phone,
  avatar_url = EXCLUDED.avatar_url,
  role = EXCLUDED.role,
  tenant_id = EXCLUDED.tenant_id,
  updated_at = EXCLUDED.updated_at;

-- ---------------------------------------------------------------------------
-- 1b) Second tenant and cross-organization fixtures (AL-2675, AL-2677)
-- ---------------------------------------------------------------------------
INSERT INTO public.tenants (
  id,
  name,
  slug,
  org_post_visibility,
  org_settings,
  billing_email,
  default_timezone,
  locale,
  created_at,
  updated_at
)
VALUES (
  '00000000-0000-0000-0000-000000000002',
  'Harbor Light Mission',
  'harbor-light-mission',
  'all_donors',
  '{"demo":true,"fixture":"second-tenant","theme":"zinc"}'::jsonb,
  'ops@harborlight.test',
  'Europe/London',
  'en-GB',
  '2026-11-17T09:00:00Z'::timestamptz,
  '2026-11-17T09:00:00Z'::timestamptz
);

INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change,
  last_sign_in_at,
  raw_app_meta_data,
  raw_user_meta_data,
  is_super_admin,
  created_at,
  updated_at,
  phone_change,
  phone_change_token,
  email_change_token_current,
  email_change_confirm_status,
  reauthentication_token,
  is_sso_user,
  is_anonymous
)
SELECT
  fixture.id,
  '00000000-0000-0000-0000-000000000000',
  'authenticated',
  'authenticated',
  fixture.email,
  extensions.crypt('demo-password'::text, extensions.gen_salt('bf'::text)),
  '2026-11-17T09:00:00Z'::timestamptz,
  '',
  '',
  '',
  '',
  NULL,
  jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
  jsonb_build_object('first_name', fixture.first_name, 'last_name', fixture.last_name, 'full_name', fixture.first_name || ' ' || fixture.last_name),
  false,
  '2026-11-17T09:00:00Z'::timestamptz,
  '2026-11-17T09:00:00Z'::timestamptz,
  '',
  '',
  '',
  0,
  '',
  false,
  false
FROM (
  VALUES
    ('33333333-3333-3333-3333-333333333333'::uuid, 'admin@harborlight.test', '00000000-0000-0000-0000-000000000002', 'Morgan', 'Reyes'),
    ('44444444-4444-4444-4444-444444444444'::uuid, 'two-organizations@donors.test', '00000000-0000-0000-0000-000000000001', 'Riley', 'Okafor'),
    ('55555555-5555-5555-5555-555555555555'::uuid, 'member-care@givehope.test', '00000000-0000-0000-0000-000000000001', 'Naomi', 'Adeyemi'),
    ('57000000-0000-4000-8000-000000000001'::uuid, 'field-worker@partners.test', '00000000-0000-0000-0000-000000000001', 'Sam', 'Ortiz')
) AS fixture (id, email, tenant_id, first_name, last_name)
ON CONFLICT (id) DO UPDATE
SET
  email = EXCLUDED.email,
  encrypted_password = EXCLUDED.encrypted_password,
  email_confirmed_at = EXCLUDED.email_confirmed_at,
  raw_app_meta_data = EXCLUDED.raw_app_meta_data,
  raw_user_meta_data = EXCLUDED.raw_user_meta_data,
  updated_at = EXCLUDED.updated_at;

INSERT INTO auth.identities (
  id,
  provider_id,
  user_id,
  identity_data,
  provider,
  last_sign_in_at,
  created_at,
  updated_at
)
SELECT
  fixture.identity_id,
  fixture.user_id::text,
  fixture.user_id,
  jsonb_build_object('sub', fixture.user_id::text, 'email', fixture.email, 'email_verified', true, 'phone_verified', false),
  'email',
  NULL,
  '2026-11-17T09:00:00Z'::timestamptz,
  '2026-11-17T09:00:00Z'::timestamptz
FROM (
  VALUES
    ('33333333-3333-3333-3333-333333333334'::uuid, '33333333-3333-3333-3333-333333333333'::uuid, 'admin@harborlight.test'),
    ('44444444-4444-4444-4444-444444444445'::uuid, '44444444-4444-4444-4444-444444444444'::uuid, 'two-organizations@donors.test'),
    ('55555555-5555-5555-5555-555555555556'::uuid, '55555555-5555-5555-5555-555555555555'::uuid, 'member-care@givehope.test'),
    ('57000000-0000-4000-8000-000000000002'::uuid, '57000000-0000-4000-8000-000000000001'::uuid, 'field-worker@partners.test')
) AS fixture (identity_id, user_id, email)
ON CONFLICT (provider_id, provider) DO UPDATE
SET
  user_id = EXCLUDED.user_id,
  identity_data = EXCLUDED.identity_data,
  updated_at = EXCLUDED.updated_at;

-- Profile rows keep the legacy role and tenant columns as they were written
-- before WP2a, so the decision table can compare the old rules with the new.
-- Neither column is authority any more.
INSERT INTO public.profiles (
  id,
  user_id,
  email,
  first_name,
  last_name,
  full_name,
  display_name,
  role,
  tenant_id,
  created_at,
  updated_at
)
VALUES
  (
    '33333333-3333-3333-3333-333333333333',
    '33333333-3333-3333-3333-333333333333',
    'admin@harborlight.test',
    'Morgan',
    'Reyes',
    'Morgan Reyes',
    'Morgan Reyes',
    'admin',
    '00000000-0000-0000-0000-000000000002',
    '2026-11-17T09:00:00Z'::timestamptz,
    '2026-11-17T09:00:00Z'::timestamptz
  ),
  (
    '44444444-4444-4444-4444-444444444444',
    '44444444-4444-4444-4444-444444444444',
    'two-organizations@donors.test',
    'Riley',
    'Okafor',
    'Riley Okafor',
    'Riley Okafor',
    'donor',
    '00000000-0000-0000-0000-000000000001',
    '2026-11-17T09:00:00Z'::timestamptz,
    '2026-11-17T09:00:00Z'::timestamptz
  ),
  (
    '55555555-5555-5555-5555-555555555555',
    '55555555-5555-5555-5555-555555555555',
    'member-care@givehope.test',
    'Naomi',
    'Adeyemi',
    'Naomi Adeyemi',
    'Naomi Adeyemi',
    'staff',
    '00000000-0000-0000-0000-000000000001',
    '2026-11-17T09:00:00Z'::timestamptz,
    '2026-11-17T09:00:00Z'::timestamptz
  ),
  (
    '57000000-0000-4000-8000-000000000001',
    '57000000-0000-4000-8000-000000000001',
    'field-worker@partners.test',
    'Sam',
    'Ortiz',
    'Sam Ortiz',
    'Sam Ortiz',
    'missionary',
    '00000000-0000-0000-0000-000000000001',
    '2026-11-17T09:00:00Z'::timestamptz,
    '2026-11-17T09:00:00Z'::timestamptz
  )
ON CONFLICT (id) DO UPDATE
SET
  email = EXCLUDED.email,
  first_name = EXCLUDED.first_name,
  last_name = EXCLUDED.last_name,
  full_name = EXCLUDED.full_name,
  display_name = EXCLUDED.display_name,
  role = EXCLUDED.role,
  tenant_id = EXCLUDED.tenant_id,
  updated_at = EXCLUDED.updated_at;

-- ---------------------------------------------------------------------------
-- 1c) Memberships: the only authority (plan 5.1). The seed owns every row, so
--     it first clears the donor rows the sign-up trigger added for the users
--     above. The demo owner is the demo organization's tenant administrator
--     on a development staff row (no staff row keeps member care by default),
--     and also a donor and a missionary there; they hold no member care row,
--     so Member Care refuses them (WP4b part 1) and the browser suites that
--     sign in as them meet no sub-role chooser. Naomi Adeyemi is the demo
--     organization's member care worker: one staff row, member_care, not an
--     administrator, and nothing else, so the seeded application keeps one
--     person who opens Member Care (AL-2677, WP4b part 1b). Morgan Reyes
--     administers the second organization. Riley Okafor is a donor in both,
--     so the donor portal refuses them until WP3 resolves the portal host.
-- ---------------------------------------------------------------------------
DELETE FROM authz.memberships;

INSERT INTO authz.memberships (
  user_id,
  tenant_id,
  role,
  staff_role,
  is_active,
  created_at,
  updated_at
)
VALUES
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000001', 'staff', 'development', true, TIMESTAMPTZ '2026-11-11T00:00:00Z', TIMESTAMPTZ '2026-11-11T00:00:00Z'),
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000001', 'donor', NULL, true, TIMESTAMPTZ '2026-11-11T00:00:00Z', TIMESTAMPTZ '2026-11-11T00:00:00Z'),
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000001', 'missionary', NULL, true, TIMESTAMPTZ '2026-11-11T00:00:00Z', TIMESTAMPTZ '2026-11-11T00:00:00Z'),
  ('33333333-3333-3333-3333-333333333333', '00000000-0000-0000-0000-000000000002', 'staff', 'development', true, TIMESTAMPTZ '2026-11-17T09:00:00Z', TIMESTAMPTZ '2026-11-17T09:00:00Z'),
  ('44444444-4444-4444-4444-444444444444', '00000000-0000-0000-0000-000000000001', 'donor', NULL, true, TIMESTAMPTZ '2026-11-17T09:00:00Z', TIMESTAMPTZ '2026-11-17T09:00:00Z'),
  ('44444444-4444-4444-4444-444444444444', '00000000-0000-0000-0000-000000000002', 'donor', NULL, true, TIMESTAMPTZ '2026-11-17T09:00:00Z', TIMESTAMPTZ '2026-11-17T09:00:00Z'),
  ('55555555-5555-5555-5555-555555555555', '00000000-0000-0000-0000-000000000001', 'staff', 'member_care', true, TIMESTAMPTZ '2026-11-17T09:00:00Z', TIMESTAMPTZ '2026-11-17T09:00:00Z'),
  ('57000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000001', 'missionary', NULL, true, TIMESTAMPTZ '2026-11-23T09:00:00Z', TIMESTAMPTZ '2026-11-23T09:00:00Z'),
  ('57000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000002', 'missionary', NULL, true, TIMESTAMPTZ '2026-11-23T09:00:00Z', TIMESTAMPTZ '2026-11-23T09:00:00Z');

-- The tenant-administrator flag on both administrators' staff rows. Some
-- acceptance suites apply this seed to the schema as it stood before their own
-- migration, which has no flag column yet, so the column is named only when it
-- exists.
DO $seed$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'authz'
       AND table_name = 'memberships'
       AND column_name = 'is_tenant_admin'
  ) THEN
    EXECUTE $flag$
      UPDATE authz.memberships
         SET is_tenant_admin = true
       WHERE role = 'staff'
         AND user_id IN (
           '11111111-1111-1111-1111-111111111111',
           '33333333-3333-3333-3333-333333333333'
         )
    $flag$;
  END IF;
END
$seed$;
-- ---------------------------------------------------------------------------
-- 2) Missionaries, donors, funds (projects)
-- ---------------------------------------------------------------------------
INSERT INTO public.legal_entities(id,tenant_id,name,country_code,currency,legal_name)
SELECT md5(id::text||':legal')::uuid,id,name,'US','usd',name FROM public.tenants;
-- Each seeded legal entity's verified tax time zone, which dates its online
-- gifts (AL-2671). As with the flag above, acceptance suites that apply this
-- seed to an older schema have no such column, so it is named only when it
-- exists.
DO $seed$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'legal_entities'
       AND column_name = 'tax_time_zone'
  ) THEN
    EXECUTE $zone$
      UPDATE public.legal_entities
         SET tax_time_zone = 'America/New_York'
       WHERE tax_time_zone IS NULL
    $zone$;
  END IF;
END
$seed$;
UPDATE public.legal_entities
   SET tax_id = '00-0000001'
 WHERE tenant_id = '00000000-0000-0000-0000-000000000001';
INSERT INTO public.funds(id,tenant_id,legal_entity_id,name,currency,system_purpose,fund_kind,public_visibility,restriction_class,is_active)
SELECT md5(tenant_id::text||':fee')::uuid,tenant_id,id,'Processing Fee Fund',currency,'fee_cover','system','hidden','unrestricted',true FROM public.legal_entities;
INSERT INTO public.funds(id,tenant_id,legal_entity_id,name,currency,fund_kind,public_visibility,restriction_class,is_active)
SELECT md5(id::text||':starter_org_fund')::uuid,tenant_id,id,'General Fund',currency,'organization','hidden','unrestricted',true FROM public.legal_entities;
INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode) SELECT id,'one_approver' FROM public.tenants;

-- Parties (AL-2678, WP5): one per person or organisation in a tenant. The six
-- display-only field teams, the demo owner (a donor and a missionary in the
-- demo organization, so one Party), Sam Ortiz (a missionary in both
-- organizations, so one Party in each, and ministry assignment ids that
-- differ from the profile id), the fourteen other partners and Riley Okafor,
-- whose donor record is reached only through an account link. Every level is
-- the unreviewed standard default except Field Team 4, the seeded restricted
-- worker, whose alias differs from the legal name in private.party_restricted.
INSERT INTO public.parties (id, tenant_id, display_name, created_at, updated_at)
SELECT ('22000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000001',
       format('Field Team %s', gs),
       '2025-11-05T10:00:00Z'::timestamptz,
       '2025-11-05T10:00:00Z'::timestamptz
  FROM generate_series(1, 6) AS gs;
INSERT INTO public.parties (id, tenant_id, display_name, created_at, updated_at)
VALUES
  ('22000000-0000-0000-0000-000000000100', '00000000-0000-0000-0000-000000000001', 'Jordan Hale', '2025-11-01T09:00:00Z', '2025-11-01T09:00:00Z'),
  ('22000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000001', 'Sam Ortiz', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z'),
  ('22000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000002', 'Sam Ortiz', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z'),
  ('23000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000001', 'Riley Okafor', '2026-11-17T09:00:00Z', '2026-11-17T09:00:00Z');
INSERT INTO private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location)
VALUES ('22000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000001', 'Samira Haddad', 'Jordan', 'Amman');
-- Field Team 4's staff name is already a pseudonym, so the same alias is a
-- confirmed one (AL-2671). A schema migrated only up to an earlier release has
-- no confirmations, and the seed leaves it so.
DO $pseudonym$
BEGIN
  IF to_regclass('private.worker_pseudonym_confirmations') IS NOT NULL THEN
    INSERT INTO private.worker_pseudonym_confirmations (party_id, tenant_id, alias_folded, source)
    VALUES ('22000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000001', 'field team 4', 'import');
  END IF;
END
$pseudonym$;
UPDATE public.parties
   SET security_level = 'restricted',
       security_level_source = 'manual',
       public_alias = 'Field Team 4'
 WHERE id = '22000000-0000-0000-0000-000000000004';

-- Sites, claimed names and the home record (AL-2676, WP3a part 1b). The seed
-- writes as owner and stands for a passed challenge: each organization's one
-- claimed name, <slug>.localhost (local and CI only), serves all four surfaces,
-- is bound to its default Site, carries all six proofs (so it is active) and is
-- designated home. The second organization also has a Site with no domain.
INSERT INTO public.sites(id,tenant_id,name,is_default)
SELECT md5(id::text||':site')::uuid,id,name,true FROM public.tenants;
INSERT INTO public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at,activation_proved_at)
SELECT slug||'.localhost',id,md5(id::text||':site')::uuid,ARRAY['website','donor_account','staff','missionary'],'donor',
       '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'
FROM public.tenants;
UPDATE public.sites SET primary_domain=t.slug||'.localhost' FROM public.tenants t WHERE t.id=sites.tenant_id AND sites.is_default;
INSERT INTO public.donor_portal_hosts(id,tenant_id,primary_domain)
SELECT md5(id::text||':home')::uuid,id,slug||'.localhost' FROM public.tenants;
INSERT INTO public.donor_account_brands(tenant_id,display_name) SELECT id,name FROM public.tenants;
-- Core's own names for its three signed-in surfaces (AL-2671, N5 part 2): every
-- mailed link opens on the one mapped to its surface. These are the local
-- auth-mail ports (playwright.auth-mail.config.ts); each environment inserts
-- its own. A schema migrated only up to an earlier release has no mapping, and
-- the seed leaves it so.
DO $core_hosts$
BEGIN
  IF to_regclass('private.core_surface_hosts') IS NOT NULL THEN
    INSERT INTO private.core_surface_hosts(surface,host)
    VALUES ('donor_account','localhost:3105'),('staff','localhost:3130'),('missionary','localhost:4100')
    ON CONFLICT (surface) DO UPDATE SET host=excluded.host;
  END IF;
END
$core_hosts$;
INSERT INTO public.sites(id,tenant_id,name)
VALUES (md5('00000000-0000-0000-0000-000000000002:second-site')::uuid,'00000000-0000-0000-0000-000000000002','Harbor Light Partners');

WITH missionary_seed AS (
  SELECT
    gs,
    ('20000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    (ARRAY[
      'East Africa Water',
      'Rural Literacy',
      'Community Health',
      'Refugee Support',
      'Church Planting',
      'Urban Youth'
    ])[gs] AS mission_field,
    (ARRAY[
      'Nairobi, Kenya',
      'Chiang Mai, Thailand',
      'Kampala, Uganda',
      'Amman, Jordan',
      'Lisbon, Portugal',
      'Sao Paulo, Brazil'
    ])[gs] AS location
  FROM generate_series(1, 6) AS gs
)
INSERT INTO public.missionaries (
  id,
  tenant_id,
  party_id,
  legal_entity_id,
  profile_id,
  bio,
  mission_field,
  funding_goal,
  current_funding,
  tagline,
  location,
  phone,
  timezone,
  region,
  health_status,
  last_check_in,
  manual_attention,
  health_signals,
  birth_date,
  cover_url,
  social_links,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  ('22000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  md5('00000000-0000-0000-0000-000000000001:legal')::uuid,
  -- Display-only teams have no authenticated profile. The demo identity below
  -- must resolve to exactly one missionary.
  NULL::uuid,
  format('Mission team %s is building long-term partnerships and reporting monthly outcomes.', gs),
  mission_field,
  ((9000 + (gs * 1200)) * 100)::bigint,
  ((1800 + (gs * 450)) * 100)::bigint,
  format('Field Team %s', gs),
  location,
  format('+1-555-02%02s', gs),
  (ARRAY[
    'Africa/Nairobi',
    'Asia/Bangkok',
    'Africa/Kampala',
    'Asia/Amman',
    'Europe/Lisbon',
    'America/Sao_Paulo'
  ])[gs],
  (ARRAY[
    'Africa',
    'SE Asia',
    'Africa',
    'Middle East',
    'Europe',
    'Latin America'
  ])[gs],
  CASE
    WHEN gs IN (4, 6) THEN 'needs_attention'
    ELSE 'healthy'
  END,
  '2026-02-10T09:00:00Z'::timestamptz - ((gs - 1) * interval '18 hours'),
  gs IN (4, 6),
  jsonb_build_object(
    'emotional', 58 + gs,
    'spiritual', 64 + gs,
    'physical', 55 + gs,
    'financial', 50 + (gs * 2)
  ),
  ('1984-01-01'::date + (gs * interval '370 days'))::date,
  CASE WHEN gs = 6 THEN NULL ELSE (ARRAY['https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509233725247-49e657c54213?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1466692476868-aef1dfb1e735?auto=format&fit=crop&w=1600&q=80'])[((gs - 1) % 7) + 1] END,
  CASE
    WHEN gs = 6 THEN '{}'::jsonb
    ELSE jsonb_build_object(
      'website', format('https://demo.givehope.test/missionaries/%s', gs),
      'instagram', format('https://instagram.com/givehope_team_%s', gs)
    )
  END,
  ('2025-11-05T10:00:00Z'::timestamptz + ((gs - 1) * interval '6 days')),
  ('2026-02-10T09:00:00Z'::timestamptz - ((gs - 1) * interval '9 hours'))
FROM missionary_seed;

-- Demo identity as missionary so metrics API finds a row when UI uses profile id (11111111-...)
INSERT INTO public.missionaries (
  id,
  tenant_id,
  party_id,
  legal_entity_id,
  profile_id,
  bio,
  mission_field,
  funding_goal,
  current_funding,
  tagline,
  location,
  phone,
  timezone,
  region,
  health_status,
  last_check_in,
  manual_attention,
  health_signals,
  birth_date,
  cover_url,
  social_links,
  created_at,
  updated_at
)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  '00000000-0000-0000-0000-000000000001',
  '22000000-0000-0000-0000-000000000100',
  md5('00000000-0000-0000-0000-000000000001:legal')::uuid,
  '11111111-1111-1111-1111-111111111111',
  'I train village teachers and help schools get clean water in the hills north of Chiang Mai. Our three learning centres teach reading to children who would otherwise miss school, and share the hope of Jesus with their families.',
  'Education and clean water',
  600000,
  156000,
  'Reading and clean water for hill-tribe villages',
  'Chiang Mai, Thailand',
  '+1-555-0100',
  'Asia/Bangkok',
  'North America',
  'needs_attention',
  '2026-04-05T15:00:00Z'::timestamptz,
  TRUE,
  '{"emotional":42,"spiritual":67,"physical":58,"financial":35}'::jsonb,
  '1991-04-20'::date,
  'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80',
  '{"website":"https://demo.givehope.test"}'::jsonb,
  '2025-11-01T09:00:00Z'::timestamptz,
  '2026-02-16T09:00:00Z'::timestamptz
);

-- Sam Ortiz's ministry assignments, one in each organization; their ids
-- are not the profile id (AL-2678; part 2 moves missionary_id onto them).
INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, profile_id, mission_field, location, tagline, created_at, updated_at)
VALUES
  ('21000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000201', md5('00000000-0000-0000-0000-000000000001:legal')::uuid, '57000000-0000-4000-8000-000000000001', 'Community Health', 'Kampala, Uganda', 'Clinics and community health', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z'),
  ('21000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002', '22000000-0000-0000-0000-000000000202', md5('00000000-0000-0000-0000-000000000002:legal')::uuid, '57000000-0000-4000-8000-000000000001', 'Community Health', 'Kampala, Uganda', 'Clinics and community health', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z');

INSERT INTO public.parties (id, tenant_id, display_name, created_at, updated_at)
SELECT ('23000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000001',
       (ARRAY['Avery','Morgan','Taylor','Casey','Reese','Parker','Quinn','Rowan','Skyler','Hayden','Elliot','Riley','Cameron','Dakota','Logan'])[gs]
         || ' ' ||
       (ARRAY['Lopez','Patel','Nguyen','Brooks','Carter','Diaz','Kim','Turner','Reed','Bennett','Shaw','Walker','Price','Coleman','Rivera'])[gs],
       ('2025-11-01T11:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
       ('2025-11-01T11:00:00Z'::timestamptz + ((gs - 1) * interval '2 days'))
  FROM generate_series(2, 15) AS gs;

WITH donor_seed AS (
  SELECT
    gs,
    ('30000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    (ARRAY['Avery','Morgan','Taylor','Casey','Reese','Parker','Quinn','Rowan','Skyler','Hayden','Elliot','Riley','Cameron','Dakota','Logan'])[gs] AS first_name,
    (ARRAY['Lopez','Patel','Nguyen','Brooks','Carter','Diaz','Kim','Turner','Reed','Bennett','Shaw','Walker','Price','Coleman','Rivera'])[gs] AS last_name
  FROM generate_series(1, 15) AS gs
)
INSERT INTO public.donors (
  id,
  tenant_id,
  party_id,
  profile_id,
  ministry_assignment_id,
  name,
  email,
  phone,
  mobile,
  work_phone,
  preferred_contact,
  avatar_url,
  location,
  type,
  status,
  giving_preferences,
  total_given,
  first_gift_date,
  last_gift_date,
  last_gift_amount,
  gift_count,
  frequency,
  joined_date,
  tags,
  score,
  address,
  work_address,
  website,
  organization,
  title,
  birthday,
  anniversary,
  spouse,
  notes,
  do_not_contact,
  do_not_email,
  receipt_email_frequency,
  default_update_frequency,
  preferred_language,
  has_active_pledge,
  stripe_customer_id,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  CASE WHEN gs = 1 THEN '22000000-0000-0000-0000-000000000100'::uuid ELSE ('23000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid END,
  CASE WHEN gs = 1 THEN '11111111-1111-1111-1111-111111111111'::uuid ELSE NULL END,
  '11111111-1111-1111-1111-111111111111',
  first_name || ' ' || last_name,
  lower(first_name || '.' || last_name) || '@partners.test',
  format('+1-555-03%02s', gs),
  format('+1-555-13%02s', gs),
  format('+1-555-23%02s', gs),
  (ARRAY['email','sms','phone'])[((gs - 1) % 3) + 1],
  -- Real portraits for individual partners; churches and foundations use initials.
  CASE WHEN (gs - 1) % 3 = 0 THEN (ARRAY['https://images.unsplash.com/photo-1438761681033-6461ffad8d80?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&h=400&q=80', 'https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&w=400&h=400&q=80'])[(((gs - 1) / 3) % 7) + 1] ELSE NULL END,
  (ARRAY['Austin, TX','Portland, OR','Denver, CO','Nashville, TN','Phoenix, AZ'])[((gs - 1) % 5) + 1],
  (ARRAY['individual','church','foundation'])[((gs - 1) % 3) + 1],
  (ARRAY['active','active','lapsed','at_risk','active'])[((gs - 1) % 5) + 1],
  jsonb_build_object(
    'causes', to_jsonb(ARRAY[(ARRAY['water','education','health','church_support'])[((gs - 1) % 4) + 1]]),
    'preferred_channel', (ARRAY['email','sms','phone'])[((gs - 1) % 3) + 1]
  ),
  0,
  NULL,
  NULL,
  0,
  0,
  (ARRAY['monthly','quarterly','one_time'])[((gs - 1) % 3) + 1],
  (date '2025-10-20' + ((gs - 1) * interval '5 days'))::date,
  CASE WHEN gs = 5 THEN ARRAY['legacy','partner']
       ELSE ARRAY[(ARRAY['legacy','new','major-gift','newsletter'])[((gs - 1) % 4) + 1]] END,
  (45 + (gs * 2))::numeric,
  jsonb_build_object('city', split_part((ARRAY['Austin,TX','Portland,OR','Denver,CO','Nashville,TN','Phoenix,AZ'])[((gs - 1) % 5) + 1], ',', 1), 'state', split_part((ARRAY['Austin,TX','Portland,OR','Denver,CO','Nashville,TN','Phoenix,AZ'])[((gs - 1) % 5) + 1], ',', 2)),
  CASE WHEN gs % 3 = 0 THEN NULL ELSE jsonb_build_object('city', 'Remote', 'state', 'NA') END,
  CASE WHEN gs % 4 = 0 THEN NULL ELSE format('https://partner%s.example.org', gs) END,
  CASE WHEN gs % 3 = 0 THEN format('Community Org %s', gs) ELSE NULL END,
  CASE WHEN gs % 3 = 0 THEN 'Director' ELSE NULL END,
  CASE WHEN gs % 5 = 0 THEN (date '1980-01-01' + ((gs - 1) * interval '300 days'))::date ELSE NULL END,
  CASE WHEN gs % 6 = 0 THEN (date '2010-01-01' + ((gs - 1) * interval '120 days'))::date ELSE NULL END,
  CASE WHEN gs % 7 = 0 THEN 'Spouse Name' ELSE NULL END,
  CASE WHEN gs % 4 = 0 THEN NULL ELSE format('Partner note %s with detailed context for follow-up.', gs) END,
  (gs % 11 = 0),
  (gs % 9 = 0),
  (ARRAY['monthly','quarterly','immediate'])[((gs - 1) % 3) + 1],
  CASE WHEN gs % 2 = 0 THEN 'weekly' ELSE 'monthly' END,
  CASE WHEN gs % 5 = 0 THEN 'es' ELSE 'en' END,
  FALSE,
  format('cus_demo_%s', lpad(gs::text, 6, '0')),
  ('2025-11-01T11:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  ('2026-02-15T08:00:00Z'::timestamptz - ((gs - 1) * interval '2 hours'))
FROM donor_seed;

-- Riley Okafor's donor record in the demo organization names no profile: the
-- account link is the only thing that joins the login to it, as after a claim
-- (AL-2678). The other three links are the demo owner's and Sam Ortiz's.
INSERT INTO public.donors (id, tenant_id, party_id, profile_id, ministry_assignment_id, name, email, type, status, created_at, updated_at)
VALUES ('30000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000016', NULL, NULL, 'Riley Okafor', 'two-organizations@donors.test', 'individual', 'active', '2026-11-17T09:00:00Z', '2026-11-17T09:00:00Z');

INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '22000000-0000-0000-0000-000000000100', 'profile_backfill', '2025-11-01T09:00:00Z', '2025-11-01T09:00:00Z'),
  ('00000000-0000-0000-0000-000000000001', '57000000-0000-4000-8000-000000000001', '22000000-0000-0000-0000-000000000201', 'profile_backfill', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z'),
  ('00000000-0000-0000-0000-000000000002', '57000000-0000-4000-8000-000000000001', '22000000-0000-0000-0000-000000000202', 'profile_backfill', '2026-11-23T09:00:00Z', '2026-11-23T09:00:00Z'),
  ('00000000-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', '23000000-0000-0000-0000-000000000016', 'account_claim', '2026-11-17T09:00:00Z', '2026-11-17T09:00:00Z');

-- The worker who also gives already has a documented kind. Two individual
-- donors remain unknown. A household name is entered independently of its members.
DO $relationships$
DECLARE
  demo constant uuid := '00000000-0000-0000-0000-000000000001';
  harbor constant uuid := '00000000-0000-0000-0000-000000000002';
  first_home constant uuid := '24000000-0000-0000-0000-000000000001';
  second_home constant uuid := '24000000-0000-0000-0000-000000000002';
  association constant uuid := '24000000-0000-0000-0000-000000000003';
  first_head constant uuid := '23000000-0000-0000-0000-000000000004';
  partner constant uuid := '23000000-0000-0000-0000-000000000007';
  former constant uuid := '23000000-0000-0000-0000-000000000010';
  second_head constant uuid := '22000000-0000-0000-0000-000000000202';
  stamp constant timestamptz := '2026-11-23T09:00:00Z';
BEGIN
  IF to_regclass('public.households') IS NOT NULL THEN
    UPDATE public.parties SET party_kind = 'person', party_kind_source = 'staff'
     WHERE tenant_id = demo AND id IN (first_head, partner, former);

    INSERT INTO public.parties (tenant_id, id, display_name, party_kind, party_kind_source, created_at, updated_at)
    VALUES (demo, first_home, 'Oak Street Household', 'household', 'staff', stamp, stamp),
           (harbor, second_home, 'Harbor Household', 'household', 'staff', stamp, stamp),
           (harbor, association, 'Harbor Association', 'org', 'staff', stamp, stamp);

    INSERT INTO public.households (tenant_id, id, head_party_id, created_at, updated_at)
    VALUES (demo, first_home, first_head, stamp, stamp),
           (harbor, second_home, second_head, stamp, stamp);
    INSERT INTO public.household_members
      (tenant_id, id, household_id, member_party_id, role, started_at, ended_at, created_at, updated_at)
    VALUES (demo, '25000000-0000-0000-0000-000000000001', first_home, first_head, NULL, stamp, NULL, stamp, stamp),
           (demo, '25000000-0000-0000-0000-000000000002', first_home, partner, 'partner', stamp, NULL, stamp, stamp),
           (demo, '25000000-0000-0000-0000-000000000003', first_home, former, 'child', stamp, '2026-12-01T00:00:00Z', stamp, '2026-12-01T00:00:00Z'),
           (harbor, '25000000-0000-0000-0000-000000000004', second_home, second_head, NULL, stamp, NULL, stamp, stamp);

    INSERT INTO public.org_profiles (tenant_id, id, org_type, legal_name, created_at, updated_at)
    VALUES (harbor, association, 'partner', 'Harbor Association', stamp, stamp);
    INSERT INTO public.org_contacts (tenant_id, id, org_party_id, contact_party_id, started_at, created_at, updated_at)
    VALUES (demo, '26000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000002', first_head, stamp, stamp, stamp),
           (demo, '26000000-0000-0000-0000-000000000002', '23000000-0000-0000-0000-000000000003', partner, stamp, stamp, stamp),
           (harbor, '26000000-0000-0000-0000-000000000003', association, second_head, stamp, stamp, stamp);
  END IF;
END;
$relationships$;

-- Two candidates for staff review and three completed merges. Earlier releases
-- can replay this seed before the lifecycle columns exist.
DO $lifecycle$
DECLARE
  demo constant uuid := '00000000-0000-0000-0000-000000000001';
  harbor constant uuid := '00000000-0000-0000-0000-000000000002';
  stamp constant timestamptz := '2026-12-01T09:00:00Z';
  person_copy constant uuid := 'a6060000-0000-0000-0000-0000000000d1';
  church_copy constant uuid := 'a6060000-0000-0000-0000-0000000000d2';
  inactive_home constant uuid := 'a6060000-0000-0000-0000-0000000000b2';
  archived_org constant uuid := 'a6060000-0000-0000-0000-0000000000b3';
  old_home constant uuid := 'a6060000-0000-0000-0000-0000000000f3';
  old_church constant uuid := 'a6060000-0000-0000-0000-0000000000f4';
BEGIN
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.parties'::regclass
             AND attname = 'lifecycle_status' AND NOT attisdropped) THEN
    UPDATE public.parties p SET tags = d.tags
      FROM public.donors d WHERE (d.tenant_id, d.party_id) = (p.tenant_id, p.id) AND d.tags IS NOT NULL;

    UPDATE public.parties SET lifecycle_status = 'inactive'
     WHERE id = '23000000-0000-0000-0000-000000000008';
    UPDATE public.parties SET lifecycle_status = 'archived'
     WHERE id = '23000000-0000-0000-0000-000000000012';
    UPDATE public.parties SET lifecycle_status = 'deceased' WHERE id = '23000000-0000-0000-0000-000000000007';

    INSERT INTO public.parties (tenant_id, id, display_name, party_kind, party_kind_source, lifecycle_status, created_at, updated_at)
    VALUES (harbor, 'a6060000-0000-0000-0000-0000000000b1', 'Lee Stone', 'person', 'staff', 'deceased', stamp, stamp),
           (harbor, inactive_home, 'Stone Household', 'household', 'staff', 'inactive', stamp, stamp),
           (harbor, archived_org, 'Bayview Outreach', 'org', 'staff', 'archived', stamp, stamp),
           (demo, person_copy, 'Casey J. Brooks', 'person', 'staff', 'active', stamp, stamp),
           (demo, church_copy, 'Reese Carter Church', NULL, NULL, 'active', stamp, stamp);

    INSERT INTO public.households (tenant_id, id, created_at, updated_at)
    VALUES (harbor, inactive_home, stamp, stamp);
    INSERT INTO public.org_profiles (tenant_id, id, org_type, legal_name, created_at, updated_at)
    VALUES (harbor, archived_org, 'partner', 'Bayview Outreach', stamp, stamp);

    -- The church donor documents the kind and creates its organization profile.
    INSERT INTO public.donors (id, tenant_id, party_id, name, phone, email, type, status, created_at, updated_at)
    SELECT pair.incoming, demo, p.id, p.display_name, d.phone, NULL, d.type, 'active', stamp, stamp
      FROM (VALUES
        ('30000000-0000-0000-0000-000000000004'::uuid, '31000000-0000-0000-0000-0000000000d1'::uuid, person_copy),
        ('30000000-0000-0000-0000-000000000005'::uuid, '31000000-0000-0000-0000-0000000000d2'::uuid, church_copy)
      ) pair(original, incoming, copy)
      JOIN public.donors d ON d.tenant_id = demo AND d.id = pair.original
      JOIN public.parties p ON p.tenant_id = demo AND p.id = pair.copy;

    INSERT INTO public.donor_merge_candidates
      (id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at)
    VALUES ('a6060000-0000-0000-0000-0000000000c1', demo, '30000000-0000-0000-0000-000000000004',
            '31000000-0000-0000-0000-0000000000d1', 'possible', 'open', '[{"signal":"name_phone"}]', stamp),
           ('a6060000-0000-0000-0000-0000000000c2', demo, '30000000-0000-0000-0000-000000000005',
            '31000000-0000-0000-0000-0000000000d2', 'possible', 'open', '[{"signal":"name_phone"}]', stamp);

    INSERT INTO public.parties (tenant_id, id, display_name, party_kind, party_kind_source, merged_into_party_id, created_at, updated_at)
    VALUES (demo, 'a6060000-0000-0000-0000-0000000000f1', 'C. Brooks', 'person', 'staff',
            '23000000-0000-0000-0000-000000000004', stamp, stamp),
           (demo, old_home, 'Oak Street Family', 'household', 'staff',
            '24000000-0000-0000-0000-000000000001', stamp, stamp),
           (demo, old_church, 'R. Carter Church', 'org', 'staff',
            '23000000-0000-0000-0000-000000000005', stamp, stamp);
    INSERT INTO public.households (tenant_id, id, created_at, updated_at) VALUES (demo, old_home, stamp, stamp);
    INSERT INTO public.org_profiles (tenant_id, id, org_type, created_at, updated_at) VALUES (demo, old_church, 'church', stamp, stamp);
  END IF;
END;
$lifecycle$;

-- The relationship catalog belongs to each tenant. Resolve its local IDs by key.
DO $edges$
DECLARE
  demo constant uuid := '00000000-0000-0000-0000-000000000001';
  harbor constant uuid := '00000000-0000-0000-0000-000000000002';
  staff constant uuid := '22000000-0000-0000-0000-000000000100';
  first_person constant uuid := '23000000-0000-0000-0000-000000000004';
  second_person constant uuid := '23000000-0000-0000-0000-000000000007';
  church constant uuid := '23000000-0000-0000-0000-000000000005';
  foundation constant uuid := '23000000-0000-0000-0000-000000000003';
  home constant uuid := '24000000-0000-0000-0000-000000000001';
  stamp constant timestamptz := '2026-12-01T09:00:00Z';
BEGIN
  IF to_regclass('public.crm_relationships') IS NOT NULL THEN
    INSERT INTO public.crm_relationships
      (tenant_id, id, from_party_id, to_party_id, relationship_type_id, relationship_role,
       staff_from, is_primary, started_at, ended_at, created_at, updated_at)
    SELECT e.tenant, ('a6070000-0000-0000-0000-' || lpad(e.n::text,12,'0'))::uuid,
           e.source, e.target, t.id, e.role, t.requires_staff_from, e.is_primary,
           stamp, e.ended, stamp, coalesce(e.ended, stamp)
      FROM (VALUES
        (1, demo, 'church_membership', first_person, church, 'member', false, NULL::timestamptz),
        (2, demo, 'sending_church', staff, church, NULL, false, NULL),
        (3, demo, 'reports_to', first_person, staff, 'field_leader', false, NULL),
        (4, demo, 'family', first_person, second_person, 'spouse', false, NULL),
        (5, demo, 'board_member', second_person, foundation, NULL, false, NULL),
        (6, demo, 'volunteer', first_person, foundation, NULL, false, NULL),
        (7, demo, 'staff_assignment', staff, first_person, 'donor_rep', true, NULL),
        (8, demo, 'staff_assignment', staff, first_person, 'mobilizer', false, NULL),
        (9, demo, 'staff_assignment', staff, church, 'church_relations', true, NULL),
        (10, demo, 'staff_assignment', staff, home, 'regional_rep', true, NULL),
        (11, harbor, 'family', '22000000-0000-0000-0000-000000000202', 'a6060000-0000-0000-0000-0000000000b1',
         'child', false, '2026-12-10T09:00:00Z')
      ) e(n, tenant, key, source, target, role, is_primary, ended)
      JOIN public.crm_relationship_types t ON t.tenant_id = e.tenant AND t.key = e.key;
  END IF;
END;
$edges$;

WITH fund_seed AS (
  SELECT
    gs,
    ('40000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    (ARRAY[
      'Nairobi Water Wells',
      'Literacy Kits',
      'Mobile Health Clinics',
      'Refugee Winter Relief',
      'Church Leadership Residency',
      'Youth Mentorship Labs',
      'Family Food Security',
      'Future Innovation Lab'
    ])[gs] AS name
  FROM generate_series(1, 8) AS gs
)
INSERT INTO public.funds (
  id,
  tenant_id,
  legal_entity_id,
  name,
  description,
  target_amount,
  goal_amount,
  current_amount,
  currency,
  missionary_id,
  is_active,
  fund_kind,
  public_visibility,
  restriction_class,
  start_date,
  end_date,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  md5('00000000-0000-0000-0000-000000000001:legal')::uuid,
  name,
  CASE
    WHEN gs = 8 THEN 'Edge case: intentionally unfunded project to verify empty-state rendering.'
    WHEN gs % 2 = 0 THEN 'Long-form fund description with milestones, partner outcomes, and budget assumptions.'
    ELSE 'Short project summary.'
  END,
  ((18000 + (gs * 2500)) * 100)::bigint,
  ((18000 + (gs * 2500)) * 100)::bigint,
  CASE WHEN gs = 8 THEN 0 ELSE ((2200 + (gs * 750)) * 100)::bigint END,
  'usd',
  ('20000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))::uuid,
  (gs <> 2),
  'missionary',
  'direct_link_only',
  'unrestricted',
  (date '2025-11-01' + ((gs - 1) * interval '7 days'))::date,
  CASE WHEN gs IN (2, 8) THEN NULL ELSE (date '2026-07-01' + ((gs - 1) * interval '10 days'))::date END,
  ('2025-11-01T11:00:00Z'::timestamptz + ((gs - 1) * interval '1 day')),
  ('2026-02-14T18:00:00Z'::timestamptz - ((gs - 1) * interval '1 hour'))
FROM fund_seed;

-- ---------------------------------------------------------------------------
-- 3) Feed content + interactions
-- ---------------------------------------------------------------------------
WITH post_seed AS (
  SELECT
    gs,
    ('50000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    ('2025-11-20T10:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')) AS created_at
  FROM generate_series(1, 36) AS gs
)
INSERT INTO public.posts (
  id,
  tenant_id,
  ministry_assignment_id,
  author_user_id,
  title,
  content,
  media,
  image_url,
  post_type,
  type,
  visibility,
  status,
  like_count,
  prayer_count,
  comment_count,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111',
  '11111111-1111-1111-1111-111111111111',
  (ARRAY['Back in Chiang Mai', 'Please pray for Noi’s family', 'Mali reads her first book', '100 students enrolled', 'Term two begins', 'Wisdom for the new reading clubs', 'A village that asked for a school', 'Third water filter installed', 'Well repairs at Ban Pa Kia', 'Health for the students', 'Clean water, healthier kids', 'First teacher-training graduates', 'Teacher training weekend', 'Our visa renewal', 'Arun’s new job', 'Reading club library opens', 'Washed-out roads', 'Strength for the teachers', 'The grandmother who learned to write', 'Funded for the months ahead', 'Language progress', 'Safe travel this week', 'Neighbours helping neighbours', 'Five years in Thailand', 'Visiting the hill clinics', 'Two more water filters', 'A Bible for every student', 'New classroom finished', 'Family day at the learning centre', 'Pastor Somchai’s recovery', 'From shy to storyteller', 'Every school has clean water', 'Looking ahead', 'Rest after a busy term', 'Your letters arrived', 'The year so far'])[gs],
  (ARRAY['We landed safely on Tuesday and spent the week unpacking and catching up with the teaching team. Thank you for praying us through the long journey.', 'Noi, one of our older students, lost her father this month. Please pray for comfort for her family, and that she’s able to stay in school.', 'Eight-year-old Mali couldn’t read when she joined us in June. Last week she read a whole storybook aloud to her grandmother, who cried with joy.', 'We now have 100 students across our three learning centres, up from 60 at the start of the year. Thank you for making room for every one of them.', 'Forty-two students started the new term at the Mae Rim learning centre this week, and two volunteer teachers joined us from the city church.', 'We’re choosing which two villages to start reading clubs in. Please pray for wisdom, and for the right local leaders to step forward.', 'The elders of Huai Nam Rin walked two hours to ask whether we could help them start a reading class for their children. We said yes.', 'The filter at Ban Mai school is in. It now gives 140 students and teachers safe drinking water every day.', 'The pump at Ban Pa Kia failed in the heavy rain. A local mechanic and two village elders helped us replace the seals, and the water is running again.', 'Dengue cases are rising in the district. Please pray for protection for the students, their families and our team.', 'Since the filter went in at Ban Mai, the head teacher says absences from stomach illness have dropped by half.', 'Eight village teachers finished our year-long training programme and received their certificates in front of their families.', 'Twelve village teachers came down the mountain for two days of reading-instruction training. Each went home with lesson plans and a box of new readers.', 'Our visas come up for renewal next month. Please pray the paperwork goes smoothly so we can keep serving without a break.', 'Arun, one of our very first students, has been hired as an assistant teacher at the district school. He says he wants to give back what he was given.', 'Our new lending library has 400 books in Thai and in the local hill-tribe language, and the children are already queuing for them.', 'The road to the northern villages has washed out in two places, so visits are taking twice as long. We’re grateful for a borrowed truck with good tyres.', 'Our village teachers are stretched thin by large classes. Please pray for energy, patience and joy in the work.', 'At 64, Grandma Kham signed her own name for the first time this month. Next, she wants to learn to read the Bible for herself.', 'Thanks to new monthly partners, our core teaching costs are covered for the next six months. Thank you for giving so faithfully.', 'I passed my second Thai reading exam! I can now follow most of a church service and lead the children’s Bible story without notes.', 'I’m driving the mountain roads to the northern villages twice this week. Please pray for safe journeys there and back.', 'When a storm took the roof off a classroom, parents from three villages came with tools and had it rebuilt in two days.', 'This month marks five years since we arrived in Chiang Mai. Thank you for standing with us the whole way.', 'This week we joined the mobile clinic team in three villages. Many families asked for help registering their children for school.', 'We need $1,800 to install filters at two more schools before the dry season. Please pray, and share this if you can.', 'Thanks to your gifts, every student in the older class now has a Thai Bible of their own.', 'The new classroom at Mae Rim is finished and already full, with space for 30 more students.', 'The students acted out the story of the lost sheep for their families. More than 120 people came, many to their first church event.', 'Our partner pastor is recovering from surgery. Please pray for a full recovery, and for the church while he rests.', 'Pim barely spoke when she started. Last Sunday she told the younger children the story of David and Goliath, sound effects and all.', 'All five of our partner schools now have working water filters. Thank you for every gift that made this possible.', 'We’re planning two new reading clubs and a fourth water project. I’ll share the budget and timeline with you next month.', 'We’re taking a short break between terms. Pray that we come back rested and ready for the students.', 'The cards you sent made it to the learning centre. The children read every one and want to write back.', '100 students, three new filters, eight trained teachers and 400 new books. Thank you for making every one of them possible.'])[gs],
  CASE
    WHEN gs % 4 = 0 THEN jsonb_build_array(jsonb_build_object('type', 'image', 'url', (ARRAY['https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1576765608535-5f04d1e3f289?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1559839734-2b71ea197ec2?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1466692476868-aef1dfb1e735?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509233725247-49e657c54213?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80'])[gs]))
    ELSE '[]'::jsonb
  END,
  CASE WHEN gs % 3 = 0 THEN (ARRAY['https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1576765608535-5f04d1e3f289?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1559839734-2b71ea197ec2?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1466692476868-aef1dfb1e735?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509233725247-49e657c54213?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80'])[gs] ELSE NULL END,
  (ARRAY['Update','Prayer Request','Story','Milestone'])[((gs - 1) % 4) + 1],
  CASE WHEN gs % 6 = 0 THEN 'org_update' ELSE 'missionary_update' END,
  CASE WHEN gs % 5 = 0 THEN 'partners_only' ELSE 'public' END,
  CASE WHEN gs % 7 = 0 THEN 'draft' ELSE 'published' END,
  0,
  0,
  0,
  created_at,
  created_at + interval '2 hours'
FROM post_seed;

-- The demo posts start approved, as every post that existed before review
-- did (WP7 pull request 1, AL-2680, D-08); a new post waits for review.
UPDATE public.posts
SET review_state = 'approved'
WHERE tenant_id = '00000000-0000-0000-0000-000000000001';

INSERT INTO public.post_likes (id, post_id, user_id, created_at)
SELECT
  ('51000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  ('50000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  ('2025-12-10T10:00:00Z'::timestamptz + ((gs - 1) * interval '1 day'))
FROM generate_series(1, 18) AS gs;

INSERT INTO public.post_prayers (id, post_id, user_id, created_at)
SELECT
  ('51100000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  ('50000000-0000-0000-0000-' || lpad((gs + 4)::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  ('2025-12-12T08:30:00Z'::timestamptz + ((gs - 1) * interval '36 hours'))
FROM generate_series(1, 12) AS gs;

INSERT INTO public.post_fires (id, post_id, user_id, created_at)
SELECT
  ('51200000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  ('50000000-0000-0000-0000-' || lpad((gs + 9)::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  ('2026-01-05T14:00:00Z'::timestamptz + ((gs - 1) * interval '2 days'))
FROM generate_series(1, 9) AS gs;

INSERT INTO public.post_comments (
  id,
  post_id,
  user_id,
  parent_id,
  content,
  created_at,
  updated_at
)
SELECT
  ('52000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  ('50000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  NULL,
  format('Top-level comment %s with encouragement.', gs),
  ('2025-12-20T09:00:00Z'::timestamptz + ((gs - 1) * interval '20 hours')),
  ('2025-12-20T10:00:00Z'::timestamptz + ((gs - 1) * interval '20 hours'))
FROM generate_series(1, 14) AS gs;

INSERT INTO public.post_comments (
  id,
  post_id,
  user_id,
  parent_id,
  content,
  created_at,
  updated_at
)
SELECT
  ('52000000-0000-0000-0000-' || lpad((gs + 14)::text, 12, '0'))::uuid,
  ('50000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  ('52000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  format('Reply %s with additional context.', gs),
  ('2025-12-28T11:00:00Z'::timestamptz + ((gs - 1) * interval '15 hours')),
  ('2025-12-28T11:45:00Z'::timestamptz + ((gs - 1) * interval '15 hours'))
FROM generate_series(1, 6) AS gs;

-- ---------------------------------------------------------------------------
-- 4) Pledges, campaigns, donations
-- ---------------------------------------------------------------------------
WITH pledge_seed AS (
  SELECT
    gs,
    ('60000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    ('30000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS donor_id,
    ('20000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))::uuid AS missionary_id,
    ('40000000-0000-0000-0000-' || lpad((((gs - 1) % 7) + 1)::text, 12, '0'))::uuid AS fund_id
  FROM generate_series(1, 10) AS gs
)
INSERT INTO public.donor_pledges (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  frequency,
  status,
  start_date,
  end_date,
  next_payment_date,
  stripe_subscription_id,
  billing_day_of_month,
  billing_timezone,
  stripe_payment_method_id,
  retry_count,
  last_charge_at,
  last_charge_attempt,
  failed_charge_count,
  pause_reason,
  paused_at,
  next_charge_at,
  total_paid,
  total_expected,
  payments_completed,
  payments_remaining,
  payment_method,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  donor_id,
  missionary_id,
  fund_id,
  ((25 + (gs * 5)) * 100)::bigint,
  'usd',
  (ARRAY['monthly','monthly','quarterly'])[((gs - 1) % 3) + 1],
  CASE
    WHEN gs <= 6 THEN 'active'
    WHEN gs <= 8 THEN 'paused'
    ELSE 'cancelled'
  END,
  (date '2025-10-01' + ((gs - 1) * interval '8 days'))::date,
  CASE WHEN gs >= 9 THEN (date '2026-01-20' + ((gs - 9) * interval '10 days'))::date ELSE NULL END,
  CASE WHEN gs <= 8 THEN (date '2026-03-01' + ((gs - 1) * interval '5 days'))::date ELSE NULL END,
  CASE WHEN gs <= 8 THEN format('sub_demo_%s', lpad(gs::text, 5, '0')) ELSE NULL END,
  ((gs - 1) % 28) + 1,
  'America/Chicago',
  CASE WHEN gs <= 8 THEN format('pm_demo_%s', lpad(gs::text, 5, '0')) ELSE NULL END,
  CASE WHEN gs IN (2, 5) THEN 1 ELSE 0 END,
  CASE WHEN gs <= 8 THEN ('2026-02-05T12:00:00Z'::timestamptz - ((gs - 1) * interval '2 days')) ELSE NULL END,
  CASE WHEN gs <= 8 THEN ('2026-02-05T12:10:00Z'::timestamptz - ((gs - 1) * interval '2 days')) ELSE NULL END,
  CASE WHEN gs IN (2, 5, 8) THEN 1 ELSE 0 END,
  CASE WHEN gs IN (7, 8) THEN 'Supporter requested temporary hold' ELSE NULL END,
  CASE WHEN gs IN (7, 8) THEN '2026-01-15T12:00:00Z'::timestamptz ELSE NULL END,
  CASE WHEN gs <= 6 THEN ('2026-03-01T10:00:00Z'::timestamptz + ((gs - 1) * interval '3 days')) ELSE NULL END,
  ((gs * 3) * 100)::bigint,
  ((gs * 12) * 100)::bigint,
  gs,
  GREATEST(12 - gs, 0),
  (ARRAY['card','bank_transfer'])[((gs - 1) % 2) + 1],
  ('2025-10-01T10:00:00Z'::timestamptz + ((gs - 1) * interval '5 days')),
  ('2026-02-10T09:00:00Z'::timestamptz - ((gs - 1) * interval '3 hours'))
FROM pledge_seed;

WITH campaign_seed AS (
  SELECT
    gs,
    ('70000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    ('30000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS creator_donor_id,
    ('20000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS missionary_id,
    (ARRAY['spring-water-drive','literacy-90-day-push','clinic-equipment-match','winter-relief-sprint','leaders-residency','youth-mentor-week']) [gs] AS slug
  FROM generate_series(1, 6) AS gs
)
INSERT INTO public.campaigns (
  id,
  tenant_id,
  title,
  story,
  channel,
  status,
  audience_filter,
  metadata,
  goal_amount,
  current_amount,
  share_url,
  slug,
  creator_donor_id,
  missionary_id,
  start_date,
  end_date,
  scheduled_for,
  sent_at,
  created_by,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  (ARRAY[
    'Spring Water Drive',
    'Literacy 90-Day Push',
    'Clinic Equipment Match',
    'Winter Relief Sprint',
    'Leaders Residency Cohort',
    'Youth Mentor Week'
  ])[gs],
  'Campaign narrative with clear objective, timeline, and target impact.',
  (ARRAY['email','sms','email','social','email','email'])[gs],
  (ARRAY['active','scheduled','completed','draft','paused','active'])[gs],
  jsonb_build_object('segment', (ARRAY['all','lapsed','major-gifts','new','all','all'])[gs]),
  jsonb_build_object('theme', (ARRAY['water','education','health','relief','leadership','youth'])[gs]),
  ((12000 + gs * 3000) * 100)::bigint,
  ((1200 + gs * 650) * 100)::bigint,
  format('https://demo.givehope.test/c/%s', slug),
  slug,
  creator_donor_id,
  missionary_id,
  ('2025-12-01T08:00:00Z'::timestamptz + ((gs - 1) * interval '10 days')),
  CASE WHEN gs IN (3, 6) THEN ('2026-04-01T08:00:00Z'::timestamptz + ((gs - 1) * interval '10 days')) ELSE NULL END,
  CASE WHEN gs IN (2, 4) THEN ('2026-02-20T14:00:00Z'::timestamptz + ((gs - 1) * interval '1 day')) ELSE NULL END,
  CASE WHEN gs = 3 THEN '2026-01-25T14:00:00Z'::timestamptz ELSE NULL END,
  '11111111-1111-1111-1111-111111111111',
  ('2025-11-25T10:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  ('2026-02-14T10:00:00Z'::timestamptz - ((gs - 1) * interval '4 hours'))
FROM campaign_seed;

WITH donation_seed AS (
  SELECT
    gs,
    ('80000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid AS id,
    ((gs - 1) % 15) + 1 AS donor_idx,
    ((gs - 1) % 6) + 1 AS missionary_idx,
    ((gs - 1) % 7) + 1 AS fund_idx,
    ((gs - 1) % 6) + 1 AS campaign_idx,
    CASE
      WHEN gs % 9 = 0 THEN 'failed'
      WHEN gs % 7 = 0 THEN 'refunded'
      WHEN gs % 4 = 0 THEN 'pending'
      ELSE 'completed'
    END AS status,
    CASE WHEN gs % 3 = 0 THEN 'recurring' ELSE 'one_time' END AS donation_type,
    (gs % 3 = 0) AS is_recurring,
    (date '2025-11-18' + ((gs - 1) * interval '3 days'))::date AS gift_date,
    ((30 + (gs * 4)) * 100)::bigint AS amount_cents
  FROM generate_series(1, 28) AS gs
)
INSERT INTO public.donations (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  status,
  donation_type,
  payment_method,
  is_recurring,
  recurring_interval,
  notes,
  stripe_payment_intent_id,
  gift_date,
  campaign_id,
  pledge_id,
  processed_at,
  completed_at,
  failed_at,
  error_code,
  error_message,
  stripe_charge_id,
  refunded_at,
  refund_amount,
  source,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad(donor_idx::text, 12, '0'))::uuid,
  CASE
    WHEN gs % 5 = 0 THEN NULL
    ELSE ('20000000-0000-0000-0000-' || lpad(missionary_idx::text, 12, '0'))::uuid
  END,
  ('40000000-0000-0000-0000-' || lpad(fund_idx::text, 12, '0'))::uuid,
  amount_cents,
  'usd',
  status,
  donation_type,
  (ARRAY['card','bank_transfer','ach'])[((gs - 1) % 3) + 1],
  is_recurring,
  CASE WHEN is_recurring THEN (ARRAY['monthly','quarterly'])[((gs - 1) % 2) + 1] ELSE NULL END,
  CASE
    WHEN status = 'failed' THEN 'Card decline on capture attempt.'
    WHEN status = 'pending' THEN 'Awaiting asynchronous confirmation.'
    ELSE NULL
  END,
  format('pi_demo_%s', lpad(gs::text, 6, '0')),
  gift_date,
  CASE WHEN gs <= 12 THEN ('70000000-0000-0000-0000-' || lpad(campaign_idx::text, 12, '0'))::uuid ELSE NULL END,
  CASE
    WHEN donor_idx <= 10 AND gs % 2 = 0 THEN ('60000000-0000-0000-0000-' || lpad(donor_idx::text, 12, '0'))::uuid
    ELSE NULL
  END,
  CASE WHEN status <> 'pending' THEN (gift_date::timestamp + interval '9 hours')::timestamptz ELSE NULL END,
  CASE WHEN status IN ('completed', 'refunded') THEN (gift_date::timestamp + interval '10 hours')::timestamptz ELSE NULL END,
  CASE WHEN status = 'failed' THEN (gift_date::timestamp + interval '10 hours')::timestamptz ELSE NULL END,
  CASE WHEN status = 'failed' THEN 'card_declined' ELSE NULL END,
  CASE WHEN status = 'failed' THEN 'Issuer returned a decline code.' ELSE NULL END,
  CASE WHEN status IN ('completed', 'refunded') THEN format('ch_demo_%s', lpad(gs::text, 6, '0')) ELSE NULL END,
  CASE WHEN status = 'refunded' THEN (gift_date::timestamp + interval '2 days')::timestamptz ELSE NULL END,
  CASE WHEN status = 'refunded' THEN amount_cents / 2 ELSE 0 END,
  (ARRAY['direct','campaign','api'])[((gs - 1) % 3) + 1],
  (gift_date::timestamp + interval '8 hours')::timestamptz,
  (gift_date::timestamp + interval '11 hours')::timestamptz
FROM donation_seed;

-- Donations for demo missionary (id = profile id) so metrics API returns chart data
WITH demo_donations AS (
  SELECT
    gs,
    ('80000000-0000-0000-0000-' || lpad((28 + gs)::text, 12, '0'))::uuid AS id,
    ((gs - 1) % 5) + 1 AS donor_idx,
    (date '2025-12-01' + ((gs - 1) * interval '12 days'))::date AS gift_date,
    ((50 + (gs * 10)) * 100)::bigint AS amount_cents
  FROM generate_series(1, 8) AS gs
)
INSERT INTO public.donations (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  status,
  donation_type,
  payment_method,
  is_recurring,
  recurring_interval,
  notes,
  stripe_payment_intent_id,
  gift_date,
  campaign_id,
  pledge_id,
  processed_at,
  completed_at,
  failed_at,
  error_code,
  error_message,
  stripe_charge_id,
  refunded_at,
  refund_amount,
  source,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad(donor_idx::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  -- Plain support for Jordan; the numbered funds belong to the sample missionaries.
  NULL,
  amount_cents,
  'usd',
  'completed',
  'one_time',
  'card',
  FALSE,
  NULL,
  NULL,
  format('pi_demo_dm_%s', lpad(gs::text, 3, '0')),
  gift_date,
  NULL,
  NULL,
  (gift_date::timestamp + interval '9 hours')::timestamptz,
  (gift_date::timestamp + interval '10 hours')::timestamptz,
  NULL,
  NULL,
  NULL,
  format('ch_demo_dm_%s', lpad(gs::text, 3, '0')),
  NULL,
  0,
  'direct',
  (gift_date::timestamp + interval '8 hours')::timestamptz,
  (gift_date::timestamp + interval '11 hours')::timestamptz
FROM demo_donations;

-- Demo missionary giving history. Jordan's partners give monthly (one
-- quarterly), one stopped, one card is failing, and others give one-time.
-- Dates count back from one fixed anchor (DATE '2026-11-11') so every
-- reset loads the same data; move the anchor forward to refresh the demo.
-- Stripe subscription ids stay empty: these are demo commitments, not live
-- subscriptions.
WITH demo_pledge_seed (n, donor_n, amount_cents, frequency, status, months_ago, billing_day, ended_months_ago, payment_method) AS (
  VALUES
    (1, 1, 5000::bigint, 'monthly', 'active', 22, 5, NULL::int, 'card'),
    (2, 2, 25000::bigint, 'monthly', 'active', 26, 1, NULL::int, 'ach'),
    (3, 3, 4000::bigint, 'monthly', 'active', 10, 12, NULL::int, 'card'),
    (4, 4, 7500::bigint, 'monthly', 'active', 18, 20, NULL::int, 'card'),
    (5, 5, 10000::bigint, 'monthly', 'active', 15, 3, NULL::int, 'card'),
    (6, 6, 50000::bigint, 'quarterly', 'active', 20, 15, NULL::int, 'bank_transfer'),
    (7, 11, 2500::bigint, 'monthly', 'active', 2, 8, NULL::int, 'card'),
    (8, 8, 6000::bigint, 'monthly', 'cancelled', 19, 10, 5, 'card')
),
demo_pledge_dates AS (
  SELECT
    s.*,
    (date_trunc('month', DATE '2026-11-11') - make_interval(months => s.months_ago))::date
      + (s.billing_day - 1) AS start_on,
    CASE
      WHEN s.ended_months_ago IS NULL THEN NULL
      ELSE (date_trunc('month', DATE '2026-11-11') - make_interval(months => s.ended_months_ago))::date
        + (s.billing_day - 1)
    END AS end_on,
    CASE WHEN s.frequency = 'quarterly' THEN 3 ELSE 1 END AS every_months
  FROM demo_pledge_seed s
)
INSERT INTO public.donor_pledges (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  frequency,
  status,
  start_date,
  end_date,
  next_payment_date,
  stripe_subscription_id,
  billing_day_of_month,
  billing_timezone,
  stripe_payment_method_id,
  retry_count,
  failed_charge_count,
  payment_method,
  next_charge_at,
  created_at,
  updated_at
)
SELECT
  ('61000000-0000-0000-0000-' || lpad(p.n::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad(p.donor_n::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  NULL,
  p.amount_cents,
  'usd',
  p.frequency,
  p.status,
  p.start_on,
  p.end_on,
  CASE WHEN p.status = 'active' THEN next_charge.on_date ELSE NULL END,
  NULL,
  p.billing_day,
  'America/Chicago',
  CASE WHEN p.status = 'active' THEN format('pm_demo_jh_%s', lpad(p.n::text, 3, '0')) ELSE NULL END,
  CASE WHEN p.n = 4 THEN 2 ELSE 0 END,
  CASE WHEN p.n = 4 THEN 2 ELSE 0 END,
  p.payment_method,
  CASE WHEN p.status = 'active' THEN (next_charge.on_date::timestamp + interval '15 hours')::timestamptz ELSE NULL END,
  (p.start_on::timestamp + interval '8 hours')::timestamptz,
  (COALESCE(p.end_on, p.start_on)::timestamp + interval '8 hours')::timestamptz
FROM demo_pledge_dates p
CROSS JOIN LATERAL (
  SELECT MIN(d)::date AS on_date
  FROM generate_series(
    p.start_on::timestamp,
    DATE '2026-11-11'::timestamp + interval '4 months',
    make_interval(months => p.every_months)
  ) AS d
  WHERE d::date > DATE '2026-11-11'
) AS next_charge;

-- One gift per billing cycle for each pledge, up to today (or the day it
-- stopped). The failing card's last two attempts were declined.
WITH demo_charges AS (
  SELECT
    p.id AS pledge_id,
    ((regexp_match(p.id::text, '([0-9]+)$'))[1])::int AS n,
    p.donor_id,
    p.fund_id,
    p.amount,
    p.frequency,
    p.payment_method,
    d::date AS gift_date,
    row_number() OVER (PARTITION BY p.id ORDER BY d) AS seq,
    row_number() OVER (PARTITION BY p.id ORDER BY d DESC) AS seq_from_latest
  FROM public.donor_pledges p
  CROSS JOIN LATERAL generate_series(
    p.start_date::timestamp,
    LEAST(COALESCE(p.end_date, DATE '2026-11-11'), DATE '2026-11-11')::timestamp,
    CASE WHEN p.frequency = 'quarterly' THEN interval '3 months' ELSE interval '1 month' END
  ) AS d
  WHERE p.id::text LIKE '61000000-%'
),
demo_charge_status AS (
  SELECT
    c.*,
    CASE WHEN c.n = 4 AND c.seq_from_latest <= 2 THEN 'failed' ELSE 'completed' END AS status
  FROM demo_charges c
)
INSERT INTO public.donations (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  status,
  donation_type,
  payment_method,
  is_recurring,
  recurring_interval,
  notes,
  stripe_payment_intent_id,
  gift_date,
  campaign_id,
  pledge_id,
  processed_at,
  completed_at,
  failed_at,
  error_code,
  error_message,
  stripe_charge_id,
  refunded_at,
  refund_amount,
  source,
  created_at,
  updated_at
)
SELECT
  ('81000000-0000-0000-' || lpad(c.n::text, 4, '0') || '-' || lpad(c.seq::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  c.donor_id,
  '11111111-1111-1111-1111-111111111111',
  c.fund_id,
  c.amount,
  'usd',
  c.status,
  'recurring',
  c.payment_method,
  TRUE,
  c.frequency,
  CASE WHEN c.status = 'failed' THEN 'Card decline on capture attempt.' ELSE NULL END,
  format('pi_demo_jh_%s_%s', lpad(c.n::text, 3, '0'), lpad(c.seq::text, 3, '0')),
  c.gift_date,
  NULL,
  c.pledge_id,
  (c.gift_date::timestamp + interval '15 hours')::timestamptz,
  CASE WHEN c.status = 'completed' THEN (c.gift_date::timestamp + interval '15 hours 5 minutes')::timestamptz ELSE NULL END,
  CASE WHEN c.status = 'failed' THEN (c.gift_date::timestamp + interval '15 hours 5 minutes')::timestamptz ELSE NULL END,
  CASE WHEN c.status = 'failed' THEN 'card_declined' ELSE NULL END,
  CASE WHEN c.status = 'failed' THEN 'Issuer returned a decline code.' ELSE NULL END,
  CASE WHEN c.status = 'completed' THEN format('ch_demo_jh_%s_%s', lpad(c.n::text, 3, '0'), lpad(c.seq::text, 3, '0')) ELSE NULL END,
  NULL,
  0,
  'direct',
  (c.gift_date::timestamp + interval '15 hours')::timestamptz,
  (c.gift_date::timestamp + interval '15 hours 5 minutes')::timestamptz
FROM demo_charge_status c;

-- One-time gifts across the same two years, including a church's special
-- offering and a family foundation grant.
WITH one_time_seed (n, donor_n, days_ago, amount_cents) AS (
  VALUES
    (1, 7, 3, 15000::bigint), (2, 10, 9, 5000::bigint), (3, 12, 16, 20000::bigint),
    (4, 15, 24, 2500::bigint), (5, 13, 33, 10000::bigint), (6, 9, 41, 5000::bigint),
    (7, 14, 52, 7500::bigint), (8, 7, 64, 10000::bigint), (9, 10, 78, 2500::bigint),
    (10, 12, 95, 50000::bigint), (11, 1, 110, 20000::bigint), (12, 15, 126, 5000::bigint),
    (13, 2, 140, 100000::bigint), (14, 13, 158, 10000::bigint), (15, 9, 175, 2500::bigint),
    (16, 14, 190, 15000::bigint), (17, 7, 214, 10000::bigint), (18, 10, 238, 5000::bigint),
    (19, 12, 262, 25000::bigint), (20, 6, 290, 250000::bigint), (21, 15, 318, 5000::bigint),
    (22, 11, 345, 10000::bigint), (23, 13, 372, 10000::bigint), (24, 9, 400, 5000::bigint),
    (25, 14, 430, 7500::bigint), (26, 7, 455, 10000::bigint), (27, 10, 490, 5000::bigint),
    (28, 12, 520, 20000::bigint), (29, 2, 560, 50000::bigint), (30, 15, 600, 2500::bigint),
    (31, 13, 640, 10000::bigint), (32, 9, 690, 5000::bigint)
)
INSERT INTO public.donations (
  id,
  tenant_id,
  donor_id,
  missionary_id,
  fund_id,
  amount,
  currency,
  status,
  donation_type,
  payment_method,
  is_recurring,
  recurring_interval,
  notes,
  stripe_payment_intent_id,
  gift_date,
  campaign_id,
  pledge_id,
  processed_at,
  completed_at,
  failed_at,
  error_code,
  error_message,
  stripe_charge_id,
  refunded_at,
  refund_amount,
  source,
  created_at,
  updated_at
)
SELECT
  ('82000000-0000-0000-0000-' || lpad(s.n::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad(s.donor_n::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  NULL,
  s.amount_cents,
  'usd',
  'completed',
  'one_time',
  CASE WHEN s.amount_cents >= 100000 THEN 'bank_transfer' ELSE 'card' END,
  FALSE,
  NULL,
  NULL,
  format('pi_demo_jh_ot_%s', lpad(s.n::text, 3, '0')),
  (DATE '2026-11-11' - s.days_ago),
  NULL,
  NULL,
  ((DATE '2026-11-11' - s.days_ago)::timestamp + interval '18 hours')::timestamptz,
  ((DATE '2026-11-11' - s.days_ago)::timestamp + interval '18 hours 2 minutes')::timestamptz,
  NULL,
  NULL,
  NULL,
  format('ch_demo_jh_ot_%s', lpad(s.n::text, 3, '0')),
  NULL,
  0,
  'direct',
  ((DATE '2026-11-11' - s.days_ago)::timestamp + interval '18 hours')::timestamptz,
  ((DATE '2026-11-11' - s.days_ago)::timestamp + interval '18 hours 2 minutes')::timestamptz
FROM one_time_seed s;

-- Partner standing follows that history: the failing card is at risk and
-- the partner who stopped has lapsed; everyone else is active.
UPDATE public.donors
SET status = CASE id
    WHEN '30000000-0000-0000-0000-000000000004' THEN 'at_risk'
    WHEN '30000000-0000-0000-0000-000000000008' THEN 'lapsed'
    ELSE 'active'
  END
WHERE ministry_assignment_id = '11111111-1111-1111-1111-111111111111';

-- ---------------------------------------------------------------------------
-- 5) Relationship and activity surfaces
-- ---------------------------------------------------------------------------
INSERT INTO public.follows (
  id,
  tenant_id,
  donor_id,
  ministry_assignment_id,
  status,
  is_donor,
  approved_at,
  notification_frequency,
  muted,
  created_at
)
SELECT
  ('90000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  CASE WHEN gs % 5 = 0 THEN 'pending' ELSE 'approved' END,
  TRUE,
  CASE WHEN gs % 5 = 0 THEN NULL ELSE ('2025-12-01T08:00:00Z'::timestamptz + ((gs - 1) * interval '3 days')) END,
  (ARRAY['weekly','monthly','never'])[((gs - 1) % 3) + 1],
  (gs % 6 = 0),
  ('2025-11-20T08:00:00Z'::timestamptz + ((gs - 1) * interval '3 days'))
FROM generate_series(1, 12) AS gs;

INSERT INTO public.donor_feed_preferences (
  id,
  donor_id,
  tenant_id,
  show_org_posts,
  show_missionary_posts,
  follow_org,
  email_org_posts,
  email_missionary_posts,
  push_org_posts,
  push_missionary_posts,
  created_at,
  updated_at
)
SELECT
  ('91000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  ('30000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  (gs % 3 <> 0),
  TRUE,
  (gs % 4 <> 0),
  (gs % 2 = 0),
  (gs % 3 = 0),
  (gs % 5 = 0),
  (gs % 2 <> 0),
  ('2025-11-15T10:00:00Z'::timestamptz + ((gs - 1) * interval '1 day')),
  ('2026-02-12T10:00:00Z'::timestamptz - ((gs - 1) * interval '1 hour'))
FROM generate_series(1, 15) AS gs;

INSERT INTO public.donor_activities (
  id,
  tenant_id,
  donor_id,
  type,
  title,
  description,
  date,
  amount,
  status,
  gift_type,
  note,
  created_at,
  updated_at
)
SELECT
  ('92000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad((((gs - 1) % 15) + 1)::text, 12, '0'))::uuid,
  (ARRAY['gift','call','email','note','pledge_started','thank_you'])[((gs - 1) % 6) + 1],
  format('Activity %s', gs),
  CASE WHEN gs % 4 = 0 THEN NULL ELSE 'Documented activity for supporter engagement timeline.' END,
  ('2025-11-10T09:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  CASE
    WHEN ((gs - 1) % 6) + 1 IN (1, 5) THEN ((20 + gs) * 100)::bigint
    ELSE NULL
  END,
  (ARRAY['completed','completed','done','active'])[((gs - 1) % 4) + 1],
  CASE WHEN ((gs - 1) % 6) + 1 IN (1, 5) THEN 'recurring' ELSE NULL END,
  CASE WHEN gs % 3 = 0 THEN 'Left detailed call summary.' ELSE NULL END,
  ('2025-11-10T09:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  ('2025-11-10T10:00:00Z'::timestamptz + ((gs - 1) * interval '2 days'))
FROM generate_series(1, 32) AS gs;

-- ---------------------------------------------------------------------------
-- 5b) Member care domain
-- ---------------------------------------------------------------------------
UPDATE public.missionaries
SET
  timezone = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN 'Africa/Nairobi'
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN 'Asia/Bangkok'
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN 'Africa/Kampala'
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN 'Asia/Amman'
    WHEN '20000000-0000-0000-0000-000000000005'::uuid THEN 'Europe/Lisbon'
    WHEN '20000000-0000-0000-0000-000000000006'::uuid THEN 'America/Sao_Paulo'
    ELSE timezone
  END,
  region = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN 'Africa'
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN 'SE Asia'
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN 'Africa'
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN 'Middle East'
    WHEN '20000000-0000-0000-0000-000000000005'::uuid THEN 'Europe'
    WHEN '20000000-0000-0000-0000-000000000006'::uuid THEN 'Latin America'
    ELSE region
  END,
  health_status = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN 'at_risk'
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN 'healthy'
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN 'needs_attention'
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN 'crisis'
    WHEN '20000000-0000-0000-0000-000000000005'::uuid THEN 'healthy'
    WHEN '20000000-0000-0000-0000-000000000006'::uuid THEN 'needs_attention'
    ELSE health_status
  END,
  last_check_in = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN '2026-03-01T14:00:00Z'::timestamptz
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN '2026-04-07T09:00:00Z'::timestamptz
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN '2026-03-22T12:30:00Z'::timestamptz
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN '2026-04-02T07:15:00Z'::timestamptz
    WHEN '20000000-0000-0000-0000-000000000005'::uuid THEN '2026-04-10T10:00:00Z'::timestamptz
    WHEN '20000000-0000-0000-0000-000000000006'::uuid THEN '2026-03-18T16:45:00Z'::timestamptz
    ELSE last_check_in
  END,
  manual_attention = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN TRUE
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN TRUE
    ELSE FALSE
  END,
  health_signals = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN '{"emotional":42,"spiritual":67,"physical":58,"financial":35}'::jsonb
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN '{"emotional":82,"spiritual":88,"physical":79,"financial":73}'::jsonb
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN '{"emotional":63,"spiritual":74,"physical":61,"financial":48}'::jsonb
    WHEN '20000000-0000-0000-0000-000000000004'::uuid THEN '{"emotional":28,"spiritual":54,"physical":45,"financial":39}'::jsonb
    WHEN '20000000-0000-0000-0000-000000000005'::uuid THEN '{"emotional":88,"spiritual":90,"physical":81,"financial":76}'::jsonb
    WHEN '20000000-0000-0000-0000-000000000006'::uuid THEN '{"emotional":57,"spiritual":69,"physical":64,"financial":52}'::jsonb
    ELSE health_signals
  END,
  birth_date = CASE id
    WHEN '20000000-0000-0000-0000-000000000001'::uuid THEN '1991-04-20'::date
    WHEN '20000000-0000-0000-0000-000000000002'::uuid THEN '1992-05-10'::date
    WHEN '20000000-0000-0000-0000-000000000003'::uuid THEN '1987-04-18'::date
    ELSE birth_date
  END
WHERE tenant_id = '00000000-0000-0000-0000-000000000001';

INSERT INTO public.member_care_activities (
  id,
  tenant_id,
  missionary_id,
  author_user_id,
  author_name_snapshot,
  type,
  title,
  description,
  occurred_at,
  created_at,
  updated_at
)
VALUES
  (
    '93000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'Jordan Hale',
    'video_call',
    'Weekly wellness video call',
    'Discussed financial stress, rest rhythm, and next-step support needs.',
    '2026-04-05T14:00:00Z'::timestamptz,
    '2026-04-05T14:00:00Z'::timestamptz,
    '2026-04-05T14:00:00Z'::timestamptz
  ),
  (
    '93000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000002',
    '11111111-1111-1111-1111-111111111111',
    'Jordan Hale',
    'check_in',
    'Routine check-in',
    'Healthy support rhythm and no urgent needs reported.',
    '2026-04-07T09:00:00Z'::timestamptz,
    '2026-04-07T09:00:00Z'::timestamptz,
    '2026-04-07T09:00:00Z'::timestamptz
  ),
  (
    '93000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000003',
    '11111111-1111-1111-1111-111111111111',
    'Jordan Hale',
    'prayer_request',
    'Prayer request follow-up',
    'Followed up after a ministry setback and captured prayer needs.',
    '2026-03-22T12:30:00Z'::timestamptz,
    '2026-03-22T12:30:00Z'::timestamptz,
    '2026-03-22T12:30:00Z'::timestamptz
  );

INSERT INTO public.member_care_goals (
  id,
  tenant_id,
  missionary_id,
  title,
  status,
  target_date,
  updated_by,
  created_at,
  updated_at
)
VALUES
  (
    '94000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'Stabilize monthly support shortfall',
    'active',
    '2026-05-15'::date,
    '11111111-1111-1111-1111-111111111111',
    '2026-04-01T09:00:00Z'::timestamptz,
    '2026-04-10T09:00:00Z'::timestamptz
  ),
  (
    '94000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000003',
    'Schedule follow-up counseling session',
    'pending',
    '2026-04-20'::date,
    '11111111-1111-1111-1111-111111111111',
    '2026-04-03T09:00:00Z'::timestamptz,
    '2026-04-09T09:00:00Z'::timestamptz
  );

INSERT INTO public.member_care_requirements (
  id,
  tenant_id,
  missionary_id,
  activity_type,
  interval_days,
  notes,
  updated_by,
  created_at,
  updated_at
)
VALUES
  (
    '95000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'check_in',
    30,
    'Monthly wellness check-in cadence.',
    '11111111-1111-1111-1111-111111111111',
    '2026-03-20T09:00:00Z'::timestamptz,
    '2026-04-05T09:00:00Z'::timestamptz
  ),
  (
    '95000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000003',
    'video_call',
    14,
    'Biweekly video care rhythm.',
    '11111111-1111-1111-1111-111111111111',
    '2026-03-22T09:00:00Z'::timestamptz,
    '2026-04-04T09:00:00Z'::timestamptz
  );

INSERT INTO public.member_care_private_notes (
  id,
  tenant_id,
  missionary_id,
  author_user_id,
  author_name_snapshot,
  content,
  created_at,
  updated_at
)
VALUES
  (
    '96000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'Jordan Hale',
    '<p>Confidential pastoral note for the demo author-only secure notes surface.</p>',
    '2026-04-05T15:00:00Z'::timestamptz,
    '2026-04-05T15:00:00Z'::timestamptz
  );

INSERT INTO public.follower_requests (
  id,
  tenant_id,
  donor_id,
  ministry_assignment_id,
  status,
  access_level,
  created_at,
  updated_at,
  resolved_at
)
SELECT
  ('93000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  ('30000000-0000-0000-0000-' || lpad((gs + 5)::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  (ARRAY['pending','approved','rejected'])[((gs - 1) % 3) + 1],
  (ARRAY['view','pray','comment'])[((gs - 1) % 3) + 1],
  ('2026-01-02T10:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  ('2026-01-02T12:00:00Z'::timestamptz + ((gs - 1) * interval '2 days')),
  CASE
    WHEN (ARRAY['pending','approved','rejected'])[((gs - 1) % 3) + 1] = 'pending' THEN NULL
    ELSE ('2026-01-03T12:00:00Z'::timestamptz + ((gs - 1) * interval '2 days'))
  END
FROM generate_series(1, 10) AS gs;

INSERT INTO public.missionary_tasks (
  id,
  tenant_id,
  ministry_assignment_id,
  donor_id,
  title,
  description,
  task_type,
  status,
  priority,
  sort_key,
  due_date,
  completed_at,
  created_at,
  updated_at
)
SELECT
  ('94000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111',
  ('30000000-0000-0000-0000-' || lpad((((gs - 1) % 15) + 1)::text, 12, '0'))::uuid,
  (ARRAY['Call Avery Lopez to say thank you for the new monthly gift', 'Email Grace Community Church the term-two report', 'Send Taylor Nguyen a handwritten thank-you card', 'Prepare a giving summary for Casey Brooks', 'Call Reese Carter about the missions weekend', 'Send the Diaz Family Foundation the water-filter budget', 'Thank Quinn Kim for the classroom gift', 'Draft an update for Rowan Turner’s small group', 'Check in with Skyler Reed after their card expired', 'Reply to Hayden Bennett’s questions about visiting', 'Send Elliot Shaw photos from the new classroom', 'Share the year’s numbers with Riley Walker', 'Call Cameron Price to welcome them as a new partner', 'Email Dakota Coleman this month’s prayer list', 'Thank Logan Rivera for following our updates', 'Prepare a gift summary for Avery Lopez', 'Call Grace Community Church to plan a church visit', 'Email Taylor Nguyen the term-two update'])[gs],
  (ARRAY['Thank them by name and ask how you can pray for them.', 'Keep it short and include one photo.', 'A few handwritten lines go a long way.', 'Include the totals and one story from the field.'])[((gs - 1) % 4) + 1],
  (ARRAY['call','email','note','report'])[((gs - 1) % 4) + 1],
  (ARRAY['pending','in_progress','completed','cancelled'])[((gs - 1) % 4) + 1],
  (ARRAY['high','medium','low'])[((gs - 1) % 3) + 1],
  gs,
  ('2026-02-10T09:00:00Z'::timestamptz + ((gs - 1) * interval '1 day')),
  CASE
    WHEN (ARRAY['pending','in_progress','completed','cancelled'])[((gs - 1) % 4) + 1] = 'completed'
      THEN ('2026-02-05T10:00:00Z'::timestamptz + ((gs - 1) * interval '1 day'))
    ELSE NULL
  END,
  ('2026-01-20T08:00:00Z'::timestamptz + ((gs - 1) * interval '1 day')),
  ('2026-02-12T11:00:00Z'::timestamptz - ((gs - 1) * interval '30 minutes'))
FROM generate_series(1, 18) AS gs;

INSERT INTO public.locations (
  id,
  tenant_id,
  title,
  lat,
  lng,
  type,
  linked_id,
  summary,
  image_public_id,
  status,
  sort_key,
  created_at,
  updated_at
)
SELECT
  ('95000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  format('Location %s', gs),
  (-1.31 + (gs * 0.012))::double precision,
  (36.70 + (gs * 0.017))::double precision,
  (ARRAY['missionary','project','custom','partner'])[((gs - 1) % 4) + 1],
  CASE
    WHEN (ARRAY['missionary','project','custom','partner'])[((gs - 1) % 4) + 1] = 'missionary'
      THEN ('20000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))
    WHEN (ARRAY['missionary','project','custom','partner'])[((gs - 1) % 4) + 1] = 'project'
      THEN ('40000000-0000-0000-0000-' || lpad((((gs - 1) % 8) + 1)::text, 12, '0'))
    ELSE NULL
  END,
  CASE WHEN gs % 3 = 0 THEN NULL ELSE 'Pinned map location used by the demo UI.' END,
  CASE WHEN gs % 3 = 0 THEN NULL ELSE format('location/%s', gs) END,
  CASE WHEN gs IN (3, 7, 10) THEN 'draft' ELSE 'published' END,
  gs,
  ('2025-11-08T07:00:00Z'::timestamptz + ((gs - 1) * interval '6 days')),
  ('2026-02-09T13:00:00Z'::timestamptz - ((gs - 1) * interval '2 hours'))
FROM generate_series(1, 10) AS gs;

INSERT INTO public.pdf_templates (
  id,
  tenant_id,
  name,
  description,
  thumbnail,
  design,
  html,
  category,
  page_size,
  orientation,
  margins,
  tags,
  status,
  is_default,
  created_by,
  created_at,
  updated_at
)
VALUES
  (
    '96000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    'Receipt Draft',
    'Working draft for contribution receipts.',
    'https://images.unsplash.com/photo-1455390582262-044cdead277a',
    '{"version":1,"blocks":[{"type":"header","text":"Receipt"}]}'::jsonb,
    NULL,
    'receipt',
    'Letter',
    'portrait',
    '{"top":72,"right":72,"bottom":72,"left":72}'::jsonb,
    ARRAY['receipt','draft'],
    'draft',
    FALSE,
    '11111111-1111-1111-1111-111111111111',
    '2025-12-10T10:00:00Z'::timestamptz,
    '2026-01-05T10:00:00Z'::timestamptz
  ),
  (
    '96000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000001',
    'Monthly Impact Newsletter',
    'Default newsletter used by demo campaigns.',
    'https://images.unsplash.com/photo-1461749280684-dccba630e2f6',
    '{"version":1,"blocks":[{"type":"header","text":"Impact Newsletter"}]}'::jsonb,
    '<h1>Impact Newsletter</h1>',
    'newsletter',
    'Letter',
    'portrait',
    '{"top":72,"right":72,"bottom":72,"left":72}'::jsonb,
    ARRAY['newsletter','default'],
    'published',
    TRUE,
    '11111111-1111-1111-1111-111111111111',
    '2025-11-20T10:00:00Z'::timestamptz,
    '2026-02-10T10:00:00Z'::timestamptz
  ),
  (
    '96000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000001',
    'Partner Briefing Sheet',
    NULL,
    NULL,
    '{"version":1,"blocks":[{"type":"text","text":"Partner briefing"}]}'::jsonb,
    NULL,
    'briefing',
    'A4',
    'landscape',
    '{"top":48,"right":48,"bottom":48,"left":48}'::jsonb,
    ARRAY['briefing'],
    'published',
    FALSE,
    '11111111-1111-1111-1111-111111111111',
    '2025-12-01T10:00:00Z'::timestamptz,
    '2026-01-25T10:00:00Z'::timestamptz
  ),
  (
    '96000000-0000-0000-0000-000000000004',
    '00000000-0000-0000-0000-000000000001',
    'Annual Summary Layout',
    'Long-form annual report template.',
    'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40',
    '{"version":1,"blocks":[{"type":"chart","text":"Annual summary"}]}'::jsonb,
    NULL,
    'report',
    'Letter',
    'portrait',
    '{"top":60,"right":60,"bottom":60,"left":60}'::jsonb,
    ARRAY['annual','report'],
    'draft',
    FALSE,
    '11111111-1111-1111-1111-111111111111',
    '2025-12-15T10:00:00Z'::timestamptz,
    '2026-02-01T10:00:00Z'::timestamptz
  );

INSERT INTO public.assets (
  id,
  public_id,
  secure_url,
  width,
  height,
  format,
  resource_type,
  purpose,
  user_id,
  tenant_id,
  metadata,
  created_at,
  updated_at
)
SELECT
  ('97000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  format('demo/assets/%s', gs),
  (ARRAY['https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509233725247-49e657c54213?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1509099836639-18ba1795216d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1594708767771-a7502209ff51?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1538300342682-cf57afb97285?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1519494026892-80bbd2d6fd0d?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1559839734-2b71ea197ec2?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1576765608535-5f04d1e3f289?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1600&q=80', 'https://images.unsplash.com/photo-1466692476868-aef1dfb1e735?auto=format&fit=crop&w=1600&q=80'])[((gs - 1) % 15) + 1],
  1200 + (gs * 10),
  800 + (gs * 8),
  'jpg',
  'image',
  (ARRAY['missionary_cover','post_image','pdf_thumbnail'])[((gs - 1) % 3) + 1],
  '11111111-1111-1111-1111-111111111111',
  '00000000-0000-0000-0000-000000000001',
  jsonb_build_object('alt', format('Demo asset %s', gs)),
  ('2025-11-12T08:00:00Z'::timestamptz + ((gs - 1) * interval '4 days')),
  ('2026-02-08T08:00:00Z'::timestamptz - ((gs - 1) * interval '2 hours'))
FROM generate_series(1, 12) AS gs;

INSERT INTO public.audit_logs (
  id,
  tenant_id,
  user_id,
  action,
  resource_type,
  resource_id,
  details,
  ip_address,
  user_agent,
  created_at
)
SELECT
  ('98000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111',
  (ARRAY['donation_completed','post_created','campaign_sent','pledge_updated'])[((gs - 1) % 4) + 1],
  (ARRAY['donation','post','campaign','pledge'])[((gs - 1) % 4) + 1],
  CASE
    WHEN ((gs - 1) % 4) + 1 = 1 THEN ('80000000-0000-0000-0000-' || lpad((((gs - 1) % 28) + 1)::text, 12, '0'))
    WHEN ((gs - 1) % 4) + 1 = 2 THEN ('50000000-0000-0000-0000-' || lpad((((gs - 1) % 36) + 1)::text, 12, '0'))
    WHEN ((gs - 1) % 4) + 1 = 3 THEN ('70000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))
    ELSE ('60000000-0000-0000-0000-' || lpad((((gs - 1) % 10) + 1)::text, 12, '0'))
  END,
  jsonb_build_object('sequence', gs, 'source', 'seed'),
  '127.0.0.1',
  'seed-demo-script',
  ('2025-11-10T07:00:00Z'::timestamptz + ((gs - 1) * interval '3 days'))
FROM generate_series(1, 24) AS gs;

-- ---------------------------------------------------------------------------
-- 6) Queue-like tables added in Foundation 1
-- ---------------------------------------------------------------------------
WITH attempt_seed AS (
  SELECT
    gs,
    ((gs - 1) / 2) + 1 AS pledge_idx,
    CASE WHEN gs % 2 = 1 THEN 1 ELSE 2 END AS attempt_number
  FROM generate_series(1, 12) AS gs
),
attempt_enriched AS (
  SELECT
    ('98500000-0000-0000-0000-' || lpad(a.gs::text, 12, '0'))::uuid AS id,
    a.pledge_idx,
    a.attempt_number,
    p.id AS pledge_id,
    p.donor_id,
    p.amount,
    (date '2026-01-05' + ((a.pledge_idx - 1) * interval '7 days') + ((a.attempt_number - 1) * interval '2 days'))::date AS scheduled_for_date
  FROM attempt_seed a
  JOIN public.donor_pledges p
    ON p.id = ('60000000-0000-0000-0000-' || lpad(a.pledge_idx::text, 12, '0'))::uuid
)
INSERT INTO public.pledge_charge_attempts (
  id,
  tenant_id,
  pledge_id,
  donor_id,
  donation_id,
  attempt_number,
  status,
  amount,
  currency,
  scheduled_for_date,
  stripe_payment_intent_id,
  gateway_response,
  error_code,
  error_message,
  attempted_at,
  created_at,
  updated_at
)
SELECT
  id,
  '00000000-0000-0000-0000-000000000001',
  pledge_id,
  donor_id,
  NULL,
  attempt_number,
  CASE
    WHEN attempt_number = 1 AND pledge_idx IN (2, 5) THEN 'failed'
    WHEN attempt_number = 1 THEN 'succeeded'
    ELSE 'created'
  END,
  amount,
  'usd',
  scheduled_for_date,
  format('pi_charge_%s', lpad((pledge_idx * 10 + attempt_number)::text, 6, '0')),
  jsonb_build_object('attempt_number', attempt_number, 'seed', true),
  CASE
    WHEN attempt_number = 1 AND pledge_idx IN (2, 5) THEN 'insufficient_funds'
    ELSE NULL
  END,
  CASE
    WHEN attempt_number = 1 AND pledge_idx IN (2, 5) THEN 'Issuer returned insufficient funds.'
    ELSE NULL
  END,
  (scheduled_for_date::timestamp + interval '10 hours')::timestamptz,
  (scheduled_for_date::timestamp + interval '10 hours')::timestamptz,
  (scheduled_for_date::timestamp + interval '10 hours 5 minutes')::timestamptz
FROM attempt_enriched;

INSERT INTO public.notification_queue (
  id,
  tenant_id,
  campaign_id,
  donor_id,
  recipient_donor_id,
  profile_id,
  notification_type,
  channel,
  template_key,
  payload,
  dedupe_key,
  status,
  attempts,
  scheduled_for,
  available_at,
  processed_at,
  last_error,
  created_at,
  updated_at
)
SELECT
  ('99000000-0000-0000-0000-' || lpad(gs::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000001',
  CASE WHEN gs % 4 = 0 THEN NULL ELSE ('70000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))::uuid END,
  ('30000000-0000-0000-0000-' || lpad((((gs - 1) % 6) + 1)::text, 12, '0'))::uuid,
  ('30000000-0000-0000-0000-' || lpad((((gs - 1) % 15) + 1)::text, 12, '0'))::uuid,
  '11111111-1111-1111-1111-111111111111',
  (ARRAY['campaign_update','donation_receipt','task_reminder'])[((gs - 1) % 3) + 1],
  (ARRAY['email','sms','in_app'])[((gs - 1) % 3) + 1],
  (ARRAY['campaign-default','receipt-default','task-reminder'])[((gs - 1) % 3) + 1],
  jsonb_build_object('sequence', gs, 'priority', CASE WHEN gs % 5 = 0 THEN 'high' ELSE 'normal' END),
  format('demo-nq-%s', lpad(gs::text, 4, '0')),
  CASE
    WHEN gs % 6 = 0 THEN 'failed'
    WHEN gs % 3 = 0 THEN 'sent'
    ELSE 'queued'
  END,
  CASE
    WHEN gs % 6 = 0 THEN 2
    WHEN gs % 3 = 0 THEN 1
    ELSE 0
  END,
  ('2026-02-16T06:00:00Z'::timestamptz + ((gs - 1) * interval '3 hours')),
  ('2026-02-16T05:45:00Z'::timestamptz + ((gs - 1) * interval '3 hours')),
  CASE
    WHEN gs % 6 = 0 OR gs % 3 = 0 THEN ('2026-02-16T06:20:00Z'::timestamptz + ((gs - 1) * interval '3 hours'))
    ELSE NULL
  END,
  CASE WHEN gs % 6 = 0 THEN 'Temporary downstream timeout.' ELSE NULL END,
  ('2026-02-16T05:30:00Z'::timestamptz + ((gs - 1) * interval '3 hours')),
  ('2026-02-16T05:40:00Z'::timestamptz + ((gs - 1) * interval '3 hours'))
FROM generate_series(1, 20) AS gs;

-- ---------------------------------------------------------------------------
-- 7) Derived metric alignment for realistic UI state
-- ---------------------------------------------------------------------------
UPDATE public.posts p
SET
  like_count = COALESCE(l.like_count, 0),
  prayer_count = COALESCE(pr.prayer_count, 0),
  comment_count = COALESCE(c.comment_count, 0),
  updated_at = GREATEST(
    p.updated_at,
    COALESCE(l.last_like_at, p.updated_at),
    COALESCE(pr.last_prayer_at, p.updated_at),
    COALESCE(c.last_comment_at, p.updated_at)
  )
FROM (
  SELECT post_id, COUNT(*)::int AS like_count, MAX(created_at) AS last_like_at
  FROM public.post_likes
  GROUP BY post_id
) l
FULL JOIN (
  SELECT post_id, COUNT(*)::int AS prayer_count, MAX(created_at) AS last_prayer_at
  FROM public.post_prayers
  GROUP BY post_id
) pr ON pr.post_id = l.post_id
FULL JOIN (
  SELECT post_id, COUNT(*)::int AS comment_count, MAX(created_at) AS last_comment_at
  FROM public.post_comments
  GROUP BY post_id
) c ON c.post_id = COALESCE(l.post_id, pr.post_id)
WHERE p.id = COALESCE(l.post_id, pr.post_id, c.post_id);

WITH donor_rollup AS (
  SELECT
    donor_id,
    MIN(gift_date) AS first_gift_date,
    MAX(gift_date)::timestamptz AS last_gift_date,
    COUNT(*)::int AS gift_count,
    COALESCE(SUM(amount - refund_amount), 0)::bigint AS total_given
  FROM public.donations
  WHERE donor_id IS NOT NULL
    AND status IN ('completed', 'refunded')
  GROUP BY donor_id
),
donor_latest AS (
  SELECT DISTINCT ON (donor_id)
    donor_id,
    amount AS last_gift_amount
  FROM public.donations
  WHERE donor_id IS NOT NULL
    AND status IN ('completed', 'refunded')
  ORDER BY donor_id, gift_date DESC, created_at DESC
)
UPDATE public.donors d
SET
  first_gift_date = r.first_gift_date,
  last_gift_date = r.last_gift_date,
  gift_count = r.gift_count,
  total_given = r.total_given,
  last_gift_amount = COALESCE(dl.last_gift_amount, 0),
  has_active_pledge = EXISTS (
    SELECT 1
    FROM public.donor_pledges dp
    WHERE dp.donor_id = d.id
      AND dp.status = 'active'
  ),
  updated_at = '2026-02-16T10:30:00Z'::timestamptz
FROM donor_rollup r
LEFT JOIN donor_latest dl ON dl.donor_id = r.donor_id
WHERE d.id = r.donor_id;

UPDATE public.funds f
SET current_amount = COALESCE(x.total_fund_amount, 0)
FROM (
  SELECT
    fund_id,
    SUM(amount - refund_amount)::bigint AS total_fund_amount
  FROM public.donations
  WHERE fund_id IS NOT NULL
    AND status IN ('completed', 'refunded')
  GROUP BY fund_id
) x
WHERE f.id = x.fund_id;

UPDATE public.missionaries m
SET current_funding = COALESCE(x.total_missionary_amount, 0)
FROM (
  SELECT
    missionary_id,
    SUM(amount - refund_amount)::bigint AS total_missionary_amount
  FROM public.donations
  WHERE missionary_id IS NOT NULL
    AND status IN ('completed', 'refunded')
  GROUP BY missionary_id
) x
WHERE m.id = x.missionary_id;

UPDATE public.campaigns c
SET current_amount = COALESCE(x.total_campaign_amount, 0)
FROM (
  SELECT
    campaign_id,
    SUM(amount - refund_amount)::bigint AS total_campaign_amount
  FROM public.donations
  WHERE campaign_id IS NOT NULL
    AND status IN ('completed', 'refunded')
  GROUP BY campaign_id
) x
WHERE c.id = x.campaign_id;

COMMIT;
