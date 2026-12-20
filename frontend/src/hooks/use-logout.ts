import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { clearSession, revokeSession } from "@/react_component/logout";
import { startPageTransition } from "@/lib/pageTransition";

/**
 * Logs out from where the user is, then moves to the login page animated:
 * the page's box or card turns into the login page's box and the logo glides
 * to its header (see startPageTransition). The token is revoked first, while
 * the page is still shown, so the animation starts from it, not from a blank
 * /logout page.
 *
 * Replaces the current entry so that pressing Back after logging out doesn't
 * return to the (now unauthenticated) page the user logged out from.
 */
export function useLogout() {
  const navigate = useNavigate();
  return useCallback(async () => {
    await revokeSession();
    startPageTransition(
      () => {
        clearSession();
        navigate("/login", { replace: true });
      },
      () => document.querySelector('[data-slot="login-page"]') !== null,
    );
  }, [navigate]);
}
