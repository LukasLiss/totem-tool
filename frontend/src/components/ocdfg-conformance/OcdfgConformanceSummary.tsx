import type { OcdfgConformanceResponse } from "@/api/ocdfgConformanceApi";

import {
  formatCount,
  formatFitness,
  getFitnessColor,
  objectTypeRows,
  summariseDeviations,
} from "./conformancePresentation";

export interface OcdfgConformanceSummaryProps {
  result: OcdfgConformanceResponse;
}

/** Overall fitness, deviation totals, and one row per object type. */
export function OcdfgConformanceSummary({
  result,
}: OcdfgConformanceSummaryProps) {
  const totals = summariseDeviations(result.deviation_arcs);
  const rows = objectTypeRows(result);

  return (
    <section className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-4">
        <Metric
          label="Fitness"
          value={formatFitness(result.fitness)}
          color={getFitnessColor(result.fitness)}
        />
        <Metric label="Log moves" value={formatCount(totals.logMoveArcs)} />
        <Metric label="Model moves" value={formatCount(totals.modelMoveArcs)} />
        <Metric
          label="Objects affected"
          value={formatCount(totals.objects)}
        />
      </dl>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <caption className="sr-only">Conformance per object type</caption>
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="py-2 pr-4 font-medium">Object type</th>
              <th scope="col" className="py-2 pr-4 font-medium">Objects</th>
              <th scope="col" className="py-2 pr-4 font-medium">Fitting</th>
              <th scope="col" className="py-2 pr-4 font-medium">Deviating</th>
              <th scope="col" className="py-2 pr-4 font-medium">Fitness</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.objectType} className="border-b last:border-0">
                <th scope="row" className="py-2 pr-4 text-left font-medium">
                  {row.objectType}
                </th>
                <td className="py-2 pr-4 tabular-nums">
                  {formatCount(row.objects)}
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  {formatCount(row.fittingObjects)}
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  {formatCount(row.deviatingObjects)}
                </td>
                <td
                  className="py-2 pr-4 font-medium tabular-nums"
                  style={{ color: getFitnessColor(row.fitness) }}
                >
                  {formatFitness(row.fitness)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {result.truncated && (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
          The check stopped early at its object or time budget, so these figures
          cover only part of the log.
        </p>
      )}
    </section>
  );
}

function Metric({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color?: string;
}) {
  return (
    <div className="bg-background p-3">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd
        className="mt-1 text-xl font-semibold tabular-nums"
        style={color ? { color } : undefined}
      >
        {value}
      </dd>
    </div>
  );
}

export default OcdfgConformanceSummary;
