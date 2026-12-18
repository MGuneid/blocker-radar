import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const generate = require('@babel/generator').default;
const t = require('@babel/types');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

const FRONTEND_PATH = path.resolve('src/frontend/index.jsx');

function cleanJsxText(raw) {
  const lines = raw.split('\n');
  let out = '';
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].replace(/\t/g, ' ');
    if (i !== 0) line = line.replace(/^ +/, '');
    if (i !== lines.length - 1) line = line.replace(/ +$/, '');
    if (line) out += (i !== 0 ? ' ' : '') + line;
  }
  return out;
}

function jsxNameToExpr(node) {
  if (t.isJSXIdentifier(node)) {
    return /^[a-z]/.test(node.name) ? t.stringLiteral(node.name) : t.identifier(node.name);
  }
  if (t.isJSXMemberExpression(node)) {
    return t.memberExpression(jsxNameToExpr(node.object), jsxNameToExpr(node.property));
  }
  return t.identifier('Unknown');
}

function transformJsx(src) {
  const ast = parser.parse(src, { sourceType: 'module', plugins: ['jsx'] });
  traverse(ast, {
    ImportDeclaration(p) {
      const srcName = p.node.source.value;
      const props = [];
      let defaultId = null;
      let nsId = null;
      for (const spec of p.node.specifiers) {
        if (t.isImportDefaultSpecifier(spec)) defaultId = spec.local;
        else if (t.isImportNamespaceSpecifier(spec)) nsId = spec.local;
        else props.push(t.objectProperty(t.identifier(spec.imported.name), spec.local));
      }
      const reqCall = t.callExpression(t.identifier('__req'), [t.stringLiteral(srcName)]);
      const stmts = [];
      if (nsId) {
        stmts.push(t.variableDeclaration('const', [t.variableDeclarator(nsId, reqCall)]));
      } else if (defaultId && props.length > 0) {
        const tmp = p.scope.generateUidIdentifier('mod');
        stmts.push(t.variableDeclaration('const', [t.variableDeclarator(tmp, reqCall)]));
        stmts.push(
          t.variableDeclaration('const', [
            t.variableDeclarator(defaultId, t.logicalExpression('||', t.memberExpression(tmp, t.identifier('default')), tmp)),
          ]),
        );
        stmts.push(t.variableDeclaration('const', [t.variableDeclarator(t.objectPattern(props), tmp)]));
      } else if (defaultId) {
        stmts.push(t.variableDeclaration('const', [t.variableDeclarator(defaultId, reqCall)]));
      } else {
        stmts.push(t.variableDeclaration('const', [t.variableDeclarator(t.objectPattern(props), reqCall)]));
      }
      p.replaceWithMultiple(stmts);
    },
    JSXElement(p) {
      const { openingElement, children } = p.node;
      const callee = t.memberExpression(t.identifier('React'), t.identifier('createElement'));
      const elName = jsxNameToExpr(openingElement.name);
      const attrs = openingElement.attributes.map((attr) => {
        if (t.isJSXSpreadAttribute(attr)) return t.spreadElement(attr.argument);
        const key = t.isValidIdentifier(attr.name.name) ? t.identifier(attr.name.name) : t.stringLiteral(attr.name.name);
        let val = t.booleanLiteral(true);
        if (attr.value) {
          if (t.isStringLiteral(attr.value)) val = attr.value;
          else if (t.isJSXExpressionContainer(attr.value)) val = attr.value.expression;
          else if (t.isJSXElement(attr.value)) val = attr.value;
        }
        return t.objectProperty(key, val);
      });
      const args = [elName, attrs.length ? t.objectExpression(attrs) : t.nullLiteral()];
      for (const child of children) {
        if (t.isJSXText(child)) {
          const cleaned = cleanJsxText(child.value);
          if (cleaned) args.push(t.stringLiteral(cleaned));
        } else if (t.isJSXExpressionContainer(child)) {
          if (!t.isJSXEmptyExpression(child.expression)) args.push(child.expression);
        } else if (t.isJSXElement(child)) {
          args.push(child);
        }
      }
      p.replaceWith(t.callExpression(callee, args));
    },
  });
  return `${generate(ast).code}\nmodule.exports = { App };\n`;
}

function createHarness({ productContext, invokeImpl }) {
  const state = { productContext, invokeCalls: [] };
  const host = (name) => {
    const C = (props) => React.createElement(name, props, props.children);
    C.displayName = name;
    return C;
  };
  const forgeReact = {
    default: { render: () => {} },
    Box: host('Box'),
    Button: host('Button'),
    CodeBlock: host('CodeBlock'),
    Heading: host('Heading'),
    Inline: host('Inline'),
    Link: host('Link'),
    Lozenge: host('Lozenge'),
    SectionMessage: host('SectionMessage'),
    Spinner: host('Spinner'),
    Stack: host('Stack'),
    Text: host('Text'),
    useProductContext: () => state.productContext,
  };
  const forgeBridge = {
    invoke: async (fnName, payload) => {
      state.invokeCalls.push({ fnName, payload });
      return invokeImpl(fnName, payload);
    },
  };
  const code = transformJsx(fs.readFileSync(FRONTEND_PATH, 'utf8'));
  const moduleObj = { exports: {} };
  vm.runInNewContext(
    code,
    {
      module: moduleObj,
      exports: moduleObj.exports,
      __req: (id) => {
        if (id === 'react') return React;
        if (id === '@forge/react') return forgeReact;
        if (id === '@forge/bridge') return forgeBridge;
        throw new Error(`Unexpected import: ${id}`);
      },
      console,
      setTimeout,
      clearTimeout,
    },
    { filename: 'index.transpiled.cjs' },
  );
  state.App = moduleObj.exports.App;
  return state;
}

async function renderApp(harness) {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.App));
  });
  return renderer;
}

const allText = (node) => {
  if (typeof node === 'string') return node;
  if (!node || !node.children) return '';
  return node.children.map(allText).join('');
};

const sampleBrief = (key, blockerKey) => ({
  workItem: {
    key,
    webUrl: `https://acme.atlassian.net/browse/${key}`,
    summary: `Summary ${key}`,
    status: 'Blocked',
    done: false,
    blockedForDays: 2,
    issueAgeDays: 10,
  },
  depth: 1,
  rootBlockers: [blockerKey],
  unknownFrontiers: [],
  cycles: [],
  truncated: false,
  openBlockers: [
    {
      key: blockerKey,
      webUrl: `https://acme.atlassian.net/browse/${blockerKey}`,
      summary: 'Blocker <script>alert("xss")</script>',
      status: 'In Progress',
      done: false,
      assignee: 'Dana <b>Admin</b>',
      depth: 1,
      blocks: key,
      issueAgeDays: 5,
      commenters: [{ name: 'Theo', comments: 2 }],
    },
  ],
  resolvedBlockers: [],
  goals: [{ name: 'Q4 Goal', url: 'https://acme.atlassian.net/goal/1' }],
  candidates: [
    { name: 'Dana <b>Admin</b>', isOwner: true, isRootOwner: true, reasons: [`assignee of blocker ${blockerKey}`], teams: ['Auth'] },
    { name: 'Fallback Owner', isOwner: true, isRootOwner: false, isFallbackContact: true, reasons: [`assignee of ${key}`], teams: [] },
  ],
  escalationBrief: `Blocker brief for ${key}\nAsk to unblock: Dana`,
  notes: ['sample note'],
});

test('F01: missing extension.issue.key renders empty-state message with zero spinners and zero invokes', async () => {
  const harness = createHarness({
    productContext: { type: 'jira:issuePanel', extension: {} },
    invokeImpl: async () => sampleBrief('UI-1', 'UI-2'),
  });
  const renderer = await renderApp(harness);
  await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  assert.equal(harness.invokeCalls.length, 0);
  assert.equal(renderer.root.findAllByType('Spinner').length, 0);
  assert.match(allText(renderer.toJSON()), /Open a Jira issue/i);
  renderer.unmount();
});

test('F02: normal panel renders Lozenge pills, escapes untrusted text, labels fallback Assignee, and wraps CodeBlock lines', async () => {
  const harness = createHarness({
    productContext: { extension: { issue: { key: 'UI-1' } } },
    invokeImpl: async () => sampleBrief('UI-1', 'UI-2'),
  });
  const renderer = await renderApp(harness);
  const text = allText(renderer.toJSON());
  assert.match(text, /UI-2/);
  assert.match(text, /Dana <b>Admin<\/b>/);
  assert.match(text, /Blocker <script>alert\("xss"\)<\/script>/);
  assert.match(text, /Root Owner/);
  assert.match(text, /Assignee/);

  const toggleBtn = renderer.root.findAllByType('Button').find((b) => allText(b).includes('Escalation Brief'));
  await act(async () => { toggleBtn.props.onClick(); });
  const cb = renderer.root.findByType('CodeBlock');
  assert.equal(cb.props.shouldWrapLongLines, true);
  assert.equal(cb.props.showLineNumbers, false);
  renderer.unmount();
});

test('F03: Linked Goals filters unsafe javascript:/data: hrefs and keeps https links', async () => {
  const brief = sampleBrief('UI-1', 'UI-2');
  brief.goals = [
    { name: 'Safe goal', url: 'https://acme.atlassian.net/goal/1' },
    { name: 'Evil goal', url: 'javascript:alert(1)' },
    { name: 'Data goal', url: 'data:text/html,<script>alert(1)</script>' },
  ];
  const harness = createHarness({
    productContext: { extension: { issue: { key: 'UI-1' } } },
    invokeImpl: async () => brief,
  });
  const renderer = await renderApp(harness);
  const hrefs = renderer.root.findAllByType('Link').map((l) => l.props.href);
  assert.ok(hrefs.includes('https://acme.atlassian.net/goal/1'));
  assert.equal(hrefs.some((h) => /^(javascript|data):/i.test(h)), false);
  assert.match(allText(renderer.toJSON()), /Evil goal/);
  renderer.unmount();
});

test('F04: rapid issueKey switch discards slower stale response and keeps newer issue rendered', async () => {
  const pending = new Map();
  const harness = createHarness({
    productContext: { extension: { issue: { key: 'SLOW-1' } } },
    invokeImpl: (_fn, { issueKey }) => new Promise((resolve) => pending.set(issueKey, resolve)),
  });
  const renderer = await renderApp(harness);
  harness.productContext = { extension: { issue: { key: 'FAST-2' } } };
  await act(async () => { renderer.update(React.createElement(harness.App)); });
  await act(async () => {
    pending.get('FAST-2')(sampleBrief('FAST-2', 'FAST-9'));
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    pending.get('SLOW-1')(sampleBrief('SLOW-1', 'SLOW-9'));
    await new Promise((r) => setTimeout(r, 0));
  });
  const finalText = allText(renderer.toJSON());
  assert.match(finalText, /FAST-9/);
  assert.doesNotMatch(finalText, /SLOW-9/);
  renderer.unmount();
});

test('F05: incomplete/cyclic empty response suppresses No open blocker links banner and Retry recovers from errors', async () => {
  let attempt = 0;
  const harness = createHarness({
    productContext: { extension: { issue: { key: 'INC-1' } } },
    invokeImpl: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('Bridge timeout');
      if (attempt === 2) return { error: 'Temporary failure' };
      return {
        workItem: { key: 'INC-1', status: 'Blocked', done: false, issueAgeDays: 3 },
        depth: 0,
        openBlockers: [],
        rootBlockers: [],
        unknownFrontiers: ['INC-2'],
        cycles: [],
        truncated: true,
        goals: [],
        candidates: [],
        notes: ['stopped walking early'],
      };
    },
  });
  const renderer = await renderApp(harness);
  assert.match(allText(renderer.toJSON()), /Bridge timeout/);
  const retry1 = renderer.root.findAllByType('Button').find((b) => allText(b).includes('Retry'));
  await act(async () => { retry1.props.onClick(); });
  assert.match(allText(renderer.toJSON()), /Temporary failure/);
  const retry2 = renderer.root.findAllByType('Button').find((b) => allText(b).includes('Retry'));
  await act(async () => { retry2.props.onClick(); });
  const finalText = allText(renderer.toJSON());
  assert.doesNotMatch(finalText, /No open blocker links/);
  assert.match(finalText, /INC-2/);
  renderer.unmount();
});
