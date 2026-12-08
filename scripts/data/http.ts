import { setTimeout as sleep } from "node:timers/promises";
import { allowedUrl, type Config } from "./schema";

export class SourceError extends Error {
  constructor(public readonly code: string, public readonly retryMs = 0) { super(code); }
}

class DownloadCheckpointError extends Error {}

type Lane = "github-core" | "github-search" | "npm-registry" | "npm-downloads" | "github-raw";
type Validators = { etag?: string; lastModified?: string };
export type RequestCount = Partial<Record<Lane, number>>;
export type Cooldowns = Partial<Record<Lane, number>>;

export const normalDownloadIntervalMs = 1000;
const downloadsPerRecoveryStep = 16;
export type DownloadPacing = { recoverySuccesses: number; consecutive429: number; intervalMs: number; nextRequestAt: number };
export const initialDownloadPacing: DownloadPacing = { recoverySuccesses: 0, consecutive429: 0, intervalMs: normalDownloadIntervalMs, nextRequestAt: 0 };

function laneFor(url: URL): Lane {
  if (url.hostname === "api.github.com") return url.pathname.startsWith("/search/") ? "github-search" : "github-core";
  if (url.hostname === "registry.npmjs.org") return "npm-registry";
  if (url.hostname === "api.npmjs.org") return "npm-downloads";
  return "github-raw";
}

function retryDelay(headers: Headers, now: number) {
  const retryAfter = headers.get("retry-after");
  const ms = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? "") - now;
  const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset")) * 1000 - now : 0;
  return Math.max(0, Number.isFinite(ms) ? ms : 0, Number.isFinite(reset) ? reset : 0);
}

async function readBody(response: Response, maxBytes: number) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new SourceError("RESPONSE_TOO_LARGE");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SourceError("INVALID_RESPONSE");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new SourceError("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

export function errorCode(error: unknown) {
  return error instanceof SourceError ? error.code : "INVALID_RESPONSE";
}

export function deferred(code: string) {
  return code === "BUDGET" || code === "RATE_LIMIT_DEFERRED" || code === "GITHUB_PROOF_RATE_LIMIT";
}

export class HttpClient {
  private readonly deadline: number;
  readonly requests: RequestCount = {};
  readonly responses429: RequestCount = {};
  readonly cooldowns: Cooldowns;
  total = 0;
  readonly npmDownloads?: DownloadPacing;

  constructor(
    private readonly config: Config,
    private readonly token?: string,
    private readonly transport: typeof fetch = fetch,
    private readonly now = Date.now,
    private readonly wait: (delay: number) => Promise<void> = sleep,
    cooldowns: Cooldowns = {},
    npmDownloads?: DownloadPacing,
    private readonly saveDownloadCooldown?: (until: number, pacing: DownloadPacing) => Promise<void>,
    private readonly downloadIntervalFloor = normalDownloadIntervalMs,
  ) {
    this.deadline = this.now() + config.timeBudgetMs;
    this.cooldowns = { ...cooldowns };
    if (npmDownloads) this.npmDownloads = { ...npmDownloads, intervalMs: Math.max(npmDownloads.intervalMs, downloadIntervalFloor) };
  }

  private async ready(lane: Lane, waitForLimit: boolean) {
    if (this.total >= this.config.requestBudget || this.now() >= this.deadline) throw new SourceError("BUDGET");
    const delay = (this.cooldowns[lane] ?? 0) - this.now();
    if (delay <= 0) return;
    if (!waitForLimit || delay + this.now() >= this.deadline) throw new SourceError("RATE_LIMIT_DEFERRED");
    await this.wait(delay);
  }

  async json(url: URL, validators: Validators = {}, maxBytes = 4 * 1024 * 1024, accept?: string) {
    if (!allowedUrl(url)) throw new SourceError("UNSAFE_URL");
    const lane = laneFor(url);
    for (let attempt = 0; ; attempt++) {
      await this.ready(lane, attempt > 0);
      try {
        return await this.request(url, validators, maxBytes, accept);
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        if (error.code === "RATE_LIMIT") {
          if (lane === "npm-downloads" && this.npmDownloads) {
            try {
              await this.saveDownloadCooldown?.(this.cooldowns[lane]!, this.npmDownloads);
            } catch (cause) {
              throw new DownloadCheckpointError("DOWNLOAD_COOLDOWN_SAVE_FAILED", { cause });
            }
            throw new SourceError("RATE_LIMIT_DEFERRED");
          }
          // A long cooldown should not prevent other sources from progressing.
          if (attempt >= 3 || error.retryMs > Math.min(this.config.timeoutMs, this.deadline - this.now())) {
            throw new SourceError("RATE_LIMIT_DEFERRED");
          }
          continue;
        }
        if (attempt >= 3 || !["TIMEOUT", "NETWORK", "UPSTREAM"].includes(error.code)) throw error;
        const delay = 250 * 2 ** attempt + Math.floor(Math.random() * 200);
        if (delay + this.now() >= this.deadline) throw new SourceError("BUDGET");
        await this.wait(delay);
      }
    }
  }

  private downloadSucceeded(pacing: DownloadPacing) {
    pacing.consecutive429 = 0;
    if (pacing.intervalMs <= this.downloadIntervalFloor) return;
    // Count HTTP responses, so a bulk response advances recovery just once.
    pacing.recoverySuccesses++;
    if (pacing.recoverySuccesses >= downloadsPerRecoveryStep) {
      pacing.intervalMs = Math.max(this.downloadIntervalFloor, Math.ceil(pacing.intervalMs * 0.75));
      pacing.recoverySuccesses = 0;
    }
  }

  private async request(firstUrl: URL, validators: Validators, maxBytes: number, accept?: string) {
    let url = firstUrl;
    for (let hop = 0; hop <= 4; hop++) {
      if (!allowedUrl(url) || url.hostname !== firstUrl.hostname) throw new SourceError("UNSAFE_REDIRECT");
      const lane = laneFor(url);
      await this.ready(lane, false);
      const pacing = lane === "npm-downloads" ? this.npmDownloads : undefined;
      if (pacing) {
        const delay = pacing.nextRequestAt - this.now();
        if (delay > 0) {
          if (pacing.nextRequestAt >= this.deadline) throw new SourceError("BUDGET");
          await this.wait(delay);
          await this.ready(lane, false);
        }
        pacing.nextRequestAt = this.now() + pacing.intervalMs;
      }
      const headers = new Headers({ "user-agent": "mark-dsh-picks/local-catalog", accept: accept ?? "application/json" });
      if (url.hostname === "api.github.com") {
        headers.set("X-GitHub-Api-Version", this.config.githubApiVersion);
        if (this.token) headers.set("Authorization", "Bearer " + this.token);
      }
      if (validators.etag) headers.set("If-None-Match", validators.etag);
      else if (validators.lastModified) headers.set("If-Modified-Since", validators.lastModified);
      this.total++;
      this.requests[lane] = (this.requests[lane] ?? 0) + 1;
      const signal = AbortSignal.timeout(Math.min(this.config.timeoutMs, Math.max(1, this.deadline - this.now())));
      try {
        const response = await this.transport(url, { headers, redirect: "manual", signal });
        const { status } = response;
        if (status === 429) this.responses429[lane] = (this.responses429[lane] ?? 0) + 1;
        const resultHeaders = {
          etag: response.headers.get("etag")?.slice(0, 512),
          lastModified: response.headers.get("last-modified")?.slice(0, 128),
        };
        if (status === 304) {
          const delay = retryDelay(response.headers, this.now());
          if (delay && response.headers.get("x-ratelimit-remaining") === "0") this.cooldowns[lane] = this.now() + delay;
          if (pacing) this.downloadSucceeded(pacing);
          return { status, ...resultHeaders, data: null as unknown };
        }
        if ([301, 302, 303, 307, 308].includes(status)) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location) throw new SourceError("INVALID_REDIRECT");
          try { url = new URL(location, url); } catch { throw new SourceError("INVALID_REDIRECT"); }
          continue;
        }
        if (!response.ok) {
          const delay = retryDelay(response.headers, this.now());
          const throttle = status === 429 || (status === 403 &&
            (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0"));
          if (throttle) {
            await response.body?.cancel();
            let retryMs = delay || 60_000;
            if (status === 429 && pacing) {
              pacing.consecutive429++;
              pacing.recoverySuccesses = 0;
              pacing.intervalMs = Math.min(this.downloadIntervalFloor * 16, pacing.intervalMs * 2);
              if (pacing.consecutive429 > 1) {
                const backoff = Math.min(15 * 60_000, 60_000 * 2 ** Math.min(pacing.consecutive429 - 1, 4));
                retryMs = Math.max(retryMs, backoff);
              }
            }
            this.cooldowns[lane] = this.now() + retryMs;
            throw new SourceError("RATE_LIMIT", retryMs);
          }
          if (status === 403) {
            const body = await readBody(response, 64 * 1024);
            if (/secondary rate limit|abuse detection/i.test(body)) {
              this.cooldowns[lane] = this.now() + 60_000;
              throw new SourceError("RATE_LIMIT", 60_000);
            }
          } else {
            await response.body?.cancel();
          }
          if (status === 408) throw new SourceError("TIMEOUT");
          throw new SourceError(status >= 500 ? "UPSTREAM" : "HTTP_" + status);
        }
        const body = await readBody(response, maxBytes);
        let data: unknown;
        try { data = JSON.parse(body); } catch { throw new SourceError("INVALID_RESPONSE"); }
        if (response.headers.get("x-ratelimit-remaining") === "0") {
          const delay = retryDelay(response.headers, this.now());
          if (delay) this.cooldowns[lane] = this.now() + delay;
        }
        if (pacing) this.downloadSucceeded(pacing);
        return { status, ...resultHeaders, data };
      } catch (error) {
        if (error instanceof SourceError) throw error;
        throw new SourceError(signal.aborted ? "TIMEOUT" : "NETWORK");
      }
    }
    throw new SourceError("REDIRECT_LIMIT");
  }
}

export type Sample<T> = Validators & {
  sourceUrl: string;
  fetchedAt: string;
  lastSuccessAt: string | null;
  status: "ok" | "not-modified" | "error";
  errorCode: string | null;
  value: T | null;
};

export async function sample<T>(
  client: HttpClient, url: URL, previous: Sample<T> | undefined,
  parse: (data: unknown) => T | Promise<T>, options: { maxBytes?: number; accept?: string; revalidateIdentity?: boolean } = {},
): Promise<Sample<T>> {
  return readSample(url, previous, parse, validators => client.json(url, validators, options.maxBytes, options.accept), options.revalidateIdentity);
}

export async function readSample<T>(
  url: URL, previous: Sample<T> | undefined, parse: (data: unknown) => T | Promise<T>,
  read: (validators: Validators) => Promise<{ status: number; data: unknown } & Validators>, revalidateIdentity = false,
): Promise<Sample<T>> {
  const sourceUrl = url.href;
  const fetchedAt = new Date().toISOString();
  const canReuse = !revalidateIdentity && previous?.sourceUrl === sourceUrl && previous.value !== null;
  const validators: Validators = canReuse ? previous : {};
  try {
    const response = await read(validators);
    if (response.status === 304) {
      if (!canReuse || !previous) throw new SourceError("CACHE_MISS_304");
      return {
        ...previous, fetchedAt, lastSuccessAt: fetchedAt, status: "not-modified", errorCode: null,
        etag: response.etag ?? previous.etag, lastModified: response.lastModified ?? previous.lastModified,
      };
    }
    return {
      sourceUrl, fetchedAt, lastSuccessAt: fetchedAt, status: "ok", errorCode: null,
      etag: response.etag, lastModified: response.lastModified, value: await parse(response.data),
    };
  } catch (error) {
    if (error instanceof DownloadCheckpointError) throw error;
    return {
      sourceUrl, fetchedAt, lastSuccessAt: previous?.lastSuccessAt ?? null, status: "error",
      errorCode: errorCode(error), value: previous?.value ?? null,
      etag: validators.etag, lastModified: validators.lastModified,
    };
  }
}
