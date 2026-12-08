import { sessionLifetime } from "../lib/session-lifetime";

type Renewal = {
  headers: Headers;
  response: { session: { expiresAt: Date } } | null;
};

/** Refresh only a validated session and only where a browser can receive its cookie. */
export async function renewSessionIfDue(expiresAt: Date, responseHeaders: Headers | undefined, renew: () => Promise<Renewal>) {
  const now = Date.now();
  if (expiresAt.getTime() <= now) return null;
  const renewalTime = expiresAt.getTime() - (sessionLifetime.expiresIn - sessionLifetime.updateAge) * 1000;
  if (!responseHeaders || now < renewalTime) return expiresAt;

  const renewed = await renew();
  if (!renewed.response) return null;
  for (const cookie of renewed.headers.getSetCookie()) responseHeaders.append("Set-Cookie", cookie);
  return renewed.response.session.expiresAt;
}
