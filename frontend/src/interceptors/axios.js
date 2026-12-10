import axios from "axios";
import { useFilterStore, buildFilterParams } from "@/store/filterStore";
import { retryWithFreshFilterRules, shortenFilterRules } from "@/lib/filterRuleRefs";
import {
  computationFileId,
  computationLabel,
  newJobId,
  useComputationStore,
} from "@/store/computationStore";
import { API_BASE_URL, getApiUrl } from "../config/api";
import { LOCAL_MODE } from "@/lib/env";

/**
 * Configure default Axios base URL from environment / config
 */
axios.defaults.baseURL = API_BASE_URL;

/**
 * Token refresh strategy
 * ----------------------
 * SimpleJWT issues short-lived access tokens (configured in
 * backend/totem_backend/settings.py — 20 min in normal mode, 8 h in
 * LOCAL_MODE) and longer-lived refresh tokens. When an access token
 * expires while the app is idle, the next API call returns 401. This
 * response interceptor:
 *
 *   1. Posts the refresh token to /token/refresh/ to get a new access
 *      token (and rotated refresh, since ROTATE_REFRESH_TOKENS=True),
 *   2. Retries the original request with the new access token.
 *
 * Concurrency: when the dashboard loads after idle, several endpoints
 * fire at once and all 401 simultaneously. We track the in-flight
 * refresh as a single shared Promise so concurrent failures wait on it
 * and then retry, rather than the previous behaviour of letting all but
 * the first one fail outright.
 */

// Load access token from localStorage on startup. Guard against literal
// "null"/"undefined" strings — those can leak in if some other code path
// writes them and would otherwise produce a malformed `Bearer null` header
// that the backend rejects.
function setAuthHeaderFromStorage() {
  const t = localStorage.getItem("access_token");
  if (t && t !== "null" && t !== "undefined") {
    axios.defaults.headers.common["Authorization"] = `Bearer ${t}`;
  } else {
    delete axios.defaults.headers.common["Authorization"];
  }
}
setAuthHeaderFromStorage();

/**
 * Global cache-bypass flag
 * ------------------------
 * When the user turns "bypass cache" on in Settings, every request should
 * carry ``?bypass_cache=1`` so the backend recomputes instead of serving the
 * disk cache. Rather than threading that param through every call site, we
 * keep the flag here and a request interceptor appends it automatically.
 *
 * The flag is seeded once at app startup from the user's saved setting (see
 * `setBypassCache` callers) and updated live when the toggle is flipped.
 */
let bypassCacheEnabled = false;

export function setBypassCache(enabled) {
  bypassCacheEnabled = Boolean(enabled);
}

axios.interceptors.request.use((config) => {
  if (bypassCacheEnabled) {
    config.params = { ...(config.params || {}), bypass_cache: 1 };
  }
  return config;
});

// Shared in-flight refresh promise. While non-null, concurrent 401s await
// it and then retry the original request with the new access token.
let refreshInFlight = null;

async function performRefresh() {
  // Note the field name: SimpleJWT's TokenRefreshSerializer expects the
  // key `refresh`, NOT `refresh_token`. The previous code sent the wrong
  // key and Django responded 400 → interceptor cleared storage → user
  // redirected to /login every time their access token expired.
  const refreshToken = localStorage.getItem("refresh_token");
  if (!refreshToken || refreshToken === "null" || refreshToken === "undefined") {
    throw new Error("No refresh token available");
  }
  const response = await axios.post(
    getApiUrl("/token/refresh/"),
    { refresh: refreshToken },
    {
      headers: { "Content-Type": "application/json" },
      withCredentials: true,
      // Bypass the response interceptor — a 401 from the refresh endpoint
      // itself must NOT trigger another refresh attempt.
      _skipAuthRefresh: true,
    }
  );
  const newAccess = response.data.access;
  axios.defaults.headers.common["Authorization"] = `Bearer ${newAccess}`;
  localStorage.setItem("access_token", newAccess);
  if (response.data.refresh) {
    // ROTATE_REFRESH_TOKENS=True on the backend — store the rotated one.
    localStorage.setItem("refresh_token", response.data.refresh);
  }
  return newAccess;
}

async function guestReAuth() {
  const resp = await axios.post(
    getApiUrl("/token/"),
    { username: "Guest", password: "guest" },
    {
      headers: { "Content-Type": "application/json" },
      // A 401 here means the Guest account is missing/misconfigured; it must
      // never re-enter the refresh → guestReAuth path or we recurse forever.
      _skipAuthRefresh: true,
    }
  );
  const { access, refresh: newRefresh } = resp.data;
  axios.defaults.headers.common["Authorization"] = `Bearer ${access}`;
  localStorage.setItem("access_token", access);
  if (newRefresh) localStorage.setItem("refresh_token", newRefresh);
  return access;
}

// One refresh for everyone: concurrent callers share the in-flight promise.
// In local mode a failed refresh (refresh token expired too) falls back to a
// fresh Guest login, so the desktop app never ends up signed out.
function sharedRefresh() {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh()
      .catch((err) => {
        if (LOCAL_MODE) return guestReAuth();
        throw err;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

const TOKEN_URL = /\/token\/(refresh\/)?$/;

// True when the JWT's `exp` has passed (with a little slack, so a token about
// to expire isn't sent and rejected in flight). Unparseable tokens count as
// not expired and are left to the server to judge.
function isExpired(token) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload));
    return typeof exp === "number" && exp * 1000 < Date.now() + 10_000;
  } catch {
    return false;
  }
}

/**
 * Proactive refresh
 * -----------------
 * The stored access token outlives the app session, so after a restart or a
 * long idle the first requests would carry an expired token, each come back
 * 401 and only then be retried by the response interceptor below. Checking
 * the expiry up front and refreshing once before sending avoids those 401s.
 * If the refresh fails, the request goes out unchanged and the 401 handling
 * below decides what happens (logout in normal mode).
 */
axios.interceptors.request.use(async (config) => {
  if (config._skipAuthRefresh || TOKEN_URL.test(String(config.url ?? ""))) {
    return config;
  }
  const token = localStorage.getItem("access_token");
  if (!token || token === "null" || token === "undefined" || !isExpired(token)) {
    return config;
  }
  try {
    const newAccess = await sharedRefresh();
    config.headers = config.headers || {};
    config.headers["Authorization"] = `Bearer ${newAccess}`;
  } catch {
    /* fall through: the response interceptor handles the 401 */
  }
  return config;
});

/**
 * Computation tracking
 * --------------------
 * Requests to the heavy analysis endpoints get a client-generated job id in
 * the `X-Totem-Job-Id` header and an AbortController, and are registered in
 * the computation store, which polls their progress and can cancel them
 * (see `store/computationStore.ts`). A caller-supplied `signal` keeps
 * working: aborting it aborts the tracked request too.
 */
axios.interceptors.request.use((config) => {
  if (config._skipJobTracking || config._totemJobId) return config;
  const url = String(config.url ?? "");
  const label = computationLabel(url, config.method);
  if (!label) return config;

  const id = newJobId();
  const controller = new AbortController();
  const callerSignal = config.signal;
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  config.signal = controller.signal;
  // However the request gets aborted (the panel's Cancel button, a component
  // unmounting or refetching), the backend must stop computing too, or the
  // abandoned computation keeps the per-file lock busy for the next request.
  controller.signal.addEventListener(
    "abort",
    () => {
      const store = useComputationStore.getState();
      const job = store.jobs[id];
      if (job && job.status !== "cancelling") store.cancel(id);
    },
    { once: true },
  );
  config.headers = config.headers || {};
  config.headers["X-Totem-Job-Id"] = id;
  config._totemJobId = id;
  useComputationStore.getState().start({
    id,
    label,
    url,
    method: String(config.method ?? "get"),
    fileId: computationFileId(url, config.params),
    startedAt: Date.now(),
    fraction: null,
    message: "",
    status: "running",
    controller,
  });
  return config;
});

function finishTrackedJob(config) {
  const id = config && config._totemJobId;
  if (id) useComputationStore.getState().finish(id);
}

/**
 * Large filters by reference
 * --------------------------
 * A long `filter_rules` parameter (a filter selecting hundreds of variants or
 * values) is swapped for `filter_rules_ref`, the key of the rules registered
 * with the backend, so the request line stays short (see
 * `lib/filterRuleRefs.ts`). Registered before the filter injection below and
 * therefore run after it: axios runs request interceptors in reverse order.
 */
axios.interceptors.request.use((config) => shortenFilterRules(config));

axios.interceptors.request.use((config) => {
  if (config._skipGlobalFilter) return config;
  const { appliedRules, isApplied } = useFilterStore.getState();
  const url = config.url ?? "";
  const isDataEndpoint =
    url.includes("/api/files/") ||
    url.includes("/api/new-ocdfg/") ||
    url.includes("/api/ocdfg-block-structure/") ||
    url.includes("/api/variants/") ||
    url.includes("/api/occn/") ||
    url.includes("/api/ocpn/") ||
    url.includes("/api/handover/") ||
    url.includes("/api/profile-matrix/") ||
    url.includes("/api/event-log/");
  if (isApplied && isDataEndpoint) {
    const filterParams = buildFilterParams(appliedRules);
    config.params = { ...config.params, ...filterParams };
  }
  return config;
});

axios.interceptors.response.use(
  (resp) => {
    finishTrackedJob(resp.config);
    return resp;
  },
  async (error) => {
    // A `filter_rules_ref` the backend does not know (registered by the user
    // signed in before, or deleted with the user's data): register the rules
    // again and resend once. The tracked job stays open for the resend.
    const resent = retryWithFreshFilterRules(error, (config) => axios(config));
    if (resent) return resent;

    const cfg = error.config || {};
    const url = String(cfg.url ?? "");
    // A tracked request that will not be retried below is over for the
    // computation store, whatever the reason (abort, cancel, failure).
    const willRetry =
      error.response &&
      error.response.status === 401 &&
      !cfg._skipAuthRefresh &&
      !cfg._retried &&
      !TOKEN_URL.test(url);
    if (!willRetry) finishTrackedJob(cfg);
    // Only handle 401s, and never recurse on the token endpoints themselves
    // (login or refresh): a 401 from /token/ means bad credentials, and
    // retrying it via the refresh/guest path would loop indefinitely.
    if (
      !error.response ||
      error.response.status !== 401 ||
      cfg._skipAuthRefresh ||
      cfg._retried ||
      TOKEN_URL.test(url)
    ) {
      return Promise.reject(error);
    }

    // Mark the failed request so we don't retry it more than once.
    cfg._retried = true;

    try {
      const newAccess = await sharedRefresh();
      cfg.headers = cfg.headers || {};
      cfg.headers["Authorization"] = `Bearer ${newAccess}`;
      return axios(cfg);
    } catch (refreshError) {
      // Local mode: even the Guest re-login failed; nothing to redirect to.
      if (LOCAL_MODE) return Promise.reject(refreshError);
      // Normal mode: refresh token is gone or itself expired — force logout.
      localStorage.clear();
      delete axios.defaults.headers.common["Authorization"];
      window.location.href = "/login";
      return Promise.reject(refreshError);
    }
  }
);
