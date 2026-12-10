# Security

## What this package is

A local test double for an LLM provider. It listens on `127.0.0.1` on a port assigned by the system, speaks to whatever test process started it, and exits with it. It never reaches the network, never reads credentials, and holds no data beyond the requests a test process sent it.

That has two consequences worth stating plainly:

- **It is not an authentication boundary.** It does not check API keys, and anything that can open a socket to `127.0.0.1:<port>` can talk to it. Run it in tests, not in a deployed service.
- **Its script content is test data.** Whatever the script says — file contents in a tool result, a system prompt — ends up in the process memory of the test run. Do not put live secrets in a script; put a placeholder, which is what a fake is for.

## Reporting

Report a vulnerability through [GitHub Security Advisories](https://github.com/ai-zen/fake-llm/security/advisories/new) rather than a public issue. A description of the affected version, what an attacker gains, and a reproduction as small as you can make it is enough.

Expect an answer within a week. Since the package is at `0.x`, fixes land on `main` without a backport branch; pin a version if you need stability across upgrades.
