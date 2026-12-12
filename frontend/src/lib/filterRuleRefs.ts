/**
 * Large filters travel by reference.
 *
 * The advanced rules ride along on every data request as the JSON query
 * parameter `filter_rules`. A selection of hundreds of variants or values
 * makes that parameter tens of kilobytes long, more than a request line may
 * be (gunicorn refuses lines over 4 KiB, Django's dev server over 64 KiB). So
 * a long `filter_rules` is registered once with `POST /api/filter-rule-sets/`
 * and replaced by the key it gets: `filter_rules_ref=<key>`. The key is a
 * hash of the rules, so the backend stores each filter once.
 *
 * Runs as an axios request interceptor (see `interceptors/axios.js`). It
 * looks at `config.params` and at a query string baked into `config.url`,
 * since some components build their URLs by hand.
 */
import axios, { type InternalAxiosRequestConfig } from "axios";

import { FILTER_RULES_PARAM } from "./filterRules";

export const FILTER_RULES_REF_PARAM = "filter_rules_ref";

/** Longer `filter_rules` values (JSON characters) are sent by reference. */
export const INLINE_FILTER_RULES_LIMIT = 1500;

/** Mirrors `MAX_FILTER_BYTES` in backend/api/view_preferences.py. */
export const MAX_FILTER_BYTES = 1024 * 1024;

type Register = (raw: string) => Promise<string>;

// One registration per distinct filter and signed-in user; concurrent
// requests with the same filter share it. Keys belong to the user who
// registered them, so login and logout clear this (`clearFilterRulesKeys`),
// and a key the backend no longer knows is dropped and registered again
// (`retryWithFreshFilterRules`).
const registered = new Map<string, Promise<string>>();
// The keys of the registrations that succeeded, to tell a stale key from a
// fresh registration still in flight.
const resolvedKeys = new Map<string, string>();

/** The `code` of the backend's 400 for a `filter_rules_ref` it does not know. */
export const UNKNOWN_FILTER_REF_CODE = "unknown_filter_ref";

async function registerRules(raw: string): Promise<string> {
  const { data } = await axios.post<{ key: string }>(
    "/api/filter-rule-sets/",
    { rules: JSON.parse(raw) },
    { _skipGlobalFilter: true, _skipJobTracking: true },
  );
  return data.key;
}

/** The key of a registered filter, registering it on first use. */
export function filterRulesKey(raw: string, register: Register = registerRules): Promise<string> {
  let pending = registered.get(raw);
  if (!pending) {
    const current: Promise<string> = register(raw).then(
      (key) => {
        if (registered.get(raw) === current) resolvedKeys.set(raw, key);
        return key;
      },
      (err) => {
        // Do not remember a failure: the next request tries again.
        if (registered.get(raw) === current) registered.delete(raw);
        throw err;
      },
    );
    pending = current;
    registered.set(raw, pending);
  }
  return pending;
}

/** Forget every registered filter, e.g. when the signed-in user changes. */
export function clearFilterRulesKeys(): void {
  registered.clear();
  resolvedKeys.clear();
}

/**
 * Forget `raw` if it is still cached under `staleKey`. A registration that
 * is already in flight again (a concurrent retry started it) is kept.
 */
function forgetFilterRulesKey(raw: string, staleKey: string): void {
  if (resolvedKeys.get(raw) === staleKey) {
    registered.delete(raw);
    resolvedKeys.delete(raw);
  }
}

/**
 * `config` with a long `filter_rules` replaced by `filter_rules_ref`.
 * Short filters stay inline: they need no round trip and stay readable.
 */
export async function shortenFilterRules(
  config: InternalAxiosRequestConfig,
  register: Register = registerRules,
): Promise<InternalAxiosRequestConfig> {
  const params = config.params as Record<string, unknown> | undefined;
  const inParams = params?.[FILTER_RULES_PARAM];
  if (typeof inParams === "string" && inParams.length > INLINE_FILTER_RULES_LIMIT) {
    const key = await filterRulesKey(inParams, register);
    const next = { ...params, [FILTER_RULES_REF_PARAM]: key };
    delete next[FILTER_RULES_PARAM];
    config.params = next;
    config._inlineFilterRules = { ...config._inlineFilterRules, params: { raw: inParams, key } };
  }

  const url = config.url ?? "";
  const q = url.indexOf("?");
  if (q >= 0) {
    const query = new URLSearchParams(url.slice(q + 1));
    const inUrl = query.get(FILTER_RULES_PARAM);
    if (inUrl != null && inUrl.length > INLINE_FILTER_RULES_LIMIT) {
      const key = await filterRulesKey(inUrl, register);
      query.delete(FILTER_RULES_PARAM);
      query.set(FILTER_RULES_REF_PARAM, key);
      config.url = `${url.slice(0, q)}?${query.toString()}`;
      config._inlineFilterRules = {
        ...config._inlineFilterRules,
        url: { raw: inUrl, key, original: url },
      };
    }
  }
  return config;
}

interface ErrorLike {
  config?: InternalAxiosRequestConfig;
  response?: { status?: number; data?: unknown };
}

/** Whether `error` is the backend refusing a `filter_rules_ref` it does not know. */
export function isUnknownFilterRefError(error: unknown): boolean {
  const response = (error as ErrorLike | null)?.response;
  const data = response?.data as { code?: unknown } | undefined;
  return response?.status === 400 && data?.code === UNKNOWN_FILTER_REF_CODE;
}

/**
 * Resend a request the backend refused because it did not know its
 * `filter_rules_ref` (another user's key cached before a login, rows deleted
 * with the user's data): drop the stale key, put the rules back inline and
 * send the request again, once. `shortenFilterRules` then registers the
 * rules afresh on the way out.
 *
 * Returns `null` when `error` is something else, or when the request was
 * already retried or did not get its ref from `shortenFilterRules`; the
 * caller then rejects with the original error.
 */
export function retryWithFreshFilterRules<T>(
  error: unknown,
  send: (config: InternalAxiosRequestConfig) => Promise<T>,
): Promise<T> | null {
  if (!isUnknownFilterRefError(error)) return null;
  const config = (error as ErrorLike).config;
  const inline = config?._inlineFilterRules;
  if (!config || config._filterRefRetried || !inline) return null;

  if (inline.params) {
    forgetFilterRulesKey(inline.params.raw, inline.params.key);
    const params = { ...(config.params as Record<string, unknown>) };
    delete params[FILTER_RULES_REF_PARAM];
    params[FILTER_RULES_PARAM] = inline.params.raw;
    config.params = params;
  }
  if (inline.url) {
    forgetFilterRulesKey(inline.url.raw, inline.url.key);
    config.url = inline.url.original;
  }
  delete config._inlineFilterRules;
  config._filterRefRetried = true;
  return send(config);
}
