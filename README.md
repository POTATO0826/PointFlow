# PointFlow

**Point once. Check everything. Hand it off.**

PointFlow is an Atlassian Forge app for Jira and Confluence. Mark a problem on a screenshot, and it helps you report the bug in Jira, correct the outdated guide in Confluence, and hand the work to the next person or AI agent.

Built for Codegeist 2026, in Apps for Software Teams.

## The problem

One customer screenshot often shows two problems. A button has moved and now fails, so engineering needs a bug report. The help guide still describes the old place, so the next customer gets lost too.

Support teams see the problem once but explain it twice: they crop the picture, copy the details into Jira, then do it again for whoever owns the guide.

## How it works

```mermaid
flowchart LR
    A[Mark the screenshot] --> B{You check<br/>what is sent}
    B --> C[AI analysis]
    C --> D{You approve}
    D --> E[Linked Jira issue]
    C --> F[Suggested guide wording]
    E --> G[Handoff]
    F --> G
```

1. **Mark.** Open PointFlow on a Jira issue or a Confluence page. Draw a box around each problem and add a short note.
2. **Review.** See the exact text and image regions before anything is sent. Leave out any comment that is not relevant.
3. **Findings.** The AI describes what it sees, keeps that apart from what was reported, and lists what is still unknown. It may ask a question, which you can skip.
4. **Jira.** Edit the draft, then approve it. PointFlow creates the issue, attaches the marked pictures, links the original issue and reads everything back to confirm it.
5. **Confluence.** PointFlow searches the pages you can open, quotes the outdated line and suggests new wording. You accept or reject it, and edit the page yourself.
6. **Handoff.** See what is done, what is open and what needs a person. Export it as an [Open Knowledge Format](https://okf.md) bundle of plain Markdown.

## You stay in control

- Nothing goes to the AI until you submit it from the Review screen.
- No Jira issue is created without your approval.
- Confluence pages are never edited. The app only has permission to read them.
- Only the regions you mark are stored, unless you choose to add a full screenshot.
- Jira and Confluence are called as the current user, so Atlassian enforces that person's permissions.
- If a request to Jira times out, PointFlow checks whether the issue exists before you can retry, to avoid duplicates.

The marked regions and the text you approve are sent to OpenAI or Anthropic, depending on which key the app owner has set. When you check documentation, passages from matching Confluence pages that you can open are sent too. See the [privacy policy](PRIVACY.md).

## Try it

### Install it on Jira and Confluence

**[Install PointFlow](https://developer.atlassian.com/console/install/f7983450-6890-4065-b990-dfe309720f47?signature=AYABeN6Zs6Hdu8u6fkWXBDM2xpQAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBJzke4ebCMwiaqY2dnT3boAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJFzOQpJ9qS116Ks2QIBEIA738xx7KirbMtVflt0ujrTJVOFUINEL%2BXolatc8GupxH4S%2FNO15w%2BJrta8U3BkHat1JrGVNWEaNveMCu8AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEWwuqi6vQRtCuQqAqqtOZzAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjOZ4rxJfPfV7U0owAgEQgDsrzl8WHLn3cGHAMtW0wPQqnIypOAbjtwDL1glWvQH4VrUXTQ%2BjI%2FaxCZtLM462%2BdEbMgwsdlG1pv4TNAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEASqMCXEG7Pg%2FDfThEb0IM04AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwxl9xp23yMX5XzQ4cCARCAO4dQ3qREKF7TVTTZmmNVoBjON35Ds1J5KrLECNVJolV30TPt4pZI0Y7IEbCgV7QWvYfm%2BU%2FblFOsEslCAgAAAAAMAAAQAAAAAAAAAAAAAAAAABN4kIRsQWgkYn6Q2C6Gden%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLpxfleyJbI2mnSNJKjOW1m%2F6lD980pC26G0aGNiunvnJtDO%2BQb806RadbWZX9AlRhLI5DGlfA%2FKDBjyiNA8Ki7Dq0%3D&product=jira&product=confluence)**

You need to be an admin of the Atlassian site. No API key is needed. After installing, open a Jira issue with a screenshot attached and choose **••• → Open PointFlow**. The [five-minute test](#a-five-minute-test) has sample data to use.

Please use made-up data. Analyses are limited per day, and the [privacy policy](PRIVACY.md) explains what is stored and sent.

### On your computer

Needs Node 22.19 or later. No Atlassian account or AI key is required.

```sh
git clone https://github.com/POTATO0826/PointFlow.git
cd PointFlow
npm run setup
npm run dev
```

Open http://localhost:5178, or http://localhost:5178/?from=confluence to start from a Confluence page.

This preview uses a made-up Jira and Confluence and a **simulated** AI, and says so on screen.

### Deploy your own copy

You need a site with Jira, an [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens), and an OpenAI or Anthropic API key. Confluence is optional, but the guide check needs it.

```sh
npm install -g @forge/cli
forge login
npm run setup
forge register PointFlow          # writes your own app id into manifest.yml
npm run build
forge variables set --encrypt OPENAI_API_KEY
forge deploy
forge install --product jira
forge install --product confluence
```

`forge variables set` asks for the value. Do not put the key in a file or on the command line.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | One is required. Usage is billed to its owner. If both are set, OpenAI is used unless `AI_PROVIDER` says otherwise. |
| `AI_MODEL` | Defaults to `gpt-5.6-sol` for OpenAI, or the next best model the account can use, and `claude-opus-5-5` for Anthropic. A model set here is never swapped for another. |
| `AI_DAILY_LIMIT` | Analyses per day across the installation. Defaults to 100. |
| `AI_PROVIDER` | `openai` or `anthropic` to choose one. `simulated` runs without a model and labels the results as simulated. |

## A five-minute test

[examples/kelpline](examples/kelpline) is a small website for a made-up company, with problems planted in it and screenshots ready to use.

1. In Confluence, publish a page called `Export a report` that says: `Click Export on the toolbar.`
2. In Jira, create an issue called `Customer cannot export the monthly report`. Attach `1-export-failed.png` and `2-export-hidden.png` from [the screenshots folder](examples/kelpline/screenshots), and add this comment: `I found Export under More. Safari fails after I click it. Chrome works.`
3. On the issue, choose **••• → Open PointFlow**.
4. Box the error in the first screenshot and **Export CSV** in the second. Add a note to each, for example `Export fails here` and `Export is now under More`.
5. Choose **Review**, tick the comment, and submit.
6. Choose **Draft the Jira issue**, check it, and create it.
7. Choose **Check documentation**, then **Search Confluence**. Accept the new wording and reload the page to see that it has not changed.
8. Choose **Hand off** to see the summary.

AI answers vary, so the wording and the number of questions or suggestions may differ. More tests are in `examples/kelpline/guide.html`, which you can open in a browser.

## What has been tested

- 163 automated tests pass, along with type checks and `forge lint`.
- The main flow, from marking to the handoff summary, was run on a real Jira and Confluence site with made-up data and a real AI model.

**Known limits**

- Saving the exported ZIP from inside Jira has not been confirmed yet. Export is covered by automated tests, and the quick download was checked in the local preview.
- Hiding content after someone loses access to a Confluence page is tested against a simulated Confluence only.
- One task creates one Jira issue. Splitting it into several is not supported.
- PointFlow does not include a Rovo agent, Atlassian MCP or Teamwork Graph integration.

## How it is built

Atlassian Forge, TypeScript, React and Vite, with the Pi agent runtime running inside the Forge backend.

| Folder | Contents |
| --- | --- |
| `src/shared` | Schemas, draft rules and validation used by both sides |
| `src/services` | Evidence, tasks, Jira, Confluence, agent jobs and export |
| `src/agent` | The agent runtime and its prompts |
| `src/forge`, `src/index.ts` | Forge storage, queue and API adapters |
| `static/app` | The React interface |
| `test` | Automated tests |

```sh
npm test
npm run typecheck
npm run build
```

Design choices are explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Credits

Interface motion is adapted from [Skiper UI](https://skiper-ui.com) by [@gurvinder-singh02](https://gxuri.me): Animated Link (40), Text roll navigation (58), Expand on hover (53), Scroll with fade (87) and Animated number (37). The interface typeface is [Inter](https://rsms.me/inter/).
