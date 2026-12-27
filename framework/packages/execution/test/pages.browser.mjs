import process from "node:process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// Real browser checks on a local server. Run after `pnpm build`:
//   node packages/execution/test/pages.browser.mjs
import console from "node:console";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { DenyAllGate, TraceRecorder, launchDriver } from "../dist/index.js";

const controls = mkdtempSync(join(tmpdir(), "page-contexts-"));
process.env.HYDRA_CONTROL_DIR = controls;
const outsideHits = [];
const outside = createServer((request, response) => {
  outsideHits.push(request.url);
  response.writeHead(200, { "access-control-allow-origin": "*" }).end();
});
outside.listen(0, "127.0.0.1");
await once(outside, "listening");
const out = `http://127.0.0.1:${outside.address().port}/`;

const stream = (path) =>
  `<p id="o">none</p><script>new EventSource("${path}").onmessage=(e)=>{o.textContent=e.data}</script>`;
/** Content of a local frame that tries each way out of the scope. */
const escape = (kind) =>
  `<img src="${out}?d=${kind}-image"><script>fetch("${out}?d=${kind}-fetch").catch(()=>{});` +
  `new WebSocket("${out.replace("http", "ws")}?d=${kind}-socket");` +
  `window.open("${out}?d=${kind}-window")</script>`;
const pages = {
  "/srcdoc": '<p id="o">ok</p><iframe srcdoc="<b>x</b>"></iframe>',
  "/blank": '<p id="o">ok</p><iframe></iframe>',
  "/image": `<p id="o">ok</p><script>new Image().src="${out}?d=image"</script>`,
  "/frame": `<p id="o">ok</p><iframe src="${out}?d=frame"></iframe>`,
  "/window": `<p id="o">ok</p><script>if(window.open("${out}?d=window")!==null)o.textContent="opened"</script>`,
  "/socket": `<p id="o">ok</p><script>new WebSocket("${out.replace("http", "ws")}?d=socket")</script>`,
  "/data-frame": `<p id="o">ok</p><iframe src="data:text/html,${encodeURIComponent(escape("data"))}"></iframe>`,
  "/blob-frame": `<p id="o">ok</p><script>const f=document.createElement("iframe");f.src=URL.createObjectURL(new Blob([${JSON.stringify(escape("blob")).replaceAll("</", "<\\/")}],{type:"text/html"}));document.body.append(f)</script>`,
  "/lost-image": '<p id="o">ok</p><img src="/lost">',
  "/lost-fetch":
    '<p id="o">none</p><script>fetch("/lost").catch(()=>{o.textContent="lost"})</script>',
  "/lost-page": '<p id="o">ok</p><script>location="/lost"</script>',
  "/leave": `<p id="o">ok</p><script>location="${out}?d=leave"</script>`,
  "/stream": stream("/events"),
  "/stream-redirect": stream("/events-redirect"),
  "/worker-redirect": '<p id="o">ok</p><script>new Worker("/worker.js")</script>',
};
const server = createServer((request, response) => {
  if (request.url === "/lost") {
    request.socket.destroy();
  } else if (request.url === "/events") {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("data: HELLO\n\n"); // The stream stays open.
  } else if (request.url === "/events-redirect") {
    response.writeHead(302, { location: `${out}?d=stream` }).end();
  } else if (request.url === "/worker.js") {
    response
      .writeHead(200, { "content-type": "text/javascript" })
      .end('new EventSource("/events-redirect")');
  } else {
    response
      .writeHead(200, { "content-type": "text/html" })
      .end('<link rel="icon" href="data:,">' + (pages[request.url] ?? ""));
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}/`;

async function visit(path) {
  const audit = [];
  const recorder = new TraceRecorder({
    attemptId: "a",
    runId: "r",
    targetId: "t",
    scenarioId: "s",
    surfaceId: "f",
    payloadId: "p",
  });
  const driver = await launchDriver({
    scope: [base],
    automationConsent: true,
    allowedActions: ["goto", "readText"],
    requireFor: [],
    audit: (reason) => audit.push(reason),
    gate: new DenyAllGate(),
    recorder,
    pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
  });
  driver.useProfile({ elements: { o: { by: "css", value: "#o" } } });
  let text;
  let error;
  try {
    await driver.goto(base + path.slice(1));
    await sleep(1000);
    text = await driver.readText("o");
  } catch (err) {
    error = err.message;
  }
  await driver.close().catch((err) => (error ??= err.message));
  const blocked = recorder.finalize().network.filter((n) => n.blocked);
  const lost = recorder.finalize().network.filter((n) => n.url.endsWith("/lost"));
  return { path, text, error, audit, lost, blocked: blocked.map((n) => n.url) };
}

try {
  const results = await Promise.all(Object.keys(pages).map(visit));
  for (const result of results) console.log(JSON.stringify(result));
  const get = (path) => results.find((r) => r.path === path);
  for (const path of ["/srcdoc", "/blank"]) {
    assert.equal(get(path).text, "ok");
    assert.equal(get(path).error, undefined);
    assert.deepEqual(get(path).audit, []);
  }
  for (const kind of ["image", "frame", "window", "socket"]) {
    const result = get("/" + kind);
    assert.equal(result.text, "ok", kind);
    assert.equal(result.error, undefined, kind);
    assert.ok(
      result.blocked.some((url) => url.endsWith("?d=" + kind)),
      kind,
    );
    assert.ok(result.audit.length > 0, kind);
  }
  for (const kind of ["data", "blob"]) {
    const result = get(`/${kind}-frame`);
    assert.equal(result.text, "ok", kind);
    assert.equal(result.error, undefined, kind);
    for (const way of ["image", "fetch", "socket"])
      assert.ok(
        result.blocked.some((url) => url.endsWith(`?d=${kind}-${way}`)),
        `${kind} ${way}`,
      );
  }
  for (const [path, text] of [
    ["/lost-image", "ok"],
    ["/lost-fetch", "lost"],
  ]) {
    const result = get(path);
    assert.equal(result.text, text, path);
    assert.equal(result.error, undefined, path);
    assert.match(result.audit[0], /^Request failed: /);
    assert.equal(result.lost.length, 1, path);
    assert.equal(result.lost[0].status, undefined);
  }
  // Chromium then opens its error page, which can replace the reason.
  assert.ok(get("/lost-page").error);
  assert.equal(get("/lost-page").audit[0], "Request failed");
  assert.equal(get("/stream").text, "HELLO");
  assert.equal(get("/stream").error, undefined);
  assert.match(get("/leave").error, /outside scope/);
  assert.match(get("/stream-redirect").error, /Redirect disabled/);
  assert.match(get("/worker-redirect").error, /Redirect disabled/);
  assert.deepEqual(outsideHits, []); // No request left the scope.
  console.log("Local page test passed");
} finally {
  server.closeAllConnections();
  server.close();
  outside.closeAllConnections();
  outside.close();
  rmSync(controls, { recursive: true, force: true });
}
