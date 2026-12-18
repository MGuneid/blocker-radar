import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CodeBlock,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const isSafeHttpUrl = (val) => typeof val === 'string' && /^https?:\/\//i.test(val.trim());

const statusAppearance = (status, done) => {
  if (done) return 'success';
  const s = String(status || '').toLowerCase();
  if (s.includes('block') || s.includes('impediment')) return 'removed';
  if (s.includes('progress') || s.includes('review')) return 'inprogress';
  return 'default';
};

const KeyLabel = ({ itemKey, webUrl }) =>
  isSafeHttpUrl(webUrl) ? (
    <Text weight="bold">
      <Link href={webUrl} openNewTab>
        {itemKey}
      </Link>
    </Text>
  ) : (
    <Text weight="bold">{itemKey}</Text>
  );

const App = () => {
  const productContext = useProductContext();
  const issueKey = productContext?.extension?.issue?.key || '';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showBrief, setShowBrief] = useState(false);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!issueKey) return;
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    setData(null);
    setShowBrief(false);
    try {
      const res = await invoke('getBlockerBrief', { issueKey });
      if (reqId !== reqIdRef.current) return;
      if (!res || typeof res !== 'object') {
        setError('Unexpected empty response from BlockerRadar.');
      } else if (res.error) {
        setError(res.error);
      } else if (!res.workItem) {
        setError('Malformed blocker brief returned from backend.');
      } else {
        setData(res);
      }
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setError(String(e?.message || e || 'Failed to load blocker brief.'));
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, [issueKey]);

  useEffect(() => {
    if (!productContext) return undefined;
    if (!issueKey) {
      reqIdRef.current += 1;
      setLoading(false);
      setData(null);
      setError(null);
      setShowBrief(false);
      return undefined;
    }
    load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [productContext, issueKey, load]);

  if (!productContext || loading) {
    return (
      <Box padding="space.150">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Analyzing blocker chain and Teamwork Graph context...</Text>
        </Inline>
      </Box>
    );
  }

  if (!issueKey) {
    return (
      <Box padding="space.150">
        <SectionMessage appearance="information" title="No Jira issue selected">
          <Text>Open a Jira issue to view its blocker chain and unblockers.</Text>
        </SectionMessage>
      </Box>
    );
  }

  if (error) {
    return (
      <Box padding="space.150">
        <Stack space="space.100">
          <SectionMessage appearance="error" title="Could not load blocker analysis">
            <Text>{error}</Text>
          </SectionMessage>
          <Button onClick={load}>Retry</Button>
        </Stack>
      </Box>
    );
  }

  const workItem = data?.workItem || {};
  const openBlockers = Array.isArray(data?.openBlockers) ? data.openBlockers : [];
  const rootBlockers = Array.isArray(data?.rootBlockers) ? data.rootBlockers : [];
  const unknownFrontiers = Array.isArray(data?.unknownFrontiers) ? data.unknownFrontiers : [];
  const cycles = Array.isArray(data?.cycles) ? data.cycles : [];
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const goals = Array.isArray(data?.goals) ? data.goals : [];
  const notes = Array.isArray(data?.notes) ? data.notes : [];

  return (
    <Box padding="space.150">
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={statusAppearance(workItem.status, Boolean(workItem.done))}>
              {workItem.status || 'Unknown'}
            </Lozenge>
            {workItem.blockedForDays != null ? (
              <Lozenge appearance="removed">{`${workItem.blockedForDays}d blocked`}</Lozenge>
            ) : workItem.issueAgeDays != null ? (
              <Lozenge appearance="default">{`${workItem.issueAgeDays}d age`}</Lozenge>
            ) : null}
            <Lozenge appearance={openBlockers.length > 0 ? 'inprogress' : 'success'}>
              {`${openBlockers.length} open blockers`}
            </Lozenge>
            {data?.depth > 0 ? <Lozenge appearance="default">{`Depth ${data.depth}`}</Lozenge> : null}
          </Inline>
          <Inline space="space.100">
            <Button onClick={() => setShowBrief((v) => !v)}>
              {showBrief ? 'Hide Escalation Brief' : 'Escalation Brief'}
            </Button>
            <Button appearance="subtle" onClick={load}>
              Refresh
            </Button>
          </Inline>
        </Inline>

        {rootBlockers.length > 0 ? (
          <SectionMessage appearance="warning" title="Confirmed Root Blocker(s)">
            <Text>{rootBlockers.join(', ')}</Text>
          </SectionMessage>
        ) : openBlockers.length === 0 && !data?.truncated && unknownFrontiers.length === 0 && cycles.length === 0 ? (
          <SectionMessage appearance="success" title="No open blocker links">
            <Text>{`${workItem.key || issueKey} has no open "is blocked by" links.`}</Text>
          </SectionMessage>
        ) : null}

        {unknownFrontiers.length > 0 || cycles.length > 0 ? (
          <SectionMessage appearance="information" title="Unresolved Graph Boundary">
            <Stack space="space.050">
              {unknownFrontiers.length > 0 ? (
                <Text>{`Unexpanded / unreadable frontiers: ${unknownFrontiers.join(', ')}`}</Text>
              ) : null}
              {cycles.length > 0 ? <Text>{`Cycle(s): ${cycles.join('; ')}`}</Text> : null}
            </Stack>
          </SectionMessage>
        ) : null}

        {openBlockers.length > 0 ? (
          <Stack space="space.075">
            <Heading size="xsmall">Blocker Chain</Heading>
            {openBlockers.map((b) => (
              <Box key={b.key} paddingBlock="space.050">
                <Stack space="space.025">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance="default">{`L${b.depth}`}</Lozenge>
                    <KeyLabel itemKey={b.key} webUrl={b.webUrl} />
                    <Lozenge appearance={statusAppearance(b.status, b.done)}>
                      {b.status || 'Unknown'}
                    </Lozenge>
                    <Text size="small">
                      {b.assignee ? `Owner: ${b.assignee}` : 'Unassigned'}
                    </Text>
                    {b.issueAgeDays != null ? <Text size="small">{`· ${b.issueAgeDays}d`}</Text> : null}
                    {Array.isArray(b.commenters) && b.commenters.length > 0 ? (
                      <Text size="small">{`· ${b.commenters.length} commenter(s)`}</Text>
                    ) : null}
                  </Inline>
                  {b.summary ? <Text size="small">{`${b.summary} (blocks ${b.blocks})`}</Text> : null}
                </Stack>
              </Box>
            ))}
          </Stack>
        ) : null}

        {candidates.length > 0 ? (
          <Stack space="space.075">
            <Heading size="xsmall">Who Can Unblock</Heading>
            {candidates.map((c, idx) => (
              <Stack key={`${c.name}-${idx}`} space="space.025">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge
                    appearance={
                      c.isRootOwner ? 'removed' : c.isFallbackContact ? 'default' : c.isOwner ? 'inprogress' : 'default'
                    }
                  >
                    {c.isRootOwner ? 'Root Owner' : c.isFallbackContact ? 'Assignee' : c.isOwner ? 'Blocker Owner' : 'Commenter'}
                  </Lozenge>
                  <Text weight="bold">{c.name}</Text>
                  {Array.isArray(c.teams) && c.teams.length > 0 ? (
                    <Text size="small">{`[${c.teams.join(', ')}]`}</Text>
                  ) : null}
                </Inline>
                <Text size="small">{(c.reasons || []).join(' · ')}</Text>
              </Stack>
            ))}
          </Stack>
        ) : null}

        {goals.length > 0 ? (
          <Stack space="space.050">
            <Heading size="xsmall">Linked Goals</Heading>
            {goals.map((g, idx) => (
              <Text key={`${g.name || 'goal'}-${idx}`} size="small">
                {isSafeHttpUrl(g.url) ? (
                  <Link href={g.url} openNewTab>
                    {g.name || g.url}
                  </Link>
                ) : (
                  g.name || ''
                )}
              </Text>
            ))}
          </Stack>
        ) : null}

        {showBrief && data?.escalationBrief ? (
          <Stack space="space.050">
            <Heading size="xsmall">Read-Only Escalation Brief</Heading>
            <CodeBlock language="text" text={data.escalationBrief} showLineNumbers={false} shouldWrapLongLines />
          </Stack>
        ) : null}

        {notes.length > 0 ? (
          <SectionMessage appearance="warning" title="Partial-read & completeness notes">
            <Stack space="space.050">
              {notes.map((n, idx) => (
                <Text key={idx} size="small">
                  {n}
                </Text>
              ))}
            </Stack>
          </SectionMessage>
        ) : null}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
