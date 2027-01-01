import type { PayloadRequest, RequestContext } from "payload";

const SERVICE_PORT = Symbol("asym.cms.service-port");

function hasServicePortMarker(
  value: RequestContext | undefined,
): value is RequestContext & { [SERVICE_PORT]: boolean } {
  return value !== undefined && SERVICE_PORT in value;
}

export function serviceContext(): RequestContext {
  const ctx: RequestContext = { _asymServicePort: true };

  Object.defineProperty(ctx, SERVICE_PORT, {
    value: true,
    enumerable: true,
    configurable: true,
  });

  return ctx;
}

export function isServicePortRequest(
  req: Pick<PayloadRequest, "context"> | null | undefined,
): boolean {
  const context = req?.context;

  return hasServicePortMarker(context) && context[SERVICE_PORT];
}
