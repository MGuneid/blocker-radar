import { route } from '@forge/api';

export const mockState = {
  issues: new Map(),
  searchHandler: null,
  changelogHandler: null,
  serverInfo: { status: 200, body: { baseUrl: 'https://demo.atlassian.net' } },
  twgHandler: null,
  jiraCalls: [],
  twgCalls: [],
  reset() {
    this.issues = new Map();
    this.searchHandler = null;
    this.changelogHandler = null;
    this.serverInfo = { status: 200, body: { baseUrl: 'https://demo.atlassian.net' } };
    this.twgHandler = null;
    this.jiraCalls = [];
    this.twgCalls = [];
  },
};

function makeResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      if (body instanceof Error) throw body;
      if (typeof body === 'string') return JSON.parse(body);
      return body;
    },
  };
}

const asUserClient = {
  async requestJira(routeVal) {
    const pathStr = typeof routeVal === 'string' ? routeVal : routeVal?.value;
    mockState.jiraCalls.push(pathStr);

    if (pathStr === '/rest/api/3/serverInfo') {
      if (mockState.serverInfo instanceof Error) throw mockState.serverInfo;
      return makeResponse(mockState.serverInfo.status, mockState.serverInfo.body);
    }

    if (pathStr.startsWith('/rest/api/3/search/jql')) {
      const qs = pathStr.split('?')[1] || '';
      const params = new URLSearchParams(qs);
      const jql = params.get('jql') || '';
      if (mockState.searchHandler) {
        const res = await mockState.searchHandler(jql, params);
        if (res instanceof Error) throw res;
        return makeResponse(res.status, res.body);
      }
      return makeResponse(200, { issues: [], isLast: true });
    }

    const changelogMatch = pathStr.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/changelog(?:\?(.*))?$/);
    if (changelogMatch) {
      const rawKey = decodeURIComponent(changelogMatch[1]);
      const params = new URLSearchParams(changelogMatch[2] || '');
      if (mockState.changelogHandler) {
        const res = await mockState.changelogHandler(rawKey, params);
        if (res instanceof Error) throw res;
        return makeResponse(res.status ?? 200, res.body);
      }
      return makeResponse(404, { errorMessages: ['Mock changelog endpoint not found'] });
    }

    const issueMatch = pathStr.match(/^\/rest\/api\/3\/issue\/([^?]+)/);
    if (issueMatch) {
      const rawKey = decodeURIComponent(issueMatch[1]);
      const entry = mockState.issues.get(rawKey) || mockState.issues.get(rawKey.toUpperCase());
      if (!entry) return makeResponse(404, { errorMessages: [`Issue ${rawKey} does not exist`] });
      const resolved = typeof entry === 'function' ? await entry(pathStr) : entry;
      if (resolved instanceof Error) throw resolved;
      if (resolved && typeof resolved === 'object' && 'status' in resolved && 'body' in resolved) {
        return makeResponse(resolved.status, resolved.body);
      }
      return makeResponse(200, resolved);
    }

    return makeResponse(404, { errorMessages: ['Mock endpoint not found'] });
  },

  async requestTeamworkGraph(query, variables, operationName) {
    mockState.twgCalls.push({ query, variables, operationName });
    if (!mockState.twgHandler) {
      const emptyConn = { edges: [], pageInfo: { hasNextPage: false, endCursor: null } };
      return makeResponse(200, {
        data: {
          jiraWorkItemComments: emptyConn,
          jiraWorkItemGoals: emptyConn,
          atlassianUserInTeams: emptyConn,
        },
      });
    }
    const res = await mockState.twgHandler({ query, variables, operationName });
    if (res instanceof Error) throw res;
    return makeResponse(res.status ?? 200, res.body);
  },
};

const apiMock = {
  asUser() {
    return asUserClient;
  },
  route,
};

export { route };
export default apiMock;
