// BlockerRadar: read-only Rovo agent, MCP server, and native Jira Issue Panel
// explaining what blocks Jira work and who can unblock it.
import api, { route } from '@forge/api';
import { makeResolver } from '@forge/resolver';
import { twgAll, Q, userAri, workItemAri, isNeedsAuthError } from './twg.mjs';
import {
  ageDays,
  buildEscalationBrief,
  computeBlockedSince,
  extractBlockers,
  extractSiteUrlFromJiraUrl,
  findDirectedCycles,
  hydrateBlocker,
  isDoneStatus,
  issueKeyFromJiraUrl,
  issueWebUrl,
  normalizeIssueKey,
  normalizeProjectKey,
  openBlockers,
  rankUnblockers,
  sanitizeErrorText,
  sanitizeHttpUrl,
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
        ? `: ${sanitizeErrorText(String(data.errorMessages[0]).slice(0, 140))}`
        : '';
      return { ok: false, status: res.status, error: `Could not read ${label} (${res.status}${msg}).`, data };
    }
    if (!isPlainObject(data)) {
      return { ok: false, status: res.status, error: `Unexpected empty or invalid Jira body for ${label}.`, data: null };
    }
    return { ok: true, status: res.status, data, error: null };
  } catch (e) {
    if (isNeedsAuthError(e)) throw e;
    return {
      ok: false,
      status: 0,
      error: sanitizeErrorText(`Jira request failed for ${label}: ${String(e?.message || e).slice(0, 120)}`),
      data: null,
    };
  }
}

async function resolveRuntimeContext(payload, context) {
  const pCtx = payload?.context || {};
  const contexts = Array.isArray(context?.installation?.contexts) ? context.installation.contexts : [];
  const jiraIds = new Set();
  for (const c of contexts) {
    if (!c || typeof c !== 'object') continue;
    const str = typeof c.toString === 'function' ? String(c.toString()) : '';
    const safeStr = str === '[object Object]' ? '' : str;
    const ari = String(c.ari || c.contextAri || safeStr || '').trim();
    const ariId = cloudIdFromAri(ari);
    const explicitId = typeof c.cloudId === 'string' && c.cloudId.trim() ? c.cloudId.trim() : null;
    if (!ari.startsWith('ari:cloud:jira:') && c.type !== 'jira') continue;
    if (ariId && explicitId && ariId !== explicitId) {
      jiraIds.add(ariId);
      jiraIds.add(explicitId);
    } else if (ariId || explicitId) {
      jiraIds.add(ariId || explicitId);
    }
  }
  const matchedJiraCloudId = jiraIds.size === 1 ? [...jiraIds][0] : null;

  const runtimeCloudId =
    (typeof context?.cloudId === 'string' && context.cloudId.trim()) ||
    matchedJiraCloudId ||
    cloudIdFromAri(context?.installContext) ||
    null;
  const payloadCloudId = typeof pCtx.cloudId === 'string' && pCtx.cloudId.trim() ? pCtx.cloudId.trim() : null;
  const cloudConflict = Boolean(runtimeCloudId && payloadCloudId && runtimeCloudId !== payloadCloudId);
  const cloudId = runtimeCloudId || payloadCloudId || null;

  const trustedSiteUrl =
    extractSiteUrlFromJiraUrl(context?.siteUrl) ||
    extractSiteUrlFromJiraUrl(context?.jira?.url) ||
    null;
  const payloadSiteUrl =
    extractSiteUrlFromJiraUrl(pCtx.siteUrl) ||
    extractSiteUrlFromJiraUrl(pCtx.jira?.url) ||
    null;
  let siteUrl = trustedSiteUrl || (!cloudConflict ? payloadSiteUrl : null);

  if (!siteUrl) {
    if (!cloudConflict && cloudId && serverUrlCache.has(cloudId)) {
      siteUrl = serverUrlCache.get(cloudId);
    } else {
      const info = await readJiraJson(route`/rest/api/3/serverInfo`, 'Jira serverInfo');
      const base = info.ok ? extractSiteUrlFromJiraUrl(info.data?.baseUrl) : null;
      if (!cloudConflict && cloudId && base) serverUrlCache.set(cloudId, base);
      siteUrl = base;
    }
  }

  return { cloudId, siteUrl };
}

const isSuspiciousKey = (raw) => typeof raw === 'string' && /[\/\\?#%]/.test(raw);

function resolveIssueKey(payload, context) {
  const rawExplicit = payload?.issueKey;
  if (rawExplicit !== undefined && rawExplicit !== null && String(rawExplicit).trim() !== '') {
    const valid = normalizeIssueKey(rawExplicit);
    return valid ? { key: valid } : { error: 'Which work item? Give me a valid key such as ORB-12.' };
  }
  const ctxCandidates = [
    payload?.context?.jira?.issueKey,
    context?.jira?.issueKey,
    context?.extension?.issue?.key,
  ];
  for (const rawCtx of ctxCandidates) {
    if (rawCtx === undefined || rawCtx === null || String(rawCtx).trim() === '') continue;
    const valid = normalizeIssueKey(rawCtx);
    if (valid) return { key: valid };
    if (isSuspiciousKey(rawCtx)) {
      return { error: 'Which work item? Give me a valid key such as ORB-12.' };
    }
  }
  const fromUrl =
    issueKeyFromJiraUrl(context?.jira?.url) ||
    issueKeyFromJiraUrl(payload?.context?.jira?.url);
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

async function loadCompleteChangelog(validKey, issue, notes, deadlineMs = Infinity) {
  const cl = issue?.changelog;
  const histories = Array.isArray(cl?.histories) ? [...cl.histories] : [];
  const rawTotal = Number(cl?.total);
  let total = Number.isFinite(rawTotal) && rawTotal >= histories.length ? rawTotal : histories.length;
  let pages = 0;

  while (histories.length < total && pages < 3 && Date.now() <= deadlineMs) {
    pages += 1;
    const startAt = histories.length;
    const r = await readJiraJson(
      route`/rest/api/3/issue/${validKey}/changelog?startAt=${startAt}&maxResults=100`,
      `${validKey} changelog`,
    );
    if (!r.ok) {
      notes.push(`changelog page ${pages + 1} for ${validKey} could not be read (${r.error})`);
      break;
    }
    const pageItems = Array.isArray(r.data?.values)
      ? r.data.values
      : Array.isArray(r.data?.histories)
        ? r.data.histories
        : [];
    if (pageItems.length === 0) break;
    histories.push(...pageItems);
    const nextTotal = Number(r.data?.total);
    if (Number.isFinite(nextTotal) && nextTotal > total) total = nextTotal;
  }

  const changelogTruncated = total > histories.length;
  if (changelogTruncated) {
    notes.push(`changelog for ${validKey} is truncated (${histories.length} of ${total} entries); blocked duration could not be confirmed`);
  }
  return { histories, changelogTruncated };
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
  for (const c of r.nodes) {
    const name = typeof c?.author?.name === 'string' ? c.author.name.trim() : '';
    const accountId = typeof c?.author?.accountId === 'string' && c.author.accountId.trim()
      ? c.author.accountId.trim()
      : null;
    if (!name || name.toLowerCase() === 'unknown') continue;
    const mapKey = accountId ? `acct:${accountId}` : `anon:${name.toLowerCase()}`;
    const row = byAuthor.get(mapKey) || { name, accountId, comments: 0, lastAt: null };
    row.comments += 1;
    const nextTs = Date.parse(c.createdAt);
    const prevTs = Date.parse(row.lastAt);
    if (c.createdAt && (!row.lastAt || (Number.isFinite(nextTs) && (!Number.isFinite(prevTs) || nextTs > prevTs)))) {
      row.lastAt = c.createdAt;
    }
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
    .map((g) => ({
      name: typeof g?.name === 'string' && g.name.trim() ? g.name : null,
      url: sanitizeHttpUrl(g?.url),
    }))
    .filter((g) => g.name || g.url);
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
  const rootOpen = openBlockers(rootLinks);

  const seen = new Set([rootKey]);
  const queue = [];
  const rootNonSelfOpenKeys = [];
  for (const b of rootOpen) {
    if (b.key === rootKey) {
      rootNonSelfOpenKeys.push(rootKey);
    } else {
      rootNonSelfOpenKeys.push(b.key);
      queue.push({ item: b, depth: 1, blocksKey: rootKey });
    }
  }

  const detailed = [];
  const pendingFrontiers = new Set();
  let truncated = false;
  let stoppedByBudget = false;
  let missingCloudNoted = false;

  while (queue.length > 0 && detailed.length < MAX_VISITED) {
    if (Date.now() > deadlineMs) {
      stoppedByBudget = true;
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
      batch.map(async ({ item: b, depth, blocksKey }) => {
        if (Date.now() > deadlineMs) {
          return { budgetSkipped: true, key: b.key };
        }

        const res = await readIssue(b.key, 'summary,status,assignee,created,issuelinks');
        if (res.error || !res.issue) {
          notes.push(`upstream links on ${b.key} could not be read: ${res.error || 'unknown error'}`);
          return {
            ok: false,
            subOpen: [],
            rawOpenKeys: [],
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
        if (full.done) {
          return {
            ok: true,
            doneNow: true,
            subOpen: [],
            rawOpenKeys: [],
            row: { ...full, depth, blocks: blocksKey },
          };
        }

        let commenters = [];
        if (fetchComments) {
          if (rt.cloudId && full.id) {
            if (Date.now() > deadlineMs) {
              notes.push(`comments on ${full.key} skipped: action time budget exceeded`);
            } else {
              commenters = (await commentersOf(rt.cloudId, full.id, notes, full.key, { deadlineMs })).slice(0, 5);
            }
          } else if (!rt.cloudId && !missingCloudNoted) {
            missingCloudNoted = true;
            notes.push('site context missing; commenters could not be read');
          }
        }

        const hasLinkArray = Array.isArray(res.issue.fields?.issuelinks);
        const subLinks = hasLinkArray ? extractBlockers(res.issue.fields) : [];
        for (const sr of subLinks.filter((s) => s.done)) {
          if (!resolved.includes(sr.key)) resolved.push(sr.key);
        }
        const subOpen = openBlockers(subLinks);
        const rawOpenKeys = subOpen.map((s) => s.key);

        let expanded = true;
        let blockedByKeys = [...rawOpenKeys];
        if (!hasLinkArray) {
          expanded = false;
          blockedByKeys = null;
          truncated = true;
          notes.push(`upstream links on ${full.key} were omitted from Jira response`);
        } else if (depth >= MAX_DEPTH && subOpen.length > 0) {
          expanded = false;
          blockedByKeys = null;
          truncated = true;
          notes.push(`stopped walking above depth ${MAX_DEPTH} at ${full.key}`);
        }

        return {
          ok: true,
          doneNow: false,
          subOpen,
          rawOpenKeys,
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
      if (entry.budgetSkipped) {
        stoppedByBudget = true;
        truncated = true;
        pendingFrontiers.add(entry.key);
        continue;
      }
      if (entry.doneNow) {
        if (!resolved.includes(entry.row.key)) resolved.push(entry.row.key);
        continue;
      }
      entry.row._rawOpenKeys = entry.rawOpenKeys;
      detailed.push(entry.row);
      if (entry.ok && entry.row.expanded) {
        for (const sub of entry.subOpen) {
          if (!seen.has(sub.key)) {
            queue.push({
              item: sub,
              depth: entry.row.depth + 1,
              blocksKey: entry.row.key,
            });
          }
        }
      }
    }
  }

  for (const q of queue) {
    if (!seen.has(q.item.key)) pendingFrontiers.add(q.item.key);
  }
  if (pendingFrontiers.size > 0) {
    truncated = true;
    if (stoppedByBudget) {
      notes.push(`stopped walking early after ${detailed.length} open blocker(s) to stay within the action time budget`);
    } else {
      notes.push(`blocker chain truncated after ${detailed.length} open blockers`);
    }
  } else if (stoppedByBudget) {
    notes.push(`stopped walking early after ${detailed.length} open blocker(s) to stay within the action time budget`);
  }

  const doneSet = new Set(resolved);
  const adj = new Map();
  adj.set(rootKey, rootNonSelfOpenKeys.filter((k) => !doneSet.has(k)));
  for (const n of detailed) {
    const rawKeys = Array.isArray(n._rawOpenKeys) ? n._rawOpenKeys.filter((k) => !doneSet.has(k)) : [];
    delete n._rawOpenKeys;
    if (Array.isArray(n.blockedByKeys)) {
      n.blockedByKeys = n.blockedByKeys.filter((k) => !doneSet.has(k));
    }
    adj.set(n.key, rawKeys);
  }

  const cycles = findDirectedCycles(adj, rootKey);
  for (const cyc of cycles) {
    notes.push(`cycle detected: ${cyc}`);
  }

  const treeMeta = summarizeBlockerTree(detailed, cycles, [...pendingFrontiers]);
  return {
    openNodes: detailed,
    resolvedBlockers: resolved,
    treeMeta,
    truncated,
    hadOpenRootLinks: rootOpen.some((b) => !doneSet.has(b.key)),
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
      note: 'fallback JQL: searched Flagged = Impediment only after combined status/Flagged query returned 400',
    },
    {
      name: 'status-only',
      jql: `project = "${projectKey}" AND statusCategory != Done AND status = "Blocked" ORDER BY updated DESC`,
      note: 'fallback JQL: searched status = "Blocked" only after Flagged queries returned 400',
    },
    {
      name: 'open-links-fallback',
      jql: `project = "${projectKey}" AND statusCategory != Done ORDER BY updated DESC`,
      note: 'fallback JQL: filtered open items with inward "is blocked by" links after Blocked/Flagged queries returned 400',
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
  const filterValid = (rawList) =>
    rawList.filter((i) => i && typeof i === 'object' && typeof i.key === 'string' && i.key);
  let issues = filterValid(body.issues);
  let lastIsLast = body.isLast;
  let nextToken = body.nextPageToken || null;

  if (usedClause.name === 'open-links-fallback') {
    issues = issues.filter((i) => openBlockers(extractBlockers(i.fields)).length > 0);
    const seenTokens = new Set();
    let fallbackPages = 1;
    while (issues.length === 0 && nextToken && fallbackPages < 3 && Date.now() <= t0 + 6_000) {
      if (seenTokens.has(nextToken)) break;
      seenTokens.add(nextToken);
      fallbackPages += 1;
      const pageRes = await readJiraJson(
        route`/rest/api/3/search/jql?jql=${usedClause.jql}&maxResults=50&fields=summary,status,assignee,created,issuelinks&nextPageToken=${nextToken}`,
        `search ${projectKey} page ${fallbackPages}`,
      );
      if (!pageRes.ok || !Array.isArray(pageRes.data?.issues)) break;
      const pageMatches = filterValid(pageRes.data.issues).filter(
        (i) => openBlockers(extractBlockers(i.fields)).length > 0,
      );
      issues.push(...pageMatches);
      lastIsLast = pageRes.data.isLast;
      nextToken = pageRes.data.nextPageToken || null;
      if (pageRes.data.issues.length === 0) break;
    }
  }

  const CHANGELOG_CAP = 25;
  const changelogDeadline = t0 + 8_000;
  const ageByKey = new Map();
  const targetItems = issues.slice(0, CHANGELOG_CAP);
  for (let i = 0; i < targetItems.length; i += 5) {
    if (Date.now() > changelogDeadline) break;
    const slice = targetItems.slice(i, i + 5);
    await Promise.all(
      slice.map(async (it) => {
        if (Date.now() > changelogDeadline) return;
        const r = await readIssue(it.key, 'created,status', { expandChangelog: true });
        if (r.ok && r.issue) {
          const { histories, changelogTruncated } = await loadCompleteChangelog(it.key, r.issue, notes, changelogDeadline);
          ageByKey.set(it.key, computeBlockedSince(r.issue.fields, histories, now, { changelogTruncated }));
        } else {
          notes.push(`blocked duration for ${it.key} could not be read (${r.error || 'unknown error'})`);
        }
      }),
    );
  }
  if (issues.length > 0 && ageByKey.size < issues.length) {
    notes.push(`blockedForDays computed for ${ageByKey.size} of ${issues.length} items; remaining items show issueAgeDays`);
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
      ageSource: computed ? computed.ageSource : 'created_fallback',
      openBlockers: openBlockers(blockers).map((b) => b.key),
      webUrl: issueWebUrl(rt.siteUrl, i.key),
    };
  });

  rows.sort((a, b) => {
    const aKnown = a.blockedForDays != null;
    const bKnown = b.blockedForDays != null;
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    if (aKnown) {
      return (b.blockedForDays - a.blockedForDays) || ((b.issueAgeDays ?? -1) - (a.issueAgeDays ?? -1));
    }
    return ((b.issueAgeDays ?? -1) - (a.issueAgeDays ?? -1)) || a.key.localeCompare(b.key);
  });

  const hasMore = Boolean(lastIsLast === false || nextToken);
  if (hasMore) notes.push(`showing ${rows.length} items from the most recently updated Jira page(s); more exist in Jira`);
  const uniqueNotes = [...new Set(notes.map((n) => sanitizeErrorText(n)))];
  log('blocked-issues', { ms: Date.now() - t0, project: projectKey, count: rows.length, mode: usedClause.name });
  return {
    project: projectKey,
    shownCount: rows.length,
    blockedCount: rows.length,
    hasMore,
    items: rows,
    notes: uniqueNotes,
  };
}

async function analyzeWorkItem(key, rt, { includeTeams = false, deadlineMs = Date.now() + SOFT_BUDGET_MS } = {}) {
  const notes = [];
  const { issue, error } = await readIssue(key, 'summary,status,assignee,created,issuelinks', { expandChangelog: true });
  if (error || !issue) return { error: error || `Could not read ${key}.` };

  const rootKey = String(issue.key || key).trim().toUpperCase();
  const now = Date.now();
  const { histories: rootHistories, changelogTruncated: rootClTruncated } = await loadCompleteChangelog(
    rootKey,
    issue,
    notes,
    deadlineMs,
  );
  const rootAge = computeBlockedSince(issue.fields, rootHistories, now, { changelogTruncated: rootClTruncated });
  const graph = await walkBlockerGraph(rootKey, issue, rt, notes, { deadlineMs, fetchComments: true });

  let goals = [];
  if (rt.cloudId && issue.id && Date.now() <= deadlineMs) {
    goals = await goalsOf(rt.cloudId, issue.id, notes, rootKey, { deadlineMs });
  } else if (!rt.cloudId) {
    notes.push('site context missing; linked goals could not be read');
  } else if (issue.id && Date.now() > deadlineMs) {
    notes.push('linked goals skipped: action time budget exceeded');
  }

  const rootDone = isDoneStatus(issue.fields?.status?.name, issue.fields?.status?.statusCategory?.key);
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
  } else if (
    !graph.hadOpenRootLinks &&
    !graph.truncated &&
    graph.treeMeta.cycles.length === 0 &&
    graph.treeMeta.unknownFrontiers.length === 0 &&
    !rootDone
  ) {
    let rootCommenters = [];
    if (rt.cloudId && issue.id && Date.now() <= deadlineMs) {
      rootCommenters = (await commentersOf(rt.cloudId, issue.id, notes, rootKey, { deadlineMs })).slice(0, 5);
    } else if (rt.cloudId && issue.id && Date.now() > deadlineMs) {
      notes.push(`commenters on ${rootKey} skipped: action time budget exceeded`);
    }
    const selfAssignee = issue.fields?.assignee?.displayName
      ? { name: issue.fields.assignee.displayName, accountId: issue.fields.assignee.accountId ?? null }
      : null;
    if (selfAssignee || rootCommenters.length > 0) {
      rawCandidates = rankUnblockers([
        { key: rootKey, isRoot: true, isSelfFallback: true, assignee: selfAssignee, commenters: rootCommenters },
      ]).slice(0, 8);
      notes.push(`no open "is blocked by" links on ${rootKey}; ranked assignee/commenters on ${rootKey} itself`);
    }
  }

  if (includeTeams) {
    const hasTeamCandidate = rawCandidates.some((c) => c.accountId);
    if (rt.cloudId && Date.now() <= deadlineMs) {
      await mapChunked(rawCandidates.slice(0, 5), 5, async (c) => {
        c.teams = c.accountId ? await teamsOf(c.accountId, notes, c.name, { deadlineMs }) : [];
      });
      if (rawCandidates.length > 5 && rawCandidates.slice(5).some((c) => c.accountId)) {
        notes.push('team memberships loaded for top 5 candidates only');
      }
    } else if (!rt.cloudId && hasTeamCandidate) {
      notes.push('site context missing; teams could not be read');
    } else if (rt.cloudId && hasTeamCandidate && Date.now() > deadlineMs) {
      notes.push('candidate teams skipped: action time budget exceeded');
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
    done: rootDone,
    assignee: issue.fields?.assignee?.displayName ?? null,
    blockedForDays: rootAge.blockedForDays,
    issueAgeDays: rootAge.issueAgeDays,
    ageSource: rootAge.ageSource,
  };

  const uniqueNotes = [...new Set(notes.map((n) => sanitizeErrorText(n)))];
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
    const answer =
      data.truncated || data.unknownFrontiers.length > 0
        ? `Blocker analysis for ${data.workItem.key} was incomplete before blockers could be resolved; see notes.`
        : data.cycles.length > 0
          ? `${data.workItem.key} has a blocker cycle (${data.cycles.join('; ')}) and no confirmed non-cycle blockers.`
          : `${data.workItem.key} has no open "is blocked by" links.`;
    return {
      workItem: data.workItem.key,
      webUrl: data.workItem.webUrl,
      answer,
      depth: data.depth,
      blockedBy: [],
      rootBlockers: [],
      unknownFrontiers: data.unknownFrontiers,
      cycles: data.cycles,
      truncated: data.truncated,
      candidates: [],
      escalationBrief: data.escalationBrief,
      notes: data.notes,
    };
  }

  return {
    workItem: data.workItem.key,
    webUrl: data.workItem.webUrl,
    depth: data.depth,
    blockedBy,
    rootBlockers: data.rootBlockers,
    unknownFrontiers: data.unknownFrontiers,
    cycles: data.cycles,
    truncated: data.truncated,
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
