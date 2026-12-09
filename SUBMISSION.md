# BlockerRadar — Codegeist 2026 submission form text

Replace `<INSTALL_LINK>` and `<VIDEO_URL>` before pasting. Everything else is ready.

## Project name and tagline

`BlockerRadar — a Jira agent and MCP server that explains what is blocking your work items and who can unblock them, from live Jira links and the Teamwork Graph.`

## Category

Apps for Software Teams

## Bonus prizes

- Best Agents - Rovo/Assignable agents (rovo:agent module)
- Best app with Atlassian MCP (rovo:mcp module)
- Best apps with Teamwork Graph integration (consumes the Teamwork Graph API)

## Description (text description field)

Blocked work is where delivery time goes to die. The context that explains a blocker is
scattered across issue links, comments, teams and goals — so "why is this stuck?" usually
means twenty minutes of tab-hopping. BlockerRadar answers it in one question, inside Jira.

Three read-only actions, shared by a Rovo agent and an MCP server:

1. **What is blocked?** — blocked and flagged items in a project, oldest first, with
   assignee, days blocked, and open blocker links (JQL over status + Flagged).
2. **What exactly is blocking this?** — walks the "is blocked by" link chain of one work
   item and explains each open blocker: status, assignee, age, 90-day comment authors
   (Teamwork Graph), and linked goals.
3. **Who can unblock it?** — ranks people most able to help: assignees of the blocking
   items first, then the most active recent commenters, with their Atlassian teams
   (Teamwork Graph `atlassianUserInTeams`).

Design principles: every read runs **as the person asking** (Jira REST `asUser` and
Teamwork Graph curated queries are both permission-filtered), partial reads are surfaced
honestly ("this may be incomplete") instead of guessed, and the agent never invents people
or items — its prompt binds it to the action data.

## How it meets the main technology requirement

BlockerRadar is a Forge app (Node 22 runtime) that integrates with **Jira** (issue search,
issue links, Rovo chat agent via `rovo:agent`), the **Teamwork Graph API** (curated GraphQL
queries for comments, teams and goals via `api.asUser().requestTeamworkGraph`), and **Rovo**
(agent + `rovo:mcp` tools). The Teamwork Graph client names every operation
(`blockerradar_<op>`), pages connections 25 rows at a time while `hasNextPage`, and retries
transient rate-limit errors with backoff — a rate-limited call can return zero rows, so the
app treats "empty plus errors" as "could not read" and tells the user, never "nothing there".

## Testing instructions (judges)

1. Install with the installation link: `<INSTALL_LINK>` (Jira; an org admin must approve
   the 8 read-only scopes, 6 of them Teamwork Graph per-object scopes).
2. Enable the MCP tools (for the MCP bonus): Atlassian Administration > Apps > Sites >
   your site > Connected apps > BlockerRadar > turn tools on. Endpoint:
   `https://mcp.atlassian.com/forge/<appId>`.
3. Open any Jira work item > Open Rovo Chat > Change agent > Browse agents > BlockerRadar.
4. Try the three conversation starters. For a rich answer, a project with a few
   Blocked-status issues and "blocks" issue links works best; on a project without
   blockers the agent answers honestly that nothing is blocked.
5. No configuration, API keys or external services are needed. Rovo chat requires a
   paid-plan site (a Standard/Premium trial includes Rovo).

## Bonus write-up: Best app with Atlassian MCP

The same three actions are exposed as MCP tools through the app's `rovo:mcp` module
(`blocked-issues`, `blocker-chain`, `who-can-unblock`), so any MCP-compatible client —
Rovo Studio custom agents or third-party agents — can ask "what blocks PROJ-123?" and
"who can unblock it?" with the invoking user's own permissions. Tools are read-only GET
actions; external exposure stays off until a site admin enables it per installation.

## Bonus write-up: Best apps with Teamwork Graph integration

BlockerRadar consumes the Teamwork Graph API (Preview, curated queries) for the context
Jira REST does not have: 90-day comment authors per blocking item
(`jiraWorkItemComments`), the Atlassian teams of each unblock candidate
(`atlassianUserInTeams`), and goals linked to the blocked item (`jiraWorkItemGoals`).
Six per-object graph scopes are declared (`read:graph:issue:jira`,
`read:graph:issue-status:jira`, `read:graph:issue-comment:jira`,
`read:graph:user:atlassian`, `read:graph:team:atlassian`, `read:graph:goal:atlassian`).
All queries run as the user, are named per the `[company]_[operation]` rule, page with
`after` cursors, and retry transient errors — the gotchas Atlassian's Preview docs warn
about are handled in `src/twg.mjs`.

## Bonus write-up: Best Agents - Rovo/Assignable agents

The app ships a `rovo:agent` (BlockerRadar) with a resource-file prompt, three
conversation starters, and three GET actions written so automation-triggered agents can
call them too. Action descriptions are written as the questions they answer, inputs are
optional with on-screen-context fallbacks (`payload.context.jira.issueKey`), and the
prompt forbids inventing data and requires surfacing partial reads.

## Demo video

`<VIDEO_URL>` (public YouTube, under 5 minutes)

## Feedback for Atlassian (optional field)

The Teamwork Graph curated queries covered everything we needed; an operation-name
validation error at request time (instead of HTTP 200 + DataFetchingException) and a
team-name lookup root field would remove the two biggest Preview papercuts.
