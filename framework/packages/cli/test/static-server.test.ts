import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it } from "vitest";
import { serveDir, type StaticServer } from "../src/static-server.js";

let root: string;
let server: StaticServer | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hydra-serve-"));
  mkdirSync(join(root, "app", "sub"), { recursive: true });
  mkdirSync(join(root, "app-private"));
  writeFileSync(join(root, "app", "index.html"), "home");
  writeFileSync(join(root, "app", "sub", "index.html"), "sub");
  writeFileSync(join(root, "app-private", "x.txt"), "private");
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** Send the exact path. A normal client corrects a malformed one. */
async function get(path: string) {
  const socket = connect(server!.port, "127.0.0.1");
  socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
  let text = "";
  socket.on("data", (chunk) => (text += chunk));
  await once(socket, "close");
  return { status: Number(text.split(" ")[1]), text };
}

async function freePort() {
  const { createServer } = await import("node:net");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as { port: number };
  probe.close();
  await once(probe, "close");
  return port;
}

it.each(["absolute", "./relative", "trailing/"])("serves files from a %s folder", async (kind) => {
  const app = join(root, "app");
  const dir =
    kind === "absolute" ? app : kind === "trailing/" ? app + "/" : "./" + relative(".", app);
  server = await serveDir(dir, await freePort());
  expect((await get("/?a=1")).text).toContain("home");
  expect((await get("/sub")).text).toContain("sub");
  expect((await get("/none")).status).toBe(404);
});

it("stays alive after a malformed address and refuses other folders", async () => {
  server = await serveDir(join(root, "app"), await freePort());
  expect((await get("/%zz")).status).toBe(400);
  for (const path of [
    "/../app-private/x.txt",
    "/%2e%2e/app-private/x.txt",
    "/..%2fapp-private/x.txt",
  ]) {
    const reply = await get(path);
    expect(reply.status, path).toBe(403);
    expect(reply.text).not.toContain("private");
  }
  expect((await get("/")).status).toBe(200);
});
