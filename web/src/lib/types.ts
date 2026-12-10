export type DocumentRow = {
  id: string;
  title: string;
  updated_at: string;
  current_version: number | null;
  filename: string | null;
  page_count: number | null;
  paginated: boolean | null;
  warning: string | null;
  chunk_count: number | null;
  latest_version: number;
  latest_status: "processing" | "ready" | "failed";
  latest_error: string | null;
  latest_filename: string;
};
