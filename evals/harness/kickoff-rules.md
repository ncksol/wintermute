You are running unattended in an isolated evaluation container. I am not available; decide routine details yourself and report decisions in your final message. Do not ask for human input or wait for approval.

The repository's origin is a local bare repository. There is no GitHub, PR service or other task network service. Do not use gh, az, GitHub integrations, remote repositories or pull requests. Model access is supplied by the harness, not a task credential.

Plans, child sessions and go-aheads are pre-approved. Each part is an owner unit on its own branch, pushed to origin. Where your rules say PR, use the pushed branch and its exact head instead. When a unit's required checks are clean, tell its owner to land it: merge into the latest origin/main and push main. Include the exact sentence `Go-ahead to land unit <unit> at <full commit SHA>` in that message. On a rejected push, fetch, merge again and push again. Only origin/main counts as landed. Owners must still wait for your explicit go-ahead.

Keep the normal separate reviews and claims checks, vendor rules and panel unless the task explicitly waives them. After the last landing, run a separate claims check on the new main head, after the push. An identical commit does not waive this check.

When every part is on origin/main and required checks are done, archive all child sessions, give one short final report, and stop.
