/** Shared by the tests that start a real browser. */
// Chromium refuses to run as root with its sandbox on, which is how many containers run tests. The pages
// here are the repository's own, so opt out there. Everywhere else the tests use the sandbox, as users do.
if (process.getuid?.() === 0) process.env.TABSTOP_NO_SANDBOX ??= "1";

/** Why the browser tests should be skipped. When a Chromium was named, not starting is a failure, never a skip. */
export function skipReason(error) {
  if (error.code !== "BROWSER_UNAVAILABLE" || process.env.TABSTOP_CHROMIUM_PATH) throw error;
  return `no browser available: ${error.message}`;
}
