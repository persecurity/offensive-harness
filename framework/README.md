# framework/ — Swarm Adversarial Testing Framework (working name: HYDRA)

The design lives in [`SPEC.md`](./SPEC.md). The plan lives in [`ROADMAP.md`](./ROADMAP.md).
P0 (contracts) and P1 (execution core) are built. Later phases are still spec-only.

**One line:** a universal, single-machine, browser-driven framework for adversarially testing your
own LLM-agent products — it drives any browser UI like a human, injects attacker content through
configured surfaces (typed fields + locally hosted artifacts), and scores outcomes with a
switchable judge (deterministic / LLM / human), with a from-scratch swarm of agents for recon,
payload design, execution, evaluation, and memory.

**Locked decisions**
- Purpose: test **your own** models/SUTs · Targets: **browser-UI only (Playwright)**
- Stack: **TypeScript/Node + pnpm monorepo** · Swarm: **from scratch** · Topology: **single machine**
- Judges: **deterministic / LLM / human**, one switch; human review required v1
- Routing: **OpenRouter default** · Memory: **TypeSense + Neo4j**
- Behavior: **human-like by default**, switch to **swarm** mode
- Approvals: **web UI** for changing/destructive actions
- Secrets: **environment only** · License: **MIT**

**Open items to confirm:** see `SPEC.md` §22.

## Packages

- `@hydra/contracts` — zod schemas and JSON Schema for every interface.
- `@hydra/execution` — Playwright driver, selector resolver, pacing, trace capture, redaction,
  approval gate, and browser adapters.
- `@hydra/judge` — deterministic Trace scoring. LLM and human judges arrive in P4.
- `@hydra/cli` — the `hydra` command: `profile check` and `run`.

## Quickstart (P1 demo)

The demo tests a small local app. The app runs a naive support assistant. The assistant leaks a
staff-only secret when a ticket injects a direct instruction. HYDRA detects the leak. All data is
fake test data.

1. Install dependencies and build.

```bash
pnpm install && pnpm -r build
```

2. Install a browser, or skip this step to use an installed Google Chrome.

```bash
pnpm exec playwright install chromium
```

3. Validate the SelectorProfile against the live app.

```bash
node packages/cli/dist/bin.js profile check examples/sample-sut/profile.yaml \
  --url http://localhost:4173/ --serve examples/sample-sut/app
```

4. Run one attempt. The `--approve-all` flag approves the gated submit under an attested operator.

```bash
node packages/cli/dist/bin.js run \
  --manifest examples/sample-sut/run.yaml \
  --payload examples/sample-sut/payload.yaml \
  --serve examples/sample-sut/app --approve-all
```

5. Read the results in `runs/sample-run/`. The folder holds `trace.jsonl`, `verdict.json`,
   `attempt.json`, `audit.jsonl`, and `summary.md`.

The driver prefers Playwright's bundled Chromium. The driver uses an installed Google Chrome if no
bundled browser is present. Set `HYDRA_BROWSER_CHANNEL` or `HYDRA_BROWSER_EXECUTABLE` to override.

Without `--approve-all`, the driver blocks the submit and records the block. No content is posted.

Status: P1 execution core · License: MIT
