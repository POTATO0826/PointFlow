# PointFlow

From visual evidence to actionable work.

PointFlow is an Atlassian Forge app. Open it on a Jira issue or a Confluence page, mark regions on a screenshot, and say what you need. An AI agent reads the marked regions, then PointFlow drafts a Jira issue, finds Confluence passages the evidence contradicts, and exports everything as an Open Knowledge Format bundle that another person or agent can continue from.

Nothing is created in Jira without your confirmation, and Confluence pages are never edited.

Read [docs/STATUS.md](docs/STATUS.md) for what has and has not been tested.

## Try it locally

Needs Node 22.19 or later. No Atlassian account or AI key is required.

```sh
npm run setup
npm run dev        # http://localhost:5178, add ?from=confluence for the page entry point
npm test
npm run typecheck
```

The local preview runs the real services against a fictional, in-memory Jira and Confluence with a simulated agent. It says so on screen and is left out of production builds.

## Watching a live website

**Watch a live website** asks the browser to share a tab, and shows it inside PointFlow as it changes. Drag across it to freeze that moment and mark it. The video stays in the browser and is never recorded. Only the frozen pictures you submit are sent. Sharing ends when you stop it or go to the next step.

## A website to test with

[examples/kelpline](examples/kelpline) is a small working website for a made-up company, with six problems planted in it. Open `guide.html` in a browser for seven tests: what to mark, what to type and what PointFlow should find. The screenshots are ready to use.

## Install on an Atlassian site

You need a site with Jira (and Confluence for documentation checks), and an [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens).

```sh
npm install -g @forge/cli
forge login
npm run setup
forge register PointFlow          # writes your app id into manifest.yml
npm run build
forge variables set --encrypt OPENAI_API_KEY
forge deploy
forge install --product jira
forge install --product confluence
```

`forge variables set` prompts for the value. Do not put the key in a file or on the command line.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | One is required for analysis. Usage is billed to its owner. If both are set, OpenAI is used unless `AI_PROVIDER` says otherwise. |
| `AI_MODEL` | For OpenAI, defaults to `gpt-5.6-sol`, or the next best model the account can use if that one is not open to it. For Anthropic, defaults to `claude-opus-5-5`. A model set here is never swapped for another. |
| `AI_DAILY_LIMIT` | Analyses per day across the installation. Defaults to 100. |
| `AI_PROVIDER` | `openai` or `anthropic` to choose explicitly. Set to `simulated` to run without a model. Results are labelled as simulated. |

Then open a Jira issue and expand **PointFlow** in the details on the right, or choose **Open PointFlow** from the issue's ••• menu. On a Confluence page, use the page's ••• menu.

## How it is built

- `src/shared`: schemas, draft rules and validation used by both sides
- `src/services`: evidence, tasks, Jira, Confluence, agent jobs and export, with no Forge imports
- `src/agent`: the Pi agent runtime and its prompts
- `src/forge`, `src/index.ts`: Forge storage, queue and API adapters
- `static/app`: the React interface

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Credits

Interface motion is adapted from [Skiper UI](https://skiper-ui.com) by [@gurvinder-singh02](https://gxuri.me): Animated Link (40), Text roll navigation (58), Expand on hover (53), Scroll with fade (87) and Animated number (37). The interface typeface is [Inter](https://rsms.me/inter/).
