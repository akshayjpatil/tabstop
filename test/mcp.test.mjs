import { test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";

function rpc(proc, msg) {
  return new Promise(resolve => {
    let buf = "";
    const onData = d => { buf += d;
      for (const line of buf.split("\n")) { if (!line.trim()) continue;
        try { const j = JSON.parse(line); if (j.id === msg.id) { proc.stdout.off("data", onData); resolve(j); } } catch {} } };
    proc.stdout.on("data", onData);
    proc.stdin.write(JSON.stringify(msg) + "\n");
  });
}

test("MCP server initializes, lists tools, and audits HTML", async () => {
  const proc = spawn("node", ["dist/cli.js", "mcp"], { cwd: new URL("..", import.meta.url).pathname });
  try {
    const init = await rpc(proc, { jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    assert.equal(init.result.serverInfo.name, "tabstop");
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc(proc, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const names = list.result.tools.map(t => t.name).sort();
    assert.deepEqual(names, ["audit_html", "audit_url", "keyboard_walkthrough", "suggest_fixes"]);
    const call = await rpc(proc, { jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "audit_html", arguments: { html: "<html><body><img src='x.png'></body></html>" } } });
    assert.match(call.result.content[0].text, /image-alt|Score/);
  } finally { proc.kill(); }
});
