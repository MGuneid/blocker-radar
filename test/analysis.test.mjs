import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ageDays,
  buildEscalationBrief,
  computeBlockedSince,
  extractBlockers,
  extractSiteUrlFromJiraUrl,
  hydrateBlocker,
  isDoneStatus,
  isValidOpName,
  issueKeyFromJiraUrl,
  issueWebUrl,
  normalizeIssueKey,
  normalizeProjectKey,
  openBlockers,
  rankUnblockers,
  summarizeBlockerTree,
} from '../src/analysis.mjs';

const NOW = Date.parse('2026-12-09T00:00:00Z');

test('ageDays computes whole days, clamps negatives, and handles invalid dates', () => {
  assert.equal(ageDays('2026-12-04T12:00:00Z', NOW), 4);
  assert.equal(ageDays('2026-12-09T00:00:00Z', NOW), 0);
  assert.equal(ageDays('2027-01-01T00:00:00Z', NOW), 0);
  assert.equal(ageDays('not-a-date', NOW), null);
  assert.equal(ageDays(null, NOW), null);
});

test('isDoneStatus respects statusCategoryKey done and extended terminal names', () => {
  assert.equal(isDoneStatus('Done'), true);
  assert.equal(isDoneStatus('CLOSED'), true);
  assert.equal(isDoneStatus('resolved'), true);
  assert.equal(isDoneStatus("Won't Fix"), true);
  assert.equal(isDoneStatus('Cancelled'), true);
  assert.equal(isDoneStatus('Duplicate'), true);
  assert.equal(isDoneStatus('Released', 'done'), true);
  assert.equal(isDoneStatus('Erledigt', 'done'), true);
  assert.equal(isDoneStatus('Terminé', 'done'), true);
  assert.equal(isDoneStatus('In Progress', 'indeterminate'), false);
  assert.equal(isDoneStatus('Blocked', 'indeterminate'), false);
  assert.equal(isDoneStatus(undefined), false);
});

test('normalizeProjectKey allows 1-char legacy keys and blocks JQL injection', () => {
  assert.equal(normalizeProjectKey('X'), 'X');
  assert.equal(normalizeProjectKey('  orb_2 '), 'ORB_2');
  assert.equal(normalizeProjectKey('ORB" OR 1=1 --'), null);
  assert.equal(normalizeProjectKey('MY-PROJ'), null);
  assert.equal(normalizeProjectKey('123'), null);
  assert.equal(normalizeProjectKey(''), null);
});

test('normalizeIssueKey validates keys strictly and blocks traversal/encoded segments', () => {
  assert.equal(normalizeIssueKey(' orb-12 '), 'ORB-12');
  assert.equal(normalizeIssueKey('X-1'), 'X-1');
  assert.equal(normalizeIssueKey('../../admin'), null);
  assert.equal(normalizeIssueKey('ORB-1?expand=renderedFields'), null);
  assert.equal(normalizeIssueKey('ORB-1#frag'), null);
  assert.equal(normalizeIssueKey('ORB-1%2e%2e'), null);
  assert.equal(normalizeIssueKey('ORB-1&expand=1'), null);
  assert.equal(normalizeIssueKey('ORB-0'), null);
  assert.equal(normalizeIssueKey('1'), null);
});

test('issueKeyFromJiraUrl extracts valid browse keys safely', () => {
  assert.equal(issueKeyFromJiraUrl('https://demo.atlassian.net/browse/ORB-12?focused=1'), 'ORB-12');
  assert.equal(issueKeyFromJiraUrl('https://demo.atlassian.net/projects/ORB'), null);
  assert.equal(issueKeyFromJiraUrl('https://demo.atlassian.net/browse/../../admin'), null);
  assert.equal(issueKeyFromJiraUrl(null), null);
});

test('extractSiteUrlFromJiraUrl accepts http/https origins and rejects unsafe schemes', () => {
  assert.equal(extractSiteUrlFromJiraUrl('https://demo.atlassian.net/browse/ORB-12'), 'https://demo.atlassian.net');
  assert.equal(extractSiteUrlFromJiraUrl('javascript:alert(1)'), null);
  assert.equal(extractSiteUrlFromJiraUrl('not-a-url'), null);
  assert.equal(extractSiteUrlFromJiraUrl(''), null);
});

test('issueWebUrl builds encoded HTTPS browse URLs and returns null without siteUrl', () => {
  assert.equal(issueWebUrl('https://demo.atlassian.net/', 'ORB-12'), 'https://demo.atlassian.net/browse/ORB-12');
  assert.equal(issueWebUrl('https://demo.atlassian.net', 'ORB 12'), 'https://demo.atlassian.net/browse/ORB%2012');
  assert.equal(issueWebUrl('', 'ORB-12'), null);
  assert.equal(issueWebUrl('ftp://demo.atlassian.net', 'ORB-12'), null);
  assert.equal(issueWebUrl('https://demo.atlassian.net', ''), null);
});

test('extractBlockers keeps inward Blocks links, dedupes, and checks statusCategory', () => {
  const fields = {
    issuelinks: [
      {
        type: { name: 'Blocks', inward: 'is blocked by' },
        inwardIssue: {
          key: 'ORB-5',
          fields: {
            summary: 'DB down',
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          },
        },
      },
      {
        type: { name: 'Blocks', inward: 'is blocked by' },
        inwardIssue: { key: 'ORB-5', fields: { summary: 'dup', status: { name: 'In Progress' } } },
      },
      {
        type: { name: 'Blocks' },
        outwardIssue: { key: 'ORB-9', fields: { summary: 'We block this one', status: { name: 'To Do' } } },
      },
      {
        type: { name: 'Relates' },
        inwardIssue: { key: 'ORB-11', fields: { summary: 'related', status: { name: 'To Do' } } },
      },
      {
        type: { name: 'Blocks' },
        inwardIssue: {
          key: 'ORB-2',
          fields: { summary: 'custom done', status: { name: 'Erledigt', statusCategory: { key: 'done' } } },
        },
      },
    ],
  };
  const blockers = extractBlockers(fields);
  assert.equal(blockers.length, 2);
  assert.deepEqual(blockers.map((b) => b.key), ['ORB-5', 'ORB-2']);
  assert.equal(blockers[0].done, false);
  assert.equal(blockers[1].done, true);
  assert.deepEqual(openBlockers(blockers).map((b) => b.key), ['ORB-5']);
});

test('extractBlockers tolerates missing/garbage input and flags missing status as statusKnown=false', () => {
  assert.deepEqual(extractBlockers(undefined), []);
  assert.deepEqual(extractBlockers({}), []);
  assert.deepEqual(extractBlockers({ issuelinks: [null, {}, { type: null }] }), []);
  const noStatus = extractBlockers({
    issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'ORB-8', fields: {} } }],
  });
  assert.equal(noStatus[0].statusKnown, false);
  assert.equal(noStatus[0].done, false);
});

test('hydrateBlocker merges full Jira assignee, created, and status over sparse issuelink', () => {
  const sparse = extractBlockers({
    issuelinks: [
      {
        type: { name: 'Blocks' },
        inwardIssue: { key: 'OLD-5', fields: { summary: 'Old', status: { name: 'In Progress' } } },
      },
    ],
  })[0];
  assert.equal(sparse.assignee, null);
  assert.equal(sparse.created, null);

  const hydrated = hydrateBlocker(sparse, {
    id: '10055',
    key: 'ORB-5',
    fields: {
      summary: 'DB migration stuck',
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      assignee: { displayName: 'Iris', accountId: 'acc-iris' },
      created: '2026-12-01T00:00:00Z',
    },
  });
  assert.equal(hydrated.key, 'ORB-5');
  assert.equal(hydrated.id, '10055');
  assert.equal(hydrated.assignee, 'Iris');
  assert.equal(hydrated.assigneeAccountId, 'acc-iris');
  assert.equal(hydrated.created, '2026-12-01T00:00:00Z');
  assert.equal(hydrated.hydrated, true);
});

test('hydrateBlocker respects explicit null assignee on live issue', () => {
  const merged = hydrateBlocker(
    { key: 'ORB-5', assignee: 'Stale', assigneeAccountId: 'acc-stale' },
    { key: 'ORB-5', fields: { assignee: null, status: { name: 'Open' } } },
  );
  assert.equal(merged.assignee, null);
  assert.equal(merged.assigneeAccountId, null);
});

test('computeBlockedSince derives true blocked days from status transitions instead of created date', () => {
  const evalNow = Date.parse('2026-12-18T12:00:00Z');
  const fields = { created: '2026-11-01T00:00:00Z', status: { name: 'Blocked' } };
  const histories = [
    { created: '2026-12-17T12:00:00Z', items: [{ field: 'status', fromString: 'In Progress', toString: 'Blocked' }] },
  ];
  const res = computeBlockedSince(fields, histories, evalNow);
  assert.equal(res.blockedForDays, 1);
  assert.equal(res.issueAgeDays, 47);
  assert.equal(res.ageSource, 'changelog');
});

test('computeBlockedSince resets on unblock and picks earliest active interval across status + Flagged', () => {
  const evalNow = Date.parse('2026-12-18T00:00:00Z');
  const fields = { created: '2026-11-01T00:00:00Z', status: { name: 'Blocked' } };
  const histories = [
    { created: '2026-12-01T00:00:00Z', items: [{ field: 'status', fromString: 'To Do', toString: 'Blocked' }] },
    { created: '2026-12-05T00:00:00Z', items: [{ field: 'status', fromString: 'Blocked', toString: 'In Progress' }] },
    { created: '2026-12-10T00:00:00Z', items: [{ field: 'Flagged', fromString: '', toString: 'Impediment' }] },
    { created: '2026-12-15T00:00:00Z', items: [{ field: 'status', fromString: 'In Progress', toString: 'Blocked' }] },
  ];
  const res = computeBlockedSince(fields, histories, evalNow);
  assert.equal(res.blockedSince, '2026-12-10T00:00:00Z');
  assert.equal(res.blockedForDays, 8);
  assert.equal(res.ageSource, 'changelog');
});

test('computeBlockedSince falls back honestly with blockedForDays=null when changelog has no transition', () => {
  const evalNow = Date.parse('2026-12-18T00:00:00Z');
  const res = computeBlockedSince({ created: '2026-11-01T00:00:00Z' }, [], evalNow);
  assert.equal(res.blockedForDays, null);
  assert.equal(res.blockedSince, null);
  assert.equal(res.issueAgeDays, 47);
  assert.equal(res.ageSource, 'created_fallback');
});

test('summarizeBlockerTree separates confirmed roots from unknownFrontiers and handles 1000-node chains safely', () => {
  const tree = summarizeBlockerTree(
    [
      { key: 'ORB-5', depth: 1, expanded: true, blockedByKeys: ['ORB-2'] },
      { key: 'ORB-2', depth: 2, expanded: true, blockedByKeys: [] },
      { key: 'ORB-7', depth: 4, expanded: false, blockedByKeys: null },
      null,
      {},
    ],
    ['ORB-1 -> ORB-1'],
  );
  assert.equal(tree.depth, 4);
  assert.deepEqual(tree.rootBlockers, ['ORB-2']);
  assert.deepEqual(tree.unknownFrontiers, ['ORB-7']);
  assert.deepEqual(tree.cycles, ['ORB-1 -> ORB-1']);

  const deep = Array.from({ length: 1000 }, (_, i) => ({
    key: `N-${i + 1}`,
    depth: i + 1,
    expanded: true,
    blockedByKeys: i === 999 ? [] : [`N-${i + 2}`],
  }));
  const deepRes = summarizeBlockerTree(deep);
  assert.equal(deepRes.depth, 1000);
  assert.deepEqual(deepRes.rootBlockers, ['N-1000']);
});

test('rankUnblockers strictly puts blocker owners before multi-blocker commenters and root owners first', () => {
  const manyBlockers = ['B-1', 'B-2', 'B-3', 'B-4', 'B-5', 'B-6'].map((key) => ({
    key,
    isRoot: false,
    assignee: null,
    commenters: [{ name: 'Spammer', accountId: 'acc-spam', comments: 20 }],
  }));
  manyBlockers.push({
    key: 'B-7',
    isRoot: true,
    assignee: { name: 'RootOwner', accountId: 'acc-root' },
    commenters: [],
  });
  manyBlockers.push({
    key: 'B-8',
    isRoot: false,
    assignee: { name: 'MidOwner', accountId: 'acc-mid' },
    commenters: [{ name: 'MidOwner', accountId: 'acc-mid', comments: 2 }],
  });

  const ranked = rankUnblockers(manyBlockers);
  assert.equal(ranked[0].name, 'RootOwner');
  assert.equal(ranked[1].name, 'MidOwner');
  assert.equal(ranked[2].name, 'Spammer');
  assert.equal(ranked[2].score, 120);
  assert.equal(ranked[0].isRootOwner, true);
});

test('rankUnblockers keeps same-name distinct accountIds and account-less users isolated and skips unknown', () => {
  const ranked = rankUnblockers([
    {
      key: 'ORB-5',
      assignee: { name: 'Alex', accountId: null },
      commenters: [
        { name: 'unknown', accountId: null, comments: 5 },
        { name: 'Sam', accountId: 'acc-sam-1', comments: 3 },
      ],
    },
    {
      key: 'ORB-6',
      assignee: { name: 'Alex', accountId: null },
      commenters: [
        { name: 'Sam', accountId: 'acc-sam-2', comments: 9 },
        { name: 'Bad', accountId: 'acc-bad', comments: 'abc' },
        { name: 'Neg', accountId: 'acc-neg', comments: -5 },
        { name: 'Zero', accountId: 'acc-zero', comments: 0 },
      ],
    },
  ]);
  assert.equal(ranked.length, 4);
  assert.equal(ranked.filter((r) => r.name === 'Alex').length, 2);
  assert.equal(ranked.filter((r) => r.name === 'Sam').length, 2);
  assert.equal(ranked.some((r) => r.name === 'unknown' || r.name === 'Bad' || r.name === 'Neg' || r.name === 'Zero'), false);
});

test('rankUnblockers preserves assignee-then-commenter order on classic multi-person fixture', () => {
  const ranked = rankUnblockers([
    {
      key: 'ORB-5',
      assignee: { name: 'Iris', accountId: 'acc-iris' },
      commenters: [
        { name: 'Theo', accountId: 'acc-theo', comments: 7 },
        { name: 'Iris', accountId: 'acc-iris', comments: 2 },
      ],
    },
    {
      key: 'ORB-6',
      assignee: null,
      commenters: [{ name: 'Elzi', accountId: 'acc-elzi', comments: 12 }],
    },
  ]);
  assert.deepEqual(ranked.map((r) => r.name), ['Iris', 'Elzi', 'Theo']);
  assert.ok(ranked[0].reasons.some((r) => r.includes('assignee of blocker ORB-5')));
});

test('buildEscalationBrief summarizes key, root blockers, candidates, and completeness notes', () => {
  const brief = buildEscalationBrief(
    {
      workItem: { key: 'ORB-1', status: 'Blocked', blockedForDays: 3 },
      rootBlockers: ['ORB-3'],
      unknownFrontiers: [],
      cycles: [],
      notes: ['teams for Iris may be incomplete'],
    },
    {
      workItem: 'ORB-1',
      candidates: [{ name: 'Iris', teams: ['Platform'], reasons: ['assignee of blocker ORB-3'] }],
    },
  );
  assert.match(brief, /ORB-1 \(Blocked, blocked 3d\)/);
  assert.match(brief, /Root blocker\(s\): ORB-3/);
  assert.match(brief, /Iris \[Platform\]/);
  assert.match(brief, /Completeness notes:/);
});

test('isValidOpName enforces the Teamwork Graph company_operation shape', () => {
  assert.equal(isValidOpName('blockerradar_userTeams'), true);
  assert.equal(isValidOpName('blockerradar_get_teams'), true);
  assert.equal(isValidOpName('ab_op'), false);
  assert.equal(isValidOpName('abc_get'), false);
  assert.equal(isValidOpName('nounderscore'), false);
  assert.equal(isValidOpName('a'.repeat(101)), false);
});

test('computeBlockedSince handles issue created directly in Blocked then moved to In Progress', () => {
  const evalNow = Date.parse('2026-12-18T12:00:00Z');
  const fields = { created: '2026-12-01T00:00:00Z', status: { name: 'In Progress' } };
  const histories = [
    { created: '2026-12-05T00:00:00Z', items: [{ field: 'status', fromString: 'Blocked', toString: 'In Progress' }] },
  ];
  const res = computeBlockedSince(fields, histories, evalNow);
  assert.equal(res.blockedForDays, null);
  assert.equal(res.ageSource, 'created_fallback');
});

test('buildEscalationBrief handles unresolved frontiers and cycles safely', () => {
  const brief = buildEscalationBrief(
    { workItem: { key: 'ORB-9', status: 'Blocked', issueAgeDays: 12 }, unknownFrontiers: ['ORB-4'], cycles: ['ORB-2 -> ORB-1'] },
    { workItem: 'ORB-9', candidates: [] },
  );
  assert.match(brief, /ORB-9 \(Blocked, issue age 12d\)/);
  assert.match(brief, /Unresolved frontier\(s\): ORB-4/);
  assert.match(brief, /no ranked candidates found/);
});
