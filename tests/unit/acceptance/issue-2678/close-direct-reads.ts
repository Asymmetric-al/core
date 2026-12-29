import { CATALOG_RULES_SINCE } from "../../../../scripts/verify/tenant-rls-catalog.mjs";

const FILE = `${CATALOG_RULES_SINCE.DIRECT_READS}_al2671_close_direct_reads.sql`;

export const CLOSE_DIRECT_READS = `supabase/migrations/${FILE}`;
export const REOPEN_DIRECT_READS = `supabase/migrations/rollback_${FILE}`;
