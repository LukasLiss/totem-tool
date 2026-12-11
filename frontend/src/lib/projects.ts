import type { ProjectFile } from "@/components/useProjectActions";

/**
 * The event log's file name as uploaded, for display: Django's storage adds a
 * random 7-character suffix ("03_hiring_WwPUKY7.duckdb") when a file of that
 * name already exists; it is left out here ("03_hiring.duckdb"). Only exactly
 * that pattern, right before the extension; the stored file is unchanged.
 */
export const fileName = (file: { file?: string }) =>
  (file.file?.split("/").pop() ?? "").replace(/_([A-Za-z0-9]{7})(?=\.[^.]+$)/, (part, suffix: string) =>
    isStorageSuffix(suffix) ? "" : part,
  );

/**
 * Django's random suffixes mix cases and digits ("WwPUKY7"); real words
 * rarely do. So a 7-character part that is all lowercase ("example"), all
 * uppercase, all digits or a capitalized word ("Project") is kept.
 */
const isStorageSuffix = (part: string) =>
  !/^[a-z]+$/.test(part) && !/^[A-Z]+$/.test(part) && !/^\d+$/.test(part) && !/^[A-Z][a-z]+$/.test(part);

/** What the user named the project, falling back to the event log's (cleaned) file name. */
export const projectLabel = (file: { display_name?: unknown; file?: string } | null | undefined) =>
  (typeof file?.display_name === "string" && file.display_name) || (file ? fileName(file) : "") || "Untitled project";

/** Newest upload first; ones without a date last. */
export const byUploadDesc = (a: ProjectFile, b: ProjectFile) => {
  const time = (f: ProjectFile) => (typeof f.uploaded_at === "string" ? Date.parse(f.uploaded_at) || 0 : 0);
  return time(b) - time(a);
};
