const SEEDED_REVIEWER = {
  email: "member-care@givehope.test",
  password: "demo-password",
} as const;

export function localLogin(role: "admin" | "reviewer" = "admin") {
  const email = process.env.DEMO_ADMIN_EMAIL;
  const password = process.env.DEMO_PASSWORD;

  if (!email || !password) {
    throw new Error("Missing local CMS seed credentials");
  }

  return role === "reviewer" ? { ...SEEDED_REVIEWER } : { email, password };
}
