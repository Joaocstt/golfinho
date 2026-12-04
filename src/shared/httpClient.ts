export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export interface HttpRequestInput {
  id: string;
  projectId: string;
  method: (typeof HTTP_METHODS)[number];
  url: string;
  headers: { name: string; value: string }[];
  body: string;
  timeoutMs: number;
}
export interface HttpResult {
  status: number;
  statusText: string;
  headers: { name: string; value: string }[];
  body: string;
  durationMs: number;
  size: number;
  binary: boolean;
}
export interface HttpHistoryEntry {
  id: string;
  projectId: string;
  method: HttpRequestInput["method"];
  url: string;
  status: number;
  durationMs: number;
  createdAt: string;
}
export interface HttpDiscoveredEndpoint {
  name: string;
  method: HttpRequestInput["method"];
  path: string;
  group: string;
  source: string;
}
export interface HttpDiscoveredCollection {
  name: string;
  updatedAt: string;
  endpoints: HttpDiscoveredEndpoint[];
  basis?: "source" | "openapi" | "codex";
}
