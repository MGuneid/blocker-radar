# BlockerRadar — Codegeist 2026 submission form text

The production installation link is filled in below. Replace `<VIDEO_URL>` after recording Step 4 before pasting. Everything else is ready.

## Project name and tagline

`BlockerRadar — a native Jira Issue Panel, Rovo agent, and MCP server that explains what is blocking your work items, how long they have been blocked, and who can unblock them.`

## Category

Apps for Software Teams

## Bonus prizes

- Best Agents - Rovo/Assignable agents (`rovo:agent` module)
- Best app with Atlassian MCP (`rovo:mcp` module)
- Best apps with Teamwork Graph integration (consumes the Teamwork Graph API)

## Description (text description field)

Blocked work is where delivery time goes to die. The context that explains a blocker is scattered across issue links, status changelogs, comments, teams, and goals — so "why is this stuck?" usually means twenty minutes of tab-hopping. BlockerRadar surfaces the answer directly inside a **native Jira Issue Panel**, in **Rovo Chat**, and over **Atlassian MCP**.

One shared multi-hop engine powers three read-only capabilities:

1. **What is blocked?** — finds blocked or flagged work items in a project (falling back to `Flagged = Impediment`, `status = "Blocked"`, or a bounded inward `"is blocked by"` link scan when the combined JQL query returns HTTP 400; scans the most recently updated Jira page(s) first) and computes true `blockedForDays` from Jira status/flag changelogs alongside total `issueAgeDays`.
2. **What exactly is blocking this?** — walks the multi-hop `"is blocked by"` link chain up to 4 hops (cycle-safe, depth-bounded), hydrates every blocker via full Jira reads so assignees and timestamps are present, separates confirmed `rootBlockers` from unresolved `unknownFrontiers`, and loads 90-day comment authors and linked Atlassian goals.
3. **Who can unblock it?** — ranks candidates across the full blocker chain: root-blocker and direct-blocker assignees first, then the most active recent commenters (keyed strictly by `accountId`), enriched with their Atlassian teams (`atlassianUserInTeams`), plus a one-click **Read-Only Escalation Brief** in the Issue Panel.

Design principles: every read runs **as the person asking** (`asUser`), partial reads, cycles, and depth caps are surfaced explicitly in `notes` and `unknownFrontiers` instead of guessed, and Rovo treats returned Jira/TWG text strictly as untrusted data.

## How it meets the main technology requirement

BlockerRadar is a Forge app (`nodejs22.x` runtime) integrating:
- **Jira Cloud UI & REST v3:** A native UI Kit 2 `jira:issuePanel` and right-sidebar `jira:issueContext` (`@forge/react` + `@forge/bridge` + `@forge/resolver`) plus `asUser().requestJira` for resilient JQL searches, full blocker hydration, `statusCategory`-aware done detection, and changelog blocked-duration calculation.
- **Rovo Agent & MCP Server:** A `rovo:agent` and `rovo:mcp` server sharing three `actionVerb: GET` actions with automatic screen-context and `serverInfo` base-URL resolution.
- **Teamwork Graph API:** Curated GraphQL queries via `api.asUser().requestTeamworkGraph` (`jiraWorkItemComments`, `jiraWorkItemGoals`, `atlassianUserInTeams`) with `[company]_[operation]` validation, loop-safe 25-row `after` cursor paging, timeout/429 retries, and a 14-second soft deadline budget.

## Testing instructions (judges)

1. Install with the installation link: `https://developer.atlassian.com/console/install/ade779ed-8644-4a43-b675-338b594a8249?signature=AYABeHKQCqc72DLhTNuRmCq1mZ4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAABkaCTupQjAyvVctcb6FAI%2F%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLbalaXggdEblb0XBedSzFffA7JAhw6YObaGk2fSU01Z24pUjEii232IlTL8xAyURzHTTNq8fx8XvcKxmWzBbkhNfA%3D&product=jira` (Jira; an org admin must approve the 8 read-only scopes, including 6 Teamwork Graph per-object scopes).
2. Open any Jira work item in a project with `"blocks"` issue links or a `Blocked`/`Flagged` status:
   - **Right sidebar:** expand the **BlockerRadar** issue-context panel directly under the issue fields.
   - **Main column:** click the **sliders icon (`View app actions`)** at the top-right of the work item -> **BlockerRadar** to open the full-width panel above Activity.
   - Click **Escalation Brief** inside the panel to view the copyable read-only summary.
3. Enable MCP tools (for the MCP bonus): **Atlassian Administration -> Apps -> Sites -> your site -> Connected apps -> BlockerRadar -> Details tab -> Tools -> "Expose tools to MCP-compatible apps" -> Enable tools**. Endpoint: `https://mcp.atlassian.com/forge/ade779ed-8644-4a43-b675-338b594a8249`. Remote MCP users must complete the Atlassian user-consent prompt before calling tools (`asUser` permissions).
4. Open Rovo Chat -> Change agent -> **Browse agents** -> **BlockerRadar**, and try the three conversation starters. For the richest test, seed a 2–3 hop `"blocks"` chain with assignees and comments on the **blocker** issues (an optional `node scripts/seed-demo.mjs` creates a trademark-free `ORB` demo project); on link-less issues, BlockerRadar falls back to the item's own owner/commenters with an explicit note.
5. No API keys or external services are needed. Rovo chat requires a paid-plan or Standard/Premium trial Jira site; the native Jira Issue Panel and sidebar panel run directly on the issue screen.

## Bonus write-up: Best app with Atlassian MCP

The same three read-only GET actions are exposed through `rovo:mcp` (`blocked-issues`, `blocker-chain`, `who-can-unblock`) so Rovo Studio custom agents or third-party MCP clients can query blocker chains and owners with the invoking user's own permissions, falling back cleanly to `serverInfo` URLs and explicit key prompts when Jira screen context is absent. The open-source Agent Skills playbook at [`skills/blocker-playbook/SKILL.md`](skills/blocker-playbook/SKILL.md) can be added to third-party MCP clients (Claude Code, Cursor, Codex) to orchestrate the tools safely with the same honesty and prompt-injection rules.

## Bonus write-up: Best apps with Teamwork Graph integration

BlockerRadar consumes the Teamwork Graph Preview API via curated queries for 90-day blocker comment authors (`jiraWorkItemComments`), Atlassian team memberships (`atlassianUserInTeams`), and linked goals (`jiraWorkItemGoals`), declaring all six per-object graph scopes and handling page-2 errors, cursor anomalies, and transient timeouts explicitly so partial reads never masquerade as complete data.

## Bonus write-up: Best Agents - Rovo/Assignable agents

The `rovo:agent` combines three automation-safe GET actions, hardened `prompts/prompt.md` grounding (prompt-injection defense, `webUrl` fallback, cycle/frontier/`hasMore`/`truncated` honesty), and multi-hop root-cause + owner-first ranking across 77 automated tests (`npm test`).

## Demo video and gallery image

- Demo video: `<VIDEO_URL>` (**Public** YouTube — required by Official Rules §4, not Unlisted — under 5 minutes)
- Devpost gallery / thumbnail image: `docs/screenshots/blocker-radar-panel.png` (live capture of the Jira Issue Panel on `ORB-1`)

## GitHub repository (optional field)

`https://github.com/MGuneid/blocker-radar` — full source, 77 automated tests, MIT-licensed Agent Skills playbook under `skills/blocker-playbook/`.

## Feedback for Atlassian (optional field)

An operation-name validation error at request time (instead of HTTP 200 with a generic error) and embedding optional `assignee`/`created` fields inside Jira REST `issuelinks` would remove two major friction points for Forge + Teamwork Graph apps.
