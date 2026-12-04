# 001. Keep the incident core framework-independent

Domain entities, port contracts, DI symbols and fixture use cases live under `src/domain`. The Nest composition root supplies adapters. A TypeScript AST check resolves imports and re-exports during every build and rejects dependencies outside the domain. This keeps fixture replay usable from the HTTP and CLI entry points.
