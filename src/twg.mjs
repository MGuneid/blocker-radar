// Teamwork Graph (TWG) client for Forge backend functions.
// - Operation names follow `[company]_[operation]` (company >= 3, op >= 4).
// - Curated connections return at most 25 rows per page; page with `after`.
// - Rate-limited calls can return HTTP 200 with GraphQL errors or zero rows:
//   treat partial failures (`complete === false`) explicitly so callers never assume completeness.
import api from '@forge/api';
import { isValidOpName, sanitizeErrorText } from './analysis.mjs';

const OP_PREFIX = 'blockerradar_';
export const PAGE_SIZE = 25;
const TRANSIENT = /RATE[\s_-]?LIMIT|TOO[\s_-]?MANY[\s_-]?REQUESTS|RETRY[\s_-]?AFTER|THROTTL|429|408|502|503|504|TIMEOUT|TIMED OUT|ECONNRESET|ETIMEDOUT|FETCH FAILED|NETWORK/i;
const OP_DECL_RE = /^\s*query\s+[A-Za-z_][A-Za-z0-9_]*/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function isNeedsAuthError(err) {
  if (!err || typeof err !== 'object') return false;
  return (
    err.name === 'NEEDS_AUTHENTICATION_ERR' ||
    (err.status === 401 && /authentication required/i.test(String(err.message || '')))
  );
}

export const userAri = (accountId) => {
  const id = typeof accountId === 'string' ? accountId.trim() : '';
  return id ? `ari:cloud:identity::user/${id}` : null;
};

export const workItemAri = (cloudId, issueId) => {
  const c = typeof cloudId === 'string' ? cloudId.trim() : '';
  if (typeof issueId === 'number' && !Number.isFinite(issueId)) return null;
  const i = typeof issueId === 'string' || typeof issueId === 'number' ? String(issueId).trim() : '';
  return c && i ? `ari:cloud:jira:${c}:issue/${i}` : null;
};

// One GraphQL call as the user, up to `maxRetries` retries on transient errors or thrown network errors.
// Answers { ok, data, error, ms } and never throws.
export async function twg(opName, query, variables, { deadlineMs = Infinity, maxRetries = 2 } = {}) {
  const operationName = `${OP_PREFIX}${opName}`;
  if (!isValidOpName(operationName)) {
    return { ok: false, error: `invalid-operation-name:${operationName}`, data: null, ms: 0 };
  }
  if (typeof query !== 'string' || !OP_DECL_RE.test(query)) {
    return { ok: false, error: 'invalid-query-declaration', data: null, ms: 0 };
  }
  const text = query.replace(OP_DECL_RE, `query ${operationName}`);
  const t0 = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    if (Date.now() > deadlineMs) {
      return { ok: false, error: 'time-budget-exceeded', data: null, ms: Date.now() - t0 };
    }
    let status = 0;
    let json = null;
    let thrown = false;
    try {
      const res = await api.asUser().requestTeamworkGraph(text, variables, operationName);
      status = res.status;
      json = await res.json().catch(() => null);
    } catch (e) {
      if (isNeedsAuthError(e)) throw e;
      thrown = true;
      json = { errors: [{ message: String(e?.message || e) }] };
    }
    const errors = Array.isArray(json?.errors) ? json.errors : [];
    const rawError = errors[0]
      ? `${errors[0].extensions?.classification || errors[0].extensions?.errorType || 'error'}: ${String(errors[0].message).slice(0, 160)}`
      : status >= 400 ? `http-${status}` : null;
    const firstError = rawError ? sanitizeErrorText(rawError) : null;
    if (!firstError && json?.data) return { ok: true, data: json.data, ms: Date.now() - t0 };

    const isAuthStatus = status === 401 || status === 403;
    const isRetryable = !isAuthStatus && (thrown || TRANSIENT.test(`${rawError || ''} ${status}`));
    if (attempt < maxRetries && isRetryable) {
      const delay = Math.min(600, 150 * 2 ** attempt) + Math.floor(Math.random() * 100);
      if (Date.now() + delay <= deadlineMs) {
        await sleep(delay);
        continue;
      }
    }
    return { ok: false, error: firstError || 'no-data', data: json?.data || null, ms: Date.now() - t0 };
  }
}

function commitEdges(edges, nodes, seenNodeIds) {
  for (const e of edges) {
    const node = e?.node;
    if (!node) continue;
    const id = typeof node.id === 'string' && node.id ? node.id : null;
    if (id && seenNodeIds.has(id)) continue;
    if (id) seenNodeIds.add(id);
    nodes.push(node);
  }
}

// Reads a curated connection page by page. `field` is the root field name.
// Answers { ok, nodes, complete, error }. Detects missing pageInfo, missing/repeated cursors, and deadline cutoffs.
export async function twgAll(opName, query, variables, field, maxPages = 4, opts = {}) {
  const nodes = [];
  const seenCursors = new Set();
  const seenNodeIds = new Set();
  const deadlineMs = opts?.deadlineMs ?? Infinity;
  let after = null;

  for (let page = 0; page < maxPages; page += 1) {
    if (Date.now() > deadlineMs) {
      return { ok: nodes.length > 0, nodes, complete: false, error: 'time-budget-exceeded' };
    }
    const r = await twg(opName, query, { ...variables, first: PAGE_SIZE, after }, opts);
    if (!r.ok) return { ok: nodes.length > 0, nodes, complete: false, error: r.error };
    const conn = r.data?.[field];
    if (!conn || !Array.isArray(conn.edges)) return { ok: false, nodes, complete: false, error: 'no-connection' };
    if (!conn.pageInfo || typeof conn.pageInfo.hasNextPage !== 'boolean') {
      commitEdges(conn.edges, nodes, seenNodeIds);
      return { ok: nodes.length > 0, nodes, complete: false, error: 'missing-page-info' };
    }

    if (!conn.pageInfo.hasNextPage) {
      commitEdges(conn.edges, nodes, seenNodeIds);
      return { ok: true, nodes, complete: true, error: null };
    }

    const nextCursor = conn.pageInfo.endCursor;
    if (!nextCursor) {
      commitEdges(conn.edges, nodes, seenNodeIds);
      return { ok: true, nodes, complete: false, error: 'missing-end-cursor' };
    }
    if (seenCursors.has(nextCursor)) {
      return { ok: true, nodes, complete: false, error: 'repeated-cursor' };
    }
    commitEdges(conn.edges, nodes, seenNodeIds);
    seenCursors.add(nextCursor);
    after = nextCursor;
  }
  return { ok: true, nodes, complete: false, error: 'stopped-after-max-pages' };
}

export const Q = {
  workItemComments: `query OP($id: ID!, $since: String!, $first: Int, $after: String) {
    jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
      edges { node { ... on JiraWorkItemComment { createdAt author { ... on AtlassianUser { accountId name } } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  workItemGoals: `query OP($id: ID!, $first: Int, $after: String) {
    jiraWorkItemGoals(id: $id, first: $first, after: $after) {
      edges { node { ... on AtlassianGoal { name url } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  userTeams: `query OP($userId: ID!, $first: Int, $after: String) {
    atlassianUserInTeams(userId: $userId, first: $first, after: $after) {
      edges { node { ... on AtlassianTeam { id displayName } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
};
