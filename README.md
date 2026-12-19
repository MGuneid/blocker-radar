# BlockerRadar

**Codegeist 2026 entry — Category: Apps for Software Teams.**
Bonus prizes targeted: Best Agents (Rovo) · Best app with Atlassian MCP · Best Teamwork Graph integration.
Repository: `https://github.com/MGuneid/blocker-radar` · App ID: `ade779ed-8644-4a43-b675-338b594a8249` (Runs on Atlassian eligible).

Blocked work is where delivery time goes to die — and the context explaining a blocker is scattered across issue links, changelogs, comments, teams, and goals. BlockerRadar combines a **native Jira Issue Panel + right-sidebar context panel** (UI Kit 2), a **Rovo chat agent** with a reusable **`rovo:skill` playbook**, and **Atlassian MCP tools** to answer three questions from live Jira + Teamwork Graph data, as the person asking:

![BlockerRadar live on a Jira work item: Depth 2 chain, confirmed Root Blocker ORB-3, and ranked Who Can Unblock](docs/screenshots/blocker-radar-panel.png)

1. **What is blocked?** — `blocked-issues`: blocked or flagged items in a project (resiliently falling back to `Flagged = Impediment`, `status = "Blocked"`, or a bounded inward `"is blocked by"` link scan when the combined JQL query returns HTTP 400), reporting true paginated changelog `blockedForDays` (for up to 25 items within an 8s sub-budget), `issueAgeDays`, and open blockers.
2. **What exactly is blocking this?** — `blocker-chain`: walks multi-hop `"is blocked by"` links (depth 4 / 12 nodes, cycle-safe), hydrates every blocker via full Jira reads so assignees and creation timestamps are never dropped, distinguishes confirmed `rootBlockers` from `unknownFrontiers`, and surfaces 90-day commenters and linked goals.
3. **Who can unblock it?** — `who-can-unblock`: walks the full blocker chain (falling back to the item's own assignee/commenters when link-less), prioritizes root owners and blocker assignees ahead of pure commenters, and enriches top candidates with their Atlassian teams.

## Architecture

```mermaid
flowchart LR
  Panel["Jira Issue Panel (UI Kit 2 @forge/react)"] -->|invoke| Resolver["panelHandler (@forge/resolver)"]
  Rovo["Rovo Chat Agent (rovo:agent)"] -->|GET actions| Actions["blockedIssues / blockerChain / whoCanUnblock"]
  MCP["MCP Clients (rovo:mcp)"] -->|GET tools| Actions
  Resolver --> Engine["Shared Multi-Hop Walker & Ranking (src/index.js + src/analysis.mjs)"]
  Actions --> Engine
  Engine -->|asUser REST v3 + changelog| Jira["Jira Cloud REST API"]
  Engine -->|asUser GraphQL P90D| TWG["Teamwork Graph (src/twg.mjs)"]
```

## How it works

- **Forge** app (`nodejs22.x` runtime) exposing a native `jira:issuePanel` and right-sidebar `jira:issueContext` (`render: native`, `@forge/react` UI Kit 2 with a read-only **Escalation Brief** preview), `rovo:agent` + 3 GET `action` modules, and `rovo:mcp` tools at `https://mcp.atlassian.com/forge/<appId>` (with `app.rovo` progressive-discovery metadata).
- **Jira REST v3** (`asUser`) for resilient JQL issue search, full blocker hydration (`/rest/api/3/issue/{key}` so `assignee` and `created` are always populated), changelog-based `blockedForDays` calculation, and `statusCategory.key === 'done'` checks.
- **Teamwork Graph API** (Preview, curated queries via `api.asUser().requestTeamworkGraph`) for 90-day comment authors (`jiraWorkItemComments`), Atlassian teams (`atlassianUserInTeams`), and linked goals (`jiraWorkItemGoals`). The client (`src/twg.mjs`) enforces `[company]_[operation]` naming, 25-row `after` cursor paging with loop/missing-cursor/`pageInfo` checks, retries on transient/timeout errors (without retrying auth failures or swallowing `NEEDS_AUTHENTICATION_ERR`), and a 14-second soft deadline budget.
- **Strict honesty & prompt safety:** Every partial read, truncation, cycle, or unexpanded frontier is surfaced in `notes`, `unknownFrontiers`, and `cycles`; `prompts/prompt.md` treats Jira/TWG strings strictly as passive untrusted data.

## Layout

```text
manifest.yml            jira:issuePanel + jira:issueContext + rovo:agent + rovo:skill + rovo:mcp + 3 actions + 8 scopes
prompts/prompt.md       agent instructions and untrusted-data grounding
skills/blocker-playbook/SKILL.md  open-source Agent Skills playbook for Rovo and third-party MCP clients
src/frontend/index.jsx  native UI Kit 2 Jira Issue Panel / sidebar panel (@forge/react)
src/frontend/context.jsx  entry point for the right-sidebar jira:issueContext module
src/index.js            actions, shared multi-hop walker, and panel resolver
src/twg.mjs             Teamwork Graph curated-query client (paging, retries, budgets)
src/analysis.mjs        pure helpers (hydration, changelog age, BFS summary, ranking)
test/                   76 automated unit + mocked handler/TWG/panel regression tests
```

## Develop / test

```bash
npm install       # installs @forge/api, @forge/react, @forge/bridge, @forge/resolver
npm test          # 76 automated unit + mocked handler/TWG/panel tests
forge register blocker-radar
forge lint
forge deploy -e development
forge install -e development --site <site>.atlassian.net --product jira
```

Owner deployment walkthrough: `DEPLOY_STEPS.md`. Submission form text: `SUBMISSION.md`.

## Notes & limits

- Teamwork Graph is a Preview API; scopes are per object type and a missing scope returns empty data — all eight scopes in `manifest.yml` are required.
- Installing an app with graph scopes requires an organization admin on the site.
- Rovo chat requires a paid Jira plan (a Standard/Premium trial includes it); the native Jira Issue Panel also works directly on issue views without opening chat.
- Read-only by design: no `write:jira-work` scope, no mutations, and no external data egress. Remote MCP clients must authorize user-scoped Atlassian access when prompted before querying tools (interactive `NEEDS_AUTHENTICATION_ERR` consent flows are never swallowed).

## License & Acknowledgements

- Licensed under the **MIT License** ([`LICENSE`](LICENSE)).
- The Teamwork Graph curated-query helper pattern (`[company]_[operation]` naming, 25-row cursor paging, and transient error notes) builds on conventions documented in [Atlassian's Teamwork Graph developer reference](https://developer.atlassian.com/platform/teamwork-graph/) and Mihai Perdum's public *"Work Context Guide"* Forge + Teamwork Graph tutorial.
