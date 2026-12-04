# Store incident history and dispatch intent in PostgreSQL

Phase 1 uses TypeORM migrations and a dedicated `cha_bagan_ops` schema. An append serializes writers for the same stream, checks the caller's expected version, and commits the events, outbox messages, and original command receipt in one database transaction. A repeated key with the same input fingerprint returns the stored result.

The in-app worker locks pending rows with `FOR UPDATE SKIP LOCKED`. Inserting the notification and acknowledging its outbox message share one transaction. A process failure releases its locks and leaves unfinished deliveries available to the next worker. A future external sink must accept the stable outbox ID as a deduplication key.

Fixture imports use a stream per relative source path and SHA-256 digest. Replacing a fixture with a new seed keeps both histories available. Replays count persisted observations, so the source file is only needed during import.
