// @vitest-environment happy-dom

import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SelectedFileContext, type SelectedFile } from "@/contexts/SelectedFileContext";

const adoptExampleProject = vi.fn();
vi.mock("@/api/fileApi", () => ({
  adoptExampleProject: (...args: unknown[]) => adoptExampleProject(...args),
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastError(...args), success: vi.fn() },
}));

const { ExampleProjectProvider } = await import("./ExampleProjectProvider");
const { ExampleProjectBanner } = await import("./ExampleProjectBanner");
const { useExampleProject } = await import("./exampleProjectContext");

const EXAMPLE: SelectedFile = { id: 5, project: 7, display_name: "Order to Cash", example_id: "order-to-cash" };
const OWN: SelectedFile = { id: 6, project: 8, display_name: "Mine", example_id: "" };

function EditButton({ onEdit }: { onEdit: () => void }) {
  const { requireOwnProject } = useExampleProject();
  return <button onClick={() => requireOwnProject(onEdit)}>Edit</button>;
}

function renderWith(initial: SelectedFile, onEdit = vi.fn()) {
  let current: SelectedFile | null = initial;
  function Harness() {
    const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(initial);
    current = selectedFile;
    return (
      <SelectedFileContext.Provider value={{ selectedFile, setSelectedFile }}>
        <ExampleProjectProvider>
          <ExampleProjectBanner />
          <EditButton onEdit={onEdit} />
        </ExampleProjectProvider>
      </SelectedFileContext.Provider>
    );
  }
  render(<Harness />);
  return { onEdit, current: () => current };
}

describe("ExampleProjectProvider", () => {
  beforeEach(() => {
    adoptExampleProject.mockReset();
    toastError.mockReset();
  });
  afterEach(cleanup);

  it("runs the action at once in an own project, with no banner", () => {
    const { onEdit } = renderWith(OWN);
    expect(screen.queryByText(/This is an example project/)).toBeNull();
    fireEvent.click(screen.getByText("Edit"));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("in an example, asks for a name first, then adds it and runs the action", async () => {
    adoptExampleProject.mockResolvedValue({ ...EXAMPLE, display_name: "My O2C", example_id: "" });
    const { onEdit, current } = renderWith(EXAMPLE);
    expect(screen.getByText(/This is an example project/)).toBeTruthy();

    fireEvent.click(screen.getByText("Edit"));
    expect(onEdit).not.toHaveBeenCalled();
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("Order to Cash");

    fireEvent.change(name, { target: { value: "My O2C" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to my projects" }));

    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1));
    expect(adoptExampleProject).toHaveBeenCalledWith(5, "My O2C");
    expect(current()?.example_id).toBe("");
    expect(current()?.display_name).toBe("My O2C");
    expect(screen.queryByText(/This is an example project/)).toBeNull();
  });

  it("does nothing when the dialog is cancelled", () => {
    const { onEdit } = renderWith(EXAMPLE);
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(adoptExampleProject).not.toHaveBeenCalled();
  });

  it("shows the server's message when adding fails, and keeps it an example", async () => {
    adoptExampleProject.mockRejectedValue({ response: { data: { detail: "You have reached the limit of 3 projects." } } });
    const { onEdit, current } = renderWith(EXAMPLE);
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.click(screen.getByRole("button", { name: "Add to my projects" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("You have reached the limit of 3 projects."));
    expect(onEdit).not.toHaveBeenCalled();
    expect(current()?.example_id).toBe("order-to-cash");
  });
});
