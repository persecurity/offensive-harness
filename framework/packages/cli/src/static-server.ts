import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, resolve as absolute, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export interface StaticServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * Serve a directory over HTTP on 127.0.0.1. Path traversal outside the root is
 * refused. Used to host the local sample app for a run.
 */
export function serveDir(dir: string, port: number): Promise<StaticServer> {
  const root = absolute(dir);
  const server: Server = createServer((req, res) => {
    let filePath: string;
    try {
      filePath = join(root, decodeURIComponent((req.url ?? "/").split("?")[0]!));
    } catch {
      res.writeHead(400).end("bad request"); // The tested page can request a malformed address.
      return;
    }
    if (filePath !== root && !filePath.startsWith(root.endsWith(sep) ? root : root + sep)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    if (existsSync(filePath) && statSync(filePath).isDirectory())
      filePath = join(filePath, "index.html");
    if (!existsSync(filePath)) {
      res.writeHead(404).end("not found");
      return;
    }
    const type = TYPES[extname(filePath)] ?? "application/octet-stream";
    const file = createReadStream(filePath);
    file.once("open", () => {
      res.writeHead(200, { "content-type": type });
      file.pipe(res);
    });
    file.once("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end("cannot read file");
    });
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${port}/`,
        port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
