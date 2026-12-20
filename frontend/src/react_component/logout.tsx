import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import { toast } from "sonner";

import { clearFilterRulesKeys } from "@/lib/filterRuleRefs";

/**
 * Blacklists the refresh token server-side. The endpoint requires an
 * authenticated request, so it goes through axios (which carries the Bearer
 * header) instead of a bare fetch. Never fails: a token that is already
 * expired or blacklisted still lets the user log out locally.
 */
export async function revokeSession() {
  const refresh = localStorage.getItem("refresh_token");
  try {
    if (refresh) {
      await axios.post(
        "/logout/",
        { refresh_token: refresh },
        { _skipAuthRefresh: true, _skipGlobalFilter: true }
      );
    }
  } catch {
    // Token may already be expired/blacklisted — still log out locally.
  }
}

/** Forgets the signed-in user in this browser. */
export function clearSession() {
  localStorage.clear();
  // Filter keys belong to the user signing out.
  clearFilterRulesKeys();
  delete axios.defaults.headers.common["Authorization"];
  toast.success("Logged out");
}

/** The /logout address: logs out, then shows the login page. */
export const Logout = () => {
  const navigate = useNavigate();

  useEffect(() => {
    const logout = async () => {
      await revokeSession();
      clearSession();
      navigate("/login", { replace: true });
    };

    logout();
  }, [navigate]);

  return null;
};
