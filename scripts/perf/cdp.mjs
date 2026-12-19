// Minimal Chrome DevTools Protocol client over Node's built-in WebSocket (Node >= 20.19 with --experimental-websocket).
export async function connectCdp(port, { timeoutMs = 15000 } = {}) {
  const start = Date.now();
  let target = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch {
      // port not ready yet
    }
    await sleep(20);
  }
  if (!target) throw new Error(`CDP page target not found on port ${port}`);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error(`CDP websocket error: ${e.message ?? e}`));
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  async function evaluate(expression, { awaitPromise = true } = {}) {
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const res = await send("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise,
          userGesture: true,
        });
        if (res.exceptionDetails) {
          throw new Error(`evaluate failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
        }
        return res.result?.value;
      } catch (e) {
        if (/Execution context was destroyed|Cannot find context|Target closed/i.test(e.message)) {
          await sleep(100);
          continue;
        }
        throw e;
      }
    }
    throw new Error("evaluate failed after retries");
  }

  async function waitFor(predicateExpr, { timeoutMs: waitMs = 30000, intervalMs = 25, label = "condition" } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      try {
        if (await evaluate(`!!(${predicateExpr})`)) return Date.now() - t0;
      } catch {
        // page navigating / context rebuilding
      }
      await sleep(intervalMs);
    }
    throw new Error(`timeout waiting for ${label}`);
  }

  return { send, evaluate, waitFor, close: () => ws.close(), target };
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
