# Contributing

Spec-first project: read `SPEC.md` and `ROADMAP.md` before changing code. Any change that alters a
decision needs an ADR (`adr/`).

## Authorized use
Use HYDRA only against systems you own or are written-authorized to test. Approvals gate changing
and destructive actions; never disable them by default. Never commit secrets (env only).

## Dev
```
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm schema:export
```

## Rules
- TypeScript `strict`; contracts live in `@hydra/contracts` and are the single source of truth.
- Every new contract is exported as JSON Schema and documented in `SPEC.md`.
- New behavior ships with tests and an example where practical.
