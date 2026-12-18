// Pure analysis helpers for BlockerRadar. No Forge imports, so they run under plain `node --test`.

export const DONE_STATUSES = /^(done|closed|resolved|cancelled|canceled|won't fix|duplicate|obsolete|completed|complete)$/i;
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,30}$/;
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,30}-[1-9][0-9]*$/;
export const OP_NAME_RE = /^[A-Za-z0-9]{3,}_[A-Za-z0-9_]{4,}$/;

const BLOCKED_STATUS_RE = /\bblocked\b/i;
const NEGATED_BLOCKED_RE = /\b(not|no\s+longer|non|un)[\s_-]*blocked\b|\bunblocked\b/i;
const NEGATED_IMPEDIMENT_RE = /\b(not|no)\s+(an?\s+)?impediment\b/i;
const BROWSE_KEY_RE = /\/browse\/([A-Za-z][A-Za-z0-9_]{0,30}-[1-9][0-9]*)(?:[/?#]|$)/;

export function normalizeProjectKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const k = String(value).trim().toUpperCase();
  return PROJECT_KEY_RE.test(k) ? k : null;
}

export function normalizeIssueKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const k = String(value).trim().toUpperCase();
  return ISSUE_KEY_RE.test(k) ? k : null;
}

export function issueKeyFromJiraUrl(jiraUrl) {
  if (typeof jiraUrl !== 'string') return null;
  const m = jiraUrl.trim().match(BROWSE_KEY_RE);
  return m ? normalizeIssueKey(m[1]) : null;
}

export function extractSiteUrlFromJiraUrl(jiraUrl) {
  const raw = String(jiraUrl || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function sanitizeHttpUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return null;
  try {
    const u = new URL(text);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return null;
  }
}

export function sanitizeErrorText(raw) {
  return String(raw ?? '')
    .replace(/ari:cloud:[^\s"'(),;]+/gi, '[redacted-ari]')
    .replace(/accountId(["':=\s]+)[A-Za-z0-9:_-]+/gi, 'accountId=[redacted]')
    .replace(/\b[0-9a-f]{6,}:[0-9a-f-]{16,}\b/gi, '[redacted-id]');
}

export function isDoneStatus(name, statusCategoryKey) {
  if (typeof statusCategoryKey === 'string' && statusCategoryKey.trim()) {
    const cat = statusCategoryKey.trim().toLowerCase();
    if (cat === 'done') return true;
    if (cat === 'new' || cat === 'indeterminate') return false;
  }
  return typeof name === 'string' && DONE_STATUSES.test(name.trim());
}

// Build a full Jira browse URL when siteUrl is known, or null when missing (e.g. MCP context).
export function issueWebUrl(siteUrl, key) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return null;
  const base = String(siteUrl || '').trim().replace(/\/+$/, '');
  if (!base || !/^https?:\/\//i.test(base)) return null;
  return `${base}/browse/${encodeURIComponent(cleanKey)}`;
}

// Whole days between an ISO timestamp and `now` (ms). Negative ages clamp to 0.
export function ageDays(createdIso, now = Date.now()) {
  const t = Date.parse(createdIso);
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now - t) / 86_400_000);
  return days < 0 ? 0 : days;
}

const isBlockedStatusName = (val) => {
  const s = String(val || '').trim();
  if (!s || NEGATED_BLOCKED_RE.test(s)) return false;
  return BLOCKED_STATUS_RE.test(s);
};

const flagText = (val) => {
  if (Array.isArray(val)) {
    return val.map((x) => (x && typeof x === 'object' ? (x.value ?? x.name ?? '') : String(x ?? ''))).join(' ');
  }
  return String(val ?? '');
};

const isFlaggedImpediment = (val) => {
  const s = flagText(val).trim();
  if (!s || NEGATED_IMPEDIMENT_RE.test(s)) return false;
  return s.toLowerCase().includes('impediment');
};

// Walk Jira changelog histories chronologically to find when the current continuous
// union of Blocked status or Flagged=Impediment began without conflating it with issue creation age.
export function computeBlockedSince(issueFields, changelogHistories, now = Date.now(), opts = {}) {
  const createdIso = issueFields?.created ?? null;
  const issueAgeDays = ageDays(createdIso, now);
  const statusObj = issueFields?.status;
  const statusName = typeof statusObj?.name === 'string' ? statusObj.name.trim() : '';
  const statusCat = typeof statusObj?.statusCategory?.key === 'string' ? statusObj.statusCategory.key : null;

  if (statusObj && isDoneStatus(statusName, statusCat)) {
    return {
      blockedForDays: null,
      blockedSince: null,
      issueAgeDays,
      ageSource: 'created_fallback',
    };
  }

  if (opts?.changelogTruncated === true) {
    return {
      blockedForDays: null,
      blockedSince: null,
      issueAgeDays,
      ageSource: 'changelog_truncated',
    };
  }

  const histories = Array.isArray(changelogHistories)
    ? [...changelogHistories]
        .filter((h) => h && typeof h === 'object' && Number.isFinite(Date.parse(h.created)))
        .sort((a, b) => Date.parse(a.created) - Date.parse(b.created))
    : [];

  let statusBlocked = false;
  let flagBlocked = false;
  let sawStatus = false;
  let sawFlag = false;
  for (const h of histories) {
    const items = Array.isArray(h.items) ? h.items : [];
    for (const item of items) {
      const field = String(item?.field || '').toLowerCase();
      if (field === 'status' && !sawStatus) {
        sawStatus = true;
        statusBlocked = isBlockedStatusName(item.fromString);
      } else if (field === 'flagged' && !sawFlag) {
        sawFlag = true;
        flagBlocked = isFlaggedImpediment(item.fromString);
      }
    }
    if (sawStatus && sawFlag) break;
  }

  // Only start an interval when an explicit false -> true transition is observed in history.
  let unionSince = null;
  for (const h of histories) {
    const items = Array.isArray(h.items) ? h.items : [];
    const prevUnion = statusBlocked || flagBlocked;
    for (const item of items) {
      const field = String(item?.field || '').toLowerCase();
      if (field === 'status') {
        statusBlocked = isBlockedStatusName(item.toString);
      } else if (field === 'flagged') {
        flagBlocked = isFlaggedImpediment(item.toString);
      }
    }
    const nextUnion = statusBlocked || flagBlocked;
    if (!prevUnion && nextUnion) {
      unionSince = h.created;
    } else if (prevUnion && !nextUnion) {
      unionSince = null;
    }
  }

  // Reconcile against live Jira fields when present so stale history cannot claim an active block.
  const currentStatusBlocked = statusName ? isBlockedStatusName(statusName) : null;
  const flagProp = issueFields && typeof issueFields === 'object'
    ? ['flagged', 'Flagged', 'customfield_10021'].find((k) => Object.prototype.hasOwnProperty.call(issueFields, k))
    : undefined;
  const currentFlagBlocked = flagProp ? isFlaggedImpediment(issueFields[flagProp]) : null;
  if (currentStatusBlocked === false) statusBlocked = false;
  if (currentFlagBlocked === false) flagBlocked = false;

  if ((statusBlocked || flagBlocked) && unionSince && Number.isFinite(Date.parse(unionSince))) {
    return {
      blockedForDays: ageDays(unionSince, now),
      blockedSince: unionSince,
      issueAgeDays,
      ageSource: 'changelog',
    };
  }

  return {
    blockedForDays: null,
    blockedSince: null,
    issueAgeDays,
    ageSource: 'created_fallback',
  };
}

// Jira issue links: an inward link of type "Blocks" (or inward label "is blocked by")
// is a blocker. Outward "blocks" links point at items WE block; those are not blockers.
export function extractBlockers(issueFields) {
  const links = Array.isArray(issueFields?.issuelinks) ? issueFields.issuelinks : [];
  const seen = new Set();
  const out = [];
  for (const link of links) {
    const typeName = String(link?.type?.name || '').trim().toLowerCase();
    const inwardLabel = String(link?.type?.inward || '').trim().toLowerCase();
    const isBlocksType = typeName === 'blocks' || inwardLabel === 'is blocked by';
    if (!isBlocksType || !link?.inwardIssue) continue;
    const b = link.inwardIssue;
    const key = String(b.key || '').trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const statusObj = b.fields?.status;
    const statusName = statusObj?.name ?? null;
    const statusCategoryKey = statusObj?.statusCategory?.key ?? null;
    const statusKnown = Boolean(statusName || statusCategoryKey);

    out.push({
      key,
      summary: b.fields?.summary ?? null,
      status: statusName,
      statusCategoryKey,
      statusKnown,
      assignee: b.fields?.assignee?.displayName ?? null,
      assigneeAccountId: b.fields?.assignee?.accountId ?? null,
      created: b.fields?.created ?? null,
      done: statusKnown ? isDoneStatus(statusName, statusCategoryKey) : false,
      hydrated: false,
    });
  }
  return out;
}

// Merge a full Jira /rest/api/3/issue/{key} record into an extracted link summary.
// Fixes JRACLOUD-26917 where issuelinks omits assignee and created.
export function hydrateBlocker(linkBlocker, fullIssue) {
  const base = linkBlocker && typeof linkBlocker === 'object' ? { ...linkBlocker } : {};
  if (!fullIssue || typeof fullIssue !== 'object') return base;
  const f = fullIssue.fields && typeof fullIssue.fields === 'object' ? fullIssue.fields : {};
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(f, k);

  const statusObj = hasOwn('status') ? f.status : null;
  const statusName = statusObj?.name ?? base.status ?? null;
  const statusCategoryKey = statusObj?.statusCategory?.key ?? base.statusCategoryKey ?? null;
  const statusKnown = Boolean(statusName || statusCategoryKey);

  const assigneeObj = hasOwn('assignee') ? f.assignee : undefined;
  let assignee = null;
  let assigneeAccountId = null;
  if (assigneeObj === undefined) {
    assignee = base.assignee ?? null;
    assigneeAccountId = base.assigneeAccountId ?? null;
  } else if (assigneeObj && typeof assigneeObj === 'object') {
    const incomingName = typeof assigneeObj.displayName === 'string' && assigneeObj.displayName.trim()
      ? assigneeObj.displayName
      : null;
    const incomingId = typeof assigneeObj.accountId === 'string' && assigneeObj.accountId.trim()
      ? assigneeObj.accountId
      : null;
    assigneeAccountId = incomingId ?? (incomingName && incomingName === base.assignee ? (base.assigneeAccountId ?? null) : null);
    assignee = incomingName ?? (incomingId && incomingId === base.assigneeAccountId ? (base.assignee ?? null) : null);
  }

  return {
    ...base,
    id: fullIssue.id ?? base.id ?? null,
    key: String(fullIssue.key || base.key || '').trim().toUpperCase(),
    summary: hasOwn('summary') ? (f.summary ?? null) : (base.summary ?? null),
    status: statusName,
    statusCategoryKey,
    statusKnown,
    assignee,
    assigneeAccountId,
    created: hasOwn('created') ? (f.created ?? null) : (base.created ?? null),
    done: statusKnown ? isDoneStatus(statusName, statusCategoryKey) : false,
    hydrated: true,
  };
}

export function openBlockers(blockers) {
  return Array.isArray(blockers) ? blockers.filter((b) => !b?.done) : [];
}

// Detect all directed cycles across the observed open blocker graph using 3-color DFS.
// Catches self-loops, 2-cycles, sibling cycles, and diamond cross-branch cycles without false alerts on DAGs.
export function findDirectedCycles(adjacencyMap, startKey) {
  const color = new Map();
  const cycles = [];
  const seenCycles = new Set();

  const visit = (u) => {
    color.set(u, 1);
    const neighbors = adjacencyMap.get(u) || [];
    for (const v of neighbors) {
      const state = color.get(v) || 0;
      if (state === 1) {
        const edge = `${u} -> ${v}`;
        if (!seenCycles.has(edge)) {
          seenCycles.add(edge);
          cycles.push(edge);
        }
      } else if (state === 0 && adjacencyMap.has(v)) {
        visit(v);
      }
    }
    color.set(u, 2);
  };

  if (startKey && adjacencyMap.has(startKey)) visit(startKey);
  for (const k of adjacencyMap.keys()) {
    if ((color.get(k) || 0) === 0) visit(k);
  }
  return cycles;
}

// Normalize a blocker tree into depth-annotated stats.
// Only nodes with `expanded === true` and zero open `blockedByKeys` are confirmed terminal roots;
// depth-capped, unexpanded, queued-at-deadline, or unreadable nodes become `unknownFrontiers`.
export function summarizeBlockerTree(nodes = [], cycles = [], extraFrontiers = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  let maxDepth = 0;
  const roots = [];
  const unknownFrontiers = [];

  for (const n of list) {
    if (!n || typeof n !== 'object' || typeof n.key !== 'string' || !n.key) continue;
    const d = Number.isFinite(Number(n.depth)) && Number(n.depth) > 0 ? Math.floor(Number(n.depth)) : 1;
    if (d > maxDepth) maxDepth = d;

    const kids = Array.isArray(n.blockedByKeys) ? n.blockedByKeys : null;
    if (n.expanded === true) {
      if (kids && kids.length === 0) roots.push(n.key);
    } else if (n.expanded === false || (n.expanded === undefined && !kids)) {
      unknownFrontiers.push(n.key);
    } else if (kids && kids.length === 0) {
      // Backward compatibility for pure unit objects without `expanded`
      roots.push(n.key);
    }
  }

  for (const k of Array.isArray(extraFrontiers) ? extraFrontiers : []) {
    if (typeof k === 'string' && k.trim()) unknownFrontiers.push(k.trim());
  }

  return {
    depth: maxDepth,
    rootBlockers: [...new Set(roots)],
    unknownFrontiers: [...new Set(unknownFrontiers)],
    cycles: Array.isArray(cycles) ? [...new Set(cycles)] : [],
  };
}

// Rank candidate unblockers with a strict two-tier order:
// 1) Blocker assignees always outrank pure commenters (root owners first)
// 2) Active commenters ranked by capped comment volume, deterministic name tie-break.
export function rankUnblockers(blockersDetailed) {
  const people = new Map();
  const add = (
    name,
    accountId,
    blockerKey,
    reason,
    score,
    { isOwner = false, isRootOwner = false, isFallbackContact = false } = {},
  ) => {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.toLowerCase() === 'unknown') return;
    const cleanId = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    const mapKey = cleanId ? `acct:${cleanId}` : `anon:${blockerKey || 'item'}:${cleanName}`;
    const row = people.get(mapKey) || {
      name: cleanName,
      accountId: cleanId,
      isOwner: false,
      isRootOwner: false,
      isFallbackContact: false,
      score: 0,
      reasons: [],
    };
    if (isOwner) row.isOwner = true;
    if (isRootOwner) row.isRootOwner = true;
    if (isFallbackContact) row.isFallbackContact = true;
    row.score += score;
    if (!row.reasons.includes(reason)) row.reasons.push(reason);
    people.set(mapKey, row);
  };

  for (const b of blockersDetailed || []) {
    if (!b || typeof b !== 'object') continue;
    const selfFallback = Boolean(b.isSelfFallback);
    if (b.assignee?.name) {
      add(
        b.assignee.name,
        b.assignee.accountId,
        b.key,
        selfFallback ? `assignee of ${b.key}` : `assignee of blocker ${b.key}`,
        100,
        {
          isOwner: true,
          isRootOwner: !selfFallback && Boolean(b.isRoot),
          isFallbackContact: selfFallback,
        },
      );
    }
    for (const c of b.commenters || []) {
      const raw = Number(c?.comments);
      const observed = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
      if (observed <= 0) continue;
      const score = Math.min(observed, 20);
      add(
        c?.name,
        c?.accountId,
        b.key,
        selfFallback ? `commented ${observed}x on ${b.key}` : `commented ${observed}x on blocker ${b.key}`,
        score,
      );
    }
  }

  return [...people.values()].sort(
    (a, b) =>
      (b.isOwner ? 1 : 0) - (a.isOwner ? 1 : 0) ||
      (b.isRootOwner ? 1 : 0) - (a.isRootOwner ? 1 : 0) ||
      b.score - a.score ||
      a.name.localeCompare(b.name),
  );
}

// Build a clean read-only escalation summary suitable for pasting into Slack/Jira.
export function buildEscalationBrief(chainData, unblockData) {
  const item = chainData?.workItem || {};
  const key = item.key || unblockData?.workItem || 'UNKNOWN';
  const status = item.status || 'Unknown';
  const ageText =
    chainData?.workItem?.blockedForDays != null
      ? `blocked ${chainData.workItem.blockedForDays}d`
      : chainData?.workItem?.issueAgeDays != null
        ? `issue age ${chainData.workItem.issueAgeDays}d`
        : 'age unknown';

  const roots = Array.isArray(chainData?.rootBlockers) ? chainData.rootBlockers : [];
  const frontiers = Array.isArray(chainData?.unknownFrontiers) ? chainData.unknownFrontiers : [];
  const cycles = Array.isArray(chainData?.cycles) ? chainData.cycles : [];
  const candidates = Array.isArray(unblockData?.candidates) ? unblockData.candidates.slice(0, 3) : [];
  const notes = [
    ...(Array.isArray(chainData?.notes) ? chainData.notes : []),
    ...(Array.isArray(unblockData?.notes) ? unblockData.notes : []),
  ];

  const lines = [`Blocker brief for ${key} (${status}, ${ageText})`];
  if (roots.length > 0) lines.push(`Root blocker(s): ${roots.join(', ')}`);
  if (frontiers.length > 0) lines.push(`Unresolved frontier(s): ${frontiers.join(', ')}`);
  if (cycles.length > 0) lines.push(`Cycle detected: ${cycles.join('; ')}`);

  if (candidates.length > 0) {
    const who = candidates
      .map((c) => {
        const teamStr = Array.isArray(c.teams) && c.teams.length > 0 ? ` [${c.teams.join(', ')}]` : '';
        return `${c.name}${teamStr} (${(c.reasons || []).join('; ')})`;
      })
      .join(' | ');
    lines.push(`Ask to unblock: ${who}`);
  } else {
    lines.push('Ask to unblock: no ranked candidates found');
  }

  if (notes.length > 0) lines.push(`Completeness notes: ${[...new Set(notes)].join('; ')}`);
  return lines.join('\n');
}

// The Teamwork Graph requires operation names shaped `[company]_[operation]`
// with company >= 3 chars, operation >= 4 chars, max length 100.
export function isValidOpName(name) {
  return typeof name === 'string' && name.length <= 100 && OP_NAME_RE.test(name);
}
