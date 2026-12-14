import axios, { type AxiosProgressEvent } from "axios";
import { filterRequestConfig } from "@/store/filterStore";
import { xesPreviewSample } from "./xesSample";

export async function uploadFile(
  file: File,
  onUploadProgress?: (progressEvent: AxiosProgressEvent) => void,
  mapping?: FlatLogMapping,
) {
  const formData = new FormData();
  formData.append("file", file);
  if (mapping) formData.append("mapping", JSON.stringify(mapping));
  const { data } = await axios.post("/api/files/", formData, {
    _skipGlobalFilter: true,
    onUploadProgress,
  });
  return data;
}

// ---------------------------------------------------------------------------
// Case-centric ("flat") logs: XES, plain CSV and Excel, imported through a column
// mapping. See totem_lib/src/totem_lib/ocel/flat_log.py.
// ---------------------------------------------------------------------------

export type FlatLogRole =
  | "object_id"
  | "resource"
  | "activity"
  | "timestamp"
  /** When the activity ended; stored as the event attribute "end_timestamp". */
  | "end_timestamp"
  /** start / complete per row (XES lifecycle:transition); pairs become one event. */
  | "lifecycle"
  | "event_attribute"
  | "object_attribute"
  | "ignore";

export interface FlatColumnMapping {
  column: string;
  role: FlatLogRole;
  /** object_id / resource: the object type the ids belong to. */
  object_type?: string;
  /** timestamp: "auto", "unix_s", "unix_ms" or a pattern like "dd.MM.yyyy HH:mm". */
  format?: string;
  /** timestamp: IANA zone ("Europe/Berlin") for values without an offset; UTC by default. */
  timezone?: string;
  /** object_attribute: the object id column whose objects get the attribute. */
  target?: string;
}

export interface FlatLogMapping {
  columns: FlatColumnMapping[];
  delimiter?: string | null;
  /** CSV text encoding ("utf-8", "windows-1252", ...); detected when absent. */
  encoding?: string | null;
  /** Excel worksheet; the default one when absent. */
  sheet?: string | null;
}

export interface FlatLogPreviewColumn {
  name: string;
  suggestion: Omit<FlatColumnMapping, "column">;
  empty: number;
  distinct: number;
}

export interface FlatLogPreview {
  format: FlatLogFormat;
  /** "ocel_csv": an OCEL 2.0 CSV, which imports without a mapping. */
  kind: "flat" | "ocel_csv";
  columns: FlatLogPreviewColumn[];
  rows: string[][];
  delimiter: string | null;
  /** CSV only: the encoding used to read the sample (detected or chosen). */
  encoding: string | null;
  /** Excel only: the worksheet shown, and all worksheets to choose from. */
  sheet?: string | null;
  sheets?: string[];
  truncated: boolean;
  timestamp_presets: string[];
  encodings: string[];
}

export type FlatLogFormat = "xes" | "csv" | "xlsx";

/** File names that may hold a case-centric log, by format. */
export function flatLogFormat(fileName: string): FlatLogFormat | null {
  const name = fileName.toLowerCase();
  if (name.endsWith(".xes") || name.endsWith(".xes.gz")) return "xes";
  if (name.endsWith(".csv") || name.endsWith(".tsv") || name.endsWith(".txt")) return "csv";
  if (name.endsWith(".xlsx") || name.endsWith(".xlsm")) return "xlsx";
  return null;
}

/** Bytes sent for a preview: enough for the first 100 events of most logs. */
const PREVIEW_BYTES = 2 * 1024 * 1024;

/**
 * Columns, suggested roles and first rows of a flat log.
 *
 * Only the start of the file is sent, so a large log is not uploaded twice;
 * the real upload follows once the user has mapped the columns.
 */
export async function previewFlatLog(
  file: File,
  delimiter?: string | null,
  encoding?: string | null,
  sheet?: string | null,
): Promise<FlatLogPreview> {
  // XES: the first traces, wherever they start (see xesSample.ts). CSV: the
  // first bytes, since a CSV header is one line. Excel: all of it, since a
  // zip archive cannot be read in part.
  const format = flatLogFormat(file.name);
  const sample =
    format === "xes"
      ? await xesPreviewSample(file, PREVIEW_BYTES)
      : format === "xlsx"
        ? { blob: file as Blob, name: file.name, truncated: false }
        : { blob: file.slice(0, PREVIEW_BYTES), name: file.name, truncated: file.size > PREVIEW_BYTES };
  const formData = new FormData();
  formData.append("file", sample.blob, "preview");
  formData.append("filename", sample.name);
  formData.append("truncated", sample.truncated ? "true" : "false");
  if (delimiter) formData.append("delimiter", delimiter);
  if (encoding) formData.append("encoding", encoding);
  if (sheet) formData.append("sheet", sheet);
  const { data } = await axios.post("/api/files/preview/", formData, { _skipGlobalFilter: true });
  return data;
}

/** What a mapped import kept and skipped (`import_report` of the upload response). */
export interface FlatLogImportReport {
  rows: number;
  events: number;
  skipped_no_activity: number;
  skipped_no_object: number;
  skipped_bad_timestamp: number;
  bad_timestamp_example: string | null;
  timestamp_format: string;
  timezone: string;
  /** Columns stored under another name because theirs was taken (case-insensitively). */
  renamed_attributes?: Record<string, string>;
  /** XES keys missing from the previewed sample, kept as attributes under these names. */
  unlisted_attributes?: Record<string, string>;
  /** Event attribute holding end times (end timestamp or lifecycle column), else null. */
  end_attribute?: string | null;
  /** End times the timestamp format did not read; those events have no end. */
  end_unparsed?: number;
  end_unparsed_example?: string | null;
  end_before_start?: number;
  /** start/complete pairs made into one event each. */
  lifecycle_merged?: number;
  /** Starts no completion followed (the event has no end). */
  lifecycle_open_starts?: number;
  /** Rows with another transition (schedule, ...), kept as "<activity> - <transition>". */
  lifecycle_other?: number;
}

/** Another format that also reads every sample value, but differently. */
export interface TimestampAmbiguity {
  format: string;
  /** A sample value the two formats disagree on, and both readings (ISO). */
  value: string;
  as_chosen: string;
  as_other: string;
}

export interface TimestampCheck {
  /** The format the import will use; "auto" resolves to one for the column. */
  format: string;
  results: (string | null)[];
  ambiguous_with: TimestampAmbiguity[];
}

/** Parse sample values with a timestamp format, exactly as the import will. */
export async function parseTimestamps(
  values: string[],
  format: string,
  timezone?: string,
): Promise<TimestampCheck> {
  const { data } = await axios.post(
    "/api/files/parse-timestamps/",
    { values, format, timezone },
    { _skipGlobalFilter: true },
  );
  return data;
}

export interface UploadLimits {
  max_upload_bytes: number | null;
  max_projects_per_user: number | null;
  project_count: number;
}

/** Limits set by a hosted install; null means no limit. */
export async function getUploadLimits(): Promise<UploadLimits> {
  const { data } = await axios.get("/api/upload-limits/", { _skipGlobalFilter: true });
  return data;
}

export async function getUserFiles() {
  const { data } = await axios.get("/api/files/", { _skipGlobalFilter: true });
  return data;
}

/** The project an event log belongs to, as a `.totem` archive. */
export async function exportProject(fileId: string | number): Promise<Blob> {
  const { data } = await axios.get(`/api/files/${fileId}/export-project/`, {
    _skipGlobalFilter: true,
    responseType: "blob",
  });
  return data;
}

export interface ProjectImportWarning {
  code: string;
  component_name: string | null;
  detail: string;
}

export interface ProjectImportResult {
  project: { id: number; name: string; display_name: string };
  event_log: number | null;
  /** The restored event log, shaped like `/api/files/` returns one. */
  file: Record<string, unknown> | null;
  warnings: ProjectImportWarning[];
}

/**
 * Create a whole project from a `.totem` archive. Always creates a new
 * project; it never merges into an existing one.
 */
export async function importProject(
  file: File,
  onUploadProgress?: (progressEvent: AxiosProgressEvent) => void
): Promise<ProjectImportResult> {
  const formData = new FormData();
  formData.append("file", file);
  const { data } = await axios.post("/api/files/import-project/", formData, {
    _skipGlobalFilter: true,
    onUploadProgress,
  });
  return data;
}

/** An example project shipped with the tool (backend/api/examples.py). */
export interface ExampleProject {
  id: string;
  name: string;
  description: string;
}

/** The example projects for the start page's Examples tab. */
export async function getExampleProjects(): Promise<ExampleProject[]> {
  const { data } = await axios.get("/api/files/examples/", { _skipGlobalFilter: true });
  return data;
}

/**
 * Open an example: the user's private copy of it, made on the first open and
 * reused after that. Answers with the event log, shaped like the project
 * list's rows, with `example_id` set.
 */
export async function openExampleProject(exampleId: string) {
  const { data } = await axios.post(
    `/api/files/examples/${encodeURIComponent(exampleId)}/open/`,
    {},
    { _skipGlobalFilter: true }
  );
  return data.file;
}

/** Add an example copy to the user's projects under `name`. */
export async function adoptExampleProject(fileId: string | number, name: string) {
  const { data } = await axios.post(
    `/api/files/${fileId}/adopt/`,
    { name },
    { _skipGlobalFilter: true }
  );
  return data;
}

/** Rename the project an event log belongs to (its switcher label). */
export async function renameProject(fileId: string | number, name: string) {
  const { data } = await axios.patch(
    `/api/files/${fileId}/rename/`,
    { name },
    { _skipGlobalFilter: true }
  );
  return data;
}

/** Delete a project: its event log, dashboards, assets and uploaded files. */
export async function deleteProject(fileId: string | number) {
  await axios.delete(`/api/files/${fileId}/`, { _skipGlobalFilter: true });
}

export async function processFile(
  fileId: string | number,
  filterEnabled = true,
  localFilterParams?: Record<string, string>,
) {
  // Honors the active global filter (the interceptor appends its params),
  // so the shown event count matches the rest of the tool.
  const { data } = await axios.get(
    `/api/files/${fileId}/NoE/`,
    filterRequestConfig(localFilterParams, filterEnabled),
  );
  return data;
}

// Execute a SQL query on OCEL data.
// Goes through the shared axios instance so it honours API_BASE_URL (hosted
// builds), the token-refresh interceptor and the global-filter params, instead
// of a raw fetch against a hardcoded http://localhost:8000.
export async function executeQuery(fileId: string | number, query: string) {
  try {
    const { data } = await axios.post(`/api/files/${fileId}/execute_query/`, { query });
    return data as { data: Record<string, unknown>[]; columns: string[] };
  } catch (err) {
    let message: string | undefined;
    if (axios.isAxiosError<{ error?: string }>(err)) {
      message =
        err.response?.data?.error ||
        (err.response ? `Query execution failed: ${err.response.status} ${err.response.statusText}` : err.message);
    }
    throw new Error(message || "Query execution failed");
  }
}
