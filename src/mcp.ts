import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { z } from "zod";
import { auditHtml, auditUrl, VERSION } from "./engine.js";
import { fixHtml } from "./fix.js";
import { toMarkdown } from "./report.js";

export function buildServer(): McpServer {
  const server = new McpServer({ name: "tabstop", version: VERSION });
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

  server.registerTool("audit_url", {
    title: "Audit a URL for accessibility",
    description: "Audit a live web page for WCAG 2.2 AA issues: axe-core violations, keyboard tab order, focus visibility, headings, landmarks, labels, alt text. Returns a markdown report with score, severity, WCAG criterion, selector, and a concrete fix per issue. Set format=json for structured output.",
    inputSchema: { url: z.string().url(), format: z.enum(["markdown", "json"]).default("markdown") },
  }, async ({ url, format }) => {
    const r = await auditUrl(url);
    return text(format === "json" ? JSON.stringify(r, null, 2) : toMarkdown(r));
  });

  server.registerTool("audit_html", {
    title: "Audit an HTML string for accessibility",
    description: "Audit raw HTML (e.g. a component's rendered output or a file's contents) for WCAG 2.2 AA issues with fixes. Returns markdown or JSON.",
    inputSchema: { html: z.string(), format: z.enum(["markdown", "json"]).default("markdown") },
  }, async ({ html, format }) => {
    const r = await auditHtml(html);
    return text(format === "json" ? JSON.stringify(r, null, 2) : toMarkdown(r));
  });

  server.registerTool("keyboard_walkthrough", {
    title: "Keyboard tab-order walkthrough",
    description: "Return the exact sequence a keyboard user tabs through on a URL or HTML string, flagging positive tabindex, unnamed stops, and (in browser mode) stops with no visible focus indicator.",
    inputSchema: { url: z.string().url().optional(), html: z.string().optional() },
  }, async ({ url, html }) => {
    if (!url && !html) return text("Provide either url or html.");
    const r = url ? await auditUrl(url) : await auditHtml(html!);
    const lines = r.tabOrder.map(t => `${t.index}. ${t.selector}${t.name ? ` "${t.name}"` : " (no accessible name!)"}${t.tabindex !== null && t.tabindex > 0 ? ` tabindex=${t.tabindex} (positive — breaks order)` : ""}${t.focusVisible === false ? " — NO VISIBLE FOCUS" : ""}`);
    return text(`Tab order for ${r.target} (${r.mode} mode), ${r.tabOrder.length} stops:\n` + (lines.join("\n") || "No focusable elements."));
  });

  server.registerTool("suggest_fixes", {
    title: "Apply safe deterministic accessibility fixes",
    description: "Given HTML/JSX source, apply safe deterministic fixes (lang attribute, alt placeholders flagged TODO, label association from placeholder/name, positive-tabindex cleanup) and return the fixed source plus what changed and what still needs a human. Never invents alt text or labels.",
    inputSchema: { html: z.string() },
  }, async ({ html }) => {
    const { output, applied, todos } = fixHtml(html);
    return text(JSON.stringify({ applied, todos, fixedHtml: output }, null, 2));
  });
  return server;
}

export async function startMcp(mode: "stdio" | "http", port = parseInt(process.env.PORT || "8080")) {
  if (mode === "stdio") { await buildServer().connect(new StdioServerTransport()); return; }
  // Stateless Streamable HTTP — what ChatGPT, Perplexity, and remote connectors speak.
  const http = createServer(async (req, res) => {
    if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, name: "tabstop", version: VERSION })); return; }
    if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => transport.close());
    await buildServer().connect(transport);
    await transport.handleRequest(req, res, body);
  });
  http.listen(port, () => console.error(`tabstop MCP (Streamable HTTP) listening on :${port}/mcp`));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  startMcp(process.argv.includes("--http") ? "http" : "stdio");
}
