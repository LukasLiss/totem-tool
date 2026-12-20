import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { clearSession, revokeSession } from "@/lib/session";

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
