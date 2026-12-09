# BlockerRadar — owner deployment steps (Codegeist 2026)

Cost: $0 (free Atlassian account + free Forge developer site; Rovo chat needs a paid-plan
TRIAL site — a Standard trial includes Rovo). Deadline: Tue Dec 22, 2026, 12:00 PM PT
(= 1:00 PM Calgary). Do this AFTER CoinGecko (Dec 15) and Gno (Dec 17).

Time: about 2 hours deploy + test, 45 min video, 15 min form.

## One-time setup (30 min)

1. Install Forge CLI (once, in PowerShell) — PINNED to 14.2.0, verified on this PC:
   `npm install -g @forge/cli@14.2.0`
   (Do NOT install @latest: CLI 16.x refuses this PC's Node v24.21.0 and demands
   ^24.22.1. 14.2.0 runs fine and prints a harmless "out of date" warning.)
   Then disable the analytics prompt so commands work in scripts:
   `forge settings set usage-analytics false`
2. Make a free Atlassian account at https://id.atlassian.com if you have none.
3. Create a developer site WITH Rovo: run `forge create` later will prompt, or go to
   https://developer.atlassian.com/cloud/ and create a **Jira Standard trial** site
   (trial = free, includes Rovo). Note the site name: `<yoursite>.atlassian.net`.
4. Log the CLI in: `forge login` (opens the browser; use the Atlassian account).
5. You must be **organization admin** on the site (you are, on your own dev site) —
   the Teamwork Graph scopes need admin consent at install time.

## Create the app id and deploy (30 min)

1. In PowerShell:
   ```
   cd D:\Bounty_Team\hackathons\builds\blocker-radar
   npm install
   forge create
   ```
   Pick any name (e.g. `blocker-radar`), the **blank** template, then COPY the
   `app.id` line from the generated manifest into OUR `manifest.yml`
   (replace `REPLACE-WITH-YOUR-APP-ID-FROM-FORGE-CREATE`). Keep our manifest otherwise.
2. `forge login` FIRST (lint refuses to run logged-out), then `forge lint` — must pass. If the `rovo:mcp` or `rovo:agent` schema changed since
   Dec 2026, follow the error text and https://developer.atlassian.com/platform/forge/manifest-reference/
3. `npm test` — must print 7 pass, 0 fail.
4. `forge deploy -e development`
5. `forge install -e development --site <yoursite>.atlassian.net --product jira`
   (approve the 8 scopes when asked)
6. `forge install list` — confirm the development row shows your site + Jira.

## Test the agent (20 min)

1. In Jira, create a demo project (or use the sample one) with ~8 issues:
   make 2 issues with status Blocked, link them with "blocks" links to 2 other open
   issues, assign different people, add a few comments. (This is the demo data for the video.)
2. Open one blocked issue -> **Open Rovo Chat** -> Change agent -> Browse agents ->
   **BlockerRadar** (if it does not appear in the small search box, use Browse agents).
3. Ask all three conversation starters. Each answer should name real keys/people.
4. `forge logs -e development` — you should see one JSON line per action.

## MCP bonus evidence (15 min)

1. In Atlassian Administration: Apps > Sites > your site > Connected apps -> BlockerRadar ->
   turn the tools ON (external MCP exposure is off by default).
2. The tools endpoint is `https://mcp.atlassian.com/forge/<appId-uuid>`.
3. In the video, show the three tools listed in Rovo Studio (or any MCP client) —
   that is the "Best app with Atlassian MCP" evidence.

## Share for judges (10 min) — REQUIRED, judges cannot use `forge install`

1. `forge deploy -e production`
2. Developer console (https://developer.atlassian.com/console/myapps/) -> BlockerRadar ->
   **Distribution** -> Edit -> **Sharing** (NOT "Sharing within organization") ->
   fill app details -> choose Jira -> copy the **installation link**.
3. Open the link in an incognito window to confirm it renders.

## Video (45 min) — under 5 minutes, public on YouTube

Shot list (~3 min): 15s pitch ("blocked work is where delivery time goes to die") ->
show the demo board with blocked issues -> ask "Which blocked items can my team unblock
today?" -> open one blocked issue, ask "What is blocking this work item?" (chain answer) ->
ask "Who can unblock this work item?" (ranked people + teams) -> show the MCP tools list ->
show `forge logs` JSON lines -> close with "read-only, permission-filtered, powered by
Teamwork Graph". Say the limitation out loud: Preview API, partial reads are flagged.

## Submit (15 min)

1. https://codegeist2026.devpost.com -> Join Hackathon (free Devpost account) -> Submit.
2. Category: **Apps for Software Teams**.
3. Bonus prizes: tick **Best Agents - Rovo/Assignable agents**, **Best app with
   Atlassian MCP**, **Best apps with Teamwork Graph integration** (one entry can only
   WIN one bonus, but entering all three is allowed).
4. Paste the texts from SUBMISSION.md. Add the installation link, the YouTube link,
   and the setup steps (point to README + "no config needed beyond install").
5. Screenshot the confirmation. Winners ~Feb 15, 2027.

## Do NOT

- Do not submit the app to the Marketplace (a Marketplace review blocks the
  installation-link sharing; the rules need the link).
- Do not put any API key in the repo — this app needs none.
- Do not edit after the deadline; submit the finished version.
