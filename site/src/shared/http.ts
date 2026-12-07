/**
 * The API client every page shares (Froggy, /events/, hq): fetch → JSON with timeouts, retries and
 * one token refresh, and ApiError for every failure.
 */
import type { ErrorEnvelope } from '@shared/contract.ts';

export interface HttpOptions {
  base: string;
  /** Sent as `apikey` (Supabase gateway convention). */
  apiKey: string;
  /** Current access token, or null when signed out. */
  token: () => Promise<string | null>;
  /** Refreshes the session after a 401; resolves true if a new token is available. */
  refresh: () => Promise<boolean>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RequestOptions {
  body?: unknown;
  auth?: boolean;
  /** Override the retry budget (0 = single attempt). */
  retries?: number;
  /** Return the body as text (CSV downloads) instead of parsing JSON. */
  text?: boolean;
  timeoutMs?: number;
}

const RETRY_AFTER_CAP_MS = 10_000;

/**
 * Every failure surfaces as an ApiError. status 0 = network/timeout. `code` is the API's error
 * code (contract.ts ErrorCode) or a Supabase Auth code (e.g. otp_expired, over_email_send_rate_limit).
 */
export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
  }

  get transient(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
/** fetch → JSON with timeouts, retries (network/408/429/5xx, honouring Retry-After) and one token refresh on 401. */
export class Http {
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly o: HttpOptions) {
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.retries = o.retries ?? 3;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = o.random ?? Math.random;
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? true;
    const budget = opts.retries ?? this.retries;
    let refreshed = false;

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.once(method, path, opts.body, auth, opts.timeoutMs);
      } catch (err) {
        const e = err instanceof ApiError ? err : new ApiError(0, 'network', 'network_error');
        if (attempt < budget) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw e;
      }

      if (res.status === 401 && auth && !refreshed) {
        refreshed = true;
        if (await this.o.refresh().catch(() => false)) {
          attempt--; // a refresh doesn't spend the retry budget
          continue;
        }
      }

      if (res.ok) {
        if (res.status === 204 || res.status === 304) return undefined as T;
        const text = await res.text();
        if (opts.text) return text as T;
        return (text ? JSON.parse(text) : undefined) as T;
      }

      const err = await toApiError(res);
      if (err.transient && attempt < budget) {
        await this.sleep(this.backoff(attempt, res.headers.get('retry-after')));
        continue;
      }
      throw err;
    }
  }

  private async once(method: string, path: string, body: unknown, auth: boolean, timeoutMs = this.timeoutMs): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) {
      headers.apikey = this.o.apiKey;
      const token = await this.o.token();
      if (token) headers.authorization = `Bearer ${token}`;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await this.f(`${this.o.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
        credentials: 'omit',
      });
    } catch (err) {
      const timedOut = ctrl.signal.aborted;
      throw new ApiError(0, timedOut ? 'timeout' : 'network', timedOut ? 'request_timed_out' : String((err as Error)?.message ?? err));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Exponential backoff with full jitter; Retry-After (seconds) wins when present. */
  backoff(attempt: number, retryAfter?: string | null): number {
    const ra = retryAfter ? Number(retryAfter) : NaN;
    if (Number.isFinite(ra) && ra >= 0) return Math.min(ra * 1000, RETRY_AFTER_CAP_MS);
    const cap = Math.min(400 * 2 ** attempt, 4000);
    return Math.round(cap / 2 + this.random() * (cap / 2));
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  const requestId = res.headers.get('x-request-id') ?? undefined;
  try {
    const body = (await res.json()) as Partial<ErrorEnvelope>;
    if (body?.error?.code) {
      return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.error.requestId ?? requestId);
    }
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, res.status >= 500 ? 'internal' : 'bad_response', `http_${res.status}`, undefined, requestId);
}
