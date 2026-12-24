// Tiny Chrome DevTools Protocol helper for the WebView2 debug port.
// Usage:
//   node scripts/cdp.mjs eval "document.body.innerText"
//   node scripts/cdp.mjs reload
import process from "node:process";

const PORT = process.env.CDP_PORT || "9222";
const mode = process.argv[2] || "eval";
const arg = process.argv.slice(3).join(" ");

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) {
  console.error("no page target");
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
    return;
  }
  if (mode !== "eval") {
    if (msg.method === "Runtime.consoleAPICalled") {
      console.log("[console." + msg.params.type + "]", msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
    } else if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      console.log("[exception]", d.text, d.exception?.description || d.exception?.value || "");
    } else if (msg.method === "Log.entryAdded") {
      console.log("[log." + msg.params.entry.level + "]", msg.params.entry.text, msg.params.entry.url || "");
    }
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve);
  ws.addEventListener("error", reject);
});
try {
  if (mode === "eval") {
    const res = await send("Runtime.evaluate", {
      expression: arg || "document.title",
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      console.error("EXCEPTION", res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      process.exitCode = 2;
    } else {
      const v = res.result?.value;
      console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
    }
  } else if (mode === "click" || mode === "dblclick") {
    const [x, y] = arg.split(/\s+/).map(Number);
    const count = mode === "dblclick" ? 2 : 1;
    for (let i = 1; i <= count; i++) {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: i, buttons: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: i, buttons: 0 });
      await new Promise((r) => setTimeout(r, 60));
    }
    console.log("ok", mode, x, y);
  } else if (mode === "drag") {
    const [x1, y1, x2, y2] = arg.split(/\s+/).map(Number);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", clickCount: 1, buttons: 1 });
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const x = x1 + ((x2 - x1) * i) / steps;
      const y = y1 + ((y2 - y1) * i) / steps;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
      await new Promise((r) => setTimeout(r, 25));
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", clickCount: 1, buttons: 0 });
    console.log("ok drag", x1, y1, x2, y2);
  } else if (mode === "key") {
    const map = { Enter: 13, Escape: 27, Delete: 46, Tab: 9, " ": 32, ArrowDown: 40, ArrowUp: 38 };
    const key = arg;
    const code = key === " " ? "Space" : key;
    const vk = map[key] || key.toUpperCase().charCodeAt(0);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    console.log("ok key", key);
  } else if (mode === "keys") {
    // e.g. keys "ctrl+z" or "ctrl+shift+o"
    const parts = arg.split("+");
    const key = parts.pop();
    const modifiers = parts.reduce((acc, p) => acc | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[p] ?? 0), 0);
    const vk = key.length === 1 ? key.toUpperCase().charCodeAt(0) : ({ Enter: 13, Escape: 27, Delete: 46 }[key] ?? 0);
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    console.log("ok keys", arg);
  } else if (mode === "inserttext") {
    await send("Input.insertText", { text: arg });
    console.log("ok inserted");
  } else if (mode === "watch") {
    await send("Runtime.enable");
    await send("Log.enable");
    const res = await send("Runtime.evaluate", {
      expression: arg,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    console.log("EVAL", JSON.stringify(res.result?.value ?? null));
    await new Promise((r) => setTimeout(r, Number(process.env.CDP_WAIT || 1500)));
  } else if (mode === "reload") {
    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.enable");
    await send("Page.reload", { ignoreCache: true });
    await new Promise((r) => setTimeout(r, Number(process.env.CDP_WAIT || 4500)));
    const res = await send("Runtime.evaluate", {
      expression: "JSON.stringify({title:document.title, root:(document.getElementById('root')?.innerText||'').slice(0,800), html:(document.getElementById('root')?.innerHTML||'').slice(0,300)})",
      returnByValue: true,
    });
    console.log("STATE", res.result?.value);
  }
} finally {
  ws.close();
}
