import process from 'node:process';
import readline from 'node:readline';

const SITE = (process.env.ATLASSIAN_SITE || 'mdalguneid.atlassian.net').replace(/^https?:\/\//, '').replace(/\/$/, '');
const EMAIL = process.env.ATLASSIAN_EMAIL || 'mdalguneid@gmail.com';
const BASE = `https://${SITE}`;
const PROJECT_KEY = 'ORB';

function readHiddenToken() {
  if (process.env.ATLASSIAN_API_TOKEN) return Promise.resolve(process.env.ATLASSIAN_API_TOKEN.trim());
  if (!process.stdin.isTTY) return Promise.reject(new Error('Set ATLASSIAN_API_TOKEN or run in an interactive terminal.'));
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl._writeToOutput = (text) => {
      if (text.includes('\n')) rl.output.write('\n');
      else if (text.includes('\b')) rl.output.write('\b \b');
      else rl.output.write('*');
    };
    rl.question('Paste your Atlassian API token (same one used for forge login; input hidden): ', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${EMAIL}:${token}`).toString('base64')}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const detail = typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data?.errors || data?.errorMessages || data).slice(0, 300);
    throw new Error(`${method} ${path} -> HTTP ${res.status}: ${detail}`);
  }
  return data;
}

const doc = (text) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const comment = (text) => ({
  body: {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  },
});

async function transitionTo(token, key, targetName) {
  const { transitions } = await api(token, 'GET', `/rest/api/3/issue/${key}/transitions`);
  const t = transitions.find((x) => x.name.toLowerCase() === targetName.toLowerCase())
    || transitions.find((x) => x.to?.name?.toLowerCase() === targetName.toLowerCase());
  if (!t) {
    console.log(`  note: no "${targetName}" transition available on ${key} (current workflow: ${transitions.map((x) => x.name).join(', ') || 'none'})`);
    return;
  }
  await api(token, 'POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
}

async function flagImpediment(token, key, flagFieldId) {
  if (!flagFieldId) return;
  try {
    await api(token, 'PUT', `/rest/api/3/issue/${key}`, { fields: { [flagFieldId]: [{ value: 'Impediment' }] } });
  } catch (err) {
    console.log(`  note: could not set Flagged=Impediment on ${key} (${err.message}); BlockerRadar link fallback still applies.`);
  }
}

async function linkBlocks(token, blockedKey, blockerKey) {
  const blockedIssue = await api(token, 'GET', `/rest/api/3/issue/${blockedKey}?fields=issuelinks`);
  for (const link of blockedIssue.fields?.issuelinks || []) {
    if (link.type?.name === 'Blocks' && link.outwardIssue?.key === blockerKey) {
      await api(token, 'DELETE', `/rest/api/3/issueLink/${link.id}`);
      console.log(`Removed reversed link ${blockedKey} -> ${blockerKey}`);
    }
  }
  try {
    await api(token, 'POST', '/rest/api/3/issueLink', {
      type: { name: 'Blocks' },
      inwardIssue: { key: blockerKey },
      outwardIssue: { key: blockedKey },
    });
  } catch (err) {
    if (!err.message.includes('already')) throw err;
  }
}

async function main() {
  const token = await readHiddenToken();
  if (!token) throw new Error('No API token provided.');

  const me = await api(token, 'GET', '/rest/api/3/myself');
  console.log(`Signed in as ${me.displayName} (${me.emailAddress || EMAIL}) on ${BASE}`);

  let projects = await api(token, 'GET', '/rest/api/3/project');
  if (!Array.isArray(projects)) projects = projects.values || [];
  let orb = projects.find((p) => p.key === PROJECT_KEY);
  if (!orb) {
    console.log(`Creating project ${PROJECT_KEY}...`);
    try {
      orb = await api(token, 'POST', '/rest/api/3/project', {
        key: PROJECT_KEY,
        name: 'Orbit Mobile',
        projectTypeKey: 'software',
        projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-kanban-template',
        leadAccountId: me.accountId,
        assigneeType: 'PROJECT_LEAD',
      });
    } catch (err) {
      console.log(`  Kanban template unavailable, creating standard project (${err.message})...`);
      orb = await api(token, 'POST', '/rest/api/3/project', {
        key: PROJECT_KEY,
        name: 'Orbit Mobile',
        projectTypeKey: 'software',
        leadAccountId: me.accountId,
        assigneeType: 'PROJECT_LEAD',
      });
    }
    await new Promise((r) => setTimeout(r, 2500));
  } else {
    console.log(`Project ${PROJECT_KEY} already exists (${orb.id}).`);
  }

  const fields = await api(token, 'GET', '/rest/api/3/field');
  const flagField = fields.find((f) => f.name === 'Flagged');
  if (!flagField) console.log('note: no Flagged custom field found; using link-based detection.');

  const existing = await api(token, 'GET', `/rest/api/3/search/jql?jql=${encodeURIComponent(`project = ${PROJECT_KEY} ORDER BY created ASC`)}&maxResults=20&fields=summary`);
  const existingKeys = new Set((existing.issues || []).map((i) => i.key));
  const specs = [
    ['Mobile checkout freezes on payment sheet', 'Checkout stalls after the payment sheet opens on the latest mobile OS.'],
    ['Payment tokenization API returns 502 under load', 'Token service times out when p99 latency exceeds 800ms.'],
    ['Upgrade mobile payments SDK to v5.2', 'v5.2 patches the payment sheet deadlock and 502 retry loop.'],
    ['Legacy tablet layout regression', 'Closed layout defect to verify done blockers are excluded.'],
    ['Settings screen navigation audit', 'Flagged UX audit with no blocker links.'],
  ];
  const keys = [];
  for (let i = 0; i < specs.length; i++) {
    const n = i + 1;
    if (existingKeys.has(`${PROJECT_KEY}-${n}`)) {
      const current = await api(token, 'GET', `/rest/api/3/issue/${PROJECT_KEY}-${n}?fields=summary,description`);
      const expectedDesc = doc(specs[i][1]);
      if (current.fields?.summary !== specs[i][0] || JSON.stringify(current.fields?.description) !== JSON.stringify(expectedDesc)) {
        await api(token, 'PUT', `/rest/api/3/issue/${PROJECT_KEY}-${n}`, {
          fields: { summary: specs[i][0], description: expectedDesc },
        });
        console.log(`Updated ${PROJECT_KEY}-${n} to trademark-free demo text`);
      }
      keys.push(`${PROJECT_KEY}-${n}`);
      continue;
    }
    const created = await api(token, 'POST', '/rest/api/3/issue', {
      fields: {
        project: { key: PROJECT_KEY },
        summary: specs[i][0],
        description: doc(specs[i][1]),
        issuetype: { name: 'Task' },
        assignee: { accountId: me.accountId },
      },
    });
    keys.push(created.key);
    console.log(`Created ${created.key}: ${specs[i][0]}`);
  }
  const [k1, k2, k3, k4, k5] = keys;

  await linkBlocks(token, k1, k2);
  await linkBlocks(token, k2, k3);
  await linkBlocks(token, k1, k4);

  await transitionTo(token, k1, 'In Progress');
  await transitionTo(token, k2, 'In Progress');
  await transitionTo(token, k4, 'Done');

  await flagImpediment(token, k1, flagField?.id);
  await flagImpediment(token, k5, flagField?.id);

  const { comments: c2 } = await api(token, 'GET', `/rest/api/3/issue/${k2}/comment`);
  if ((c2 || []).length < 2) {
    await api(token, 'POST', `/rest/api/3/issue/${k2}/comment`, comment('Traced the 502 spike to SDK v5.0 retry storm; waiting on SDK v5.2 upgrade before rolling out the fix.'));
    await api(token, 'POST', `/rest/api/3/issue/${k2}/comment`, comment('Can take this once the v5.2 build lands on staging.'));
  }
  const { comments: c3 } = await api(token, 'GET', `/rest/api/3/issue/${k3}/comment`);
  if ((c3 || []).length < 2) {
    await api(token, 'POST', `/rest/api/3/issue/${k3}/comment`, comment('v5.2 SDK is in code review; regression tests pass on iOS 19 and Android 15.'));
    await api(token, 'POST', `/rest/api/3/issue/${k3}/comment`, comment('Assigning to release checklist; ETA tomorrow morning.'));
  }

  console.log('\nDemo data ready:');
  console.log(`  ${k1} (Flagged, In Progress) -> blocked by ${k2} -> blocked by ${k3} (2-hop chain)`);
  console.log(`  ${k1} also blocked by ${k4} (Done, excluded from open blockers)`);
  console.log(`  ${k5} (Flagged, no links)`);
  console.log(`\nOpen ${k1}: ${BASE}/browse/${k1}`);
}

main().catch((err) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exitCode = 1;
});
