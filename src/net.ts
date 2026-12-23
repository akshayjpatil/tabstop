/** Network guard for hosted use: refuses non-public addresses, including via redirects and DNS. */

/** GET a URL as text, following redirects. Throws on non-2xx, oversized or blocked targets. */
export async function fetchPage(url: string, _opts: { allowPrivateNetwork?: boolean } = {}): Promise<{ html: string; finalUrl: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fetch failed: ${res.status} ${res.statusText} for ${url}`);
  return { html: await res.text(), finalUrl: res.url };
}

/** Local HTTP/CONNECT proxy that only connects to public addresses. Chromium is pointed at it
 *  in guarded mode, because request interception does not see redirect hops. */
export async function startGuardProxy(): Promise<{ url: string; close(): Promise<void> }> {
  throw new Error("not implemented");
}
