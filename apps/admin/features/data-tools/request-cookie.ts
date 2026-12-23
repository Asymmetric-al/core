import { cookies } from "next/headers";
import { NextRequest } from "next/server";

import type { ReadCookie } from "./binding-types";

export const readRequestCookie: ReadCookie = async (name) =>
  (await cookies()).get(name)?.value;

export const requestCookie = (request: Request): ReadCookie => {
  const { cookies: carried } = new NextRequest(request);

  return async (name) => await Promise.resolve(carried.get(name)?.value);
};
