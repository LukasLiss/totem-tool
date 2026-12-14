import "axios";

declare module "axios" {
  interface AxiosRequestConfig {
    _skipGlobalFilter?: boolean;
    _skipAuthRefresh?: boolean;
    _retried?: boolean;
    /** Do not register this request as a cancellable computation. */
    _skipJobTracking?: boolean;
    /** Set by the interceptor on tracked computations (see computationStore). */
    _totemJobId?: string;
    /**
     * The long `filter_rules` a request carried before `shortenFilterRules`
     * swapped them for a `filter_rules_ref` (see lib/filterRuleRefs.ts).
     */
    _inlineFilterRules?: {
      params?: { raw: string; key: string };
      url?: { raw: string; key: string; original: string };
    };
    /** The request was already resent after an unknown `filter_rules_ref`. */
    _filterRefRetried?: boolean;
  }
}
