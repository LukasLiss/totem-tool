import { Library } from "lucide-react";

/**
 * "Examples" on the start page: projects that ship with the tool, for trying
 * it without a log of one's own. We add them; users only open them.
 *
 * Not wired yet: there is no folder of example projects, so this only shows
 * the empty state, plus a temporary note saying why. To wire it later:
 *
 * 1. Folder. Put the examples in e.g. `backend/sample_data/examples/`, one
 *    `.totem` file per example (made with a project's Export action, so it
 *    brings its dashboards along), and a manifest `examples.json` listing
 *    for each: id, name, a one-line description, size (events, objects,
 *    object types) and the file name. For the desktop app, add the folder to
 *    `datas` in `totem_backend.spec`, next to `container_logistics.duckdb`.
 *
 * 2. Backend. `GET /api/examples/` returns the manifest. Opening an example
 *    gives the user their own copy of it, so the dashboards and filters they
 *    make land in that copy and the shipped example stays as it is for
 *    everyone: `POST /api/examples/<id>/open/` copies the example's file into
 *    a new project of the user's (the backend's existing `.totem` import can
 *    do the copying) and answers with that project's event log. If the user
 *    already has a copy of that example, it answers with that one instead,
 *    so opening an example twice does not pile up duplicates.
 *
 * 3. Here. Fetch the list, show one row per example (name, description,
 *    size, open), and on open call the endpoint, then open the returned log
 *    the way the start page opens a project (`openProject` in
 *    `react_component/userfileselect.tsx`). Make "Examples" the tab the start
 *    page starts on when the user has no projects yet. Remove the note below.
 */
export function ExampleProjects() {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <Library className="text-muted-foreground size-8" />
      <p className="text-sm font-medium">No example projects yet</p>
      <p className="text-muted-foreground max-w-xs text-sm">
        Ready-made projects to explore the tool will show up here.
      </p>
      {/* Temporary, until the examples folder exists (see above). */}
      <p className="text-muted-foreground mt-2 max-w-xs rounded-md border border-dashed px-3 py-2 text-xs">
        Note: no folder for example projects is set up yet, so there is nothing to list.
      </p>
    </div>
  );
}
