import { Library } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useExampleProject } from "./exampleProjectContext";

/** A slim bar above the page while an example project is open. */
export function ExampleProjectBanner() {
  const { isExample, requireOwnProject } = useExampleProject();
  if (!isExample) return null;
  return (
    <div className="bg-muted/60 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1.5 text-sm">
      <Library className="text-muted-foreground size-4 shrink-0" />
      <span className="text-muted-foreground min-w-0 flex-1">
        This is an example project. Add it to your projects to make changes.
      </span>
      <Button size="sm" variant="outline" className="h-7" onClick={() => requireOwnProject()}>
        Add to my projects
      </Button>
    </div>
  );
}
