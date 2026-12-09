// Teamwork Graph (TWG) client for Forge backend functions.
// Curated-query rules that cost real time to learn (Preview API, measured Oct-Dec 2026):
// - Every operation needs a name shaped `[company]_[operation]` (company >= 3 chars,
//   operation >= 4 chars) or the API answers HTTP 200 with a DataFetchingException.
// - Curated connections return at most 25 rows per page; page with `after`.
// - A rate-limited call can come back with zero rows: treat "empty plus errors" as
//   "could not read", never as "nothing there", and retry transient errors with backoff.
// - requestTeamworkGraph exists on api.asUser() only; results are permission-filtered
//   for the person asking.
import api from '@forge/api';
import { isValidOpName } from './analysis.mjs';

const OP_PREFIX = 'blockerradar_';
export const PAGE_SIZE = 25;
const TRANSIENT = /RATE_LIMIT|THROTTL|429|502|503|504/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
export const workItemAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

// One GraphQL call as the user, up to 3 retries on transient errors.
// Answers { ok, data, error, ms } and never throws.
export async function twg(opName, query, variables) {
  const operationName = `${OP_PREFIX}${opName}`;
  if (!isValidOpName(operationName)) {
    return { ok: false, error: `invalid-operation-name:${operationName}`, data: null, ms: 0 };
  }
  const text = query.replace('query OP', `query ${operationName}`);
  const t0 = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    let json = null;
    try {
      const res = await api.asUser().requestTeamworkGraph(text, variables, operationName);
      status = res.status;
      json = await res.json().catch(() => null);
    } catch (e) {
      json = { errors: [{ message: String(e?.message || e) }] };
    }
    const errors = Array.isArray(json?.errors) ? json.errors : [];
    const firstError = errors[0]
      ? `${errors[0].extensions?.classification || errors[0].extensions?.errorType || 'error'}: ${String(errors[0].message).slice(0, 160)}`
      : status >= 400 ? `http-${status}` : null;
    if (!firstError && json?.data) return { ok: true, data: json.data, ms: Date.now() - t0 };
    if (attempt < 3 && TRANSIENT.test(`${firstError} ${status}`)) {
      await sleep(Math.min(1200, 200 * 2 ** attempt) + Math.floor(Math.random() * 250));
      continue;
    }
    return { ok: false, error: firstError || 'no-data', data: json?.data || null, ms: Date.now() - t0 };
  }
}

// Reads a curated connection page by page. `field` is the root field name.
// Answers { ok, nodes, complete, error }. complete=false means we stopped early
// (maxPages) or a page failed; keep paging while hasNextPage is true even when
// a page came back short.
export async function twgAll(opName, query, variables, field, maxPages = 4) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < maxPages; page += 1) {
    const r = await twg(opName, query, { ...variables, first: PAGE_SIZE, after });
    if (!r.ok) return { ok: nodes.length > 0, nodes, complete: false, error: r.error };
    const conn = r.data?.[field];
    if (!conn || !Array.isArray(conn.edges)) return { ok: false, nodes, complete: false, error: 'no-connection' };
    for (const e of conn.edges) if (e?.node) nodes.push(e.node);
    if (!conn.pageInfo?.hasNextPage || !conn.pageInfo?.endCursor) return { ok: true, nodes, complete: true };
    after = conn.pageInfo.endCursor;
  }
  return { ok: true, nodes, complete: false, error: 'stopped-after-max-pages' };
}

export const Q = {
  workItemComments: `query OP($id: ID!, $since: String!, $first: Int, $after: String) {
    jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
      edges { node { ... on JiraWorkItemComment { createdAt author { name ... on AtlassianUser { accountId } } } } }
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
