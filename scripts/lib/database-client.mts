import { createClient } from "@supabase/supabase-js";

import type { Database } from "../../packages/database/types/supabase.generated";

export const createDatabaseClient = createClient<Database>;
