import { runLocalSetup } from "./lib/local-setup.mjs";
import { resetLocalSupabase } from "./lib/supabase.mjs";

process.stdout.write(
  "WARNING: local-only destructive reset. This will reset the Supabase database for this checkout and reseed deterministic demo data. Hosted databases are not targeted.\n",
);

runLocalSetup(resetLocalSupabase);
