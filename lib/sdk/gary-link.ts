// One connection to Gary (the Neuro SDK) for a whole campaign, following the
// SDK's integration best practices:
// - `startup` once; after a reconnect, `startup` and the current actions again at once.
// - The registered actions change only when the game moves between the world
//   map and a stage (setActions), never from one decision to the next.
// - Actions are listened for at all times, whether or not a force is out, and
//   every action gets a result, including ones that are unknown or untimely.
// - One force at a time.
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

export type Action = { name: string; description: string; schema?: Record<string, unknown> };
export type Incoming = { id: string; name: string; args: Record<string, unknown> };
export type Force = { query: string; state: string; ephemeral?: boolean; priority?: "low" | "medium" | "high" | "critical"; silent?: boolean };

export async function openGaryLink({ url = undefined as string | URL | undefined, game = "Mario One Move", timeoutMs = 120000 } = {}) {
  url ??= (await import("./gary-mcp.ts")).garyUrl;
  let ws: WebSocket | null = null,
    actions: Action[] = [],
    closed = false;
  const queue: Incoming[] = [];
  let wake: (() => void) | null = null,
    fail: ((error: Error) => void) | null = null;
  const send = (command: string, data?) => ws!.send(JSON.stringify({ command, game, ...(data ? { data } : {}) }));

  async function connect() {
    const socket = new WebSocket(url!, { perMessageDeflate: false });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Gary connection timed out")), 10000);
      socket.onopen = () => (clearTimeout(timer), resolve());
      socket.onerror = () => (clearTimeout(timer), reject(Error("Gary connection failed")));
    });
    socket.onmessage = ({ data }) => {
      let msg: any;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.command !== "action" || !msg.data?.id) return;
      // What Gary sends is not guaranteed to match the schema, or to be JSON at all.
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(msg.data.data || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
      } catch {}
      queue.push({ id: msg.data.id, name: String(msg.data.name), args });
      wake?.();
    };
    socket.onclose = () => {
      if (ws === socket) ws = null;
      fail?.(Error("Gary disconnected"));
    };
    socket.onerror = () => fail?.(Error("Gary SDK connection failed"));
    ws = socket;
    send("startup");
    await delay(350);
    if (actions.length) send("actions/register", { actions });
  }
  const ready = async () => {
    if (closed) throw Error("Gary link is closed");
    if (!ws || ws.readyState !== WebSocket.OPEN) await connect();
  };
  await ready();

  return {
    /** The actions for the part of the game now beginning. Call only on arriving at the map or entering a stage. */
    async setActions(next: Action[]) {
      await ready();
      const gone = actions.filter((a) => !next.some((n) => n.name === a.name)).map((a) => a.name);
      if (gone.length) send("actions/unregister", { action_names: gone });
      const added = next.filter((n) => !actions.some((a) => a.name === n.name));
      if (added.length) send("actions/register", { actions: added });
      actions = next;
    },
    async context(message: string, silent = true) {
      await ready();
      send("context", { message, silent });
    },
    async force({ query, state, ephemeral = false, priority = "low", silent = false }: Force, names = actions.map((a) => a.name)) {
      await ready();
      send("actions/force", { action_names: names, query, state, ephemeral_context: ephemeral, priority, silent });
    },
    /**
     * The next action Gary sends. Rejects if he disconnects or takes too long.
     * With `giveUp`, resolves null instead if that promise settles first.
     */
    async next(giveUp?: Promise<unknown>): Promise<Incoming | null> {
      await ready();
      if (!queue.length)
        await new Promise<void>((resolve, reject) => {
          // Only this wait may be ended by its own handlers: the same giveUp
          // promise can be passed to several waits, and one left over from an
          // earlier wait must not disarm a later one.
          let waiting = true;
          giveUp?.then(() => waiting && finish(resolve), () => {});
          const timer = setTimeout(() => waiting && finish(() => reject(Error("Gary response timed out"))), timeoutMs);
          const finish = (settle: () => void) => {
            waiting = false;
            clearTimeout(timer);
            wake = fail = null;
            settle();
          };
          wake = () => finish(resolve);
          fail = (error) => finish(() => reject(error));
        });
      return queue.shift() ?? null;
    },
    /** Answer an action. Send it as soon as the action is known to be valid, before the game acts on it. */
    result(id: string, success: boolean, message = "") {
      if (ws?.readyState === WebSocket.OPEN) send("action/result", { id, success, ...(message && { message }) });
    },
    /** An action Gary has already sent, if there is one, without waiting. */
    take(): Incoming | null {
      return queue.shift() ?? null;
    },
    /** Answers anything Gary sent while no decision was open. */
    refuseQueued(message: string) {
      for (const action of queue.splice(0)) this.result(action.id, false, message);
    },
    close() {
      closed = true;
      // Whoever is waiting for Gary's next action stops waiting.
      fail?.(Error("Gary link is closed"));
      const socket = ws;
      ws = null;
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    },
  };
}
export type GaryLink = Awaited<ReturnType<typeof openGaryLink>>;

/** Runs `turn`, starting it again after a dropped connection (the link reconnects by itself). */
export async function withReconnect<T>(turn: () => Promise<T>, retries = 3): Promise<T> {
  for (let failures = 0; ; ) {
    try {
      return await turn();
    } catch (error) {
      if (!/^Gary (response timed out|disconnected|SDK connection failed|connection timed out|connection failed)$/.test(error.message) ||
          ++failures > retries) throw error;
      console.log("Gary connection interrupted. Game paused while reconnecting.");
      await delay(1500);
    }
  }
}
