// @vitest-environment happy-dom

import axios from "axios";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({
  default: { post: vi.fn(), defaults: { headers: { common: {} } } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { clearFilterRulesKeys, filterRulesKey } from "@/lib/filterRuleRefs";
import { Logout } from "./logout";

afterEach(() => {
  cleanup();
  clearFilterRulesKeys();
  localStorage.clear();
});

describe("Logout", () => {
  it("forgets the filter keys registered by the user signing out", async () => {
    vi.mocked(axios.post).mockResolvedValue({ data: {} });
    localStorage.setItem("refresh_token", "r");
    const register = vi.fn().mockResolvedValueOnce("alice-key").mockResolvedValueOnce("bob-key");
    expect(await filterRulesKey("[rules]", register)).toBe("alice-key");

    const { findByText } = render(
      <MemoryRouter initialEntries={["/logout"]}>
        <Routes>
          <Route path="/logout" element={<Logout />} />
          <Route path="/login" element={<p>login page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await findByText("login page");

    // Cleared before navigating: the next user registers their own key.
    expect(await filterRulesKey("[rules]", register)).toBe("bob-key");
    expect(register).toHaveBeenCalledTimes(2);
  });
});
