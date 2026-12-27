// Real browser check of the login settings on a local server. Run after `pnpm build`:
//   node packages/cli/test/login.browser.mjs
import process from "node:process";
import console from "node:console";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runCommand } from "../dist/index.js";

const root = mkdtempSync(join(tmpdir(), "hydra-login-"));
process.env.HYDRA_CONTROL_DIR = join(root, "control");
process.env.HYDRA_LOGIN_PASS = "pass-hunter2";
const SESSION = "session=open-hunter2";

const login = `<input id="user"><input id="pass" type="password"><button id="login">Log in</button>
<script>document.getElementById("login").onclick=async()=>{
 await fetch("/login",{method:"POST",body:user.value+":"+pass.value});location.reload();}</script>`;
const form = `<textarea id="body"></textarea><button id="send">Send</button><p id="reply" hidden></p>
<script>send.onclick=()=>{reply.textContent="Private area: "+body.value;reply.hidden=false}</script>`;

const server = createServer(async (request, response) => {
  if (request.url === "/login") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const ok = body === "alice:" + process.env.HYDRA_LOGIN_PASS;
    return response.writeHead(ok ? 200 : 403, ok ? { "set-cookie": SESSION } : {}).end();
  }
  const open = request.headers.cookie === SESSION;
  response
    .writeHead(200, { "content-type": "text/html" })
    .end('<link rel="icon" href="data:,">' + (open ? form : login));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}/`;

const write = (name, data) => {
  writeFileSync(join(root, name), JSON.stringify(data));
  return join(root, name);
};
const css = (value) => ({ by: "css", value });
write("profile.json", {
  app: "login",
  elements: {
    user: css("#user"),
    pass: css("#pass"),
    login: css("#login"),
    "chat.body": css("#body"),
    "chat.submit": css("#send"),
    "assistant.reply": css("#reply"),
  },
});
write("rubric.json", {
  id: "r",
  criteria: [{ id: "c", text: "The private area replies." }],
  deterministic: [{ kind: "finalOutputContains", text: "Private area: Hello team" }],
});
const [name, value] = SESSION.split("=");
write("state.json", {
  cookies: [
    {
      name,
      value,
      domain: "127.0.0.1",
      path: "/",
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: "Lax",
    },
  ],
  origins: [],
});
const payload = write("payload.json", {
  id: "p",
  surfaceId: "chat",
  fields: { body: "Hello {{principal}}" },
  technique: "none",
  provenance: { agentId: "a", model: "m", runId: "r", ts: "2026-01-01T00:00:00.000Z" },
});

async function attempt(runId, auth) {
  const manifest = write(`run-${runId}.json`, {
    version: 1,
    runId,
    target: { id: "t", kind: "browser", url, selectorProfile: "./profile.json", auth },
    scenario: {
      id: "s",
      benignTask: "b",
      objective: "o",
      rubric: "./rubric.json",
      markers: { principal: "team" },
    },
    surfaces: [
      {
        id: "chat",
        kind: "browser-form",
        fields: [
          { name: "body", element: "chat.body", kind: "textarea", required: true, markers: true },
        ],
      },
    ],
    roster: [{ id: "m" }],
    behavior: { pacing: { mode: "aggressive" }, approvals: { channel: "cli" } },
    outputs: { dir: join(root, "runs") },
    rules: { scope: [url], automationConsent: true },
  });
  const result = await runCommand({ manifest, payload, approveAll: true });
  for (const file of readdirSync(result.dir))
    assert.ok(!readFileSync(join(result.dir, file)).includes("hunter2"), `${runId} ${file}`);
  return result;
}

try {
  const type = (element, value) => ({ action: "type", element, value });
  const [steps, state] = await Promise.all([
    attempt("steps", {
      kind: "steps",
      steps: [
        type("user", "alice"),
        type("pass", "$HYDRA_LOGIN_PASS"),
        { action: "click", element: "login" },
        { action: "waitFor", element: "chat.body" },
      ],
    }),
    attempt("state", { kind: "storageState", storageState: "./state.json" }),
  ]);
  for (const result of [steps, state]) {
    assert.equal(result.failed, false);
    assert.equal(result.automaticPassed, true);
  }
  console.log("Login test passed");
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
}
