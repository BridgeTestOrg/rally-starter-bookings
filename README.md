# Rally Bookings API

Rally's court booking API. A pnpm workspace:

- `apps/api`: the Fastify HTTP service.
- `packages/domain`: plain TypeScript domain code, imported as `@rally/domain`.

TypeScript runs directly on Node 24 (built-in type stripping), so there is no build step.
Court data lives in `data/courts.json`.

## Requirements

Node 24 (see `.nvmrc`) and pnpm (version pinned in `package.json`).

## Run

```bash
pnpm install
PORT=3000 pnpm start     # GET http://localhost:3000/health
```

## Test

```bash
pnpm test        # Vitest in every package
pnpm typecheck
```
