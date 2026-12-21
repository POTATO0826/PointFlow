# Status

Last updated 22 December 2026. Live checks used build `df7ce4c` in the development environment, with made-up data only.

| Area | State |
| --- | --- |
| Marking, shared instructions, grouping, deletion, review | Works in the local preview |
| Rounds: follow-up, correction, targeted restoration, history | Covered by unit tests; restoration also submitted in the preview |
| Jira: draft, create, attach, link, read-back, recovery from timeouts | Create, attach, link and read-back **worked live** on 22 December, and Jira found the issue by its operation property within about 20 seconds. Recovery from timeouts is tested against a fake Jira only. When a project has no Bug type, the form picks the first type listed, which was Epic. |
| Confluence: search, comparison, suggestions, access changes | Search, comparison and suggestions **worked live** on 22 December: the outdated guide was found, a current guide and an old release note were left alone, and accepting a wording did not change the page. Access changes are tested against a fake Confluence only. |
| Accessibility | All 11 screens pass axe (WCAG 2.2 AA rules) in the local preview. Not tested with a real screen reader. |
| Quick and full export | Tested; quick download checked in the preview. **The full download is not confirmed in Jira:** PointFlow reported the export, but no ZIP was found on disk when the click was automated. |
| Pi agent with OpenAI or Claude | Request format and validation tested against stubs of both APIs. A real OpenAI key was accepted in Jira on 21 December, but its account could not use `gpt-6.2-sol`, so the default is now `gpt-5.6-sol`, with other OpenAI models standing in if the account cannot use it. **A real analysis with `gpt-5.6-sol` finished in Jira the same day.** |
| Forge manifest and backend bundle | Registered and deployed to the development environment on 21 December. `forge lint` reports no issues. Installed on a Jira test site. Opened inside a real Jira issue. A real analysis has finished there. Installed on Confluence on 22 December, where it opened from a page menu. |
| Watching a live website | Tested in the local preview by sharing a real tab. Reported by the user as showing in Jira on 21 December. Screenshots work without it. |

## Not implemented

- Splitting one round into several Jira issues
- Suggesting which old marker matches a region on a changed screenshot
- Publishing Confluence edits (deliberate)
- Rovo agent, Atlassian MCP and Teamwork Graph
