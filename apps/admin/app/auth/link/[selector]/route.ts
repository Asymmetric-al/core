import { doorwayPost } from "@asym/api/auth/doorway";

import { clearAdminCookies } from "@/lib/sign-out";

export { GET, HEAD } from "@asym/api/auth/doorway";

export const POST = doorwayPost(clearAdminCookies);
