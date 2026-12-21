import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseProvider } from '../src/agent/chooseProvider';
import { createPiProvider } from '../src/agent/piProvider';
import { PNG, analysis, round } from './helpers';

/** Runs the real Pi agent loop and Anthropic client against a local server that speaks the streaming protocol. */
let server: Server | undefined;
const realFetch = globalThis.fetch;
afterEach(() => { server?.close(); vi.unstubAllGlobals(); });

async function claude(replies: (object | { status: number; body: object })[]) {
  const requests: any[] = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => {
      requests.push(JSON.parse(raw));
      const reply: any = replies[Math.min(requests.length, replies.length) - 1];
      if (reply.status) return void res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: 'submit_analysis', input: {} } });
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply) } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  vi.stubGlobal('fetch', (url: any, init: any) => realFetch(String(url?.url ?? url).replace('https://api.anthropic.com', base), init));
  return requests;
}
const input = () => ({ round: { ...round(), id: 'R1', taskId: 'T1', number: 1, submittedAt: '', submittedBy: 'x' }, crops: [{ marker: 1, asset: { mediaType: 'image/png' as const, base64: PNG } }], contextShots: [], history: [], answers: [], decisions: [] });
const provider = () => createPiProvider({ vendor: 'anthropic', keyName: 'ANTHROPIC_API_KEY', apiKey: 'test', model: 'claude-opus-5-5' });

describe('Pi runtime', () => {
  it('sends the crop and instructions, and returns validated output', async () => {
    const requests = await claude([analysis()]);
    expect((await provider().analyse(input())).taskSummary).toBe(analysis().taskSummary);
    expect(requests).toHaveLength(1);
    const content = requests[0].messages.find((m: any) => m.role === 'user').content;
    expect(content.find((b: any) => b.type === 'image').source).toMatchObject({ media_type: 'image/png', data: PNG });
    expect(JSON.stringify(content)).toContain('Export does nothing in Safari');
    // Pi adds an inert placeholder of its own. Nothing here can reach Jira or Confluence.
    expect(requests[0].tools.map((t: any) => t.name).filter((n: string) => !n.startsWith('__pi_'))).toEqual(['submit_analysis']);
    expect(requests[0].max_tokens).toBe(16_000);
    expect(requests[0].model).toBe('claude-opus-5-5');
  });
  it('gives the model its mistake and lets it correct itself', async () => {
    const requests = await claude([analysis({ observations: [{ marker: 9, observation: 'invented' }] }), analysis()]);
    expect((await provider().analyse(input())).observations[0].marker).toBe(1);
    expect(JSON.stringify(requests[1].messages)).toContain('Unknown marker 9');
  });
  it('gives up after a few invalid answers instead of accepting one', async () => {
    const requests = await claude([analysis({ observations: [] })]);
    await expect(provider().analyse(input())).rejects.toThrow(/did not return a usable result/);
    expect(requests.length).toBeLessThanOrEqual(5);
  });
  it('explains a rejected key without leaking the response', async () => {
    await claude([{ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }]);
    await expect(provider().analyse(input())).rejects.toThrow('The AI key was rejected. An admin needs to update ANTHROPIC_API_KEY.');
  });
  it('refuses a model that Pi does not know', () => expect(() => createPiProvider({ vendor: 'anthropic', keyName: 'ANTHROPIC_API_KEY', apiKey: 'x', model: 'nope' })).toThrow(/not a model/));
});

/** The same, for OpenAI's Responses API. */
async function openai(replies: (object | { status: number; body: object })[], models?: string[]) {
  const requests: any[] = [];
  server = createServer((req, res) => {
    if (req.url === '/v1/models') return void res.writeHead(models ? 200 : 403, { 'content-type': 'application/json' }).end(JSON.stringify({ data: (models ?? []).map((id) => ({ id })) }));
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => {
      requests.push({ url: req.url, auth: req.headers.authorization, ...JSON.parse(raw) });
      const n = requests.length;
      const reply: any = replies[Math.min(n, replies.length) - 1];
      if (reply.status) return void res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const args = JSON.stringify(reply);
      const item = { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: 'submit_analysis', arguments: '', status: 'in_progress' };
      const done = { ...item, arguments: args, status: 'completed' };
      send('response.created', { response: { id: `resp_${n}`, status: 'in_progress', output: [] } });
      send('response.output_item.added', { output_index: 0, item });
      send('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: args });
      send('response.function_call_arguments.done', { output_index: 0, item_id: item.id, arguments: args });
      send('response.output_item.done', { output_index: 0, item: done });
      send('response.completed', { response: { id: `resp_${n}`, status: 'completed', output: [done], usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } } });
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  vi.stubGlobal('fetch', (url: any, init: any) => realFetch(String(url?.url ?? url).replace('https://api.openai.com', base), init));
  return requests;
}
const refused = (status: number, code: string, message = 'secret detail') => [{ status, body: { error: { message, type: 'invalid_request_error', code } } }];

describe('OpenAI', () => {
  const provider = () => chooseProvider({ OPENAI_API_KEY: ' sk-test\n' });
  it('sends the crop and instructions, asks not to be stored, and returns validated output', async () => {
    const requests = await openai([analysis()]);
    expect((await provider().analyse(input())).taskSummary).toBe(analysis().taskSummary);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: '/v1/responses', auth: 'Bearer sk-test', model: 'gpt-6.2-sol', store: false, max_output_tokens: 16_000 });
    expect(JSON.stringify(requests[0].input)).toContain(`data:image/png;base64,${PNG}`);
    expect(JSON.stringify(requests[0].input)).toContain('Export does nothing in Safari');
    // Pi may list tools beside the input or inside it, so look for every tool definition in the whole request.
    const tools: string[] = [];
    JSON.stringify(requests[0], (_, v) => {
      if (Array.isArray(v?.tools)) tools.push(...v.tools.map((t: any) => t.name ?? t.type));
      return v;
    });
    expect(tools.filter((n) => !n.startsWith('__pi_'))).toEqual(['submit_analysis']);
  });
  it('gives the model its mistake and lets it correct itself', async () => {
    const requests = await openai([analysis({ observations: [{ marker: 9, observation: 'invented' }] }), analysis()]);
    expect((await provider().analyse(input())).observations[0].marker).toBe(1);
    expect(JSON.stringify(requests[1].input)).toContain('Unknown marker 9');
  });
  it('explains a rejected key and an unavailable model without leaking the response', async () => {
    await openai(refused(401, 'invalid_api_key'));
    await expect(provider().analyse(input())).rejects.toThrow('The AI key was rejected. An admin needs to update OPENAI_API_KEY.');
    server!.close();
    await openai(refused(404, 'model_not_found', 'The model does not exist or you do not have access to it. model_not_found'));
    await expect(provider().analyse(input())).rejects.toThrow('The AI account cannot use gpt-6.2-sol.');
  });
  const closed = refused(404, 'model_not_found', 'The model does not exist or you do not have access to it. model_not_found')[0];
  it('moves to the best model the account can use, and says which one answered', async () => {
    const requests = await openai([closed, closed, analysis(), analysis()], ['gpt-4.1', 'whisper-1', 'gpt-6-sol', 'gpt-5']);
    const p = provider();
    expect((await p.analyse(input())).taskSummary).toBe(analysis().taskSummary);
    expect(p.name).toBe('pi/gpt-5');
    await p.analyse(input()); // later runs start with the one that worked
    expect(requests.map((r) => r.model)).toEqual(['gpt-6.2-sol', 'gpt-6-sol', 'gpt-5', 'gpt-5']);
  });
  it('sends a usable request to a model that does not reason', async () => {
    const requests = await openai([closed, analysis()], ['gpt-4.1']);
    await provider().analyse(input());
    expect(requests[1].model).toBe('gpt-4.1');
    expect(requests[1].reasoning?.effort).toBeUndefined();
    expect(requests[1].store).toBe(false);
  });
  it('keeps to a model an admin chose, and lists the ones that would work', async () => {
    const requests = await openai([closed], ['gpt-5', 'gpt-4.1']);
    await expect(chooseProvider({ OPENAI_API_KEY: 'sk-test', AI_MODEL: 'gpt-6.3-astra' }).analyse(input())).rejects.toThrow('It can use gpt-5, gpt-4.1.');
    expect(requests).toHaveLength(1);
  });
  it('stops when the account can use none of them', async () => {
    const requests = await openai([closed], ['whisper-1']);
    await expect(provider().analyse(input())).rejects.toThrow(/cannot use any model PointFlow supports/);
    expect(requests).toHaveLength(1);
  });
  it('tells an empty account apart from a busy model', async () => {
    await openai(refused(429, 'insufficient_quota', 'You exceeded your current quota, please check your plan and billing details.'));
    await expect(provider().analyse(input())).rejects.toThrow('The AI account has no credit left.');
  }, 20_000);
});

describe('choosing a provider', () => {
  it('uses the vendor whose key is set, and OpenAI when both are', () => {
    expect(chooseProvider({ ANTHROPIC_API_KEY: 'a' }).name).toBe('pi/claude-opus-5-5');
    expect(chooseProvider({ OPENAI_API_KEY: 'sk-o', ANTHROPIC_API_KEY: 'a' }).name).toBe('pi/gpt-6.2-sol');
    expect(chooseProvider({ OPENAI_API_KEY: 'sk-o', ANTHROPIC_API_KEY: 'a', AI_PROVIDER: 'anthropic' }).name).toBe('pi/claude-opus-5-5');
    expect(chooseProvider({ OPENAI_API_KEY: 'sk-o', AI_MODEL: 'gpt-6.3-astra' }).name).toBe('pi/gpt-6.3-astra');
  });
  it('never falls back to simulation or to another vendor by itself', () => {
    expect(() => chooseProvider({})).toThrow(/OPENAI_API_KEY/);
    expect(() => chooseProvider({ ANTHROPIC_API_KEY: 'a', AI_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
    expect(() => chooseProvider({ OPENAI_API_KEY: 'sk-o', AI_PROVIDER: 'other' })).toThrow(/must be/);
    expect(chooseProvider({ AI_PROVIDER: 'simulated' }).simulated).toBe(true);
  });
  it('rejects something that is not an OpenAI API key before sending anything', () => {
    expect(() => chooseProvider({ OPENAI_API_KEY: 'pasted-the-wrong-thing' })).toThrow(/starts with sk-/);
  });
});
