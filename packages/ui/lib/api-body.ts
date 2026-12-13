import { isObjectValue, isText } from "./guards";

export function hasErrorText(body: unknown): body is { error: string } {
  return isObjectValue(body) && "error" in body && isText(body.error);
}

export function hasCodeText(body: unknown): body is { code: string } {
  return isObjectValue(body) && "code" in body && isText(body.code);
}

export function hasMessageText(body: unknown): body is { message: string } {
  return isObjectValue(body) && "message" in body && isText(body.message);
}
