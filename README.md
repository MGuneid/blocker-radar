# BlockerRadar

**Codegeist 2026 entry — Category: Apps for Software Teams.**
Bonus prizes targeted: Best Agents (Rovo) · Best app with Atlassian MCP · Best Teamwork Graph integration.

Blocked work is where delivery time goes to die — and the context that explains a blocker is
scattered across issue links, comments, teams and goals. BlockerRadar is a Jira app whose Rovo
agent (and MCP tools) answer three questions from live data, as the person asking:

1. **What is blocked?** — `blocked-issues`: blocked/flagged items in a project, oldest first,
   with assignee, days blocked and open blocker links.
2. **What exactly is blocking this?** — `blocker-chain`: walks the "is blocked by" links of one
   work item and explains each open blocker (status, assignee, age, 90-day commenters, goals).
3. **Who can unblock it?** — `who-can-unblock`: ranks people — blocker assignees first, then the
   most active recent commenters — with their Atlassian teams.

## How it works

- **Forge** app, Node 22 runtime, three GET `action` modules shared by the `rovo:agent`
  (Rovo chat in Jira) and the `rovo:mcp` module (tools for Rovo Studio custom agents and
  third-party MCP clients at `https://mcp.atlassian.com/forge/<appId>`).
- **Jira REST** (`asUser`) for issue search (JQL `status = Blocked OR Flagged = Impediment`),
  issue fields and issue links — every read is permission-filtered by Jira itself.
- **Teamwork Graph API** (Preview, curated queries via `api.asUser().requestTeamworkGraph`)
  for 90-day comment authors, Atlassian teams and linked goals. Client (`src/twg.mjs`) names
  every operation (`blockerradar_<op>`), pages 25 rows at a time while `hasNextPage`, and
  retries transient/rate-limit errors with backoff — a rate-limited call can return zero rows,
  so "empty + errors" is reported as *could not read*, never as *nothing there*.
- All partial reads are surfaced in a `notes` array; the agent prompt instructs the model to
  say "may be incomplete" instead of inventing data.

## Layout

```
manifest.yml        rovo:agent + rovo:mcp + 3 actions + scopes (8)
prompts/prompt.md   agent instructions (which action answers which question)
src/index.js        the three action handlers
src/twg.mjs         Teamwork Graph curated-query client (paging + retries)
src/analysis.mjs    pure helpers (blocker extraction, ranking, ages) — unit-tested
test/               node --test suite for the pure helpers
```

## Develop / test

```
npm test          # pure-logic tests, no Atlassian site needed
forge lint        # manifest + handler check (needs Forge CLI)
forge deploy -e development
forge install -e development --site <site>.atlassian.net --product jira
```

Owner deployment walkthrough: `DEPLOY_STEPS.md`. Submission form text: `SUBMISSION.md`.

## Notes & limits

- Teamwork Graph is a Preview API; scopes are per object type and a missing scope returns
  empty data silently — all eight scopes in `manifest.yml` are required.
- Installing an app with graph scopes needs an organization admin on the site.
- Rovo chat requires a paid Jira plan (a Standard/Premium trial includes it); the graph
  queries themselves also answered on a free site in our tests.
- Read-only by design: no CREATE/UPDATE actions, no data leaves Atlassian infrastructure.
