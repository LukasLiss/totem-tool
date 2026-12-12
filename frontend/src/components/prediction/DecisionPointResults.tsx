import type { DecisionPointTrainResponse } from "@/api/decisionPointApi";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const percent = (x: number) => `${(x * 100).toFixed(1)}%`;

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-md border bg-background p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

export function DecisionPointResults({ result }: { result: DecisionPointTrainResponse }) {
  const beatsBaseline = result.accuracy > result.baseline_accuracy;

  return (
    <section className="mt-4 space-y-4 rounded-lg border bg-muted/50 p-4">
      <div>
        <h3 className="font-semibold">Results on the test rows</h3>
        <p className="text-sm text-muted-foreground">
          Trained on {result.train_rows} decisions before {result.cutoff}, tested on{" "}
          {result.test_rows} after it ({result.running_rows} open at the cut-off left out).{" "}
          {result.features.length} features.
        </p>
      </div>

      {/* The three numbers */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Accuracy"
          value={percent(result.accuracy)}
          hint={beatsBaseline ? "better than the baseline" : "not better than the baseline"}
        />
        <Stat label="Macro F1" value={percent(result.macro_f1)} hint="every branch counts the same" />
        <Stat
          label="Baseline accuracy"
          value={percent(result.baseline_accuracy)}
          hint={`always "${result.baseline_branch}"`}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Per branch */}
        <div className="space-y-2">
          <h4 className="text-sm font-medium">Per branch</h4>
          <div className="rounded-md border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Branch</TableHead>
                  <TableHead className="text-right">Precision</TableHead>
                  <TableHead className="text-right">Recall</TableHead>
                  <TableHead className="text-right">F1</TableHead>
                  <TableHead className="text-right">Test rows</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.per_branch.map((score) => (
                  <TableRow key={score.branch}>
                    <TableCell className="font-medium">{score.branch}</TableCell>
                    <TableCell className="text-right tabular-nums">{percent(score.precision)}</TableCell>
                    <TableCell className="text-right tabular-nums">{percent(score.recall)}</TableCell>
                    <TableCell className="text-right tabular-nums">{percent(score.f1)}</TableCell>
                    <TableCell className="text-right tabular-nums">{score.support}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>

        {/* Confusion matrix: rows = what really happened, columns = what the model said */}
        <div className="space-y-2">
          <h4 className="text-sm font-medium">Confusion matrix</h4>
          <div className="rounded-md border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-muted-foreground">Actual ↓ / Predicted →</TableHead>
                  {result.branches.map((branch) => (
                    <TableHead key={branch} className="text-right">{branch}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.confusion_matrix.map((row, actual) => (
                  <TableRow key={result.branches[actual]}>
                    <TableCell className="font-medium">{result.branches[actual]}</TableCell>
                    {row.map((count, predicted) => (
                      <TableCell
                        key={result.branches[predicted]}
                        className={cn(
                          "text-right tabular-nums",
                          actual === predicted
                            ? "bg-primary/10 font-semibold" // right
                            : count > 0 && "text-destructive" // wrong
                        )}
                      >
                        {count}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      </div>
    </section>
  );
}