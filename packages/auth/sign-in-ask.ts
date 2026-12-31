const hostBound = (name: string, secure: boolean): string =>
  secure ? `__Host-${name}` : name;

export const signInAskCookie = (secure: boolean): string =>
  hostBound("sign-in", secure);

export const signedInNoticeCookie = (secure: boolean): string =>
  hostBound("signed-in", secure);

export function hasSignInAsk(cookies: {
  get: (name: string) => { value: string } | undefined;
}): boolean {
  return [true, false].some((secure) =>
    Boolean(cookies.get(signInAskCookie(secure))?.value),
  );
}
