import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ageDays,
  extractBlockers,
  openBlockers,
  rankUnblockers,
  isDoneStatus,
  isValidOpName,
  issueWebUrl,
  summarizeBlockerTree,
} from '../src/analysis.mjs';

const NOW = Date.parse('2026-12-09T00:00:00Z');

test('ageDays computes whole days and clamps negatives', () => {
  assert.equal(ageDays('2026-12-04T12:00:00Z', NOW), 4);
  assert.equal(ageDays('2026-12-09T00:00:00Z', NOW), 0);
  assert.equal(ageDays('2027-01-01T00:00:00Z', NOW), 0);
  assert.equal(ageDays('not-a-date', NOW), null);
});

test('isDoneStatus matches done/closed/resolved only', () => {
  assert.equal(isDoneStatus('Done'), true);
  assert.equal(isDoneStatus('CLOSED'), true);
  assert.equal(isDoneStatus('resolved'), true);
  assert.equal(isDoneStatus('In Progress'), false);
  assert.equal(isDoneStatus('Blocked'), false);
  assert.equal(isDoneStatus(undefined), false);
});

test('extractBlockers keeps only inward "Blocks" links', () => {
  const fields = {
    issuelinks: [
      {
        type: { name: 'Blocks' },
        inwardIssue: { key: 'ORB-5', fields: { summary: 'DB down', status: { name: 'In Progress' }, assignee: { displayName: 'Iris', accountId: 'acc-iris' }, created: '2026-12-01T00:00:00Z' } },
      },
      {
        type: { name: 'Blocks' },
        outwardIssue: { key: 'ORB-9', fields: { summary: 'We block this one', status: { name: 'To Do' } } },
      },
      {
        type: { name: 'Relates' },
        inwardIssue: { key: 'ORB-11', fields: { summary: 'related, not a blocker', status: { name: 'To Do' } } },
      },
      {
        type: { name: 'Blocks' },
        inwardIssue: { key: 'ORB-2', fields: { summary: 'old blocker', status: { name: 'Done' }, created: '2026-11-01T00:00:00Z' } },
      },
    ],
  };
  const blockers = extractBlockers(fields);
  assert.equal(blockers.length, 2);
  assert.deepEqual(blockers.map((b) => b.key), ['ORB-5', 'ORB-2']);
  assert.equal(blockers[0].assignee, 'Iris');
  assert.equal(blockers[0].done, false);
  assert.equal(blockers[1].done, true);
  assert.deepEqual(openBlockers(blockers).map((b) => b.key), ['ORB-5']);
});

test('extractBlockers tolerates missing/garbage input', () => {
  assert.deepEqual(extractBlockers(undefined), []);
  assert.deepEqual(extractBlockers({}), []);
  assert.deepEqual(extractBlockers({ issuelinks: [null, {}, { type: null }] }), []);
});

test('rankUnblockers puts blocker assignees first, then commenters by volume', () => {
  const ranked = rankUnblockers([
    {
      key: 'ORB-5',
      assignee: { name: 'Iris', accountId: 'acc-iris' },
      commenters: [
        { name: 'Theo', accountId: 'acc-theo', comments: 7, lastAt: '2026-12-08T00:00:00Z' },
        { name: 'Iris', accountId: 'acc-iris', comments: 2, lastAt: '2026-12-07T00:00:00Z' },
      ],
    },
    {
      key: 'ORB-6',
      assignee: null,
      commenters: [{ name: 'Elzi', accountId: 'acc-elzi', comments: 12, lastAt: '2026-12-08T12:00:00Z' }],
    },
  ]);
  assert.equal(ranked[0].name, 'Iris');
  assert.ok(ranked[0].reasons.some((r) => r.includes('assignee of blocker ORB-5')));
  assert.ok(ranked[0].reasons.some((r) => r.includes('commented 2x on blocker ORB-5')));
  assert.equal(ranked[1].name, 'Elzi');
  assert.equal(ranked[2].name, 'Theo');
  const names = ranked.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, 'no duplicate people');
});

test('rankUnblockers handles empty and null-assignee input', () => {
  assert.deepEqual(rankUnblockers([]), []);
  assert.deepEqual(rankUnblockers(undefined), []);
  const ranked = rankUnblockers([{ key: 'X-1', assignee: null, commenters: [] }]);
  assert.deepEqual(ranked, []);
});

test('isValidOpName enforces the Teamwork Graph company_operation shape', () => {
  assert.equal(isValidOpName('blockerradar_userTeams'), true);
  assert.equal(isValidOpName('ab_op'), false); // company too short
  assert.equal(isValidOpName('abc_get'), false); // operation too short
  assert.equal(isValidOpName('nounderscore'), false);
  assert.equal(isValidOpName('a'.repeat(101)), false);
});

test('issueWebUrl builds valid HTTPS browse URLs and returns null without siteUrl', () => {
  assert.equal(issueWebUrl('https://demo.atlassian.net/', 'ORB-12'), 'https://demo.atlassian.net/browse/ORB-12');
  assert.equal(issueWebUrl('', 'ORB-12'), null);
  assert.equal(issueWebUrl(undefined, 'ORB-12'), null);
  assert.equal(issueWebUrl('https://demo.atlassian.net', ''), null);
});

test('summarizeBlockerTree computes max depth and terminal root blockers', () => {
  const tree = summarizeBlockerTree([
    { key: 'ORB-5', depth: 1, blockedByKeys: ['ORB-2'] },
    { key: 'ORB-2', depth: 2, blockedByKeys: [] },
    { key: 'ORB-7', depth: 1, blockedByKeys: [] },
  ]);
  assert.equal(tree.depth, 2);
  assert.deepEqual(tree.rootBlockers, ['ORB-2', 'ORB-7']);
  assert.deepEqual(summarizeBlockerTree([]), { depth: 0, rootBlockers: [] });
});
