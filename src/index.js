// BlockerRadar: three read-only Rovo/MCP actions that explain what blocks Jira work
// and who can unblock it. Jira REST (as the user) for issues and links, Teamwork
// Graph (as the user) for comments, teams and goals. Everything partial goes into
// `notes`; the agent prompt turns notes into "this may be incomplete".
import api, { route } from '@forge/api';
import { twgAll, Q, userAri, workItemAri } from './twg.mjs';
import {
  ageDays,
  extractBlockers,
  openBlockers,
  rankUnblockers,
  isDoneStatus,
} from './analysis.mjs';

const log = (event, data) => console.log(JSON.stringify({ app: 'blocker-radar', event, ...data }));

const askerOf = (payload) => payload?.context?.accountId || null;

const contextIssueKey = (payload) =>
  String(payload?.issueKey || payload?.context?.jira?.issueKey || '').trim().toUpperCase();

async function readIssue(key, fields) {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`);
  if (res.status === 404) return { error: `${key} does not exist or you cannot see it.` };
  if (!res.ok) return { error: `Could not read ${key} (${res.status}).` };
  return { issue: await res.json() };
}

async function commentersOf(cloudId, issueId, notes, label) {
  const r = await twgAll(
    'workItemComments',
    Q.workItemComments,
    { id: workItemAri(cloudId, issueId), since: 'P90D' },
    'jiraWorkItemComments',
  );
  if (!r.ok) notes.push(`comments on ${label} could not be read: ${r.error}`);
  else if (!r.complete) notes.push(`comment list for ${label} may be incomplete`);
  const byAuthor = new Map();
  for (const c of r.nodes) {
    const name = c.author?.name || 'unknown';
    const row = byAuthor.get(name) || { name, accountId: c.author?.accountId || null, comments: 0, lastAt: null };
    row.comments += 1;
    if (!row.lastAt || c.createdAt > row.lastAt) row.lastAt = c.createdAt;
    byAuthor.set(name, row);
  }
  return [...byAuthor.values()].sort((a, b) => b.comments - a.comments);
}

async function teamsOf(accountId, notes) {
  const r = await twgAll('userTeams', Q.userTeams, { userId: userAri(accountId) }, 'atlassianUserInTeams');
  if (!r.ok) notes.push(`teams could not be read: ${r.error}`);
  return r.nodes.map((t) => t.displayName);
}

// Action 1: which work items in a project are blocked or flagged, oldest first.
export async function blockedIssues(payload) {
  const t0 = Date.now();
  const notes = [];
  const projectKey = String(
    payload?.projectKey || payload?.context?.jira?.projectKey || '',
  ).trim().toUpperCase();
  if (!projectKey || !/^[A-Z][A-Z0-9_]{1,30}$/.test(projectKey)) {
    return { error: 'Which project? Give me a project key such as ORB.' };
  }
  const jql = `project = ${projectKey} AND statusCategory != Done AND (status = Blocked OR Flagged = Impediment) ORDER BY created ASC`;
  const res = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&maxResults=50&fields=summary,status,assignee,created,issuelinks`,
  );
  if (!res.ok) {
    return { error: `Search failed (${res.status}). Check the project key and that Flagged/Blocked exist on this site.` };
  }
  const body = await res.json();
  const issues = Array.isArray(body?.issues) ? body.issues : [];
  const now = Date.now();
  const rows = issues.map((i) => {
    const blockers = extractBlockers(i.fields);
    return {
      key: i.key,
      summary: i.fields?.summary ?? null,
      status: i.fields?.status?.name ?? null,
      assignee: i.fields?.assignee?.displayName ?? null,
      blockedForDays: ageDays(i.fields?.created, now),
      openBlockers: openBlockers(blockers).map((b) => b.key),
      webUrl: `${payload?.context?.siteUrl || ''}/browse/${i.key}`,
    };
  });
  if (body?.isLast === false) notes.push('showing the first 50 blocked items; there are more');
  log('blocked-issues', { ms: Date.now() - t0, project: projectKey, count: rows.length });
  return { project: projectKey, blockedCount: rows.length, items: rows, notes };
}

// Action 2: the full blocker chain for one work item.
export async function blockerChain(payload) {
  const t0 = Date.now();
  const notes = [];
  const key = contextIssueKey(payload);
  if (!key) return { error: 'Which work item? Give me a key such as ORB-12.' };
  const { issue, error } = await readIssue(key, 'summary,status,assignee,created,issuelinks');
  if (error) return { error };
  const cloudId = payload?.context?.cloudId;
  const blockers = extractBlockers(issue.fields);
  const open = openBlockers(blockers);
  const now = Date.now();

  // TWG commenter reads need the numeric issue id, which link objects do not carry;
  // read each open blocker once for its id, then its 90-day commenters.
  const detailed = [];
  for (const b of open.slice(0, 10)) {
    const row = { ...b, blockedForDays: ageDays(b.created, now), commenters: [] };
    if (cloudId) {
      const r = await readIssue(b.key, 'summary');
      if (r.issue?.id) {
        row.commenters = (await commentersOf(cloudId, r.issue.id, notes, b.key)).slice(0, 5);
      }
    } else {
      notes.push('site context missing; commenters could not be read');
    }
    detailed.push(row);
  }

  const goalsRes = await twgAll(
    'workItemGoals',
    Q.workItemGoals,
    { id: workItemAri(cloudId, issue.id) },
    'jiraWorkItemGoals',
  );
  if (!goalsRes.ok) notes.push(`goals could not be read: ${goalsRes.error}`);

  log('blocker-chain', { ms: Date.now() - t0, key, blockers: blockers.length, open: open.length });
  return {
    workItem: {
      key,
      summary: issue.fields?.summary ?? null,
      status: issue.fields?.status?.name ?? null,
      assignee: issue.fields?.assignee?.displayName ?? null,
    },
    openBlockers: detailed.map(({ assigneeAccountId, ...rest }) => rest),
    resolvedBlockers: blockers.filter((b) => b.done).map((b) => b.key),
    goals: goalsRes.nodes.map((g) => ({ name: g.name, url: g.url })),
    notes,
  };
}

// Action 3: rank the people most able to unblock one work item.
export async function whoCanUnblock(payload) {
  const t0 = Date.now();
  const notes = [];
  const key = contextIssueKey(payload);
  if (!key) return { error: 'Which work item? Give me a key such as ORB-12.' };
  const { issue, error } = await readIssue(key, 'summary,status,issuelinks');
  if (error) return { error };
  const cloudId = payload?.context?.cloudId;
  const open = openBlockers(extractBlockers(issue.fields));
  if (open.length === 0) {
    return { workItem: key, answer: `${key} has no open "is blocked by" links.`, candidates: [], notes };
  }

  const detailed = [];
  for (const b of open.slice(0, 8)) {
    const r = await readIssue(b.key, 'summary');
    let commenters = [];
    if (r.issue?.id && cloudId) {
      commenters = (await commentersOf(cloudId, r.issue.id, notes, b.key)).slice(0, 5);
    } else if (!cloudId) {
      notes.push('site context missing; commenters could not be read');
    }
    detailed.push({
      key: b.key,
      assignee: b.assignee ? { name: b.assignee, accountId: b.assigneeAccountId } : null,
      commenters,
    });
  }
  const ranked = rankUnblockers(detailed).slice(0, 8);
  for (const p of ranked.slice(0, 3)) {
    if (p.accountId) p.teams = await teamsOf(p.accountId, notes);
  }
  log('who-can-unblock', { ms: Date.now() - t0, key, blockers: open.length, candidates: ranked.length });
  return {
    workItem: key,
    blockedBy: open.map((b) => b.key),
    candidates: ranked,
    notes: [...new Set(notes)],
  };
}

// Re-export for tests that want the raw helpers next to the actions.
export { extractBlockers, openBlockers, rankUnblockers, isDoneStatus };
