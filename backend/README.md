# CHA-BAGAN OPS AI backend

Phase 1 implements compact fixture ingestion, an ordered PostgreSQL event store, transactional outbox delivery and idempotent writes. The CLI is the entry point for ingestion and replay. The Nest API scaffold still serves the root route.

## Set up

Run the commands in this directory with Node.js 24, npm and a PostgreSQL database. Copy `.env.example` to `.env` for a new checkout. Set `DATABASE_URL` to the session-pooler connection string. For Supabase, `DATABASE_CA_FILE=config/supabase-ca.crt` uses the supplied public root certificate and verifies the hostname. For a local loopback database with TLS disabled, set `DATABASE_SSL=disable`. The application reads existing environment variables before file defaults. [Supabase SSL configuration](https://supabase.com/docs/guides/platform/ssl-enforcement)

```sh
npm ci
npm run build
npm run phase1 -- migrate
```

The migration creates the application schema `cha_bagan_ops` and TypeORM's `cha_bagan_typeorm_migrations` history table. Schema synchronization is disabled.

## Reproduce the Phase 1 acceptance check

```sh
npm run sample:generate
npm run verify:restart
npm run phase1 -- drain
```

**Simulated input.** The generator produces a five-minute Scenario A request fixture using the documented compact columns. The official fixture pack is supplied separately. Generated data lives under `fixtures/simulated/`.

**Measured result.** The sample produced 30,000 requests and 4,260 errors (14.2%) on Supabase. The verification command imports the file, exits, and replays the database history in a fresh Node process. It repeats the import and checks that the replay still returns the same stream and counts. The drain command delivers pending messages to the durable in-app notification table.

To verify the official Scenario A file after placing it in `fixtures/`, run `npm run verify:restart -- scenario-A.compact.json`. For other fixtures, use the general commands below. Pass the corrected file path explicitly for Part II checks.

```sh
npm run phase1 -- import scenario-B.compact.json
npm run phase1 -- import corrected/scenario-B.compact.json
npm run phase1 -- import agentic/llm-faults.json
npm run phase1 -- replay "<stream from import>"
```

Paths resolve beneath the configured fixture directory, including `advanced/variants/`. The loader maps each observation against the file's own column list, derives one-based request IDs and interprets offsets as seconds from `window.start`. It emits Bangladesh timestamps with an explicit UTC+6 offset. Persisted observations use UTC. Named evidence sections and standalone JSON evidence documents retain their source data. The error percentage here is the raw share of observations whose outcome is `error`. SLO exclusions and budgeting rules belong to Phase 2.

## Layout and tests

- `src/domain/` defines the event, audit store, notification queue and fixture contracts. An AST-based architecture test runs before the build and rejects dependencies outside the core.
- `src/application/` contains fixture ingestion, replay and the outbox worker. The eight stage names and typed stage result are scaffolded here. The Saga directory is reserved for Phase 6.
- `src/adapters/` contains the CLI, API controller, JSON fixture reader, TypeORM entities and migration. The UI, telemetry, Git and LLM directories are reserved for their implementation phases.
- `config/phase1.json` holds adapter selection and fixture location. SLO, exclusion and guardrail values are configuration inputs for subsequent phases.
- `docs/adr/0001-persistence.md` records the event ordering, transaction and delivery decisions.

```sh
npm test
npm run test:e2e
npm run lint
```

Run `npm run test:db` with `TEST_DATABASE_URL` exported for a dedicated test database. Export `DATABASE_SSL=disable` for a plaintext loopback connection. The integration suite applies migrations, triggers a rollback and exercises two concurrent writers and workers. CI provisions its own PostgreSQL service and also runs the fresh-process restart check.
