const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadAiHelpers() {
  const html = fs.readFileSync('index.html', 'utf8');
  const start = html.indexOf('// AI_TESTABLE_START');
  const end = html.indexOf('// AI_TESTABLE_END');
  assert.notEqual(start, -1, 'AI testable block start is missing');
  assert.notEqual(end, -1, 'AI testable block end is missing');
  const block = html.slice(start, end);
  const context = { fetch, console };
  vm.createContext(context);
  vm.runInContext(block + `
    globalThis.testAi = {
      aiNormalizeJsonContent,
      aiParseResponse,
      aiBuildLogPayload,
      aiBuildMessages,
      aiRequestGithubModels
    };
  `, context);
  return context.testAi;
}

test('parse AI response handles JSON fences and normalizes fields', () => {
  const ai = loadAiHelpers();
  const parsed = ai.aiParseResponse('```json\n{"summary":"VPN failed","likelyRootCause":"DNS resolution failed","confidence":"high","contributingFactors":["split DNS"],"evidence":["nsdebuglog: timeout"],"nextSteps":["check DNS"]}\n```');
  assert.equal(parsed.summary, 'VPN failed');
  assert.equal(parsed.likelihoodRootCause, undefined);
  assert.equal(parsed.likelyRootCause, 'DNS resolution failed');
  assert.deepEqual(Array.from(parsed.contributingFactors), ['split DNS']);
});

test('log payload caps findings and recent rows', () => {
  const ai = loadAiHelpers();
  const state = {
    sysinfo: { host: 'TEST-PC' },
    logTimeRange: { first: '2026/01/01', last: '2026/01/02' },
    files: { 'nsdebuglog.log': 'x', 'nsuser.conf': 'y' },
    parsedLogs: {
      'nsdebuglog.log': [
        { ts: '1', level: 'error', source: 'client', component: 'network', msg: 'first' },
        { ts: '2', level: 'error', source: 'client', component: 'network', msg: 'second' }
      ]
    }
  };
  const findings = [{ severity: 'high', category: 'network', title: 'DNS failure', desc: 'DNS timeout', recommend: 'Check DNS', examples: ['dns timeout'] }];
  const payload = ai.aiBuildLogPayload(state, findings, 1, 1);
  assert.equal(payload.device.host, 'TEST-PC');
  assert.equal(payload.fileCount, 2);
  assert.equal(payload.findings.length, 1);
  assert.equal(payload.recentLogRows.length, 1);
  assert.equal(payload.recentLogRows[0].message, 'second');
});

test('GitHub Models request sends bearer auth and parses provider JSON', async () => {
  const ai = loadAiHelpers();
  let captured;
  const mockFetch = async (url, options) => {
    captured = { url, options };
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        choices: [{ message: { content: '{"summary":"ok","likelyRootCause":"unknown","confidence":"low","contributingFactors":[],"evidence":[],"nextSteps":[]}' } }]
      })
    };
  };
  const payload = { findings: [] };
  const result = await ai.aiRequestGithubModels({
    token: 'test-token',
    endpoint: 'https://models.github.ai/inference/chat/completions',
    model: 'openai/gpt-4o-mini'
  }, payload, mockFetch);

  assert.equal(captured.url, 'https://models.github.ai/inference/chat/completions');
  assert.equal(captured.options.headers.Authorization, 'Bearer test-token');
  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, 'openai/gpt-4o-mini');
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(result.summary, 'ok');
});
