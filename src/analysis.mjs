// Pure analysis helpers for BlockerRadar. No Forge imports, so they run under plain `node --test`.

export const DONE_STATUSES = /^(done|closed|resolved)$/i;

export function isDoneStatus(name) {
  return typeof name === 'string' && DONE_STATUSES.test(name.trim());
}

// Build a full Jira browse URL when siteUrl is known, or null when missing (e.g. MCP context).
export function issueWebUrl(siteUrl, key) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return null;
  const base = String(siteUrl || '').trim().replace(/\/+$/, '');
  if (!base || !/^https?:\/\//i.test(base)) return null;
  return `${base}/browse/${cleanKey}`;
}

// Normalize a blocker tree into depth-annotated entries and terminal root blockers.
export function summarizeBlockerTree(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  let maxDepth = 0;
  const roots = [];
  for (const n of list) {
    const d = Number(n?.depth || 1);
    if (d > maxDepth) maxDepth = d;
    if (!n?.blockedByKeys || n.blockedByKeys.length === 0) {
      roots.push(n.key);
    }
  }
  return {
    depth: maxDepth,
    rootBlockers: [...new Set(roots)],
  };
}

// Whole days between an ISO timestamp and `now` (ms). Negative ages clamp to 0.
export function ageDays(createdIso, now = Date.now()) {
  const t = Date.parse(createdIso);
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now - t) / 86_400_000);
  return days < 0 ? 0 : days;
}

// Jira issue links: a link of type "Blocks" where OUR issue is the inward side
// ("this issue is blocked by <inwardIssue>") is a blocker. Outward "blocks" links
// point at items WE block; those are not blockers.
export function extractBlockers(issueFields) {
  const links = Array.isArray(issueFields?.issuelinks) ? issueFields.issuelinks : [];
  const out = [];
  for (const link of links) {
    const isBlocksType = String(link?.type?.name || '').toLowerCase() === 'blocks';
    if (!isBlocksType || !link.inwardIssue) continue;
    const b = link.inwardIssue;
    out.push({
      key: b.key,
      summary: b.fields?.summary ?? null,
      status: b.fields?.status?.name ?? null,
      assignee: b.fields?.assignee?.displayName ?? null,
      assigneeAccountId: b.fields?.assignee?.accountId ?? null,
      created: b.fields?.created ?? null,
      done: isDoneStatus(b.fields?.status?.name),
    });
  }
  return out;
}

export function openBlockers(blockers) {
  return blockers.filter((b) => !b.done);
}

// Rank candidate unblockers for one blocked item.
// blockersDetailed: [{ key, assignee: {name, accountId} | null, commenters: [{name, accountId, comments, lastAt}] }]
// Assignees of open blockers rank first (reason "assignee of <KEY>"), then commenters by comment count.
export function rankUnblockers(blockersDetailed) {
  const people = new Map();
  const add = (name, accountId, reason, score) => {
    if (!name) return;
    const id = accountId || name;
    const row = people.get(id) || { name, accountId: accountId || null, score: 0, reasons: [] };
    row.score += score;
    if (!row.reasons.includes(reason)) row.reasons.push(reason);
    people.set(id, row);
  };
  for (const b of blockersDetailed || []) {
    if (b.assignee?.name) add(b.assignee.name, b.assignee.accountId, `assignee of blocker ${b.key}`, 100);
    for (const c of b.commenters || []) {
      add(c.name, c.accountId, `commented ${c.comments}x on blocker ${b.key}`, Math.min(c.comments, 20));
    }
  }
  return [...people.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// The Teamwork Graph requires operation names shaped `[company]_[operation]`
// with company >= 3 chars, operation >= 4 chars, max length 100 — else it
// answers HTTP 200 with a DataFetchingException.
export const OP_NAME_RE = /^[A-Za-z0-9]{3,}_[A-Za-z0-9]{4,}$/;

export function isValidOpName(name) {
  return typeof name === 'string' && name.length <= 100 && OP_NAME_RE.test(name);
}
