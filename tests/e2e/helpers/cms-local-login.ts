import { DEMO_ADMIN_PASSWORD } from "../../../scripts/cms/lib/local-data.mjs";

export function localLogin(role: "admin" | "reviewer" = "admin") {
  if (role === "reviewer")
    return {
      email: "member-care@givehope.test",
      password: DEMO_ADMIN_PASSWORD,
    };
  const email = process.env.DEMO_ADMIN_EMAIL;
  const password = process.env.DEMO_PASSWORD;
  if (!email || !password)
    throw new Error("Missing local CMS seed credentials");
  return { email, password };
}
