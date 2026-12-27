import type { RequestSessionClient } from "./request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

/**
 * The profile id of the signed-in person's login. Every caller passes the
 * login of the request's resolved assignment, whose live membership in the
 * request's tenant the resolver has just checked, so this reads no membership
 * again (council round 1 on WP2a, F12). It filters on `user_id`, never on the
 * profile's tenant column (AL-2675, NR-68).
 */
export async function findProfileByUserId(
  supabase: AdminSupabaseClient,
  userId: string,
) {
  return await supabase
    .from("profiles")
    .select("id")
    .eq("user_id", userId)
    .single();
}

export function findWorkspaceRecord(
  sessionClient: Pick<RequestSessionClient, "rpc">,
) {
  return sessionClient
    .rpc("missionary_own_workspace_record")
    .select("id, bio, tagline, location, phone, cover_url, social_links")
    .maybeSingle();
}

type DonorReader = Pick<AdminSupabaseClient, "from">;

function hasOneRow<Row>(rows: Row[]): rows is [Row] {
  return rows.length === 1;
}

type DonorLogin = { userId: string; tenantId: string };

async function linkedPartyId(
  supabase: AccountLinkReader,
  person: DonorLogin,
): Promise<string | null> {
  const { data: link, error } = await supabase
    .from("account_links")
    .select("party_id")
    .eq("tenant_id", person.tenantId)
    .eq("user_id", person.userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to read the account link.");
  }

  return link?.party_id || null;
}

async function readOwnDonor<Columns extends string>(
  supabase: DonorReader,
  person: DonorLogin,
  columns: Columns,
) {
  const partyId = await linkedPartyId(supabase, person);

  if (!partyId) {
    return { status: "none" } as const;
  }

  const { data: donors, error: donorsError } = await supabase
    .from("donors")
    .select(columns)
    .eq("tenant_id", person.tenantId)
    .eq("party_id", partyId)
    .limit(2);

  if (donorsError) {
    throw new Error(donorsError.message || "Failed to read the donor record.");
  }

  const rows = donors ?? [];

  if (rows.length === 0) {
    return { status: "none" } as const;
  }

  if (!hasOneRow(rows)) {
    return { status: "multiple" } as const;
  }

  return { status: "found", donor: rows[0] } as const;
}

export function findOwnDonor(
  supabase: DonorReader,
  person: DonorLogin,
): ReturnType<typeof readOwnDonor<"id">>;
export function findOwnDonor<Columns extends string>(
  supabase: DonorReader,
  person: DonorLogin,
  columns: Columns,
): ReturnType<typeof readOwnDonor<Columns>>;
export function findOwnDonor<Columns extends string>(
  supabase: DonorReader,
  person: DonorLogin,
  columns?: Columns,
) {
  return columns === undefined
    ? readOwnDonor(supabase, person, "id")
    : readOwnDonor(supabase, person, columns);
}

const MULTIPLE_DONOR_RECORDS = "21000";

export async function findOwnDonorRecord(
  sessionClient: Pick<RequestSessionClient, "from" | "rpc">,
  person: DonorLogin,
) {
  if (!(await linkedPartyId(sessionClient, person))) {
    return { status: "none" } as const;
  }

  const { data: donor, error } = await sessionClient
    .rpc("donor_own_record")
    .maybeSingle();

  if (error?.code === MULTIPLE_DONOR_RECORDS) {
    return { status: "multiple" } as const;
  }

  if (error) {
    throw new Error(error.message || "Failed to read the donor record.");
  }

  if (!donor) {
    return { status: "none" } as const;
  }

  return { status: "found", donor } as const;
}

export const ACCOUNT_LINK_CHUNK = 150;

type AccountLinkRow = { party_id: string; user_id: string };

type AccountLinkReader = Pick<
  AdminSupabaseClient | RequestSessionClient,
  "from"
>;

export async function accountLinksOf(
  supabase: AccountLinkReader,
  tenantId: string,
  column: "party_id" | "user_id",
  ids: Iterable<string>,
): Promise<AccountLinkRow[]> {
  const unique = [...new Set([...ids].filter(Boolean))];
  const rows: AccountLinkRow[] = [];

  for (let offset = 0; offset < unique.length; offset += ACCOUNT_LINK_CHUNK) {
    const { data, error } = await supabase
      .from("account_links")
      .select("party_id, user_id")
      .eq("tenant_id", tenantId)
      .in(column, unique.slice(offset, offset + ACCOUNT_LINK_CHUNK))
      .order("user_id", { ascending: true });

    if (error) {
      throw new Error(`Failed to load account links: ${error.message}`);
    }

    rows.push(...(data ?? []));
  }

  return rows;
}

export async function linkedLoginsByParty(
  supabase: AccountLinkReader,
  tenantId: string,
  partyIds: Iterable<string>,
): Promise<Map<string, string>> {
  const linked = new Map<string, string[]>();

  for (const link of await accountLinksOf(
    supabase,
    tenantId,
    "party_id",
    partyIds,
  )) {
    linked.set(link.party_id, [
      ...(linked.get(link.party_id) ?? []),
      link.user_id,
    ]);
  }

  const logins = new Map<string, string>();

  for (const [party, users] of linked) {
    if (hasOneRow(users)) {
      logins.set(party, users[0]);
    }
  }

  return logins;
}

export async function loginEmails(
  supabase: Pick<AdminSupabaseClient, "rpc">,
  tenantId: string,
  userIds: Iterable<string>,
): Promise<Map<string, string>> {
  const unique = [...new Set([...userIds].filter(Boolean))];
  const emails = new Map<string, string>();

  for (let offset = 0; offset < unique.length; offset += ACCOUNT_LINK_CHUNK) {
    const { data, error } = await supabase.rpc("tenant_login_emails", {
      p_tenant_id: tenantId,
      p_user_ids: unique.slice(offset, offset + ACCOUNT_LINK_CHUNK),
    });

    if (error) {
      throw new Error(`Failed to load login addresses: ${error.message}`);
    }

    for (const login of data) {
      emails.set(login.user_id, login.email);
    }
  }

  return emails;
}
