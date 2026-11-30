export function neuroBridge(url, accept, current, status) {
  let socket,
    retry,
    active = false;
  function send(command, data?) {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(
        JSON.stringify({ command, game: "Super Mario Bros. 3", data }),
      );
  }
  const context = (message, silent = false) =>
    send("context", { message, silent });
  function connect() {
    if (!active || !url) return;
    status("Connecting");
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      status("Invalid endpoint");
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      send("startup");
      send("actions/register", {
        actions: [
          {
            name: "give_order",
            description:
              "Tell Mario what you want him to do. A new order replaces the last one.",
            schema: {
              type: "object",
              properties: { instruction: { type: "string" } },
              required: ["instruction"],
            },
          },
        ],
      });
      status("Connected");
      context(current());
    };
    const seen = new Map();
    ws.onmessage = (e) => {
      if (socket !== ws) return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.command !== "action" || typeof msg.data?.id !== "string") return;
      const { id, name, data } = msg.data;
      if (seen.has(id)) {
        send("action/result", seen.get(id));
        return;
      }
      let result;
      try {
        if (name !== "give_order") throw Error("Unknown action.");
        accept(JSON.parse(data).instruction, "Neuro");
        result = { id, success: true, message: "Order accepted." };
      } catch (e) {
        result = { id, success: false, message: e.message };
      }
      seen.set(id, result);
      if (seen.size > 256) seen.delete(seen.keys().next().value);
      send("action/result", result);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (socket !== ws) return;
      status("Disconnected");
      if (active) retry = setTimeout(connect, 2000);
    };
  }
  return {
    context,
    start() {
      active = true;
      connect();
    },
    stop() {
      active = false;
      clearTimeout(retry);
      const ws = socket;
      socket = null;
      ws?.close();
      status(url ? "Disconnected" : "Unconfigured");
    },
  };
}

export const moveInstructions =
  "Which next controller move best follows the quoted order given Mario's current state? Pick complete only with observed evidence the wish has already happened. In terrain rows the player starts at column 2, row 2; # is solid, = a platform, . passable, ? unknown. For floorGap, leftDx and rightDx are signed pixels from Mario's center to the two banks (positive is right). leftY and rightY increase downward. Velocities vx and vy are in pixels per emulated frame. Positive vx is right; positive vy is down.";

export const padQuestions = {
  direction: { type: "choice", instructions: "Which directional input do you hold this turn to carry out the order?",
    criteria: { left: "Run left", neutral: "Release horizontal controls", right: "Run right" } },
  jump: { type: "choice", instructions: "Which A-button input do you combine with the direction this turn? Mario can take off on the ground and steer in the air.",
    criteria: { release: "Leave A released", tap: "Short jumps on each landing",
      hold: "Full height jumps on each landing", delay: "Leave A released for 15 frames, then full height jumps on landings" } },
};

export async function jevRequest(state, questions, signal, screenJpeg?: Buffer) {
  const screenRef = screenJpeg && crypto.randomUUID();
  const res = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + process.env.TYPESAFE_API_KEY,
      ...(screenRef && { "TypeSafe-Danger-Zone-Images": "true" }),
    },
    body: JSON.stringify({
      model: process.env.JEV_MODEL || "jev-1.14.0",
      state: screenRef ? { ...state, screen: screenRef } : state,
      ...(screenRef && { assets: { [screenRef]: {
        type: "image", format: "jpg", data_base64: screenJpeg.toString("base64"),
      } } }),
      questions,
    }),
  });
  if (!res.ok) throw Error("Jev returned HTTP " + res.status);
  return res.json();
}

export async function jevChoice(state, options, signal, onResponse?, questions?, screenJpeg?: Buffer) {
  const body = await jevRequest(state, questions ?? {
    move: { type: "choice", instructions: moveInstructions, criteria: options },
  }, signal, screenJpeg);
  if (questions) {
    const answers = Object.fromEntries(Object.entries(questions).map(([key, q]) => {
      const selected = body.answers?.[key]?.choice;
      if (!Object.hasOwn(q.criteria, selected)) throw Error("Jev returned an unknown " + key);
      return [key, selected];
    }));
    onResponse?.({ model: body.model, usage: body.usage, answers: body.answers });
    return answers.direction + "_" + answers.jump;
  }
  onResponse?.({
    model: body.model,
    usage: body.usage,
    confidence: body.answers?.move?.confidence,
  });
  const answer = body.answers?.move?.choice;
  if (!Object.hasOwn(options, answer))
    throw Error("Jev returned an unknown move.");
  return answer;
}
