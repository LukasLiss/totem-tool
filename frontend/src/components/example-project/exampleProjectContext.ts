import { createContext, useContext } from "react";

/**
 * Whether the open project is the user's copy of a shipped example, and the
 * guard for changes to it (see ExampleProjectProvider).
 */
export type ExampleProjectContextValue = {
  /** The open project is an example copy, not yet one of the user's projects. */
  isExample: boolean;
  /**
   * Runs `action` at once in an ordinary project. In an example copy it first
   * asks the user to add the project to their own (with a name), and runs
   * `action` once that is done; nothing runs if they cancel. Without an
   * action it only opens that dialog.
   */
  requireOwnProject: (action?: () => void) => void;
};

/** Without a provider every project counts as the user's own. */
export const ExampleProjectContext = createContext<ExampleProjectContextValue>({
  isExample: false,
  requireOwnProject: (action) => action?.(),
});

export const useExampleProject = () => useContext(ExampleProjectContext);
