export function authMailPorts(env = process.env) {
  return {
    donor: Number(env.AUTH_MAIL_DONOR_PORT || 3105),
    admin: Number(env.AUTH_MAIL_ADMIN_PORT || 3130),
    missionary: Number(env.AUTH_MAIL_MISSIONARY_PORT || 4100),
  };
}
