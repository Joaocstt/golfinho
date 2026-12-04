import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { HTTP_METHODS, type HttpDiscoveredEndpoint } from "../shared/httpClient";

const ignoredDirectories = /^(?:\.|node_modules$|vendor$|build$|dist$|out$|target$|venv$|__pycache__$|coverage$|storage$)/i;
const specName = /(?:^|[\/._-])(?:openapi|swagger)(?:[\/._-]|$)/i;
const routeName = /(?:^|[\/._-])(?:routes?|routers?|urls?|endpoints?|controllers?|handlers?|views?)(?:[\/._-]|$)/i;
const entryName = /(?:^|\/)(?:app|main|server|index|application|program|startup)\.[^.]+$/i;
const sourceExtension = /\.(?:[cm]?[jt]sx?|php|py|rb|go|java|kt|kts|cs|fs|rs|exs?|scala|swift|clj[cs]?|hs|erl|pl|ya?ml|json)$/i;
const maxSourceBytes = 256 * 1024;
type Method = HttpDiscoveredEndpoint["method"];

export function isHttpRoutePath(path: string): boolean {
  return /^\/(?![\/\\])[^\s\\?#\u0000-\u001f\u007f]*$/.test(path) && path.length <= 1024;
}

async function readSource(root: string, path: string): Promise<string | null> {
  const candidate = join(root, path);
  try {
    const info = await lstat(candidate);
    if (!info.isFile() || info.size > maxSourceBytes) return null;
    const actual = await realpath(candidate);
    const offset = relative(root, actual);
    if (isAbsolute(offset) || offset === ".." || offset.startsWith(`..${sep}`)) return null;
    const handle = await open(actual, "r");
    try {
      const bytes = Buffer.alloc(maxSourceBytes + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      return bytesRead <= maxSourceBytes ? bytes.toString("utf8", 0, bytesRead) : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function findRouteSources(root: string, signal: AbortSignal): Promise<string[]> {
  const folders = [""];
  const sources: string[] = [];
  for (let index = 0; index < folders.length && index < 140; index += 1) {
    signal.throwIfAborted();
    const folder = folders[index];
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !ignoredDirectories.test(entry.name) && path.split("/").length <= 5) {
        folders.push(path);
      } else if (entry.isFile() && sourceExtension.test(entry.name) &&
        (specName.test(path) || routeName.test(path) || entryName.test(path) || /(?:Controller|Routes|Router|Handler)\.[^.]+$/.test(entry.name))) {
        sources.push(path);
      }
    }
  }
  const rank = (path: string) => specName.test(path) ? 0 : routeName.test(path) ? 1 : 2;
  return sources.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 48);
}

function joinRoute(...parts: string[]): string {
  return "/" + parts.map((part) => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
}

function title(value: string): string {
  const text = value.replace(/[-_]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function routeLabels(method: Method, path: string, base = "") {
  const root = joinRoute(base);
  const local = root !== "/" && path.startsWith(`${root}/`) ? path.slice(root.length) : path;
  const parts = local.split("/").filter((part) => part && !/^(?:api|v\d+|admin)$/i.test(part));
  const resource = parts[0] ?? "Início";
  const last = parts.at(-1) ?? resource;
  const detail = /^\{[^}]+\}$/.test(last);
  const group = `${path.split("/").includes("admin") ? "Admin · " : ""}${title(resource)}`;
  const verb: Record<Method, string> = { GET: detail ? "Buscar" : "Consultar", POST: "Enviar", PUT: "Atualizar", PATCH: "Atualizar", DELETE: "Excluir", HEAD: "Verificar", OPTIONS: "Consultar opções de" };
  const suffix = detail ? `${resource} por ${last.slice(1, -1)}` : last !== resource ? `${resource} · ${title(last)}` : resource;
  return { group: group.slice(0, 100), name: `${verb[method]} ${suffix}`.slice(0, 90) };
}

export async function readOpenApiRoutes(root: string, sources: string[], signal: AbortSignal): Promise<HttpDiscoveredEndpoint[]> {
  const endpoints: HttpDiscoveredEndpoint[] = [];
  for (const source of sources.filter((path) => specName.test(path) && /\.json$/i.test(path))) {
    signal.throwIfAborted();
    const text = await readSource(root, source);
    if (!text) continue;
    try {
      const spec = JSON.parse(text);
      if (!(typeof spec?.openapi === "string" || spec?.swagger === "2.0") || !spec.paths || typeof spec.paths !== "object") continue;
      const prefix = typeof spec.basePath === "string" && isHttpRoutePath(spec.basePath) ? spec.basePath : "";
      for (const [route, operations] of Object.entries(spec.paths)) {
        if (!isHttpRoutePath(route) || !operations || typeof operations !== "object") continue;
        for (const method of HTTP_METHODS) {
          const operation = (operations as Record<string, unknown>)[method.toLowerCase()];
          if (!operation || typeof operation !== "object") continue;
          const path = joinRoute(prefix, route);
          if (!isHttpRoutePath(path)) continue;
          const { group, name } = routeLabels(method, path);
          const { tags, summary } = operation as { tags?: unknown; summary?: unknown };
          const tag = Array.isArray(tags) ? tags.find((item) => typeof item === "string" && item.trim()) : "";
          endpoints.push({ method, path, source, group: tag ? tag.trim().slice(0, 100) : group,
            name: typeof summary === "string" && summary.trim() ? summary.trim().slice(0, 90) : name });
        }
      }
    } catch {
      // Uma especificação inválida ainda pode servir de pista para o agente.
    }
  }
  return endpoints;
}

type Token = { text: string; line: number };
function phpTokens(source: string): Token[] {
  const rows = source.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_][A-Za-z_0-9]*|::|->|[^\s]/g);
  const tokens: Token[] = [];
  let line = 1;
  let offset = 0;
  for (const row of rows) {
    const index = row.index;
    for (; offset < index; offset += 1) if (source[offset] === "\n") line += 1;
    const text = row[0];
    if (!text.startsWith("//") && !text.startsWith("/*") && !text.startsWith("#")) tokens.push({ text, line });
  }
  return tokens;
}

function readLiteral(token: Token | undefined): string | null {
  const text = token?.text ?? "";
  if (!/^['"]/.test(text) || /[\\$]/.test(text)) return null;
  return text.slice(1, -1);
}

function matchedScopes(tokens: Token[]) {
  const stack: number[] = [];
  const ends = new Map<number, number>();
  const pair: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
  for (const [i, token] of tokens.entries()) {
    if (["(", "[", "{"].includes(token.text)) stack.push(i);
    else if (Object.hasOwn(pair, token.text)) {
      const open = stack.pop();
      if (open === undefined || tokens[open].text !== pair[token.text]) return null;
      ends.set(open, i);
    }
  }
  return stack.length ? null : ends;
}

const groupAttributes = new Set(["middleware", "withoutMiddleware", "name", "controller", "scopeBindings", "withoutScopedBindings", "where", "whereNumber", "whereUuid"]);
export function readLaravelRouteDeclarations(source: string, file: string, base: string): HttpDiscoveredEndpoint[] | null {
  const tokens = phpTokens(source);
  const ends = matchedScopes(tokens);
  if (!ends) return null;
  const endpoints: HttpDiscoveredEndpoint[] = [];
  function scan(start: number, end: number, prefix: string): boolean {
    for (let index = start; index < end; index += 1) {
      if (tokens[index].text !== "Route" || tokens[index + 1]?.text !== "::") continue;
      const line = tokens[index].line;
      let offset = index + 2;
      let nestedPrefix = prefix;
      let complete = false;
      while (offset < end) {
        const name = tokens[offset]?.text;
        const close = ends!.get(offset + 1);
        if (close === undefined || tokens[offset + 1].text !== "(" || close >= end) return false;
        const method = name.toUpperCase() as Method;
        const literal = readLiteral(tokens[offset + 2]);
        const firstLiteral = literal !== null && [",", ")"].includes(tokens[offset + 3]?.text);
        if (HTTP_METHODS.includes(method) || name === "view" || name === "redirect" || name === "permanentRedirect") {
          if (!firstLiteral) return false;
          const path = joinRoute(nestedPrefix, literal);
          if (!isHttpRoutePath(path)) return false;
          const verb = HTTP_METHODS.includes(method) ? method : "GET";
          endpoints.push({ method: verb, path, source: `${file}:${line}`, ...routeLabels(verb, path, base) });
          complete = true;
        } else if (name === "prefix") {
          if (!firstLiteral) return false;
          nestedPrefix = joinRoute(nestedPrefix, literal);
        } else if (name === "group") {
          const first = tokens[offset + 2]?.text;
          if (first !== "function" && !(first === "static" && tokens[offset + 3]?.text === "function")) return false;
          let body = offset + 3;
          while (body < close && tokens[body].text !== "{") body += 1;
          const bodyEnd = ends!.get(body);
          if (bodyEnd === undefined || bodyEnd >= close || !scan(body + 1, bodyEnd, nestedPrefix)) return false;
          complete = true;
        } else if (!groupAttributes.has(name)) {
          return false;
        }
        index = close;
        if (complete) {
          // As chamadas após a declaração não registram outra rota, mas um prefixo tardio muda a URL.
          while (tokens[index + 1]?.text === "->") {
            const chained = tokens[index + 2]?.text;
            const chainEnd = ends!.get(index + 3);
            if (chainEnd === undefined || chained === "prefix" || chained === "domain") return false;
            index = chainEnd;
          }
          break;
        }
        if (tokens[close + 1]?.text !== "->") return false;
        offset = close + 2;
      }
      if (!complete) return false;
    }
    return true;
  }
  return scan(0, tokens.length, base) ? endpoints : null;
}

export async function readLaravelRoutes(root: string, signal: AbortSignal): Promise<HttpDiscoveredEndpoint[] | null> {
  const bootstrap = await readSource(root, "bootstrap/app.php");
  if (!bootstrap) return null;
  const tokens = phpTokens(bootstrap);
  const start = tokens.findIndex((token, index) => token.text === "withRouting" && tokens[index + 1]?.text === "(");
  if (start < 0) return null;
  const end = matchedScopes(tokens)?.get(start + 1);
  if (end === undefined) return null;
  const args = new Map<string, Token[]>();
  let offset = start + 2;
  while (offset < end) {
    const name = tokens[offset]?.text;
    if (!name || tokens[offset + 1]?.text !== ":") return null;
    const from = offset + 2;
    offset = from;
    while (offset < end && tokens[offset].text !== ",") {
      // Somente argumentos literais e caminhos simples no registro convencional.
      if (["(", "[", "{"].includes(tokens[offset].text)) return null;
      offset += 1;
    }
    args.set(name, tokens.slice(from, offset));
    offset += 1;
  }
  if (["using", "then", "channels", "pages"].some((key) => args.has(key))) return null;
  const prefixArg = args.get("apiPrefix");
  const prefix = prefixArg ? readLiteral(prefixArg[0]) : "api";
  if (prefix === null || (prefixArg && prefixArg.length !== 1)) return null;
  const endpoints: HttpDiscoveredEndpoint[] = [];
  for (const kind of ["api", "web"] as const) {
    signal.throwIfAborted();
    const arg = args.get(kind);
    if (!arg) continue;
    const path = readLiteral(arg[2]);
    const file = `routes/${kind}.php`;
    if (arg.length !== 3 || arg[0].text !== "__DIR__" || arg[1].text !== "." || path !== `/../${file}`) return null;
    const text = await readSource(root, file);
    if (text === null) return null;
    const found = readLaravelRouteDeclarations(text, file, kind === "api" ? prefix : "");
    if (!found) return null;
    endpoints.push(...found);
  }
  const health = args.get("health");
  const path = health && health.length === 1 ? readLiteral(health[0]) : null;
  if (health && (!path || !isHttpRoutePath(path))) return null;
  if (path) endpoints.push({ name: "Verificar saúde do serviço", method: "GET", path, group: "Sistema", source: `bootstrap/app.php:${health![0].line}` });
  return endpoints.length ? endpoints : null;
}
