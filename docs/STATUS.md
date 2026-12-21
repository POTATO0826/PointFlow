# Status

Last updated 21 December 2026.

| Area | State |
| --- | --- |
| Marking, shared instructions, grouping, deletion, review | Works in the local preview |
| Rounds: follow-up, correction, targeted restoration, history | Covered by unit tests; restoration also submitted in the preview |
| Jira: draft, create, attach, link, read-back, recovery from timeouts | Tested against a fake Jira only |
| Confluence: search, comparison, suggestions, access changes | Tested against a fake Confluence only |
| Accessibility | All 11 screens pass axe (WCAG 2.2 AA rules) in the local preview. Not tested with a real screen reader. |
| Quick and full export | Tested; quick download checked in the preview |
| Pi agent with OpenAI or Claude | Request format and validation tested against stubs of both APIs. A real OpenAI key was accepted in Jira on 21 December, but its account could not use `gpt-6.2-sol`, so the default is now `gpt-5.6-sol`, with other OpenAI models standing in if the account cannot use it. **No real screenshot has been analysed yet.** |
| Forge manifest and backend bundle | Registered and deployed to the development environment on 21 December. `forge lint` reports no issues. Installed on a Jira test site. Opened inside a real Jira issue. **No analysis with a real AI model has been confirmed there yet. Confluence is not enabled on that site.** |

## Not implemented

- Splitting one round into several Jira issues
- Suggesting which old marker matches a region on a changed screenshot
- Publishing Confluence edits (deliberate)
- Rovo agent, Atlassian MCP and Teamwork Graph
