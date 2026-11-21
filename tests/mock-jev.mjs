// Isolated provider for the console subprocess in the protocol integration test.
import { setTimeout as sleep } from "node:timers/promises";
globalThis.fetch = async (url, options) => {
  if (url !== "https://api.typesafe.ai/v1/systemone")
    throw Error("Unexpected test request");
  const request = JSON.parse(options.body);
  if (request.state.order === "Delayed choice") {
    await sleep(1000, undefined, { signal: options.signal });
    return Response.json({ answers: { move: { choice: "wait" } } });
  }
  return new Response(null, { status: 503 });
};
