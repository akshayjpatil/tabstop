/** A loopback web server for a directory, so that root-relative stylesheets and scripts load as they would on a site.
 *  Used for checkouts (the GitHub Action) and for `storybook build` output. */
import { createReadStream, realpathSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, relative, resolve, sep } from "node:path";

const TYPES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".wasm": "application/wasm" };

/** Whether a resolved path is `root` or lies within it. */
export const inside = (root: string, path: string) => { const r = relative(root, path); return r !== ".." && !r.startsWith(`..${sep}`) && resolve(root, r) === path; };

/** Serves regular files under `root`: no dotfiles, and nothing a symlink leads to outside it. */
export async function serve(root: string): Promise<{ origin: string; url(file: string): string; close(): void }> {
  const real = realpathSync(root);
  const server = http.createServer((req, res) => {
    let file: string;
    try {
      file = join(real, decodeURIComponent(new URL(req.url ?? "", "http://x").pathname));
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      file = realpathSync(file);
      // A symlink in a change must not expose files of the runner, and the page under review
      // must not read dotfiles: actions/checkout keeps the job's token in .git/config.
      if (!inside(real, file) || relative(real, file).split(sep).some(p => p.startsWith(".")) || !statSync(file).isFile()) throw new Error("not served");
    } catch { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" });
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    url: file => `${origin}/${relative(root, file).split(sep).map(encodeURIComponent).join("/")}`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
