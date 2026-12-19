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

## Seed demo data & test live (Done & verified 2026-12-19)

1. Run `node scripts/seed-demo.mjs` (uses `ATLASSIAN_API_TOKEN` or prompts hidden) to create project `ORB` (`ORB-1` In Progress + Flagged -> blocked by `ORB-2` (2 comments) -> blocked by `ORB-3` (2 comments); `ORB-4` Done closed blocker; `ORB-5` Flagged with no links).
2. Complete the one-time Jira welcome wizard on first visit (`Software development`).
3. **Unlock Rovo Chat (start the trial right before recording):** Free developer sites do NOT include Rovo Chat. When you are ready to record, start the **7-day free Jira Standard (or Premium) trial** in `https://admin.atlassian.com` -> Billing -> Orders/Plans (no credit card upfront; reverts to Free automatically after 7 days and the site stays alive for judging through Feb 3, 2027). Starting it right before recording avoids wasting the 7-day Rovo window. Judges test Rovo on their own Rovo-enabled environment via the Sharing install link.
4. Open `https://mdalguneid.atlassian.net/browse/ORB-1` in Jira:
   - Dismiss the cookie banner (**Only necessary**) and any **Quickstart** popup.
   - **Right sidebar:** expand the **BlockerRadar** panel directly under the issue fields (added in v2.3.0 via `jira:issueContext`).
   - **Main column:** click the **sliders icon (`View app actions`)** at the top-right of the main column -> **BlockerRadar**, then expand the **BlockerRadar** section.
   - Verified live: pills (`In Progress`, `2 open blockers`, `Depth 2`), `Confirmed Root Blocker(s): ORB-3`, L1 `ORB-2` / L2 `ORB-3` chain, `Who Can Unblock` with Teamwork Graph comment counts (`commented 2x`), and **Escalation Brief** inline panel.
5. Enable MCP tools for the MCP bonus (already done 2026-12-19):
   - **Atlassian Administration -> Apps -> Sites -> your site -> Connected apps -> BlockerRadar -> Details tab -> Tools (bottom of page) -> "Expose tools to MCP-compatible apps" -> Enable tools**.
   - Endpoint: `https://mcp.atlassian.com/forge/ade779ed-8644-4a43-b675-338b594a8249`.
6. Check `forge logs -e production` — verified structured JSON (`panel-brief` `ok:true`, ~3s).

## Record demo video (< 5 minutes, Public on YouTube)

*(Rules §4 reminder: use no copyrighted music and show no unlicensed third-party trademarks in the recording. Hide the bookmarks bar with `Ctrl+Shift+B` and close other AI tabs.)*

Shot list (~3 min — show the working panel FIRST, since judges may stop watching at 5 min):
1. `0:00–0:35`: Pitch ("blocked work is where delivery time goes to die") -> show `ORB-1` in Jira with the expanded **BlockerRadar panel** (2-hop chain, Root Blocker `ORB-3`, ranked `Who Can Unblock` with comment counts, and **Escalation Brief**).
2. `0:35–1:45`: Open Rovo Chat -> Change agent -> **Browse agents** -> **BlockerRadar** -> ask *"What is blocking this work item?"* and *"Who can unblock this work item?"* (Rovo replies can take ~30s; trim the waiting pause in the recording so the video stays snappy).
3. `1:45–2:15`: Show the **3 MCP tools** enabled (`https://mcp.atlassian.com/forge/ade779ed-8644-4a43-b675-338b594a8249`).
4. `2:15–2:50`: Show `forge logs` JSON lines + `npm test` (`76/76 pass`), close with *"100% read-only, asUser permission-filtered, honest about partial reads and cycles, powered by Jira + Teamwork Graph + Rovo + MCP."*

## Submit on Devpost (before Tue Dec 22, 20:00 UTC / 1:00 PM Calgary MST)

1. Go to `https://codegeist2026.devpost.com/` -> Join Hackathon -> Submit.
2. Category: **Apps for Software Teams**.
3. Bonus prizes: select **Best Agents - Rovo/Assignable agents**, **Best app with Atlassian MCP**, and **Best apps with Teamwork Graph integration**.
4. Paste text from `SUBMISSION.md`, upload `docs/screenshots/blocker-radar-panel.png` as the Devpost gallery/thumbnail image, and save confirmation screenshot.
   *(Note: Codegeist Rules §8 cap each submission at **one Grand Prize + one Bonus Prize**; selecting all 3 bonus prizes is optimal since we are not submitting to Marketplace — submitting to Marketplace would disable the required Sharing installation link.)*

## Do NOT

- Do **not** submit this App ID to the Atlassian Marketplace (Marketplace listing disables installation-link sharing).
- Do **not** commit any API key or token — this app uses Forge `asUser()` with zero external keys.
