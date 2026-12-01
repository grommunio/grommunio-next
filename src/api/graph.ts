// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Client, GraphError, PageCollection } from "@microsoft/microsoft-graph-client";
import { currentSession } from "../auth/session";
import { graphBaseOrigin, graphClient } from "./utils";

// Typed helpers over the Graph SDK: paging, query options, error mapping.
// Plain OData only, so it works against any Graph-compatible backend.

export type QueryOptions = {
  select?: string[] | string;
  expand?: string[] | string;
  filter?: string;
  orderby?: string[] | string;
  search?: string;
  top?: number;
  skip?: number;
  count?: boolean;
  headers?: Record<string, string>;
  // Polling and prefetching, never takes the last free connections
  background?: boolean;
  // Cancels the request when its result is no longer wanted
  signal?: AbortSignal;
};

// What a caller may set on a read it passes on
export type ReadOptions = Pick<QueryOptions, "background" | "signal">;

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

// Shown as is, the alert stack translates it:
// t("No connection. Check your network and try again.")
export const NO_CONNECTION = "No connection. Check your network and try again.";
export const NETWORK_ERROR = "NetworkError";
export const ABORTED = "Aborted";

export const FOREIGN_LINK = "ForeignLink";

export const isAborted = (err: unknown): boolean => err instanceof ApiError && err.code === ABORTED;
export const isNetworkError = (err: unknown): boolean => err instanceof ApiError && err.code === NETWORK_ERROR;
export const isForeignLink = (err: unknown): boolean => err instanceof ApiError && err.code === FOREIGN_LINK;

// The backend cannot do what was asked, trying again will not help
const UNSUPPORTED = new Set([400, 404, 405, 501]);
export const isUnsupported = (err: unknown): boolean => err instanceof ApiError && UNSUPPORTED.has(err.status);

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

// Graph throttles a mailbox at 4 concurrent requests per app
const MAX_CONCURRENT = 4;
const MAX_BACKGROUND = 2;
const MAX_RETRIES = 2;
const MAX_THROTTLE_WAIT = 30;

type Priority = "write" | "read" | "background";
type Job = { priority: Priority; weight: number; start: () => void };

const queue: Job[] = [];
let active = 0;
let activeBackground = 0;
let pausedUntil = 0;
let pauseTimer: ReturnType<typeof setTimeout> | undefined;

function pump() {
  if (pauseTimer) return;
  while (active < MAX_CONCURRENT) {
    const index = queue.findIndex(job => job.priority !== "background" || activeBackground < MAX_BACKGROUND);
    // A job that needs several slots waits for them, later ones do not overtake it
    if (index < 0 || active + queue[index].weight > MAX_CONCURRENT) return;
    const [job] = queue.splice(index, 1);
    active += job.weight;
    if (job.priority === "background") activeBackground++;
    job.start();
  }
}

// Nothing is sent until the pause is over, a longer one replaces a shorter one
function pause(seconds: number) {
  const until = Date.now() + seconds * 1000;
  if (pauseTimer && until <= pausedUntil) return;
  clearTimeout(pauseTimer);
  pausedUntil = until;
  pauseTimer = setTimeout(() => { pauseTimer = undefined; pump(); }, seconds * 1000);
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Exchange throttles the whole mailbox, so everything waits. gromox answers
// 429 for the limit of one route (upload sessions, searches, large reads):
// there only the refused request waits and the others go on.
function holdBack(seconds: number): Promise<void> | void {
  if (currentSession()?.kind !== "grommunio") return pause(seconds);
  return sleep(seconds * 1000);
}

// First in, first out. Changes the user made go ahead of queued reads.
export function schedule<T>(task: () => Promise<T>, priority: Priority = "read", weight = 1): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const done = () => {
      active -= weight;
      if (priority === "background") activeBackground--;
      pump();
    };
    const job: Job = {
      priority,
      weight,
      // A task may throw before it returns its promise
      start: () => new Promise<T>(started => started(task())).then(
        value => { done(); resolve(value); },
        err => { done(); reject(err); },
      ),
    };
    const firstRead = priority === "write" ? queue.findIndex(j => j.priority !== "write") : -1;
    if (firstRead >= 0) queue.splice(firstRead, 0, job);
    else queue.push(job);
    pump();
  });
}

const THROTTLED = 429;
const UNAVAILABLE = new Set([503, 504]);

// Seconds to wait before the next attempt, undefined when retrying is pointless
export function retryWait(err: unknown, attempt: number, idempotent: boolean): number | undefined {
  if (!(err instanceof GraphError) || attempt >= MAX_RETRIES) return undefined;
  if (err.statusCode !== THROTTLED && !(idempotent && UNAVAILABLE.has(err.statusCode))) return undefined;
  const header = Number(err.headers?.get("Retry-After"));
  const seconds = Number.isFinite(header) && header > 0 ? header : 2 ** attempt;
  return Math.min(seconds, MAX_THROTTLE_WAIT);
}

// Every Graph call goes through here. A throttled response of Exchange holds
// back the whole queue for Retry-After, so the waiting requests do not run into it too.
async function send<T>(task: () => Promise<T>, priority: Priority, idempotent = true, signal?: AbortSignal, weight = 1): Promise<T> {
  // A read after this change must not join one that was sent before it
  if (priority === "write") inFlight.clear();
  // Polling waits for the network instead of failing over and over
  if (priority === "background" && offline()) throw new ApiError(NO_CONNECTION, 0, NETWORK_ERROR);
  const run = () => {
    // Cancelled while it was waiting for a free slot
    if (signal?.aborted) throw new ApiError("Request cancelled", 0, ABORTED);
    return task();
  };
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await schedule(run, priority, weight);
      } catch (err) {
        const wait = retryWait(err, attempt, idempotent);
        if (wait === undefined) throw normalizeError(err);
        await holdBack(wait);
      }
    }
  } finally {
    // Nor one that was sent while the change was on its way
    if (priority === "write") inFlight.clear();
  }
}

const inFlight = new Map<string, Promise<unknown>>();

// Callers may change or freeze the result, so followers get their own copy
const copyOf = <T>(value: T): T => value && typeof value === "object" && !(value instanceof Blob) ? structuredClone(value) : value;

// Identical reads that overlap share one request
function share<T>(key: string, task: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return running.then(copyOf);
  const promise: Promise<T> = task().finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

const readPriority = (options?: QueryOptions): Priority => options?.background ? "background" : "read";

export function client(): Client {
  if (!graphClient) {
    throw new ApiError("Graph client has not been initialised", 0, "NotInitialised");
  }
  return graphClient;
}

export function normalizeError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof GraphError) {
    // The SDK wraps what fetch or the token request threw, with the error name as code
    if (err.statusCode <= 0) {
      // Left in body when it is no Error of this realm
      const name = err.code || (err.body as { name?: string } | undefined)?.name;
      if (name === "AbortError") return new ApiError("Request cancelled", 0, ABORTED);
      if (name === "TypeError" || NETWORK_FAILURE.test(err.message)) return new ApiError(NO_CONNECTION, 0, NETWORK_ERROR);
      return new ApiError(err.message || "Request failed", 0, name || undefined);
    }
    const body: any = err.body ? safeParse(err.body) : undefined;
    return new ApiError(body?.error?.message || err.message || "Request failed", err.statusCode, body?.error?.code || err.code || undefined);
  }
  if (err instanceof Error) {
    if (err.name === "AbortError") return new ApiError("Request cancelled", 0, ABORTED);
    if (err instanceof TypeError && NETWORK_FAILURE.test(err.message)) return new ApiError(NO_CONNECTION, 0, NETWORK_ERROR);
    return new ApiError(err.message, 0);
  }
  return new ApiError(String(err), 0);
}

// fetch in Chrome, Firefox and Safari, and MSAL's token request
const NETWORK_FAILURE = /failed to fetch|networkerror|load failed|no_network_connectivity|post_request_failed/i;

function safeParse(s: string) {
  try { return JSON.parse(s); } catch { return undefined; }
}

const joinList = (v?: string[] | string) => Array.isArray(v) ? v.join(",") : v;

// The SDK joins query values into the URL as is, so &, #, + or % would break it
const encodeList = (v?: string[] | string) => {
  const list = Array.isArray(v) ? v : v ? v.split(",") : [];
  return list.map(item => encodeURIComponent(item.trim())).filter(Boolean).join(",") || undefined;
};

// Inner quotes and backslashes get a backslash
export const quoteSearch = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;

export function request(path: string, options: QueryOptions = {}) {
  let req = client().api(path);
  const select = encodeList(options.select);
  // $expand can hold nested options with commas
  const expand = joinList(options.expand);
  const orderby = encodeList(options.orderby);
  if (select) req = req.select(select);
  if (expand) req = req.expand(encodeURIComponent(expand));
  if (options.filter) req = req.filter(encodeURIComponent(options.filter));
  if (orderby) req = req.orderby(orderby);
  // Encode exactly once here, callers pass raw text
  if (options.search) req = req.search(encodeURIComponent(options.search));
  if (options.top !== undefined) req = req.top(options.top);
  if (options.skip !== undefined) req = req.skip(options.skip);
  if (options.count) req = req.count(true);
  if (options.headers) req = req.headers(options.headers);
  if (options.signal) req = req.options({ signal: options.signal });
  return req;
}

export function get<T>(path: string, options?: QueryOptions): Promise<T> {
  const query = { ...options, background: undefined };
  const task = () => send<T>(() => request(path, query).get(), readPriority(options), true, options?.signal);
  // Others must not lose their result when this caller cancels
  if (options?.signal) return task();
  return share(`GET ${path} ${JSON.stringify(query)}`, task);
}

// A POST may have been carried out before a 503, so only throttling is retried
export function post<T>(path: string, body?: unknown, options?: QueryOptions): Promise<T> {
  return send<T>(() => request(path, options).post(body ?? null), "write", false);
}

export function patch<T>(path: string, body: unknown, options?: QueryOptions): Promise<T> {
  return send<T>(() => request(path, options).patch(body), "write");
}

export function put<T>(path: string, body: unknown, options?: QueryOptions): Promise<T> {
  return send<T>(() => request(path, options).put(body), "write");
}

export function del(path: string): Promise<void> {
  return send<void>(() => client().api(path).delete(), "write");
}

const foreignLink = () => new ApiError("The server sent a link that leads to another server, it was not followed", 0, FOREIGN_LINK);

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// Control characters are dropped and a backslash is read as a slash by URL parsers
const isAmbiguous = (link: string) => link !== link.trim() || [...link].some(c => c < " " || c === "\x7f" || c === "\\");

// Origin of an absolute link, undefined for a relative one. Whatever the SDK
// and fetch could read as two different servers is refused.
function originOf(link: string): string | undefined {
  if (typeof link !== "string" || !link || isAmbiguous(link)) throw foreignLink();
  if (!SCHEME.test(link)) {
    // "//host" names a server, and the SDK takes "https://" anywhere in a path for one
    if (link.startsWith("//") || link.includes("https://")) throw foreignLink();
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw foreignLink();
  }
  if (url.username || url.password) throw foreignLink();
  return url.origin;
}

// Next page, delta and upload links come out of a response. They are followed
// on the server the client talks to and nowhere else: the SDK would send the
// token to every Microsoft Graph host as well.
export function checkLink(link: string): string {
  const origin = originOf(link);
  if (origin !== undefined && origin !== graphBaseOrigin()) throw foreignLink();
  return link;
}

// Outlook keeps the upload sessions of mail and events on its own hosts, they take no token
const OUTLOOK_UPLOAD_ORIGINS = new Set(["https://outlook.office.com", "https://outlook.office365.com"]);

// Absolute URL for an upload session that is fed with fetch instead of the SDK
export function uploadTarget(uploadUrl: string): string {
  const base = graphBaseOrigin();
  const origin = originOf(uploadUrl);
  if (!base) throw foreignLink();
  // fetch would resolve it against the page
  if (origin === undefined) return new URL(uploadUrl, base).href;
  if (origin === base) return uploadUrl;
  if (currentSession()?.kind === "microsoft" && OUTLOOK_UPLOAD_ORIGINS.has(origin)) return uploadUrl;
  throw foreignLink();
}

const CHUNK_RETRIES = 3;

// One piece of an upload session, sent with fetch: the URL is pre-authenticated
// and takes no Authorization header. A busy server (429/503/504) keeps the
// session and what it has, so the same piece is sent again after Retry-After.
export async function putChunk(uploadUrl: string, data: Blob, offset: number, total: number): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${offset}-${offset + data.size - 1}/${total}`,
      },
      body: data,
    });
    if (response.ok) return response;
    if (!RETRYABLE.has(response.status) || attempt >= CHUNK_RETRIES) throw new Error(`Upload failed with status ${response.status}`);
    const header = Number(response.headers.get("Retry-After"));
    const seconds = Number.isFinite(header) && header > 0 ? header : 2 ** attempt;
    await sleep(Math.min(seconds, MAX_RETRY_WAIT) * 1000);
  }
}

export type Page<T> = {
  value: T[];
  nextLink?: string;
  deltaLink?: string;
  count?: number;
};

export async function getPage<T>(path: string, options?: QueryOptions): Promise<Page<T>> {
  const response: PageCollection = await get(path, options);
  return toPage<T>(response);
}

// Pass the headers of the first request (Prefer) again
export async function getNextPage<T>(nextLink: string, headers?: Record<string, string>, options?: ReadOptions): Promise<Page<T>> {
  const response: PageCollection = await get(checkLink(nextLink), headers || options ? { headers, ...options } : undefined);
  return toPage<T>(response);
}

export function toPage<T>(response: PageCollection): Page<T> {
  return {
    value: (response.value || []) as T[],
    nextLink: response["@odata.nextLink"],
    deltaLink: response["@odata.deltaLink"],
    count: response["@odata.count"],
  };
}

type TruncationListener = (path: string, limit: number) => void;
let onTruncated: TruncationListener | undefined;

// Called when getAll stops at its limit although the server has more
export function setTruncationListener(listener?: TruncationListener) {
  onTruncated = listener;
}

// limit guards against runaway paging
export async function getAll<T>(path: string, options?: QueryOptions, limit = 5000): Promise<T[]> {
  const result: T[] = [];
  let page = await getPage<T>(path, options);
  result.push(...page.value);
  while (page.nextLink && result.length < limit) {
    // Later pages need the headers again (Prefer) but no query options
    page = await getPage<T>(checkLink(page.nextLink), { headers: options?.headers, background: options?.background, signal: options?.signal });
    result.push(...page.value);
  }
  if (page.nextLink || result.length > limit) {
    console.warn(`Stopped loading ${path.split("?")[0]} after ${limit} items, the rest is not shown`);
    onTruncated?.(path, limit);
  }
  return result.length > limit ? result.slice(0, limit) : result;
}

export type BatchRequest = {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
  dependsOn?: string[];
};

export type BatchResponse<T = any> = {
  id: string;
  status: number;
  body?: T;
  headers?: Record<string, string>;
};

const RETRYABLE = new Set([429, 503, 504]);
const MAX_RETRY_WAIT = 10;

export function retryDelay(responses: BatchResponse[]): number {
  const seconds = responses.map(r => {
    const h = r.headers || {};
    const key = Object.keys(h).find(k => k.toLowerCase() === "retry-after");
    const value = key !== undefined ? Number(h[key]) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : 1;
  });
  return Math.min(Math.max(0, ...seconds), MAX_RETRY_WAIT);
}

async function postBatch<T>(chunk: BatchRequest[]): Promise<Map<string, BatchResponse<T>>> {
  const readOnly = chunk.every(r => r.method === "GET");
  const task = () => send<{ responses?: BatchResponse<T>[] }>(() => client().api("/$batch").post({ requests: chunk }), readOnly ? "read" : "write", false, undefined, chunk.length);
  const response = await (readOnly ? share(`BATCH ${JSON.stringify(chunk)}`, task) : task());
  const byId = new Map<string, BatchResponse<T>>();
  (response.responses || []).forEach(r => byId.set(r.id, r));
  return byId;
}

// The mailbox runs the parts of a $batch call side by side, so a call carries
// as many as the limit allows and takes that many slots. Throttled items (429/503/504) get one retry
// after Retry-After, which on Exchange holds back all other requests as well.
// Failures only show up in each item's status.
export async function batch<T = any>(requests: BatchRequest[]): Promise<BatchResponse<T>[]> {
  const results: BatchResponse<T>[] = [];
  for (let i = 0; i < requests.length; i += MAX_CONCURRENT) {
    const together = new Set(requests.slice(i, i + MAX_CONCURRENT).map(r => r.id));
    const chunk = requests.slice(i, i + MAX_CONCURRENT).map(r => ({
      ...r,
      // Earlier calls have completed
      dependsOn: r.dependsOn?.some(d => together.has(d)) ? r.dependsOn.filter(d => together.has(d)) : undefined,
      headers: r.body ? { "Content-Type": "application/json", ...(r.headers || {}) } : r.headers,
    }));
    const byId = await postBatch<T>(chunk);
    const throttled = chunk.map(r => byId.get(r.id)).filter((r): r is BatchResponse<T> => !!r && RETRYABLE.has(r.status));
    if (throttled.length) {
      await holdBack(retryDelay(throttled));
      const ids = new Set(throttled.map(r => r.id));
      // Dependencies outside the retry set have already completed
      const retry = chunk.filter(r => ids.has(r.id)).map(r => {
        const dependsOn = r.dependsOn?.filter(d => ids.has(d));
        return { ...r, dependsOn: dependsOn?.length ? dependsOn : undefined };
      });
      const second = await postBatch<T>(retry);
      second.forEach((r, id) => byId.set(id, r));
    }
    chunk.forEach(r => results.push(byId.get(r.id) || { id: r.id, status: 0 }));
  }
  return results;
}

export function getBlob(path: string, options?: QueryOptions): Promise<Blob> {
  return share(`BLOB ${path}`, () => send<Blob>(() => client().api(path).responseType("blob" as any).get(), readPriority(options)));
}

export async function getBlobUrl(path: string, options?: QueryOptions): Promise<string | null> {
  try {
    return URL.createObjectURL(await getBlob(path, options));
  } catch (err) {
    if ((err as ApiError).status === 404) return null;
    throw err;
  }
}

export function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
