import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import type { ReviewReport } from "@hydra/contracts";
import { browserContexts, browserControl } from "@hydra/execution";
import { capture, readReport, formats, type Format } from "./report.js";
import { dashboard, style, app } from "./dashboard.js";

/** Check the evidence in a worker, so that a large run cannot delay the stop control. */
function check(db: string, report: ReviewReport, format: Format) {
  return new Promise<string>((resolve, reject) => {
    // The path is the same from src and dist. The tests need a build first.
    const worker = new Worker(new URL("../dist/report-worker.js", import.meta.url), {
      workerData: { db, report, format },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(Error("Report check stopped")));
  });
}

export async function monitor(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { db: { type: "string" }, report: { type: "string" }, port: { type: "string" } },
  });
  const [run] = positionals;
  const db = values.db,
    port = Number(values.port ?? 0);
  if (
    !db ||
    !run ||
    positionals.length !== 1 ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  )
    throw Error("Invalid monitor arguments");
  const snapshot = values.report ? readReport(values.report) : capture(db, run);
  if (snapshot.runId !== run) throw Error("Report run mismatch");
  const token = randomBytes(32).toString("hex");
  let host = "";
  let pending: Promise<string> | undefined;
  const server = createServer(async (req, res) => {
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    function send(status: number, body = "", type = "text/plain") {
      res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
      res.end(body);
    }
    try {
      const get = req.method === "GET",
        path = req.url;
      if (
        req.headers.host !== host ||
        (req.headers.origin !== undefined && req.headers.origin !== "http://" + host)
      )
        return send(403);
      if (get && path === "/") return send(200, dashboard, "text/html");
      if (get && path === "/style.css") return send(200, style, "text/css");
      if (get && path === "/app.js") return send(200, app, "text/javascript");
      if (req.headers.authorization !== "Bearer " + token) return send(403);
      if (req.method === "POST" && path === "/stop" && req.headers.origin === "http://" + host)
        return send(200, JSON.stringify(await browserControl("stop")), "application/json");
      if (get && path === "/contexts")
        return send(
          200,
          JSON.stringify({ ...(await browserControl("status")), contexts: browserContexts() }),
          "application/json",
        );
      if (get && path === "/report") {
        // Slow checks must not pile up. Each export starts its own check.
        pending ??= check(db, snapshot, "json").finally(() => (pending = undefined));
        return send(200, await pending, "application/json");
      }
      const fmt = formats.find((f) => path === "/export/" + f);
      if (get && fmt) {
        const body = await check(db, snapshot, fmt);
        res.setHeader("Content-Disposition", "attachment; filename=review." + fmt);
        return send(
          200,
          body,
          { json: "application/json", md: "text/markdown", html: "text/html" }[fmt],
        );
      }
      send(404);
    } catch {
      send(500, "Operation failed");
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Monitor unavailable");
  host = "127.0.0.1:" + address.port;
  return { server, url: "http://" + host + "/#" + token };
}
