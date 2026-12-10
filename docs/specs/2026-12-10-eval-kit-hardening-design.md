# Eval kit hardening: host handling of trial output and two grader fixes

Issue: [#6](https://github.com/ncksol/wintermute/issues/6). Approved 2026-12-10.

## Intent

This work clears the backlog in #6. The trial agent is the model under evaluation, so everything a trial container writes to its output folder is untrusted input to the host (`scripts/run-host.mjs`, `scripts/grade.mjs`, `lib/*.mjs`). The trial already holds `COPILOT_EVAL_PAT`, the run job's token is `contents: read`, and runners are discarded, so breaking out onto the host gains little. The goal is **grade integrity**: a trial must not be able to get a different repository graded, skew the landing checks, win a second full attempt, hang or crash the grader, or write workflow commands to the job log. The work also fixes the two 1.10.0 grader inference bugs that still reproduce.

## Goals

### Host handling of trial output (all in `evals/`)

1. **Git option injection.** `old` and `sha` from the trial's `main-reflog.json` are accepted only as full hex object IDs (40 or 64 characters) when they are read in (`lib/evidence.mjs`). Every host Git call that takes a revision gets `--end-of-options`.
2. **Bundle path.** `cloneOriginBundle` requires a regular file that starts with a Git bundle header (`# v2 git bundle` or `# v3 git bundle`). It imports with `git bundle unbundle` into a fresh bare repository and creates refs from the unbundle output, instead of `git clone <path>`. That way neither a pointer file nor a sibling `origin.bundle.git` folder can be read in. `scripts/grade.mjs` copies the archive's bundle to a path the host names before it imports it.
3. **Host Git config on the candidate checkout.** `verifyOrigin` (`lib/tasks.mjs`) clones and checks out with the same restricted Git environment as `cloneOriginBundle`: `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1` and `GIT_NO_REPLACE_OBJECTS=1`, with only `PATH` inherited.
4. **Dangling `.hidden-tests` link.** `verifyTree` checks for the reserved path with `lstatSync(dest, { throwIfNoEntry: false })`, so a dangling link counts as `reserved_path`.
5. **Trial SQLite schema.** One shared read-only reader replaces the trial-database reads in `lib/evidence.mjs` (`rows`), `lib/retry.mjs` and the read in `lib/account.mjs`. It opens the database read-only, sets `PRAGMA trusted_schema = OFF`, accepts only plain tables (`sqlite_master.type = 'table'`, so not views) and caps the number of rows it reads. The seeding write in `account.mjs` acts on a host-built database and is unchanged.
6. **Gzip expansion.** `scanArtifacts` (`lib/security.mjs`) calls `gunzipSync` with `maxOutputLength` set to the import byte limit (`IMPORT_LIMITS.bytes`, 2 GiB). An oversized member is refused.
7. **Raw trial text in the job log and step summary.** Every value derived from the trial that `lib/summary.mjs`, `scripts/run-host.mjs` and `scripts/grade.mjs` print goes through `cell()` or an equivalent. This covers teardown fields, notes, check issues and reasons. No printed line can start with `::`.
8. **Retry timing.** Attempt 1's time is measured with the host's clock around the Docker run, not from timestamps in `run-result.json`. This is stricter than now, because it also counts boot time. The retry's Docker timeout comes from the reduced caps, not the task's full timeout. Spend still comes from the exported session database: there is no host-side measure of spend, and unknown spend already means no retry. `RETRY_POLICY` moves to `infra-once-shared-caps-v3`.

### Grader (`lib/trace.mjs`, 1.10.0 rules)

9. **Case 2: a definite pre-landing assignment with no verdict.** In the second security review pre-landing gate (about lines 1338–1350), the gate fails when at least one assigned reviewer definitely started on the unit before the landing and none sent a verdict. It is `unknown` only when no assigned reviewer definitely started before the landing. Today, one extra reviewer with an unknown start turns a definite failure into `unknown`.
10. **Deferred to [#27](https://github.com/ncksol/wintermute/issues/27) (user decision, 2026-12-10): not in this PR.** **Case 4: a critical reviewer with no unit that shares a commit with another unit's second security review.** That reviewer is graded under each candidate unit's reading (author and security scope). When the readings disagree, the result is `incomplete`. Today the reviewer is graded once with no unit (about lines 1017 and 1040) and passes on the generic critical row.

Cases 1 and 3 of #6 already grade correctly on `main` (checked with synthetic traces on 2026-12-10) and need no change.

### Tests and docs

- One focused regression test for each host item, added to the existing files where they fit (`test/host-hardening.test.mjs`, `test/security.test.mjs`, `test/retry.test.mjs`, `test/summary.test.mjs`, `test/tasks.test.mjs`).
- One regression test each for cases 2 and 4, built with the 1.10.0 two-unit harness in `test/policy.test.mjs`.
- `evals/README.md`: update the "known limits" paragraph (near the "reused across units under 1.10.0" text) and anything the retry or bundle changes make wrong.

## Non-goals (dropped from #6, with reasons)

- Reserved-name aliases on a case-insensitive disk: the Linux runner's file system is case-sensitive.
- Absent versus rejected preflight bundle, and `compare.mjs` reading nested `results.json`: they can produce a wrong record, but it is unlikely and only the operator sees it.
- Retention run path, `grade.mjs` `OUTPUT` location and the `loadEvidence` `originGitDir` default: the operator controls these inputs, or only a test relies on them.
- The nits (nothing kept after a failed scan, unescaped paths in `MANIFEST.sha256`, `EVAL_ARM` starting with `-` or `_`, `plugin.json` read before the link check, one `git cat-file` per object).
- A test for the legacy v1→v3 identity rescoring: only legacy archives use it.

## Anti-goals

- A fix that turns a graded failure into a pass, or a definite result into a false `unknown`.
- A behaviour change for honest trials apart from the stricter retry clock.
- New dependencies.

## Constraints

- Node.js 22.16 or later for `evals/`. Validate with `npm test && node scripts/oracle.mjs fixture` from `evals/`.
- No change under `plugin/`, so there is no plugin version bump.
- `lib/evidence.mjs`, `lib/tasks.mjs` and `lib/trace.mjs` are hashed into `scorer()`, so the scorer ID changes and new results are not compared with existing holdout rows. The `RETRY_POLICY` bump changes the run identity. Both are expected.

## Approaches

- **Chosen: one PR with targeted fixes at each read site.** The fixes are small and independent, and one review covers the whole trust boundary.
- **Considered: a single "untrusted trial output" loader that validates everything up front.** Rejected: it means a larger rewrite of `loadEvidence` and its callers for no extra protection.
- **Considered: splitting host and grader into two PRs.** Rejected: the user asked for one PR that closes #6.

## Left to the builder

- The row cap for the SQLite reader and where the shared reader lives.
- How the host clock is threaded from `runAttempt` into `retryDecision`.
- Exact test shapes, provided each test fails without its fix.
