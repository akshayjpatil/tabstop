/** The one way out for a hosted tabstop with no route of its own: an HTTP/CONNECT proxy that reaches only public addresses, and
 *  optionally the way in as well, as TCP forwarded to the server. Run it apart from the server: `node dist/egress.js`.
 *  See compose.egress.yaml. */
import net from "node:net";
import { createNetwork } from "./net.js";

const port = (name: string, value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name} must be a port number.`);
  return n;
};

try {
  const host = process.env.TABSTOP_EGRESS_HOST?.trim() || "0.0.0.0";
  const listen = port("TABSTOP_EGRESS_PORT", process.env.TABSTOP_EGRESS_PORT?.trim() || "3128");
  const forward = process.env.TABSTOP_FORWARD?.trim();
  const to = forward ? /^(\d+)=([\w.-]+):(\d+)$/.exec(forward) : null;
  if (forward && !to) throw new Error("TABSTOP_FORWARD must be listenport=host:port, such as 8080=tabstop:8080.");
  const way = to && { listen: port("TABSTOP_FORWARD", to[1]), host: to[2], port: port("TABSTOP_FORWARD", to[3]) };
  // No upstream: this is the end of the chain, whatever the environment says.
  await createNetwork().startGate({ guarded: true, host, port: listen });
  console.error(`tabstop egress proxy on ${host}:${listen}, to public addresses only`);
  if (way) {
    const server = net.createServer(client => {
      const up = net.connect({ host: way.host, port: way.port });
      client.on("error", () => up.destroy()); up.on("error", () => client.destroy());
      client.pipe(up).pipe(client);
    });
    server.on("error", e => { console.error(`tabstop: ${e.message}`); process.exit(2); });
    server.listen(way.listen, host);
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
} catch (e) {
  console.error(`tabstop: ${(e as Error).message}`);
  process.exit(2);
}
