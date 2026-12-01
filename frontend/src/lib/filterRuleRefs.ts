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

// One registration per distinct filter and page load; concurrent requests
// with the same filter share it.
const registered = new Map<string, Promise<string>>();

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
    pending = register(raw).catch((err) => {
      // Do not remember a failure: the next request tries again.
      registered.delete(raw);
      throw err;
    });
    registered.set(raw, pending);
  }
  return pending;
}

export function clearFilterRulesKeys(): void {
  registered.clear();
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
    }
  }
  return config;
}
