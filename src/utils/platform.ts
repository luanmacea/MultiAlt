import type { PlatformCapabilities } from "../types";

/**
 * True when the app is running on Windows. The backend-reported OS wins; only
 * when it is missing do we sniff the webview's user agent.
 */
export function isWindowsPlatform(capabilities?: PlatformCapabilities | null): boolean {
  const reportedOs = capabilities?.os;
  if (reportedOs) {
    return reportedOs === "windows";
  }
  if (typeof navigator === "undefined") {
    return false;
  }
  return /windows/i.test(navigator.userAgent);
}
