import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { startPageTransition } from "@/lib/pageTransition";

/**
 * Back to the start page (projects & examples), animated like opening a
 * project the other way round: the page card shrinks back into the start
 * page's box and the logo glides back to its header (see startPageTransition).
 */
export function useGoToStartPage() {
  const navigate = useNavigate();
  return useCallback(() => {
    startPageTransition(
      () => navigate("/upload"),
      () => document.querySelector('[data-slot="start-page"]') !== null,
    );
  }, [navigate]);
}
