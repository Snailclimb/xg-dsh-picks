import { communityOrigin } from "./config";
import { browserKey, opaque, type BrowserProof } from "./wechat-store";

type Config = Parameters<typeof browserKey>[0];
const browserLabel = "dsh_wechat_browser";
const proofLabel = (id: string) => "dsh_wechat_" + id;

function name(label: string) {
  return communityOrigin()?.startsWith("https:") ? "__Host-" + label : label;
}

function read(request: Request, label: string) {
  const key = name(label);
  const values = (request.headers.get("cookie") ?? "").split(";").map(part => part.trim())
    .filter(part => part.startsWith(key + "=")).map(part => part.slice(key.length + 1));
  return values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0]) ? values[0] : null;
}

function cookie(response: Response, label: string, value: string, lifetime: number) {
  const key = name(label);
  response.headers.append("Set-Cookie", key + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + lifetime +
    (key.startsWith("__Host-") ? "; Secure" : ""));
}

export function existingBrowserKey(request: Request, config: Config) {
  const value = read(request, browserLabel);
  return value ? browserKey(config, value) : undefined;
}

export function newProof(request: Request, config: Config) {
  const browser = read(request, browserLabel) ?? opaque();
  const secret = opaque();
  return {
    proof: { key: browserKey(config, browser), secret },
    setCookies(response: Response, id: string) {
      cookie(response, browserLabel, browser, 86400);
      cookie(response, proofLabel(id), secret, 300);
    },
  };
}

export function requestProof(request: Request, config: Config, id: string): BrowserProof | null {
  const key = existingBrowserKey(request, config);
  const secret = read(request, proofLabel(id));
  return key && secret ? { key, secret } : null;
}

export function clearProof(response: Response, id: string) {
  cookie(response, proofLabel(id), "", 0);
  return response;
}
