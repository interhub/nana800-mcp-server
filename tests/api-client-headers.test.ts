import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MCP_API_KEY = 'test-key';

const requests: Record<string, string>[] = [];

globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
  requests.push(Object.fromEntries(new Headers(init?.headers).entries()));
  return new Response('{}', { status: 200 });
}) as typeof fetch;

const { getAnalyticsApiClient, getClientHeaders, runWithToolName, setClientInfoGetter } = await import('../src/api-client.js');

test('requests are marked as MCP with the package version and the user agent', () => {
  setClientInfoGetter(() => undefined);
  const headers = getClientHeaders();
  assert.equal(headers['x-nana-client'], 'mcp');
  assert.equal(headers['x-nana-client-version'], 'test');
  assert.match(headers['User-Agent'], /^nana800-mcp-server\/test \(node v\d+/);
  assert.equal(headers['x-nana-ai-client'], undefined);
  assert.equal(headers['x-nana-mcp-tool'], undefined);
});

test('a request of a tool carries the tool name and the AI client of the connection', async () => {
  setClientInfoGetter(() => ({ name: 'claude-ai', version: '0.1.0' }));
  requests.length = 0;
  await runWithToolName('analytics_chart_create', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    await getAnalyticsApiClient().get('/x');
  });
  await getAnalyticsApiClient().get('/y');
  assert.equal(requests[0]['x-nana-mcp-tool'], 'analytics_chart_create');
  assert.equal(requests[0]['x-nana-ai-client'], 'claude-ai');
  assert.equal(requests[0]['x-nana-ai-client-version'], '0.1.0');
  assert.equal(requests[0]['x-nana-api-key'], 'test-key');
  assert.match(requests[0]['user-agent'], /; claude-ai\)$/);
  assert.equal(requests[1]['x-nana-mcp-tool'], undefined);
});

test('client names that are not printable ASCII are cleaned before they become headers', () => {
  setClientInfoGetter(() => ({ name: 'Клиент cursor\n', version: '1.0' }));
  assert.equal(getClientHeaders()['x-nana-ai-client'], 'cursor');
});
