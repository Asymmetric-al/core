import { runLocalSetup } from "./lib/local-setup.mjs";
import { pushLocalSupabaseMigrations } from "./lib/supabase.mjs";

runLocalSetup(pushLocalSupabaseMigrations);
