import { createErrorTunnel } from "@asym/api/security/error-tunnel";

export const { DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT } =
  createErrorTunnel("missionary");
