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
| Pi agent and Claude API | Request format and validation tested against a stub. The live API was reached with an invalid key, which it rejected as expected. **No real screenshot has been analysed yet.** |
| Forge manifest and backend bundle | Registered and deployed to the development environment on 21 December. `forge lint` reports no issues. Installed on a Jira test site. **Not yet opened and tested inside Jira. Confluence is not enabled on that site.** |

## Not implemented

- Splitting one round into several Jira issues
- Suggesting which old marker matches a region on a changed screenshot
- Publishing Confluence edits (deliberate)
- Rovo agent, Atlassian MCP and Teamwork Graph
