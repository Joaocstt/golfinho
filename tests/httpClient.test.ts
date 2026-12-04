import { afterEach, expect, it, vi } from "vitest";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { HttpClient } from "../src/main/httpClient";
import { Store } from "../src/main/store";
import { Service } from "../src/main/service";
import { requestSchema } from "../src/main/schema";
import type { HttpRequestInput } from "../src/shared/httpClient";

const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
async function server(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const instance = createServer(handler);
  servers.push(instance);
  await new Promise<void>(resolve => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  return `http://127.0.0.1:${address.port}`;
}
function input(url: string, patch: Partial<HttpRequestInput> = {}): HttpRequestInput {
  return { id: randomUUID(), projectId: randomUUID(), method: 'GET', url, headers: [], body: '', timeoutMs: 30000, ...patch };
}

it('envia método, parâmetros, headers, credenciais e JSON e retorna respostas 4xx', async () => {
  const url = await server((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      expect(req.method).toBe('POST');
      expect(req.url).toBe('/echo?name=golfinho');
      expect(req.headers.authorization).toBe('Bearer local-test');
      expect(req.headers['content-type']).toBe('application/json');
      expect(req.headers['accept-encoding']).toBe('identity');
      expect(Buffer.concat(chunks).toString()).toBe('{"hello":"olá"}');
      res.writeHead(422, { 'Content-Type': 'application/json', 'X-Local': 'yes' });
      res.end('{"error":"validação"}');
    });
  });
  const result = await new HttpClient().send(input(`${url}/echo?name=golfinho`, {
    method: 'POST', body: '{"hello":"olá"}', headers: [{ name: 'Authorization', value: 'Bearer local-test' }, { name: 'Content-Type', value: 'application/json' }],
  }));
  expect(result.status).toBe(422);
  expect(JSON.parse(result.body)).toEqual({ error: 'validação' });
  expect(result.size).toBe(Buffer.byteLength(result.body));
  expect(result.durationMs).toBeGreaterThanOrEqual(0);
  expect(result.headers).toContainEqual({ name: 'X-Local', value: 'yes' });
});

it('não segue redirects nem encaminha autenticação ao destino', async () => {
  let visited = false;
  const destination = await server((_req, res) => { visited = true; res.end('unexpected'); });
  const origin = await server((_req, res) => { res.writeHead(302, { Location: destination }); res.end(); });
  const result = await new HttpClient().send(input(origin, { headers: [{ name: 'Authorization', value: 'Bearer local-test' }] }));
  expect(result.status).toBe(302);
  expect(visited).toBe(false);
});

it('cancela uma requisição em andamento e libera o identificador', async () => {
  let received!: () => void;
  const ready = new Promise<void>(resolve => { received = resolve; });
  const url = await server(() => received());
  const client = new HttpClient();
  const data = input(url);
  const pending = client.send(data);
  const assertion = expect(pending).rejects.toThrow('cancelada');
  await ready;
  client.cancel(data.id);
  await assertion;
});

it('interrompe respostas maiores que 5 MiB', async () => {
  const url = await server((_req, res) => res.end(Buffer.alloc(5 * 1024 * 1024 + 1, 'a')));
  await expect(new HttpClient().send(input(url))).rejects.toThrow('5 MiB');
});

it('respeita o timeout total da requisição', async () => {
  const url = await server(() => {});
  await expect(new HttpClient().send(input(url, { timeoutMs: 1000 }))).rejects.toThrow('Tempo limite');
});

it('exibe metadados de conteúdo binário sem decodificá-lo como texto', async () => {
  const url = await server((_req, res) => { res.setHeader('Content-Type', 'image/png'); res.end(Buffer.from([1, 0, 2])); });
  expect(await new HttpClient().send(input(url))).toMatchObject({ binary: true, body: '', size: 3 });
});

it('recusa protocolos, credenciais embutidas e headers inválidos', async () => {
  const client = new HttpClient();
  await expect(client.send(input('file:///etc/passwd'))).rejects.toThrow('http://');
  await expect(client.send(input('http://user:pass@localhost'))).rejects.toThrow('Autenticação');
  await expect(client.send(input('http://localhost', { headers: [{ name: 'Host', value: 'elsewhere' }] }))).rejects.toThrow('controlado');
  await expect(client.send(input('http://localhost', { headers: [{ name: 'X-Test', value: 'a\r\nInjected: yes' }] }))).rejects.toThrow();
  await expect(client.send(input('http://localhost', { body: 'not supported' }))).rejects.toThrow('não aceitam corpo');
});

it('valida os limites dos contratos IPC', () => {
  expect(requestSchema.safeParse({ action: 'httpSend', input: input('http://localhost') }).success).toBe(true);
  expect(requestSchema.safeParse({ action: 'httpSend', input: input('http://localhost', { timeoutMs: 0 }) }).success).toBe(false);
  expect(requestSchema.safeParse({ action: 'httpSend', input: { ...input('http://localhost'), method: 'CONNECT' } }).success).toBe(false);
});

it('guarda até 100 resultados isolados por projeto e permite limpar o histórico', () => {
  const store = new Store(':memory:');
  try {
    for (let i = 0; i < 102; i++) store.addHttpHistory({ id: String(i), projectId: 'a', method: 'GET', url: 'http://localhost/', status: 200, durationMs: i, createdAt: new Date().toISOString() });
    store.addHttpHistory({ id: 'other', projectId: 'b', method: 'GET', url: 'http://localhost/', status: 204, durationMs: 1, createdAt: new Date().toISOString() });
    expect(store.httpHistory('a')).toHaveLength(100);
    expect(store.httpHistory('a')[0].id).toBe('101');
    store.clearHttpHistory('a');
    expect(store.httpHistory('a')).toEqual([]);
    expect(store.httpHistory('b')).toHaveLength(1);
  } finally { store.close(); }
});

it('o serviço não persiste headers, query ou corpos e valida o projeto antes de enviar', async () => {
  const store = new Store(':memory:');
  const projectId = randomUUID();
  store.addProject({ id: projectId, name: 'HTTP', path: '/repo', remotes: [] });
  const service = new Service(store, {} as never, {} as never, {} as never, () => {}, async () => null);
  const send = vi.spyOn(HttpClient.prototype, 'send').mockResolvedValue({ status: 200, statusText: 'OK', body: 'private response', binary: false, headers: [], size: 16, durationMs: 10 });
  try {
    await service.request({ action: 'httpSend', input: input('http://localhost/api?token=secret#private', { projectId, method: 'POST', body: 'private body', headers: [{ name: 'Authorization', value: 'Bearer secret' }] }) });
    const history = store.httpHistory(projectId);
    expect(history).toHaveLength(1);
    expect(history[0].url).toBe('http://localhost/api');
    expect(JSON.stringify(history)).not.toMatch(/secret|private|Authorization/);
    await expect(service.request({ action: 'httpSend', input: input('http://localhost') })).rejects.toThrow('Projeto não encontrado');
    expect(send).toHaveBeenCalledTimes(1);
    store.removeProject(projectId);
    expect(store.httpHistory(projectId)).toEqual([]);
  } finally { store.close(); }
});
