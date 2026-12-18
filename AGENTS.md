# Development guide

- Windows, Node.js 24+, ES modules, built-in SQLite and Zstandard. Run `node --test tests.mjs` from the repository root. No install is required.
- tracker.mjs schedules sampling and manages single-instance state. profiles.mjs chooses storage by Codex home. rpc.mjs resolves the executable. client.mjs uses the official stdio protocol. store.mjs parses logs, computes deltas and exports CSV.
- Keep tests offline. Use temporary, synthetic sessions and a separate project copy. Do not run the live collector as a test or overwrite the user's database. Avoid recording raw CLI responses, prompts, credentials, account identifiers or full session paths.
- Account snapshots include other clients. Local Token events cannot establish exclusive account use. Keep unknowns distinct from zero. Do not add reasoning tokens twice. On changes to pricing or SQL views, test both a fresh database and an upgrade with synthetic history.
- Never include local state, database files, exports or private handoff notes in a patch. Read PRIVACY.md before sharing diagnostics. See ROADMAP.md for scope.
