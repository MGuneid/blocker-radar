import test from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mockState } from './mock-forge-api.mjs';

const mockUrl = pathToFileURL(path.resolve('test/mock-forge-api.mjs')).href;
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '@forge/api' &&
      context.parentURL &&
      (context.parentURL.endsWith('/src/index.js') || context.parentURL.endsWith('/src/twg.mjs'))
    ) {
      return { url: mockUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { blockedIssues, blockerChain, whoCanUnblock, panelHandler } = await import('../src/index.js');
const { twg, twgAll, Q, userAri, workItemAri } = await import('../src/twg.mjs');

const BASE_CTX = {
  context: {
    cloudId: 'cloud-test-1',
    jira: { url: 'https://acme.atlassian.net/browse/ORB-1' },
  },
};

test.beforeEach(() => {
  mockState.reset();
});

test('H01: blockedIssues blocks JQL injection payloads before any Jira call', async () => {
  for (const bad of ['ORB" OR 1=1 --', 'MY-PROJ', 'ORB;DROP', 'ORB) OR (project=X']) {
    const res = await blockedIssues({ projectKey: bad, ...BASE_CTX });
    assert.ok(res.error);
  }
  assert.equal(mockState.jiraCalls.length, 0);
});

test('H02: blockedIssues allows 1-letter project keys and quotes projectKey in JQL', async () => {
  let seenJql = '';
  mockState.searchHandler = (jql) => {
    seenJql = jql;
    return { status: 200, body: { issues: [], isLast: true } };
  };
  const res = await blockedIssues({ projectKey: ' x ', ...BASE_CTX });
  assert.equal(res.project, 'X');
  assert.equal(res.shownCount, 0);
  assert.match(seenJql, /^project = "X"/);
});

test('H03: blockedIssues falls back on 400 when Blocked status is missing', async () => {
  mockState.searchHandler = (jql) => {
    if (jql.includes('status = "Blocked"')) {
      return { status: 400, body: { errorMessages: ["Value 'Blocked' does not exist"] } };
    }
    return {
      status: 200,
      body: {
        issues: [{ key: 'ORB-4', fields: { summary: 'Flagged item', status: { name: 'To Do' }, created: '2026-12-10T00:00:00Z', issuelinks: [] } }],
        isLast: true,
      },
    };
  };
  mockState.issues.set('ORB-4', { key: 'ORB-4', fields: { created: '2026-12-10T00:00:00Z', status: { name: 'To Do' } } });
  const res = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.equal(res.shownCount, 1);
  assert.ok(res.notes.some((n) => n.includes('Flagged = Impediment only')));
});

test('H04: blockedIssues falls back on 400 when Flagged field is missing', async () => {
  mockState.searchHandler = (jql) => {
    if (jql.includes('Flagged = Impediment')) {
      return { status: 400, body: { errorMessages: ["Field 'Flagged' does not exist"] } };
    }
    return {
      status: 200,
      body: {
        issues: [{ key: 'ORB-5', fields: { summary: 'Status blocked', status: { name: 'Blocked' }, created: '2026-12-10T00:00:00Z', issuelinks: [] } }],
        isLast: true,
      },
    };
  };
  mockState.issues.set('ORB-5', { key: 'ORB-5', fields: { created: '2026-12-10T00:00:00Z', status: { name: 'Blocked' } } });
  const res = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.equal(res.shownCount, 1);
  assert.ok(res.notes.some((n) => n.includes('status = "Blocked" only')));
});

test('H05: blockedIssues falls back to local inward-link scan when neither Blocked nor Flagged exists', async () => {
  mockState.searchHandler = (jql) => {
    if (jql.includes('Blocked') || jql.includes('Flagged')) {
      return { status: 400, body: { errorMessages: ['JQL field/status missing'] } };
    }
    return {
      status: 200,
      body: {
        issues: [
          {
            key: 'ORB-1',
            fields: {
              summary: 'Link-blocked item',
              status: { name: 'In Progress' },
              created: '2026-12-10T00:00:00Z',
              issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'ORB-2', fields: { status: { name: 'To Do' } } } }],
            },
          },
          { key: 'ORB-3', fields: { summary: 'Unblocked item', status: { name: 'In Progress' }, issuelinks: [] } },
        ],
        isLast: true,
      },
    };
  };
  mockState.issues.set('ORB-1', { key: 'ORB-1', fields: { created: '2026-12-10T00:00:00Z', status: { name: 'In Progress' } } });
  const res = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.equal(res.shownCount, 1);
  assert.equal(res.items[0].key, 'ORB-1');
  assert.ok(res.notes.some((n) => n.includes('inward "is blocked by" links')));
});

test('H06: blockedIssues returns structured error on malformed Jira search body and HTTP 500', async () => {
  mockState.searchHandler = () => ({ status: 200, body: { unexpected: true } });
  const badBody = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.ok(badBody.error);

  mockState.searchHandler = () => ({ status: 500, body: { errorMessages: ['Internal'] } });
  const err500 = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.ok(err500.error);
});

test('H07: blockedIssues reports hasMore via nextPageToken and omits changelog above 10 items', async () => {
  const many = Array.from({ length: 11 }, (_, idx) => ({
    key: `ORB-${idx + 1}`,
    fields: { summary: `Item ${idx}`, status: { name: 'Blocked' }, created: '2026-12-01T00:00:00Z', issuelinks: [] },
  }));
  mockState.searchHandler = () => ({ status: 200, body: { issues: many, nextPageToken: 'tok-2' } });
  const res = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.equal(res.shownCount, 11);
  assert.equal(res.hasMore, true);
  assert.equal(res.items[0].blockedForDays, null);
  assert.ok(res.items[0].issueAgeDays >= 0);
  assert.ok(res.notes.some((n) => n.includes('>10 items')));
  assert.ok(res.notes.some((n) => n.includes('more exist')));
});

test('H08: blockedIssues excludes Done-category (Wont Fix) blockers from openBlockers and computes real blockedForDays', async () => {
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000 - 3_600_000).toISOString();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  mockState.searchHandler = () => ({
    status: 200,
    body: {
      issues: [
        {
          key: 'ORB-1',
          fields: {
            summary: 'Blocked work',
            status: { name: 'Blocked' },
            created: thirtyDaysAgo,
            issuelinks: [
              {
                type: { name: 'Blocks' },
                inwardIssue: { key: 'ORB-2', fields: { status: { name: "Won't Fix", statusCategory: { key: 'done' } } } },
              },
            ],
          },
        },
      ],
      isLast: true,
    },
  });
  mockState.issues.set('ORB-1', {
    key: 'ORB-1',
    fields: { created: thirtyDaysAgo, status: { name: 'Blocked' } },
    changelog: { histories: [{ created: twoDaysAgo, items: [{ field: 'status', fromString: 'To Do', toString: 'Blocked' }] }] },
  });
  const res = await blockedIssues({ projectKey: 'ORB', ...BASE_CTX });
  assert.deepEqual(res.items[0].openBlockers, []);
  assert.equal(res.items[0].blockedForDays, 2);
  assert.equal(res.items[0].issueAgeDays, 30);
});

test('H09: blockerChain and whoCanUnblock reject malicious or encoded traversal issueKeys without Jira calls', async () => {
  for (const bad of ['../../admin', 'ORB-1?expand=renderedFields', 'ORB-1#frag', 'ORB-1%2e%2e', 'ORB-1&x=1', '1']) {
    const r1 = await blockerChain({ issueKey: bad, ...BASE_CTX });
    const r2 = await whoCanUnblock({ issueKey: bad, ...BASE_CTX });
    assert.ok(r1.error, `expected error for ${bad}`);
    assert.ok(r2.error, `expected error for ${bad}`);
  }
  const rCtx = await blockerChain({ context: { jira: { issueKey: '../../admin' } } });
  assert.ok(rCtx.error);
  assert.equal(mockState.jiraCalls.length, 0);
});

test('H10: blockerChain extracts issueKey + siteUrl from context.jira.url and resolves cloudId from 2nd arg installation', async () => {
  mockState.issues.set('ORB-77', {
    id: '10077',
    key: 'ORB-77',
    fields: { summary: 'Root', status: { name: 'Blocked' }, created: '2026-12-10T00:00:00Z', issuelinks: [] },
    changelog: { histories: [] },
  });
  const res = await blockerChain(
    { context: { jira: { url: 'https://team.atlassian.net/browse/ORB-77' } } },
    { installation: { contexts: [{ type: 'jira', cloudId: 'cloud-2nd-arg' }] } },
  );
  assert.equal(res.workItem.key, 'ORB-77');
  assert.equal(res.workItem.webUrl, 'https://team.atlassian.net/browse/ORB-77');
  assert.ok(mockState.twgCalls.some((c) => c.variables.id === 'ari:cloud:jira:cloud-2nd-arg:issue/10077'));
});

test('H11: blockerChain derives siteUrl from /rest/api/3/serverInfo when URL/siteUrl absent (MCP mode)', async () => {
  mockState.serverInfo = { status: 200, body: { baseUrl: 'https://mcp-site.atlassian.net/' } };
  mockState.issues.set('ORB-10', {
    id: '10010',
    key: 'ORB-10',
    fields: { summary: 'MCP item', status: { name: 'To Do' }, created: '2026-12-10T00:00:00Z', issuelinks: [] },
  });
  const res = await blockerChain(
    { issueKey: 'ORB-10' },
    { installContext: 'ari:cloud:jira::site/cloud-mcp-1' },
  );
  assert.equal(res.workItem.webUrl, 'https://mcp-site.atlassian.net/browse/ORB-10');
  assert.ok(mockState.jiraCalls.includes('/rest/api/3/serverInfo'));
});

test('H12: blockerChain & whoCanUnblock hydrate sparse JRACLOUD-26917 issuelinks so assignees & ages appear', async () => {
  mockState.issues.set('AX-1', {
    id: '101',
    key: 'AX-1',
    fields: {
      summary: 'Blocked story',
      status: { name: 'Blocked' },
      created: '2026-12-01T00:00:00Z',
      issuelinks: [
        // Real Jira Cloud issuelinks omits assignee & created!
        { type: { name: 'Blocks' }, inwardIssue: { key: 'AX-2', fields: { summary: 'Blocker', status: { name: 'In Progress' } } } },
      ],
    },
  });
  mockState.issues.set('AX-2', {
    id: '102',
    key: 'AX-2',
    fields: {
      summary: 'Hydrated Blocker',
      status: { name: 'In Progress' },
      assignee: { displayName: 'Iris', accountId: 'acc-iris' },
      created: '2026-12-05T00:00:00Z',
      issuelinks: [],
    },
  });
  const chain = await blockerChain({ issueKey: 'AX-1', ...BASE_CTX });
  assert.equal(chain.openBlockers[0].assignee, 'Iris');
  assert.ok(chain.openBlockers[0].issueAgeDays >= 0);
  assert.equal(chain.openBlockers[0].hydrated, true);

  const who = await whoCanUnblock({ issueKey: 'AX-1', ...BASE_CTX });
  assert.equal(who.candidates[0].name, 'Iris');
  assert.equal(who.candidates[0].isOwner, true);
  assert.ok(who.candidates[0].reasons.includes('assignee of blocker AX-2'));
});

test('H13: blockerChain handles self-loops and 2-cycles explicitly with cycle notes and no false roots', async () => {
  mockState.issues.set('C-1', {
    id: '201',
    key: 'C-1',
    fields: {
      summary: 'Self loop',
      status: { name: 'Blocked' },
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'C-1', fields: { status: { name: 'Blocked' } } } }],
    },
  });
  const selfRes = await blockerChain({ issueKey: 'C-1', ...BASE_CTX });
  assert.deepEqual(selfRes.cycles, ['C-1 -> C-1']);
  assert.ok(selfRes.notes.some((n) => n.includes('cycle detected')));

  mockState.issues.set('C-2', {
    id: '202',
    key: 'C-2',
    fields: {
      summary: 'Two cycle A',
      status: { name: 'Blocked' },
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'C-3', fields: { status: { name: 'Open' } } } }],
    },
  });
  mockState.issues.set('C-3', {
    id: '203',
    key: 'C-3',
    fields: {
      summary: 'Two cycle B',
      status: { name: 'Open' },
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'C-2', fields: { status: { name: 'Blocked' } } } }],
    },
  });
  const cyc2 = await blockerChain({ issueKey: 'C-2', ...BASE_CTX });
  assert.deepEqual(cyc2.rootBlockers, []);
  assert.deepEqual(cyc2.cycles, ['C-3 -> C-2']);
});

test('H14: blockerChain handles diamond DAGs at shortest depth without false cycle alerts', async () => {
  const link = (k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { status: { name: 'Open' } } } });
  mockState.issues.set('D-1', { id: '1', key: 'D-1', fields: { summary: 'Top', status: { name: 'Blocked' }, issuelinks: [link('D-2'), link('D-3')] } });
  mockState.issues.set('D-2', { id: '2', key: 'D-2', fields: { summary: 'A', status: { name: 'Open' }, issuelinks: [link('D-4')] } });
  mockState.issues.set('D-3', { id: '3', key: 'D-3', fields: { summary: 'B', status: { name: 'Open' }, issuelinks: [link('D-4')] } });
  mockState.issues.set('D-4', { id: '4', key: 'D-4', fields: { summary: 'Root', status: { name: 'Open' }, issuelinks: [] } });

  const res = await blockerChain({ issueKey: 'D-1', ...BASE_CTX });
  assert.deepEqual(res.cycles, []);
  assert.deepEqual(res.rootBlockers, ['D-4']);
  const cNode = res.openBlockers.find((n) => n.key === 'D-4');
  assert.equal(cNode.depth, 2);
});

test('H15: blockerChain puts depth-4 truncated and HTTP-500 failed blockers in unknownFrontiers, NOT rootBlockers', async () => {
  const link = (k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { status: { name: 'Open' } } } });
  mockState.issues.set('N-1', { id: '1', key: 'N-1', fields: { status: { name: 'Blocked' }, issuelinks: [link('N-2')] } });
  mockState.issues.set('N-2', { id: '2', key: 'N-2', fields: { status: { name: 'Open' }, issuelinks: [link('N-3')] } });
  mockState.issues.set('N-3', { id: '3', key: 'N-3', fields: { status: { name: 'Open' }, issuelinks: [link('N-4')] } });
  mockState.issues.set('N-4', { id: '4', key: 'N-4', fields: { status: { name: 'Open' }, issuelinks: [link('N-5')] } });
  mockState.issues.set('N-5', { id: '5', key: 'N-5', fields: { status: { name: 'Open' }, issuelinks: [link('N-6')] } });
  mockState.issues.set('N-6', { id: '6', key: 'N-6', fields: { status: { name: 'Open' }, issuelinks: [] } });

  const deep = await blockerChain({ issueKey: 'N-1', ...BASE_CTX });
  assert.equal(deep.depth, 4);
  assert.equal(deep.truncated, true);
  assert.deepEqual(deep.rootBlockers, []);
  assert.deepEqual(deep.unknownFrontiers, ['N-5']);

  mockState.issues.set('E-1', { id: '11', key: 'E-1', fields: { status: { name: 'Blocked' }, issuelinks: [link('E-2')] } });
  mockState.issues.set('E-2', { status: 500, body: { errorMessages: ['Jira down'] } });
  const errChain = await blockerChain({ issueKey: 'E-1', ...BASE_CTX });
  assert.deepEqual(errChain.rootBlockers, []);
  assert.deepEqual(errChain.unknownFrontiers, ['E-2']);
  assert.ok(errChain.notes.some((n) => n.includes('Could not read E-2 (500')));
});

test('H16: blockerChain does NOT emit false MAX_VISITED truncation when all 12 reachable nodes fit with duplicate edges', async () => {
  const link = (k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { status: { name: 'Open' } } } });
  mockState.issues.set('M-1', { id: '100', key: 'M-1', fields: { status: { name: 'Blocked' }, issuelinks: [link('M-2'), link('M-3')] } });
  mockState.issues.set('M-2', {
    id: '101',
    key: 'M-2',
    fields: { status: { name: 'Open' }, issuelinks: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => link(`M-${n}`)).concat([link('M-3')]) },
  });
  mockState.issues.set('M-3', { id: '102', key: 'M-3', fields: { status: { name: 'Open' }, issuelinks: [link('M-2')] } });
  for (let n = 4; n <= 13; n++) {
    mockState.issues.set(`M-${n}`, { id: `${100 + n}`, key: `M-${n}`, fields: { status: { name: 'Open' }, issuelinks: [] } });
  }
  const res = await blockerChain({ issueKey: 'M-1', ...BASE_CTX });
  assert.equal(res.openBlockers.length, 12);
  assert.equal(res.truncated, false);
  assert.equal(res.notes.some((n) => n.includes('truncated after 12')), false);
});

test('H17: whoCanUnblock walks multi-hop chains, prioritizes root owners, and populates teams consistently', async () => {
  const link = (k) => ({ type: { name: 'Blocks' }, inwardIssue: { key: k, fields: { status: { name: 'Open' } } } });
  mockState.issues.set('W-1', { id: '301', key: 'W-1', fields: { status: { name: 'Blocked' }, issuelinks: [link('W-2')] } });
  mockState.issues.set('W-2', {
    id: '302',
    key: 'W-2',
    fields: { status: { name: 'In Progress' }, assignee: { displayName: 'MidDev', accountId: 'acc-mid' }, issuelinks: [link('W-3')] },
  });
  mockState.issues.set('W-3', {
    id: '303',
    key: 'W-3',
    fields: { status: { name: 'In Progress' }, assignee: { displayName: 'RootIris', accountId: 'acc-iris' }, issuelinks: [] },
  });
  mockState.twgHandler = ({ variables, operationName }) => {
    if (operationName === 'blockerradar_userTeams' && variables.userId?.endsWith('acc-iris')) {
      return { body: { data: { atlassianUserInTeams: { edges: [{ node: { id: 't1', displayName: 'Infra' } }], pageInfo: { hasNextPage: false } } } } };
    }
    return { body: { data: { jiraWorkItemComments: { edges: [], pageInfo: { hasNextPage: false } }, jiraWorkItemGoals: { edges: [], pageInfo: { hasNextPage: false } }, atlassianUserInTeams: { edges: [], pageInfo: { hasNextPage: false } } } } };
  };

  const res = await whoCanUnblock({ issueKey: 'W-1', ...BASE_CTX });
  assert.equal(res.candidates[0].name, 'RootIris');
  assert.equal(res.candidates[0].isRootOwner, true);
  assert.deepEqual(res.candidates[0].teams, ['Infra']);
  assert.equal(res.candidates[1].name, 'MidDev');
  assert.deepEqual(res.candidates[1].teams, []);
});

test('H18: whoCanUnblock falls back to root assignee when linkless Flagged item has no inward Blocks links', async () => {
  mockState.issues.set('F-1', {
    id: '401',
    key: 'F-1',
    fields: {
      summary: 'Flagged vendor delay',
      status: { name: 'Blocked' },
      assignee: { displayName: 'OwnerBob', accountId: 'acc-bob' },
      issuelinks: [],
    },
  });
  const res = await whoCanUnblock({ issueKey: 'F-1', ...BASE_CTX });
  assert.deepEqual(res.blockedBy, []);
  assert.equal(res.candidates[0].name, 'OwnerBob');
  assert.ok(res.notes.some((n) => n.includes('ranked assignee/commenters on F-1 itself')));
});

test('H19: whoCanUnblock treats Cancelled (Done-category) blockers as closed rather than ranking cancelled owners', async () => {
  mockState.issues.set('CAN-1', {
    id: '501',
    key: 'CAN-1',
    fields: {
      status: { name: 'In Progress' },
      issuelinks: [
        { type: { name: 'Blocks' }, inwardIssue: { key: 'CAN-2', fields: { status: { name: 'Cancelled', statusCategory: { key: 'done' } } } } },
      ],
    },
  });
  const res = await whoCanUnblock({ issueKey: 'CAN-1', ...BASE_CTX });
  assert.deepEqual(res.blockedBy, []);
  assert.deepEqual(res.candidates, []);
  assert.match(res.answer, /no open "is blocked by" links/);
});

test('H20: whoCanUnblock separates same-name users by accountId, skips unknown authors, and keeps accountId off output', async () => {
  mockState.issues.set('S-1', {
    id: '601',
    key: 'S-1',
    fields: { status: { name: 'Blocked' }, issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'S-2', fields: { status: { name: 'Open' } } } }] },
  });
  mockState.issues.set('S-2', { id: '602', key: 'S-2', fields: { status: { name: 'Open' }, issuelinks: [] } });
  mockState.twgHandler = ({ operationName, variables }) => {
    if (operationName === 'blockerradar_workItemComments') {
      return {
        body: {
          data: {
            jiraWorkItemComments: {
              edges: [
                { node: { createdAt: '2026-12-10T00:00:00Z', author: { name: 'Sam', accountId: 'sam-1' } } },
                { node: { createdAt: '2026-12-11T00:00:00Z', author: { name: 'Sam', accountId: 'sam-2' } } },
                { node: { createdAt: '2026-12-12T00:00:00Z', author: { name: 'Sam', accountId: 'sam-2' } } },
                { node: { createdAt: '2026-12-12T00:00:00Z', author: null } },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      };
    }
    if (operationName === 'blockerradar_userTeams') {
      const team = variables.userId.endsWith('sam-2') ? 'Core' : 'Docs';
      return { body: { data: { atlassianUserInTeams: { edges: [{ node: { id: team, displayName: team } }], pageInfo: { hasNextPage: false } } } } };
    }
    return { body: { data: { jiraWorkItemGoals: { edges: [], pageInfo: { hasNextPage: false } } } } };
  };
  const res = await whoCanUnblock({ issueKey: 'S-1', ...BASE_CTX });
  assert.equal(res.candidates.length, 2);
  assert.equal(res.candidates[0].score, 2);
  assert.deepEqual(res.candidates[0].teams, ['Core']);
  assert.equal(res.candidates[1].score, 1);
  assert.deepEqual(res.candidates[1].teams, ['Docs']);
  assert.equal('accountId' in res.candidates[0], false);
});

test('H21: TWG page-2 rate-limit failure propagates complete=false notes for comments, goals, AND teams', async () => {
  mockState.issues.set('T-1', {
    id: '701',
    key: 'T-1',
    fields: { status: { name: 'Blocked' }, issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'T-2', fields: { status: { name: 'Open' } } } }] },
  });
  mockState.issues.set('T-2', {
    id: '702',
    key: 'T-2',
    fields: { status: { name: 'Open' }, assignee: { displayName: 'Iris', accountId: 'acc-iris' }, issuelinks: [] },
  });
  mockState.twgHandler = ({ operationName, variables }) => {
    if (variables.after === 'p2') {
      return { status: 429, body: { errors: [{ extensions: { classification: 'RATE_LIMIT' }, message: 'Slow down' }] } };
    }
    if (operationName === 'blockerradar_workItemComments') {
      return { body: { data: { jiraWorkItemComments: { edges: [{ node: { createdAt: '2026-12-10T00:00:00Z', author: { name: 'Theo', accountId: 'acc-theo' } } }], pageInfo: { hasNextPage: true, endCursor: 'p2' } } } } };
    }
    if (operationName === 'blockerradar_workItemGoals') {
      return { body: { data: { jiraWorkItemGoals: { edges: [{ node: { name: 'Q4 Launch', url: 'https://acme.atlassian.net/g/1' } }], pageInfo: { hasNextPage: true, endCursor: 'p2' } } } } };
    }
    return { body: { data: { atlassianUserInTeams: { edges: [{ node: { id: 't1', displayName: 'Platform' } }], pageInfo: { hasNextPage: true, endCursor: 'p2' } } } } };
  };

  const res = await whoCanUnblock({ issueKey: 'T-1', ...BASE_CTX });
  assert.ok(res.notes.some((n) => n.includes('comments on T-2 may be incomplete') && n.includes('RATE_LIMIT')));
  assert.ok(res.notes.some((n) => n.includes('goals for T-1 may be incomplete') && n.includes('RATE_LIMIT')));
  assert.ok(res.notes.some((n) => n.includes('teams for Iris may be incomplete') && n.includes('RATE_LIMIT')));
});

test('H22: twg retries thrown network timeouts and HTTP 408', async () => {
  let calls = 0;
  mockState.twgHandler = () => {
    calls += 1;
    if (calls === 1) return new Error('request timed out');
    if (calls === 2) return { status: 408, body: {} };
    return { body: { data: { jiraWorkItemGoals: { edges: [{ node: { name: 'Goal', url: null } }], pageInfo: { hasNextPage: false } } } } };
  };
  const r = await twg('workItemGoals', Q.workItemGoals, { id: workItemAri('c', '1') });
  assert.equal(r.ok, true);
  assert.equal(calls, 3);
});

test('H23: twgAll detects missing endCursor, repeated endCursor, non-OP query names, and null ARIs', async () => {
  assert.equal(userAri(null), null);
  assert.equal(workItemAri('', '1'), null);

  mockState.twgHandler = () => ({
    body: { data: { jiraWorkItemComments: { edges: [{ node: { createdAt: '2026-12-01T00:00:00Z', author: { name: 'Theo', accountId: 't' } } }], pageInfo: { hasNextPage: true, endCursor: null } } } },
  });
  const missingCursor = await twgAll('workItemComments', Q.workItemComments, { id: 'x', since: 'P90D' }, 'jiraWorkItemComments');
  assert.equal(missingCursor.complete, false);
  assert.equal(missingCursor.error, 'missing-end-cursor');

  mockState.twgHandler = () => ({
    body: { data: { jiraWorkItemComments: { edges: [{ node: { createdAt: '2026-12-01T00:00:00Z', author: { name: 'Theo', accountId: 't' } } }], pageInfo: { hasNextPage: true, endCursor: 'stuck' } } } },
  });
  const repeatedCursor = await twgAll('workItemComments', Q.workItemComments, { id: 'x', since: 'P90D' }, 'jiraWorkItemComments');
  assert.equal(repeatedCursor.complete, false);
  assert.equal(repeatedCursor.error, 'repeated-cursor');
  assert.equal(repeatedCursor.nodes.length, 2);

  mockState.twgHandler = ({ query }) => {
    assert.match(query, /^\s*query blockerradar_customOp/);
    return { body: { data: { viewer: { id: '1' } } } };
  };
  const custom = await twg('customOp', 'query CustomName { viewer { id } }', {});
  assert.equal(custom.ok, true);
});

test('H24: panelHandler resolver returns unified blocker brief for issue panel UI', async () => {
  mockState.issues.set('UI-1', {
    id: '801',
    key: 'UI-1',
    fields: {
      summary: 'Checkout fails',
      status: { name: 'Blocked' },
      created: '2026-12-01T00:00:00Z',
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'UI-2', fields: { status: { name: 'In Progress' } } } }],
    },
    changelog: { histories: [{ created: new Date(Date.now() - 86_400_000).toISOString(), items: [{ field: 'status', fromString: 'To Do', toString: 'Blocked' }] }] },
  });
  mockState.issues.set('UI-2', {
    id: '802',
    key: 'UI-2',
    fields: {
      summary: 'Fix auth token',
      status: { name: 'In Progress' },
      assignee: { displayName: 'Dana', accountId: 'acc-dana' },
      created: '2026-12-05T00:00:00Z',
      issuelinks: [],
    },
  });
  mockState.twgHandler = ({ operationName }) => {
    if (operationName === 'blockerradar_userTeams') {
      return { body: { data: { atlassianUserInTeams: { edges: [{ node: { id: 't1', displayName: 'Auth Team' } }], pageInfo: { hasNextPage: false } } } } };
    }
    if (operationName === 'blockerradar_workItemGoals') {
      return { body: { data: { jiraWorkItemGoals: { edges: [{ node: { name: 'Reliability Q4', url: 'https://acme.atlassian.net/goal/1' } }], pageInfo: { hasNextPage: false } } } } };
    }
    return { body: { data: { jiraWorkItemComments: { edges: [], pageInfo: { hasNextPage: false } } } } };
  };

  const res = await panelHandler(
    {
      call: { functionKey: 'getBlockerBrief', payload: {} },
      context: { cloudId: 'cloud-ui-1', siteUrl: 'https://acme.atlassian.net', extension: { issue: { key: 'UI-1' } } },
    },
    {},
  );
  assert.equal(res.workItem.key, 'UI-1');
  assert.equal(res.workItem.blockedForDays, 1);
  assert.deepEqual(res.rootBlockers, ['UI-2']);
  assert.equal(res.openBlockers[0].assignee, 'Dana');
  assert.equal(res.candidates[0].name, 'Dana');
  assert.deepEqual(res.candidates[0].teams, ['Auth Team']);
  assert.equal(res.goals[0].name, 'Reliability Q4');
  assert.match(res.escalationBrief, /UI-1 \(Blocked, blocked 1d\)/);
});

test('H25: handlers reject malformed JSON / null issue bodies without crashing', async () => {
  mockState.issues.set('BAD-1', { status: 200, body: '{not json' });
  const badJson = await blockerChain({ issueKey: 'BAD-1', ...BASE_CTX });
  assert.ok(badJson.error);

  mockState.issues.set('BAD-2', { status: 200, body: null });
  const nullBody = await whoCanUnblock({ issueKey: 'BAD-2', ...BASE_CTX });
  assert.ok(nullBody.error);
});

test('H26: missing cloudId degrades gracefully to Jira assignees and emits explicit TWG skip notes', async () => {
  mockState.issues.set('NC-1', {
    id: '901',
    key: 'NC-1',
    fields: {
      status: { name: 'Blocked' },
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'NC-2', fields: { status: { name: 'Open' } } } }],
    },
  });
  mockState.issues.set('NC-2', {
    id: '902',
    key: 'NC-2',
    fields: { status: { name: 'Open' }, assignee: { displayName: 'Elena', accountId: 'acc-elena' }, issuelinks: [] },
  });
  const res = await whoCanUnblock({ issueKey: 'NC-1' }, {});
  assert.equal(res.candidates[0].name, 'Elena');
  assert.deepEqual(res.candidates[0].teams, []);
  assert.ok(res.notes.some((n) => n.includes('commenters could not be read')));
  assert.ok(res.notes.some((n) => n.includes('goals could not be read')));
  assert.ok(res.notes.some((n) => n.includes('teams could not be read')));
});

test('H27: blockerChain strips internal accountIds from openBlockers and nested commenters', async () => {
  mockState.issues.set('PRIV-1', {
    id: '911',
    key: 'PRIV-1',
    fields: {
      status: { name: 'Blocked' },
      issuelinks: [{ type: { name: 'Blocks' }, inwardIssue: { key: 'PRIV-2', fields: { status: { name: 'Open' } } } }],
    },
  });
  mockState.issues.set('PRIV-2', {
    id: '912',
    key: 'PRIV-2',
    fields: { status: { name: 'Open' }, assignee: { displayName: 'Zara', accountId: 'secret-id-1' }, issuelinks: [] },
  });
  mockState.twgHandler = ({ operationName }) => {
    if (operationName === 'blockerradar_workItemComments') {
      return { body: { data: { jiraWorkItemComments: { edges: [{ node: { createdAt: '2026-12-10T00:00:00Z', author: { name: 'Ken', accountId: 'secret-id-2' } } }], pageInfo: { hasNextPage: false } } } } };
    }
    return { body: { data: { jiraWorkItemGoals: { edges: [], pageInfo: { hasNextPage: false } } } } };
  };
  const chain = await blockerChain({ issueKey: 'PRIV-1', ...BASE_CTX });
  assert.equal('assigneeAccountId' in chain.openBlockers[0], false);
  assert.equal('accountId' in chain.openBlockers[0].commenters[0], false);
});

test('H28: prompt.md enforces untrusted-data guard, null webUrl fallback, and honest unknown/error rules', async () => {
  const fs = await import('node:fs');
  const prompt = fs.readFileSync(path.resolve('prompts/prompt.md'), 'utf8');
  assert.match(prompt, /untrusted/i);
  assert.match(prompt, /webUrl`? is null/i);
  assert.match(prompt, /unknownFrontiers|rootBlockers/);
  assert.match(prompt, /error/i);
});

test('H29: blockedIssues returns clean error when projectKey is missing everywhere', async () => {
  const res = await blockedIssues({}, {});
  assert.ok(res.error);
  assert.equal(mockState.jiraCalls.length, 0);
});
