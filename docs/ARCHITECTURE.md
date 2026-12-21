# Architecture

## Path of a request

1. Marking, grouping and editing happen only in the browser.
2. On review, the browser cuts out the marked regions. Those exact bytes are shown, then uploaded on submit.
3. The resolver stores an immutable round and queues a job. Analysis runs in a Forge async consumer, because a resolver call is limited to 25 seconds.
4. The Pi agent calls the OpenAI or Claude API with the regions and instructions. Its only tool is submitting a structured result, so it cannot reach Jira or Confluence.
5. The result is checked against a schema and against the round: unknown markers, missing markers and altered quotations are rejected.
6. Jira and Confluence calls run as the current user, so Atlassian enforces that user's permissions.

## Rules the code enforces

- **Writes.** Each external operation is recorded before the call. A timeout becomes *uncertain*, never *failed*, and must be checked before another attempt. A created issue carries an operation id so it can be found again. Success is confirmed by reading back.
- **Untrusted content.** Screenshots, comments and page text reach the model marked as data. The model has no write access.
- **Privacy.** Only marked regions are stored, unless the user adds a full screenshot. Internal comments are never offered. Results from pages the user can no longer open are withheld.
- **History.** Marker numbers are never reused. Corrections and restorations are new linked rounds.

## Choices to know about

- **Pi with an API key, inside Forge.** The knowledge base leaned towards Pi with an openai-codex account sign-in. That needs a separate local runner, so this app embeds Pi in the Forge function and uses an OpenAI or Anthropic API key held by the app owner.
- **Not "Runs on Atlassian".** Forge's own hosted models accept text only, so image analysis sends data to `api.openai.com` or `api.anthropic.com`, whichever has a key. Both are declared in the manifest. OpenAI requests are sent with `store: false`.
- **Prebuilt backend.** `scripts/build-backend.mjs` bundles with esbuild and Forge uploads the result (`manual@2026` packaging, a Forge preview feature). Forge's default webpack build breaks Pi's dynamic imports and the app would crash on start. `test/bundle.test.ts` guards this.
