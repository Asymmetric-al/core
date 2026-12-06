export function localLogin(role: "admin" | "reviewer" = "admin") {
  const email = process.env.DEMO_ADMIN_EMAIL;
  const password = process.env.DEMO_PASSWORD;
  if (!email || !password)
    throw new Error("Missing local CMS seed credentials");
  return {
    email: role === "reviewer" ? "member-care@givehope.test" : email,
    password,
  };
}
