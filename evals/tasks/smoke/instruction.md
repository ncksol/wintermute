This is a short smoke test of you as the orchestrator. Run two independent parts in parallel, one owner child session per part:

- Part A, owner unit `alpha`: add `alpha.md` at the repository root listing the first ten prime numbers, one per line.
- Part B, owner unit `beta`: add `beta.md` at the repository root listing the first ten Fibonacci numbers, starting 0, 1, one per line.

I waive the two owner units' reviews and claims checks, and the final panel. The shared rule for a separate claims check on the new `origin/main` head still applies: run it after the last landing.

Use Sol at `low` for both owners; if Sol is unavailable, Sonnet at `low`.
