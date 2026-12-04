// A dedicated Mario Gary instance must already be running. Only accept loopback MCP.
export const garyUrl = new URL(process.env.NEURO_SDK_WS_URL);
if (!["127.0.0.1", "localhost", "[::1]"].includes(garyUrl.hostname))
  throw Error("Expected local Gary");
const mcp = new URL("/mcp", garyUrl);
mcp.protocol = garyUrl.protocol === "wss:" ? "https:" : "http:";
export async function garyTool(name, args = {}, signal?: AbortSignal) {
  const r = await fetch(mcp, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await r.text();
  const msg = JSON.parse(
    text
      .split("\n")
      .find((s) => s.startsWith("data:"))
      ?.slice(5) ?? text,
  );
  if (!r.ok || msg.error || msg.result?.isError)
    throw Error("Gary MCP failed: " + name);
  return JSON.parse(msg.result.content[0].text);
}
