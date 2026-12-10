# Contributing

Issues and pull requests are welcome. This package is a test double for model providers, so its own tests are the only thing standing between a broken frame sequence and someone else's red build.

## Setup

```bash
git clone https://github.com/ai-zen/fake-llm.git
cd fake-llm
npm install --include=dev
```

`--include=dev` matters when `NODE_ENV=production` is set in the environment: without it npm skips `devDependencies` and reports "up to date" with an empty `node_modules`.

## What to run

| Command | What it does |
|---|---|
| `npm test` | The full suite (vitest, 38 tests, about a second) |
| `npm run typecheck` | `tsc --noEmit` over `src` and `test` |
| `npm run build` | `tsc` into `dist/`, which is what consumers import |

Run all three before sending a pull request. The suite starts real HTTP servers on system-assigned ports and talks to them over `fetch`, so it needs no network access beyond `127.0.0.1`.

## Ground rules

- **No runtime dependencies.** The package stands in for a provider; pulling in a framework, an SSE library or an SDK to do that makes the thing it tests heavier than the thing it tests.
- **Frame changes need a test against a real client.** `test/conformance.test.ts` is the only file that imports `openai` and `@anthropic-ai/sdk`. If a frame shape changes, that file has to still pass: our own reading of the protocol is not evidence.
- **Keep the two protocols in one place.** A new field on a script turn belongs in `src/types.ts`, `src/openai.ts` and `src/anthropic.ts` in the same change; a turn that only one protocol understands is a turn nobody can test twice.
- **No silent defaults.** A value that changes behaviour (a fallback line, a default stop reason, a preferred split point) is either documented in `README.md` or not there at all.

## Commit messages

One line saying what changed; a body only when the before / after / why genuinely needs the words. No restating the diff.

## Releasing

1. Bump `version` in `package.json`.
2. Add the entry to `CHANGELOG.md`.
3. `npm run typecheck && npm run build && npm test`.
4. `npm publish` (the package is scope-owned; `prepublishOnly` runs the same three steps again).
