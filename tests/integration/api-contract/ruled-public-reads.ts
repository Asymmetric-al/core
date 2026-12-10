/**
 * #2708: tenant rows a caller outside their tenant may read through the Data
 * API, each by an owner ruling. None stands: #2312 closed every other public
 * read (20261025120800_close_public_reads_tenant_scope.sql), and AL-2680 (WP7
 * part 4b, audit NA-06: 20261208010000_wp7_4b_anon_reads_closed.sql) closed
 * the last, published locations, to anon and to readers outside the tenant
 * (AL-2677 Wave 3 later let staff read their own tenant's locations). Any
 * row readable without signing in, or by a user of another tenant, fails the
 * isolation sweep. Adding an entry needs a new ruling
 * (docs/security/tenant-read-floor.md, "Forward rule").
 *
 * `publicRows` is SQL over the table aliased `t`, evaluated by the admin
 * connection to compute exactly which rows the ruling makes public.
 */
export type RuledPublicRead = { publicRows: string };

export const RULED_PUBLIC_READS: ReadonlyMap<string, RuledPublicRead> =
  new Map();
