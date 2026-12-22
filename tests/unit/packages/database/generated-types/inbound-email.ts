export const inboundEmail = {
  positive: `
  const tenantState: { status: string } | null =
    (await admin.from("tenants").select("status").maybeSingle()).data;
  const dispatchKey: { idempotency_key: string } | null =
    (await admin.from("workflow_dispatch_requests").select("idempotency_key").maybeSingle()).data;
  const messageLink: { initial_dispatch_request_id: string | null } | null =
    (await admin.from("email_inbound_messages").select("initial_dispatch_request_id").maybeSingle()).data;

  const link = await ledger
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .maybeSingle();
  const linkRow: { initial_dispatch_request_id: string | null } | null =
    link.data;

  const history = await ledger
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, dispatch_attempts, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  const attempts: number | undefined = history.data?.[0]?.dispatch_attempts;

  const routerTenantStatus = await worker
    .from("tenants")
    .select("status")
    .eq("id", "t")
    .maybeSingle();
  const exactRouterTenantStatus: ExactRow<
    NonNullable<typeof routerTenantStatus.data>,
    { status: string }
  > = true;

  const adapterDispatchKey = await workflow
    .from("workflow_dispatch_requests")
    .select("idempotency_key")
    .eq("tenant_id", "t")
    .eq("id", "d")
    .maybeSingle();
  const exactAdapterDispatchKey: ExactRow<
    NonNullable<typeof adapterDispatchKey.data>,
    { idempotency_key: string }
  > = true;
  const adapterMessageLink = await workflow
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", "r")
    .eq("tenant_id", "t")
    .maybeSingle();
  const exactAdapterMessageLink: ExactRow<
    NonNullable<typeof adapterMessageLink.data>,
    { initial_dispatch_request_id: string | null }
  > = true;
`,
  negative: `
export async function negTenantStateProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("tenants").select("status").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negDispatchKeyProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("workflow_dispatch_requests").select("idempotency_key").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negMessageLinkProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("email_inbound_messages").select("initial_dispatch_request_id").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negInboundLinkWrongProjection(ledger: WorkflowLedgerClient) {
  const { data } = await ledger
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .maybeSingle();
  const badRow: { id: string } | null = data;
  return badRow;
}

export async function negDispatchHistoryWrongField(ledger: WorkflowLedgerClient) {
  const { data } = await ledger
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, dispatch_attempts, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  const badRows: { dispatch_attempts: string }[] | null = data;
  return badRows;
}

export async function negRouterTenantStatus(worker: InboundWorkerClient) {
  const { data } = await worker
    .from("tenants")
    .select("status")
    .eq("id", "t")
    .maybeSingle();
  const bad: { status: number } | null = data;
  return bad;
}

export async function negAdapterDispatchKey(workflow: InboundWorkflowClient) {
  const { data } = await workflow
    .from("workflow_dispatch_requests")
    .select("idempotency_key")
    .eq("tenant_id", "t")
    .eq("id", "d")
    .maybeSingle();
  const bad: { idempotency_key: number } | null = data;
  return bad;
}

export async function negAdapterMessageLink(workflow: InboundWorkflowClient) {
  const { data } = await workflow
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", "r")
    .eq("tenant_id", "t")
    .maybeSingle();
  const bad: { initial_dispatch_request_id: number } | null = data;
  return bad;
}
`,
};
