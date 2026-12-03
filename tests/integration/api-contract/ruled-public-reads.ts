/**
 * #2708: tenant rows a caller outside their tenant may read through the Data
 * API, each by an owner ruling. The ruling covers rows, not tables: published
 * locations, which a signed-in user of any tenant reads. Anon reads no tenant
 * row (AL-2680, WP7 part 4b, audit NA-06: 20261208010000_wp7_4b_anon_reads_closed.sql
 * took anon off every post table and off locations). Any other row readable
 * without signing in, or by a user of another tenant, fails the isolation
 * sweep. Adding an entry or widening a predicate needs a new ruling
 * (docs/security/tenant-read-floor.md, "Forward rule").
 *
 * Sources: #2312 closed every other public read
 * (20261025120800_close_public_reads_tenant_scope.sql). The row predicate
 * below is the one the policy applies today
 * (20260625002117_canonical_tanstack_db_realtime_rls.sql, policy
 * "tanstack browser read" on locations, TO authenticated since
 * 20261208010000: locations published).
 *
 * `publicRows` is SQL over the table aliased `t`, evaluated by the admin
 * connection to compute exactly which rows the ruling makes public.
 */
export type RuledPublicRead = { publicRows: string };

export const RULED_PUBLIC_READS: ReadonlyMap<string, RuledPublicRead> = new Map(
  [["public.locations", { publicRows: "t.status = 'published'" }]],
);
