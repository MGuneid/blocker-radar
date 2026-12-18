// BlockerRadar: read-only Rovo agent, MCP server, and native Jira Issue Panel
// explaining what blocks Jira work and who can unblock it.
import api, { route } from '@forge/api';
import { makeResolver } from '@forge/resolver';
import { twgAll, Q, userAri, workItemAri } from './twg.mjs';
import {
  ageDays,
  buildEscalationBrief,
  computeBlockedSince,
  extractBlockers,
  extractSiteUrlFromJiraUrl,
  hydrateBlocker,
  isDoneStatus,
  issueKeyFromJiraUrl,
  issueWebUrl,
  normalizeIssueKey,
  normalizeProjectKey,
  openBlockers,
  rankUnblockers,
  summarizeBlockerTree,
} from './analysis.mjs';

const SOFT_BUDGET_MS = 14_000;
const serverUrlCache = new Map();

const log = (event, data) => console.log(JSON.stringify({ app: 'blocker-radar', event, ...data }));

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function cloudIdFromAri(ari) {
  const m = String(ari || '').match(/^ari:cloud:jira::site\/([^/\s]+)$/);
  return m ? m[1] : null;
}

async function readJiraJson(pathRoute, label) {
  try {
    const res = await api.asUser().requestJira(pathRoute);
    if (res.status === 404) {
      return { ok: false, status: 404, error: `${label} does not exist or you cannot see it.`, data: null };
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      return {
        ok: false,
        status: res.status,
        error: res.ok ? `Malformed JSON from Jira while reading ${label}.` : `Could not read ${label} (${res.status}).`,
        data: null,
      };
    }
    if (!res.ok) {
      const msg = Array.isArray(data?.errorMessages) && data.errorMessages[0]
        ? `: ${String(data.errorMessages[0]).slice(0, 140)}`
        : '';
      return { ok: false, status: res.status, error: `Could not read ${label} (${res.status}${msg}).`, data };
    }
    if (!isPlainObject(data)) {
      return { ok: false, status: res.status, error: `Unexpected empty or invalid Jira body for ${label}.`, data: null };
    }
    return { ok: true, status: res.status, data, error: null };
  } catch (e) {
    return { ok: false, status: 0, error: `Jira request failed for ${label}: ${String(e?.message || e).slice(0, 120)}`, data: null };
  }
}

async function resolveRuntimeContext(payload, context) {
  const pCtx = payload?.context || {};
  const contexts = Array.isArray(context?.installation?.contexts) ? context.installation.contexts : [];
  const jiraContexts = contexts.filter((c) => {
    const ari = String(c?.ari || c?.contextAri || '');
    return ari.startsWith('ari:cloud:jira:') || c?.type === 'jira';
  });
  const matchedJira = jiraContexts.length === 1 ? jiraContexts[0] : null;

  const cloudId =
    pCtx.cloudId ||
    context?.cloudId ||
    matchedJira?.cloudId ||
    cloudIdFromAri(matchedJira?.ari || matchedJira?.contextAri) ||
    cloudIdFromAri(context?.installContext) ||
    null;

  let siteUrl =
    extractSiteUrlFromJiraUrl(pCtx.siteUrl) ||
    extractSiteUrlFromJiraUrl(pCtx.jira?.url) ||
    extractSiteUrlFromJiraUrl(context?.siteUrl) ||
    extractSiteUrlFromJiraUrl(context?.jira?.url) ||
    null;

  if (!siteUrl) {
    if (cloudId && serverUrlCache.has(cloudId)) {
      siteUrl = serverUrlCache.get(cloudId);
    } else {
      const info = await readJiraJson(route`/rest/api/3/serverInfo`, 'Jira serverInfo');
      const base = info.ok ? extractSiteUrlFromJiraUrl(info.data?.baseUrl) : null;
      if (cloudId && base) serverUrlCache.set(cloudId, base);
      siteUrl = base;
    }
  }

  return { cloudId, siteUrl };
}

function resolveIssueKey(payload, context) {
  const rawExplicit = payload?.issueKey;
  if (rawExplicit !== undefined && rawExplicit !== null && String(rawExplicit).trim() !== '') {
    const valid = normalizeIssueKey(rawExplicit);
    return valid ? { key: valid } : { error: 'Which work item? Give me a valid key such as ORB-12.' };
  }
  const rawCtx =
    payload?.context?.jira?.issueKey ??
    context?.jira?.issueKey ??
    context?.extension?.issue?.key;
  if (rawCtx !== undefined && rawCtx !== null && String(rawCtx).trim() !== '') {
    const valid = normalizeIssueKey(rawCtx);
    return valid ? { key: valid } : { error: 'Which work item? Give me a valid key such as ORB-12.' };
  }
  const fromUrl = issueKeyFromJiraUrl(payload?.context?.jira?.url || context?.jira?.url);
  if (fromUrl) return { key: fromUrl };
  return { error: 'Which work item? Give me a key such as ORB-12.' };
}

function resolveProjectKey(payload, context) {
  const rawExplicit = payload?.projectKey;
  if (rawExplicit !== undefined && rawExplicit !== null && String(rawExplicit).trim() !== '') {
    const valid = normalizeProjectKey(rawExplicit);
    return valid ? { key: valid } : { error: 'Which project? Give me a valid project key such as ORB.' };
  }
  const rawCtx =
    payload?.context?.jira?.projectKey ??
    context?.jira?.projectKey ??
    context?.extension?.project?.key;
  if (rawCtx !== undefined && rawCtx !== null && String(rawCtx).trim() !== '') {
    const valid = normalizeProjectKey(rawCtx);
    return valid ? { key: valid } : { error: 'Which project? Give me a valid project key such as ORB.' };
  }
  return { error: 'Which project? Give me a project key such as ORB.' };
}

async function readIssue(key, fields, { expandChangelog = false } = {}) {
  const validKey = normalizeIssueKey(key);
  if (!validKey) return { ok: false, error: 'Give me a valid work item key such as ORB-12.', issue: null, status: 400 };
  const path = expandChangelog
    ? route`/rest/api/3/issue/${validKey}?fields=${fields}&expand=changelog`
    : route`/rest/api/3/issue/${validKey}?fields=${fields}`;
  const r = await readJiraJson(path, validKey);
  if (!r.ok) return { ok: false, error: r.error, issue: null, status: r.status };
  return { ok: true, issue: r.data, error: null, status: r.status };
}

async function commentersOf(cloudId, issueId, notes, label, opts = {}) {
  const ari = workItemAri(cloudId, issueId);
  if (!ari) return [];
  const r = await twgAll(
    'workItemComments',
    Q.workItemComments,
    { id: ari, since: 'P90D' },
    'jiraWorkItemComments',
    4,
    opts,
  );
  if (!r.ok || !r.complete) {
    notes.push(`comments on ${label} may be incomplete (${r.error || 'partial read'})`);
  }
  const byAuthor = new Map();
  let anonIdx = 0;
  for (const c of r.nodes) {
    const name = typeof c?.author?.name === 'string' ? c.author.name.trim() : '';
    const accountId = typeof c?.author?.accountId === 'string' && c.author.accountId.trim()
      ? c.author.accountId.trim()
      : null;
    if (!name || name.toLowerCase() === 'unknown') continue;
    const mapKey = accountId ? `acct:${accountId}` : `anon:${anonIdx++}:${name}`;
    const row = byAuthor.get(mapKey) || { name, accountId, comments: 0, lastAt: null };
    row.comments += 1;
    if (!row.lastAt || (c.createdAt && c.createdAt > row.lastAt)) row.lastAt = c.createdAt;
    byAuthor.set(mapKey, row);
  }
  return [...byAuthor.values()].sort((a, b) => b.comments - a.comments || a.name.localeCompare(b.name));
}

async function teamsOf(accountId, notes, label, opts = {}) {
  const ari = userAri(accountId);
  if (!ari) return [];
  const r = await twgAll('userTeams', Q.userTeams, { userId: ari }, 'atlassianUserInTeams', 4, opts);
  if (!r.ok || !r.complete) {
    notes.push(`teams for ${label || 'candidate'} may be incomplete (${r.error || 'partial read'})`);
  }
  return r.nodes.map((t) => t?.displayName).filter(Boolean);
}

async function goalsOf(cloudId, issueId, notes, label, opts = {}) {
  const ari = workItemAri(cloudId, issueId);
  if (!ari) return [];
  const r = await twgAll('workItemGoals', Q.workItemGoals, { id: ari }, 'jiraWorkItemGoals', 4, opts);
  if (!r.ok || !r.complete) {
    notes.push(`goals for ${label} may be incomplete (${r.error || 'partial read'})`);
  }
  return r.nodes
    .filter((g) => g && (g.name || g.url))
    .map((g) => ({ name: g.name || null, url: g.url || null }));
}

async function mapChunked(items, chunkSize, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    const slice = items.slice(i, i + chunkSize);
    results.push(...(await Promise.all(slice.map(fn))));
  }
  return results;
}

// Shared bounded multi-hop BFS over open "is blocked by" links, hydrating every blocker
// via /rest/api/3/issue/{key} (fixes JRACLOUD-26917 missing assignee/created in issuelinks).
async function walkBlockerGraph(rootKey, rootIssue, rt, notes, { deadlineMs, fetchComments = true } = {}) {
  const MAX_DEPTH = 4;
  const MAX_VISITED = 12;
  const now = Date.now();
  const rootLinks = extractBlockers(rootIssue.fields);
  const resolved = rootLinks.filter((b) => b.done).map((b) => b.key);
  const cycles = [];
  const cycleSeen = new Set();
  const recordCycle = (fromKey, toKey) => {
    const label = `${fromKey} -> ${toKey}`;
    if (!cycleSeen.has(label)) {
      cycleSeen.add(label);
      cycles.push(label);
      notes.push(`cycle detected: ${label}`);
    }
  };

  const seen = new Set([rootKey]);
  let queue = [];
  for (const b of openBlockers(rootLinks)) {
    if (b.key === rootKey) {
      recordCycle(rootKey, rootKey);
    } else {
      queue.push({ item: b, depth: 1, blocksKey: rootKey, ancestors: new Set([rootKey]) });
    }
  }

  const detailed = [];
  let truncated = false;
  let missingCloudNoted = false;

  while (queue.length > 0 && detailed.length < MAX_VISITED) {
    if (Date.now() > deadlineMs) {
      notes.push('stopped walking early to stay within the action time budget');
      truncated = true;
      break;
    }

    const batch = [];
    while (queue.length > 0 && batch.length < 4 && detailed.length + batch.length < MAX_VISITED) {
      const next = queue.shift();
      if (seen.has(next.item.key)) continue;
      seen.add(next.item.key);
      batch.push(next);
    }
    if (batch.length === 0) break;

    const hydratedBatch = await Promise.all(
      batch.map(async ({ item: b, depth, blocksKey, ancestors }) => {
        const res = await readIssue(b.key, 'summary,status,assignee,created,issuelinks');
        if (res.error || !res.issue) {
          notes.push(`upstream links on ${b.key} could not be read: ${res.error || 'unknown error'}`);
          return {
            ok: false,
            ancestors,
            subOpen: [],
            row: {
              ...b,
              depth,
              blocks: blocksKey,
              webUrl: issueWebUrl(rt.siteUrl, b.key),
              issueAgeDays: ageDays(b.created, now),
              blockedForDays: null,
              expanded: false,
              blockedByKeys: null,
              commenters: [],
            },
          };
        }

        const full = hydrateBlocker(b, res.issue);
        let commenters = [];
        if (fetchComments) {
          if (rt.cloudId && full.id) {
            commenters = (await commentersOf(rt.cloudId, full.id, notes, full.key, { deadlineMs })).slice(0, 5);
          } else if (!rt.cloudId && !missingCloudNoted) {
            missingCloudNoted = true;
            notes.push('site context missing; commenters could not be read');
          }
        }

        const subLinks = extractBlockers(res.issue.fields);
        for (const sr of subLinks.filter((s) => s.done)) {
          if (!resolved.includes(sr.key)) resolved.push(sr.key);
        }
        const subOpen = openBlockers(subLinks);
        const childAncestors = new Set([...ancestors, full.key]);
        for (const sub of subOpen) {
          if (childAncestors.has(sub.key)) recordCycle(full.key, sub.key);
        }

        const canExpand = depth < MAX_DEPTH;
        let expanded = true;
        let blockedByKeys = subOpen.map((s) => s.key);
        if (!canExpand && subOpen.length > 0) {
          expanded = false;
          blockedByKeys = null;
          notes.push(`stopped walking above depth ${MAX_DEPTH} at ${full.key}`);
          truncated = true;
        }

        return {
          ok: true,
          ancestors: childAncestors,
          subOpen,
          doneNow: full.done,
          row: {
            ...full,
            depth,
            blocks: blocksKey,
            webUrl: issueWebUrl(rt.siteUrl, full.key),
            issueAgeDays: ageDays(full.created, now),
            blockedForDays: null,
            expanded,
            blockedByKeys,
            commenters,
          },
        };
      }),
    );

    for (const entry of hydratedBatch) {
      if (entry.doneNow) {
        if (!resolved.includes(entry.row.key)) resolved.push(entry.row.key);
        continue;
      }
      detailed.push(entry.row);
      if (entry.ok && entry.row.expanded) {
        for (const sub of entry.subOpen) {
          if (!seen.has(sub.key)) {
            queue.push({
              item: sub,
              depth: entry.row.depth + 1,
              blocksKey: entry.row.key,
              ancestors: entry.ancestors,
            });
          }
        }
      }
    }
  }

  const remainingUnseen = queue.filter((q) => !seen.has(q.item.key));
  if (remainingUnseen.length > 0) {
    truncated = true;
    notes.push(`blocker chain truncated after ${MAX_VISITED} open blockers`);
  }

  const treeMeta = summarizeBlockerTree(detailed, cycles);
  return {
    openNodes: detailed,
    resolvedBlockers: resolved,
    treeMeta,
    truncated,
  };
}

const stripInternalNodes = (nodes) =>
  nodes.map(({ assigneeAccountId, commenters, ...rest }) => ({
    ...rest,
    commenters: (commenters || []).map(({ accountId, ...c }) => c),
  }));

// Action 1: which work items in a project are blocked or flagged.
export async function blockedIssues(payload, context) {
  const t0 = Date.now();
  const notes = [];
  const pRes = resolveProjectKey(payload, context);
  if (pRes.error) {
    log('blocked-issues', { ms: Date.now() - t0, error: 'missing-or-invalid-project' });
    return { error: pRes.error };
  }
  const projectKey = pRes.key;
  const rt = await resolveRuntimeContext(payload, context);

  const clauses = [
    {
      name: 'combined',
      jql: `project = "${projectKey}" AND statusCategory != Done AND (status = "Blocked" OR Flagged = Impediment) ORDER BY updated DESC`,
      note: null,
    },
    {
      name: 'flagged-only',
      jql: `project = "${projectKey}" AND statusCategory != Done AND Flagged = Impediment ORDER BY updated DESC`,
      note: 'site has no "Blocked" status; searched Flagged = Impediment only',
    },
    {
      name: 'status-only',
      jql: `project = "${projectKey}" AND statusCategory != Done AND status = "Blocked" ORDER BY updated DESC`,
      note: 'site has no "Flagged" field; searched status = "Blocked" only',
    },
    {
      name: 'open-links-fallback',
      jql: `project = "${projectKey}" AND statusCategory != Done ORDER BY updated DESC`,
      note: 'site lacks "Blocked" status and "Flagged" field; filtered open items with inward "is blocked by" links',
    },
  ];

  let searchRes = null;
  let usedClause = null;
  for (const c of clauses) {
    const r = await readJiraJson(
      route`/rest/api/3/search/jql?jql=${c.jql}&maxResults=50&fields=summary,status,assignee,created,issuelinks`,
      `search ${projectKey}`,
    );
    if (r.ok) {
      searchRes = r;
      usedClause = c;
      if (c.note) notes.push(c.note);
      break;
    }
    if (r.status !== 400) {
      log('blocked-issues', { ms: Date.now() - t0, project: projectKey, status: r.status, error: r.error });
      return { error: r.error };
    }
  }

  if (!searchRes || !searchRes.ok) {
    log('blocked-issues', { ms: Date.now() - t0, project: projectKey, error: 'search-failed' });
    return { error: `Search failed for project ${projectKey}. Verify the project key and permissions.` };
  }

  const body = searchRes.data;
  if (!Array.isArray(body?.issues)) {
    log('blocked-issues', { ms: Date.now() - t0, project: projectKey, error: 'malformed-issues-array' });
    return { error: `Jira search returned an unexpected response for ${projectKey}.` };
  }

  const now = Date.now();
  let issues = body.issues.filter((i) => i && typeof i === 'object' && typeof i.key === 'string' && i.key);
  if (usedClause.name === 'open-links-fallback') {
    issues = issues.filter((i) => openBlockers(extractBlockers(i.fields)).length > 0);
  }

  const ageByKey = new Map();
  if (issues.length > 0 && issues.length <= 10) {
    await mapChunked(issues, 5, async (it) => {
      const r = await readIssue(it.key, 'created,status', { expandChangelog: true });
      if (r.ok && r.issue) {
        ageByKey.set(it.key, computeBlockedSince(r.issue.fields, r.issue.changelog?.histories, now));
      }
    });
  } else if (issues.length > 10) {
    notes.push('blockedForDays omitted when >10 items; showing issueAgeDays instead');
  }

  const rows = issues.map((i) => {
    const blockers = extractBlockers(i.fields);
    const computed = ageByKey.get(i.key);
    const issueAgeDays = computed ? computed.issueAgeDays : ageDays(i.fields?.created, now);
    return {
      key: i.key,
      summary: i.fields?.summary ?? null,
      status: i.fields?.status?.name ?? null,
      assignee: i.fields?.assignee?.displayName ?? null,
      blockedForDays: computed ? computed.blockedForDays : null,
      issueAgeDays,
      openBlockers: openBlockers(blockers).map((b) => b.key),
      webUrl: issueWebUrl(rt.siteUrl, i.key),
    };
  });

  rows.sort((a, b) => (b.blockedForDays ?? b.issueAgeDays ?? -1) - (a.blockedForDays ?? a.issueAgeDays ?? -1));

  const hasMore = Boolean(body.isLast === false || body.nextPageToken);
  if (hasMore) notes.push(`showing ${rows.length} items from the first page; more exist in Jira`);
  log('blocked-issues', { ms: Date.now() - t0, project: projectKey, count: rows.length, mode: usedClause.name });
  return {
    project: projectKey,
    shownCount: rows.length,
    blockedCount: rows.length,
    hasMore,
    items: rows,
    notes: [...new Set(notes)],
  };
}

async function analyzeWorkItem(key, rt, { includeTeams = false, deadlineMs = Date.now() + SOFT_BUDGET_MS } = {}) {
  const notes = [];
  const { issue, error } = await readIssue(key, 'summary,status,assignee,created,issuelinks', { expandChangelog: true });
  if (error || !issue) return { error: error || `Could not read ${key}.` };

  const rootKey = String(issue.key || key).trim().toUpperCase();
  const now = Date.now();
  const rootAge = computeBlockedSince(issue.fields, issue.changelog?.histories, now);
  const graph = await walkBlockerGraph(rootKey, issue, rt, notes, { deadlineMs, fetchComments: true });

  let goals = [];
  if (rt.cloudId && issue.id && Date.now() <= deadlineMs) {
    goals = await goalsOf(rt.cloudId, issue.id, notes, rootKey, { deadlineMs });
  } else if (!rt.cloudId) {
    notes.push('site context missing; linked goals could not be read');
  }

  const rootSet = new Set(graph.treeMeta.rootBlockers);
  let rawCandidates = [];
  if (graph.openNodes.length > 0) {
    rawCandidates = rankUnblockers(
      graph.openNodes.map((n) => ({
        key: n.key,
        isRoot: rootSet.has(n.key),
        assignee: n.assignee ? { name: n.assignee, accountId: n.assigneeAccountId } : null,
        commenters: n.commenters,
      })),
    ).slice(0, 8);
  } else if (!isDoneStatus(issue.fields?.status?.name, issue.fields?.status?.statusCategory?.key)) {
    let rootCommenters = [];
    if (rt.cloudId && issue.id && Date.now() <= deadlineMs) {
      rootCommenters = (await commentersOf(rt.cloudId, issue.id, notes, rootKey, { deadlineMs })).slice(0, 5);
    }
    const selfAssignee = issue.fields?.assignee?.displayName
      ? { name: issue.fields.assignee.displayName, accountId: issue.fields.assignee.accountId ?? null }
      : null;
    if (selfAssignee || rootCommenters.length > 0) {
      rawCandidates = rankUnblockers([
        { key: rootKey, isRoot: true, assignee: selfAssignee, commenters: rootCommenters },
      ]).slice(0, 8);
      notes.push(`no open "is blocked by" links on ${rootKey}; ranked assignee/commenters on ${rootKey} itself`);
    }
  }

  if (includeTeams) {
    if (rt.cloudId && Date.now() <= deadlineMs) {
      await mapChunked(rawCandidates.slice(0, 5), 5, async (c) => {
        c.teams = c.accountId ? await teamsOf(c.accountId, notes, c.name, { deadlineMs }) : [];
      });
    } else if (!rt.cloudId && rawCandidates.some((c) => c.accountId)) {
      notes.push('site context missing; teams could not be read');
    }
    for (const c of rawCandidates) {
      if (!Array.isArray(c.teams)) c.teams = [];
    }
  }

  const candidates = rawCandidates.map(({ accountId, ...rest }) => rest);
  const workItem = {
    key: rootKey,
    webUrl: issueWebUrl(rt.siteUrl, rootKey),
    summary: issue.fields?.summary ?? null,
    status: issue.fields?.status?.name ?? null,
    assignee: issue.fields?.assignee?.displayName ?? null,
    blockedForDays: rootAge.blockedForDays,
    issueAgeDays: rootAge.issueAgeDays,
    ageSource: rootAge.ageSource,
  };

  const uniqueNotes = [...new Set(notes)];
  const escalationBrief = buildEscalationBrief(
    {
      workItem,
      rootBlockers: graph.treeMeta.rootBlockers,
      unknownFrontiers: graph.treeMeta.unknownFrontiers,
      cycles: graph.treeMeta.cycles,
      notes: uniqueNotes,
    },
    { workItem: rootKey, candidates, notes: [] },
  );

  return {
    workItem,
    depth: graph.treeMeta.depth,
    rootBlockers: graph.treeMeta.rootBlockers,
    unknownFrontiers: graph.treeMeta.unknownFrontiers,
    cycles: graph.treeMeta.cycles,
    truncated: graph.truncated,
    openBlockers: stripInternalNodes(graph.openNodes),
    resolvedBlockers: graph.resolvedBlockers,
    goals,
    candidates,
    escalationBrief,
    notes: uniqueNotes,
  };
}

// Action 2: the full multi-hop blocker chain for one work item.
export async function blockerChain(payload, context) {
  const t0 = Date.now();
  const kRes = resolveIssueKey(payload, context);
  if (kRes.error) {
    log('blocker-chain', { ms: Date.now() - t0, error: 'missing-or-invalid-key' });
    return { error: kRes.error };
  }
  const rt = await resolveRuntimeContext(payload, context);
  const data = await analyzeWorkItem(kRes.key, rt, { includeTeams: false, deadlineMs: t0 + SOFT_BUDGET_MS });
  if (data.error) {
    log('blocker-chain', { ms: Date.now() - t0, key: kRes.key, error: data.error });
    return { error: data.error };
  }
  log('blocker-chain', {
    ms: Date.now() - t0,
    key: data.workItem.key,
    visited: data.openBlockers.length,
    depth: data.depth,
  });
  return {
    workItem: data.workItem,
    depth: data.depth,
    rootBlockers: data.rootBlockers,
    unknownFrontiers: data.unknownFrontiers,
    cycles: data.cycles,
    truncated: data.truncated,
    openBlockers: data.openBlockers,
    resolvedBlockers: data.resolvedBlockers,
    goals: data.goals,
    escalationBrief: data.escalationBrief,
    notes: data.notes,
  };
}

// Action 3: rank the people most able to unblock one work item across the full chain.
export async function whoCanUnblock(payload, context) {
  const t0 = Date.now();
  const kRes = resolveIssueKey(payload, context);
  if (kRes.error) {
    log('who-can-unblock', { ms: Date.now() - t0, error: 'missing-or-invalid-key' });
    return { error: kRes.error };
  }
  const rt = await resolveRuntimeContext(payload, context);
  const data = await analyzeWorkItem(kRes.key, rt, { includeTeams: true, deadlineMs: t0 + SOFT_BUDGET_MS });
  if (data.error) {
    log('who-can-unblock', { ms: Date.now() - t0, key: kRes.key, error: data.error });
    return { error: data.error };
  }

  const blockedBy = data.openBlockers.map((b) => ({ key: b.key, depth: b.depth, webUrl: b.webUrl }));
  log('who-can-unblock', {
    ms: Date.now() - t0,
    key: data.workItem.key,
    blockers: blockedBy.length,
    candidates: data.candidates.length,
  });

  if (blockedBy.length === 0 && data.candidates.length === 0) {
    return {
      workItem: data.workItem.key,
      webUrl: data.workItem.webUrl,
      answer: `${data.workItem.key} has no open "is blocked by" links.`,
      blockedBy: [],
      rootBlockers: [],
      candidates: [],
      escalationBrief: data.escalationBrief,
      notes: data.notes,
    };
  }

  return {
    workItem: data.workItem.key,
    webUrl: data.workItem.webUrl,
    blockedBy,
    rootBlockers: data.rootBlockers,
    unknownFrontiers: data.unknownFrontiers,
    candidates: data.candidates,
    escalationBrief: data.escalationBrief,
    notes: data.notes,
  };
}

// Native UI Kit 2 Issue Panel resolver.
export const panelHandler = makeResolver({
  getBlockerBrief: async (req) => {
    const t0 = Date.now();
    const payload = { issueKey: req?.payload?.issueKey };
    const kRes = resolveIssueKey(payload, req?.context);
    if (kRes.error) return { error: kRes.error };
    const rt = await resolveRuntimeContext(payload, req?.context);
    const data = await analyzeWorkItem(kRes.key, rt, { includeTeams: true, deadlineMs: t0 + SOFT_BUDGET_MS });
    log('panel-brief', { ms: Date.now() - t0, key: kRes.key, ok: !data.error });
    return data;
  },
});

export { extractBlockers, openBlockers, rankUnblockers, isDoneStatus };
