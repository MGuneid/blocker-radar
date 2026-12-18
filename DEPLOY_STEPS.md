# BlockerRadar — owner deployment steps (Codegeist 2026)

Cost: **$0** (free Atlassian account + free Jira Standard/Premium trial site for Rovo).
Deadline: **Tue Dec 22, 2026, 12:00 PM PST (= 20:00 UTC = 1:00 PM Calgary MST / 2:00 PM PC clock; aim to submit by 19:00 UTC / 12:00 PM Calgary MST / 1:00 PM PC clock)**.

## One-time setup (20 min)

1. Check Node & Forge CLI on this PC (already installed — **do NOT downgrade to `@forge/cli@14.2.0`**):
   ```powershell
   node -v                              # expect v26.15.0 (already active)
   forge --version                      # expect 16.1.0 (or upgrade to 16.2.0 to silence the Node 26 warning)
   ```
   Optional cleanup before upgrading/logging in on `16.2.0` (prevents `forge login` from writing Forge configs into other AI tools):
   ```powershell
   forge settings set usage-analytics false
   forge settings set skills-auto-install false
   ```
2. Create a free Atlassian account at `https://id.atlassian.com` if needed.
3. Create a Jira site WITH Rovo at `https://developer.atlassian.com/cloud/` using a **Jira Standard (or Premium, if showing Goals) trial** site (`<yoursite>.atlassian.net`). Make sure you are **organization admin** (default on your own trial site) so Teamwork Graph scopes can be approved, and keep the trial/developer site active through **Feb 3, 2027** (end of judging).
4. Log in: `forge login`.

## Register & deploy to development (15 min)

1. In PowerShell inside `D:\Bounty_Team\hackathons\builds\blocker-radar`:
   ```powershell
   cd D:\Bounty_Team\hackathons\builds\blocker-radar
   npm install
   npm test                             # expect: 76 pass, 0 fail
   forge register blocker-radar         # writes the real app.id directly into manifest.yml (replaces forge create)
   forge lint
   forge deploy -e development
   forge install -e development --site <yoursite>.atlassian.net --product jira
   forge install list
   ```
   *(Note: keep `app.rovo` omitted while Forge CLI `16.1/16.2` schemas do not accept it yet; deploy for Codegeist before **Jan 5, 2027**, when Atlassian begins requiring `app.rovo` on `rovo:mcp` apps.)*

## Test production Sharing EARLY (do this before recording!)

Because `rovo:agent` is documented as EAP, verify early that production Sharing works on your App ID:
1. `forge deploy -e production`
2. Go to `https://developer.atlassian.com/console/myapps/` -> **BlockerRadar** -> **Distribution** -> Edit -> **Sharing** (NOT "Sharing within organization") -> fill app details -> choose Jira -> copy the **installation link**.
3. Open the link in an incognito window to confirm it renders cleanly.

## Seed demo data & test live (20 min)

1. In Jira, create a demo project (e.g. `ORB`) with ~6–8 issues forming a **real multi-hop chain**:
   - `ORB-1` (Blocked — transitioned from `To Do` to `Blocked` so changelog shows `blockedForDays`) **is blocked by** `ORB-2`
   - `ORB-2` (In Progress, assigned to Teammate A) **is blocked by** `ORB-3`
   - `ORB-3` (To Do, assigned to Teammate B — **add 2–3 comments on `ORB-3` and `ORB-2`!** Comments must be on the **blocker** issues so `who-can-unblock` ranks commenters too!)
   - Plus 1 **Done / Cancelled** blocker on `ORB-1` (shows closed blockers are filtered out) and 1 **Flagged** issue with no links.
   - *(Optional on Premium trial)* Link an Atlassian Goal to `ORB-1`.
2. Open `ORB-1` in Jira:
   - Check the **BlockerRadar** panel directly on the ticket (status lozenges, `ORB-3` confirmed Root Blocker, ranked `Who Can Unblock` with teams, click **Escalation Brief**).
3. Open **Rovo Chat** on `ORB-1` -> Change agent -> Browse agents -> **BlockerRadar** -> run all 3 conversation starters.
4. Enable MCP tools for the MCP bonus:
   - **Atlassian Administration -> Apps -> Sites -> your site -> Connected apps -> BlockerRadar -> Details tab -> Tools (bottom of page) -> "Expose tools to MCP-compatible apps" -> Enable tools**.
   - Endpoint: `https://mcp.atlassian.com/forge/<appId-uuid>` (remote MCP users must complete the Atlassian user-consent prompt when first invoking tools).
   - Show the 3 MCP tools (`blocked-issues`, `blocker-chain`, `who-can-unblock`) listed in Rovo Studio or an MCP client.
5. Check `forge logs -e production` (or `-e development`) — verify structured JSON lines appear for each action.

## Record demo video (< 5 minutes, Public on YouTube)

*(Rules §4 reminder: use no copyrighted music and show no unlicensed third-party trademarks in the recording.)*

Shot list (~3 min):
1. `0:00–0:20`: Pitch ("blocked work is where delivery time goes to die") -> show `ORB-1` in Jira with the live **BlockerRadar Issue Panel** showing the 2-hop chain, Root Blocker `ORB-3`, ranked unblockers with teams, and **Escalation Brief**.
2. `0:20–1:30`: Open Rovo Chat -> ask *"Which blocked items can my team unblock today?"* -> *"What is blocking this work item?"* -> *"Who can unblock this work item?"*
3. `1:30–2:15`: Show the **3 MCP tools** enabled (`https://mcp.atlassian.com/forge/<appId-uuid>`) and run one MCP query.
4. `2:15–2:50`: Show `forge logs` JSON lines + `npm test` (`76/76 pass`), close with *"100% read-only, asUser permission-filtered, honest about partial reads and cycles, powered by Jira + Teamwork Graph + Rovo + MCP."*

## Submit on Devpost (before Tue Dec 22, 20:00 UTC / 1:00 PM Calgary MST)

1. Go to `https://codegeist2026.devpost.com/` -> Join Hackathon -> Submit.
2. Category: **Apps for Software Teams**.
3. Bonus prizes: select **Best Agents - Rovo/Assignable agents**, **Best app with Atlassian MCP**, and **Best apps with Teamwork Graph integration**.
4. Paste text from `SUBMISSION.md`, fill your production `<INSTALL_LINK>` and **Public** YouTube `<VIDEO_URL>`, and save confirmation screenshot.

## Do NOT

- Do **not** submit this App ID to the Atlassian Marketplace (Marketplace listing disables installation-link sharing).
- Do **not** commit any API key or token — this app uses Forge `asUser()` with zero external keys.
