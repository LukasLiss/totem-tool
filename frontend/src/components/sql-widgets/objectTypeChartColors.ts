/**
 * The "Object types" color scheme of the SQL charts: a category gets an object
 * type's color only when its label is exactly that type's name in the event
 * log (same spelling, case and spaces), so a chart and the process graphs of
 * the same log agree. Shared by every chart that offers the scheme; the chart
 * hands the result to categoryFills / resolveChartColors as `typeColors`.
 */

import { useMemo } from "react";
import { useLogObjectTypes } from "@/hooks/useObjectTypeColors";
import { colorsFromLogTypes } from "@/utils/objectColors";
import type { ChartColors, TypeColors } from "./chartColors";

export interface ObjectTypeMatch {
  /** Label → color, for the labels that are exactly an object type of the log. */
  colors: TypeColors;
  /** The labels that are an object type, in label order. */
  matched: string[];
  /** The labels that are not, in label order. */
  unmatched: string[];
}

/**
 * Splits `labels` into exact object types of the log (`logTypes`) and the
 * rest. The matched ones get the colors the process graphs give them, which
 * depend on the log's full type list, not on the labels in this chart.
 */
export function matchObjectTypes(labels: string[], logTypes: string[]): ObjectTypeMatch {
  const known = new Set(logTypes);
  const unique = [...new Set(labels)];
  const matched = unique.filter((label) => known.has(label));
  const unmatched = unique.filter((label) => !known.has(label));
  return { colors: colorsFromLogTypes(matched, logTypes), matched, unmatched };
}

/** Lowercase without spaces, to point out labels that are nearly a type name. */
const loose = (name: string) => name.toLowerCase().replace(/\s+/g, "");

const quote = (text: string) => `“${text.length > 30 ? `${text.slice(0, 29)}…` : text}”`;

/**
 * What the settings say about the match: all labels match, some do (and which
 * don't), or none. A label that only differs from a type in case or spaces is
 * named with the type it nearly is, since it still doesn't get its color.
 * `labels` without the grouped "Other" category.
 */
export function objectTypeMatchNotice(
  labels: string[],
  logTypes: string[]
): { tone: "ok" | "warning"; text: string } {
  const { matched, unmatched } = matchObjectTypes(labels, logTypes);
  const total = matched.length + unmatched.length;
  if (total === 0) return { tone: "warning", text: "The query returned no categories to match." };
  if (unmatched.length === 0) {
    return {
      tone: "ok",
      text:
        total === 1
          ? "The category is an object type of this log and has its color."
          : `All ${total} categories are object types of this log and have their colors.`,
    };
  }
  const near = new Map(logTypes.map((type) => [loose(type), type]));
  const named = unmatched.slice(0, 3).map((label) => {
    const type = near.get(loose(label));
    return type ? `${quote(label)} (the type is ${quote(type)})` : quote(label);
  });
  const more = unmatched.length > named.length ? ` and ${unmatched.length - named.length} more` : "";
  const list = `${named.join(", ")}${more}`;
  if (matched.length === 0) {
    const types = logTypes.slice(0, 5).map(quote).join(", ");
    return {
      tone: "warning",
      text:
        `None of the categories is exactly an object type of this log, e.g. ${list}; ` +
        `they stay grey. The log's types are ${types}${logTypes.length > 5 ? ", …" : ""}.`,
    };
  }
  return {
    tone: "warning",
    text:
      `${matched.length} of ${total} categories are object types of this log. ` +
      `${list} ${unmatched.length === 1 ? "is" : "are"} not exactly a type name and stay${unmatched.length === 1 ? "s" : ""} grey.`,
  };
}

/**
 * The exact matches of `labels` for colors using the "Object types" scheme,
 * for categoryFills / resolveChartColors / previewColors; undefined for any
 * other scheme. Empty while the log's types (`logTypes`) are not loaded, so
 * nothing shows a color it doesn't have.
 */
export function typeColorsFor(
  colors: ChartColors | undefined,
  labels: string[],
  logTypes: string[] | null
): TypeColors | undefined {
  if (colors?.scheme !== "objectTypes") return undefined;
  return logTypes ? matchObjectTypes(labels, logTypes).colors : {};
}

/**
 * typeColorsFor in a chart component: loads the log's object types only
 * while the chart uses the "Object types" scheme.
 */
export function useObjectTypeChartColors(
  fileId: number | undefined,
  colors: ChartColors | undefined,
  labels: string[]
): TypeColors | undefined {
  const active = colors?.scheme === "objectTypes";
  const logTypes = useLogObjectTypes(active ? fileId : null);
  // `labels` is usually a fresh array: compare it by its contents.
  const key = labels.join("\u0000");
  return useMemo(
    () => typeColorsFor(colors, labels, logTypes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [colors?.scheme, logTypes, key]
  );
}
