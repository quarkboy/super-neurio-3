import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { garyTool, garyUrl } from "./gary-mcp.ts";
import { pipeOrders } from "../service/pipe-motor.ts";
import { CourseGoalContext, numberedCourseMenu } from "./gary-course-menu.ts";

export async function directWithGary(
  demo,
  takeTurn,
  {
    orders = pipeOrders,
    maxTurns = 6,
    expectedEngine = "openRouter",
    aim = "Your aim is to get Mario beyond pipe P1 alive.",
    attemptLimit = undefined,
  } = {},
) {
  const engine = await garyTool("list_engines");
  if (
    engine.busy ||
    engine.muted ||
    engine.autoAct ||
    engine.active !== expectedEngine ||
    (await garyTool("list_games")).games.length
  )
    throw Error(
      "The Mario Gary profile must be idle, unmuted and on "+expectedEngine+" with auto-act off.",
    );
  const game = "Mario One Move",
    ws = new WebSocket(garyUrl, { perMessageDeflate: false });
  const goalContext = new CourseGoalContext();
  const send = (command, data?, flushed?) => {
    const payload = JSON.stringify({ command, game, ...(data ? { data } : {}) });
    goalContext.account(payload);
    ws.send(payload, flushed);
  };
  const receipts = new Map();
  let pending;
  const fail = (e) => pending?.reject(e);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Gary connection timed out")),
        10000,
      );
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(Error("Gary connection failed"));
      };
    });
    ws.onclose = () => fail(Error("Gary disconnected"));
    ws.onerror = () => fail(Error("Gary SDK connection failed"));
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.command !== "action") return;
      goalContext.account(String(data));
      const { id, name, data: args } = msg.data;
      if (receipts.has(id)) {
        send("action/result", receipts.get(id));
        return;
      }
      if (pending?.id === id) return;
      let order, plan;
      try {
        const parsed = JSON.parse(args);
        order = parsed.order;
        if (!pending?.numbered && typeof parsed.plan === "string") {
          plan = parsed.plan.trim().slice(0, 180);
        }
      } catch {}
      if (
        !pending ||
        pending.id ||
        name !== pending.name ||
        (pending.numbered && !Number.isInteger(order)) ||
        !Object.hasOwn(pending.orders, order)
      ) {
        send("action/result", {
          id,
          success: false,
          message: "Choose one maneuver for the current observation.",
        });
        return;
      }
      pending.id = id;
      pending.resolve({ id, order, plan });
    };
    send("startup");
    await delay(350);
    await demo.ready?.();
    let registered;
    for (let i = 0; i < maxTurns && !demo.finished; i++) {
      const view = await demo.view(),
        name = "maneuver_t" + view.turn;
      const menu = view.byId && view.screenGoal ? numberedCourseMenu(view, attemptLimit) : null;
      if (menu) view.garyMenu = menu;
      const available = menu?.orders ?? view.orders ?? orders;
      const rules = Object.entries(available)
        .map(([key, value]) => key + " — " + value)
        .join("\n");
      const updates = menu ? goalContext.updates(menu) : [];
      for (const message of updates) send("context", {message, silent:true});
      const prompt = menu ? [menu.observation, !view.shortContext && demo.history.at(-1)?.outcome,
        rules].filter(Boolean).join("\n")
        : view.shortContext ? [view.shortContext,demo.plan,rules].filter(Boolean).join("\n") : [
        (view.aim ?? aim) +
          " Choose one maneuver. The game pauses for each decision.",
        demo.plan ? "Your current plan: " + demo.plan : null,
        view.scene,
        view.alert,
        view.courseContext,
        demo.history.length
          ? "Last result: " + demo.history.at(-1).outcome
          : null,
        rules,
      ]
        .filter(Boolean)
        .join("\n");
      const compact=Boolean(view.shortContext);
      const register = (actionName, ids) => send("actions/register", {
        actions: [
          {
            name: actionName,
            description: compact ? "Choose a move." : "Order exactly one Mario maneuver.",
            schema: {
              type: "object",
              properties: {
                order: { type: menu ? "integer" : "string", enum: menu ? ids.map(Number) : ids,
                  ...(compact?{}:{description: "Choose exactly one move from this paused observation."}) },
                ...(!menu && {plan: {
                  type: "string",
                  description:
                    compact ? "Optional next goal." : "Optional short note to remember your current multi-step goal across turns (e.g. backtracking for a shell to break a brick wall).",
                }}),
              },
              required: ["order"],
              additionalProperties: false,
            },
          },
        ],
      });
      const ids = Object.keys(available);
      const prepared = registered?.name === name && registered.ids.length === ids.length &&
        ids.every((id, i) => id === registered.ids[i]);
      if (!prepared) {
        if (registered) send("actions/unregister", { action_names: [registered.name] });
        register(name, ids);
      }
      registered = null;
      let timer;
      try {
        const reply = new Promise((resolve, reject) => {
          pending = { name, orders: available, numbered: Boolean(menu), resolve, reject };
          timer = setTimeout(
            () => reject(Error("Gary response timed out")),
            120000,
          );
        });
        const started = performance.now();
        let flushedMs;
        send("actions/force", {
          action_names: [name],
          query: "What is your next move?",
          state: prompt,
          ephemeral_context: true,
          priority: view.alert ? "high" : "medium",
        }, (error) => {
          if (error) fail(Error("Gary SDK connection failed"));
          else if (view.pauseStart != null) flushedMs = performance.now() - view.pauseStart;
        });
        const menuWallMs=view.pauseStart==null?undefined:performance.now()-view.pauseStart;
        // Gary records Date.now(). Anchor the local monotonic interval to the
        // wall clock at this send, including clock corrections since startup.
        const pauseEpochMs=view.pauseStart==null?undefined:Date.now()-menuWallMs;
        const clockAdjustmentMs=view.pauseStart==null?undefined:pauseEpochMs-(performance.timeOrigin+view.pauseStart);
        demo.sent?.(view,menuWallMs);
        const { order: selected, id, plan } = await reply;
        const order = menu ? menu.ids[Number(selected) - 1] : selected;
        if (plan !== undefined) demo.plan = plan;
        const elapsedMs = Math.round(performance.now() - started);
        // The accepted turn is no longer selectable. Retire it during playback
        // so Gary has only the new registration and force to handle at the pause.
        if (view.pauseStart != null) {
          send("actions/unregister", { action_names: [name] });
          const forecast = demo.expectedOrders?.(order);
          if (forecast?.length && i + 1 < maxTurns) {
            registered = {name: "maneuver_t" + (view.turn + 1),
              ids: menu ? forecast.map((_, j) => String(j + 1)) : forecast};
            register(registered.name, registered.ids);
          }
        }
        const result = await takeTurn(order, view, {
          elapsedMs,
          ...(menuWallMs!==undefined && {menuWallMs,pauseEpochMs,flushedMs,clockAdjustmentMs,preparedRegistration: prepared}),
          prompt,
          ...(menu && {selectedNumber: Number(selected), menuIds: menu.ids, numberedOrders: menu.orders,
            levelGoal: menu.levelGoal, roomGoal: menu.roomGoal, shortGoal: view.shortGoal,
            contextMessages: updates, suggestedNumber: menu.suggested, numberedHint: menu.hint}),
          ...(plan !== undefined ? { plan } : {}),
        });
        if (result.respawned) demo.plan = "";
        const receipt = {
          id,
          success: true,
          message: result.outcome + " after " + result.frames + " frames.",
        };
        receipts.set(id, receipt);
        send("action/result", receipt);
        if (view.pauseStart == null)
          send("actions/unregister", { action_names: [name] });
      } finally {
        clearTimeout(timer);
        pending = null;
      }
    }
    await delay(150);
  } finally {
    ws.close();
  }
}
