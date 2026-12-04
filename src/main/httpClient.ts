import { request as httpRequest, validateHeaderName, validateHeaderValue } from "node:http";
import { request as httpsRequest } from "node:https";
import type { HttpRequestInput, HttpResult } from "../shared/httpClient";
import { HTTP_METHODS } from "../shared/httpClient";

const MAX_BODY = 2 * 1024 * 1024;
const MAX_RESPONSE = 5 * 1024 * 1024;

// Node HTTP does not share browser cookies, credentials or CORS restrictions.
// Redirects are returned as responses, so credentials are never forwarded to another host.
export class HttpClient {
  private pending = new Map<string, AbortController>();
  cancel(id: string) { this.pending.get(id)?.abort(); }
  cancelAll() { for (const controller of this.pending.values()) controller.abort(); }
  async send(input: HttpRequestInput): Promise<HttpResult> {
    const url = new URL(input.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error("Use uma URL http:// ou https://.");
    if (url.username || url.password) throw new Error("Use a aba Autenticação para informar credenciais.");
    if (!HTTP_METHODS.includes(input.method)) throw new Error("Método HTTP inválido.");
    if (Buffer.byteLength(input.body) > MAX_BODY) throw new Error("O corpo excede 2 MiB.");
    if ((input.method === 'GET' || input.method === 'HEAD') && input.body) throw new Error("GET e HEAD não aceitam corpo neste cliente.");
    if (this.pending.has(input.id)) throw new Error("Esta requisição já está em execução.");
    const headers: Record<string, string> = {};
    for (const { name, value } of input.headers) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      if (['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'accept-encoding'].includes(name.toLowerCase()))
        throw new Error(`O header ${name} é controlado pelo cliente HTTP.`);
      headers[name.toLowerCase()] = value;
    }
    headers['accept-encoding'] = 'identity';
    const controller = new AbortController();
    this.pending.set(input.id, controller);
    const started = performance.now();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.min(120_000, Math.max(1000, input.timeoutMs)));
    try {
      return await new Promise<HttpResult>((resolve, reject) => {
        const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
          method: input.method, headers, signal: controller.signal,
        }, response => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE) {
              const error = new Error("A resposta excede o limite de 5 MiB.");
              response.destroy(error);
              request.destroy(error);
            } else chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('end', () => {
            const content = Buffer.concat(chunks);
            const contentType = response.headers['content-type'] ?? '';
            const encoding = response.headers['content-encoding'];
            const binary = Boolean(encoding && encoding !== 'identity') || (/^(image|audio|video)\//i.test(contentType)) || content.includes(0);
            const resultHeaders = [];
            for (let i = 0; i < response.rawHeaders.length; i += 2)
              resultHeaders.push({ name: response.rawHeaders[i], value: response.rawHeaders[i + 1] });
            resolve({ status: response.statusCode ?? 0, statusText: response.statusMessage ?? '',
              headers: resultHeaders, body: binary ? '' : content.toString('utf8'), binary,
              size, durationMs: Math.round(performance.now() - started) });
          });
        });
        request.on('error', reject);
        request.end(input.body || undefined);
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error(timedOut ? "Tempo limite da requisição excedido." : "Requisição cancelada.");
      throw error;
    } finally {
      clearTimeout(timer);
      this.pending.delete(input.id);
    }
  }
}
