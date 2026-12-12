import { getApiBaseUrl } from "./api-base";
import { isDemoMode } from "./demo-mode";

export function jobVariantImageUrl(jobId: number | string, variant: "a" | "b"): string {
  if (isDemoMode()) return "";
  return `${getApiBaseUrl()}/jobs/${jobId}/images/${variant}`;
}
