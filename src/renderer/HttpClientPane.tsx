import React, { useEffect, useRef, useState } from "react";
import { Globe, Plus, Send, Square, Trash2 } from "lucide-react";
import type { Project, Request } from "../shared/contracts";
import { HTTP_METHODS, type HttpDiscoveredEndpoint, type HttpRequestInput, type HttpResult, type HttpHistoryEntry } from "../shared/httpClient";
import { Button, Select, TextInput, TextArea } from "./ui";
import { HttpEndpointDiscovery, httpOrigin } from "./HttpEndpointDiscovery";
import "./httpClient.css";

const request = <T,>(input: Request) => window.golfinho.request(input) as Promise<T>;
type Row = { name: string; value: string; enabled: boolean };
const emptyRow = (): Row => ({ name: "", value: "", enabled: true });
function Rows({ label, rows, onChange, disabled }: { label: string; rows: Row[]; onChange(rows: Row[]): void; disabled: boolean }) {
  return <div className="http-rows">
    <div className="http-row-heading"><span>{label}</span><span>Valor</span></div>
    {rows.map((row, index) => <div className="http-row" key={index}>
      <input type="checkbox" aria-label={`Usar ${label} ${index + 1}`} checked={row.enabled} disabled={disabled}
        onChange={e => onChange(rows.map((r, i) => i === index ? { ...r, enabled: e.target.checked } : r))} />
      <TextInput aria-label={`${label} ${index + 1}`} placeholder={label === "Header" ? "Content-Type" : "Nome"} value={row.name} disabled={disabled}
        onChange={e => onChange(rows.map((r, i) => i === index ? { ...r, name: e.target.value } : r))} />
      <TextInput aria-label={`Valor de ${label} ${index + 1}`} placeholder="Valor" value={row.value} disabled={disabled}
        onChange={e => onChange(rows.map((r, i) => i === index ? { ...r, value: e.target.value } : r))} />
      <Button aria-label={`Remover ${label} ${index + 1}`} disabled={disabled} onClick={() => onChange(rows.filter((_, i) => i !== index))}><Trash2 size={13} /></Button>
    </div>)}
    <Button disabled={disabled} onClick={() => onChange([...rows, emptyRow()])}><Plus size={13} />Adicionar {label.toLowerCase()}</Button>
  </div>;
}
export function HttpClientPane({ projects, initialProject }: { projects: Project[]; initialProject?: string }) {
  const [projectId, setProjectId] = useState(projects.find(p => p.id === initialProject)?.id ?? projects[0]?.id ?? "");
  const [method, setMethod] = useState<HttpRequestInput['method']>("GET");
  const [url, setUrl] = useState("");
  const [params, setParams] = useState<Row[]>([emptyRow()]);
  const [headers, setHeaders] = useState<Row[]>([emptyRow()]);
  const [body, setBody] = useState("");
  const [bodyMode, setBodyMode] = useState("json");
  const [auth, setAuth] = useState("none");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [timeout, setTimeoutValue] = useState(30);
  const [tab, setTab] = useState("params");
  const [responseTab, setResponseTab] = useState("body");
  const [result, setResult] = useState<HttpResult | null>(null);
  const [history, setHistory] = useState<HttpHistoryEntry[]>([]);
  const [sidebarPanel, setSidebarPanel] = useState<"collections" | "history">("collections");
  const [selectedEndpoint, setSelectedEndpoint] = useState<HttpDiscoveredEndpoint | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [pretty, setPretty] = useState(true);
  const active = useRef<string | null>(null);
  const currentProject = useRef(projectId);
  currentProject.current = projectId;
  useEffect(() => {
    if (projects.some(p => p.id === projectId)) return;
    setProjectId(projects[0]?.id ?? "");
  }, [projects, projectId]);
  useEffect(() => {
    let valid = true;
    setHistory([]);
    setSelectedEndpoint(null);
    setResult(null);
    setUrl(""); setParams([emptyRow()]); setHeaders([emptyRow()]); setBody("");
    setToken(""); setUsername(""); setPassword(""); setAuth("none"); setError("");
    if (projectId) request<HttpHistoryEntry[]>({ action: "httpHistory", projectId }).then(h => { if (valid) setHistory(h); }).catch(e => { if (valid) setError(e.message); });
    return () => { valid = false; };
  }, [projectId]);
  useEffect(() => () => { if (active.current) void request({ action: "httpCancel", id: active.current }).catch(() => {}); }, []);
  async function send() {
    if (active.current || !projectId) return;
    const id = crypto.randomUUID();
    const sourceProject = projectId;
    try {
      setError("");
      if (url.trim().startsWith("/")) throw new Error("Complete a URL com a origem da API antes de enviar.");
      const target = new URL(url.trim());
      for (const row of params.filter(r => r.enabled && r.name.trim())) target.searchParams.append(row.name, row.value);
      const canHaveBody = method !== 'GET' && method !== 'HEAD';
      if (canHaveBody && body && bodyMode === 'json') JSON.parse(body);
      const entries = headers.filter(r => r.enabled && r.name.trim()).map(r => ({ name: r.name.trim(), value: r.value }));
      if (auth !== 'none') {
        if (entries.some(r => r.name.toLowerCase() === 'authorization')) throw new Error('Remova o header Authorization ou escolha “Sem autenticação”.');
        const basicBytes = new TextEncoder().encode(`${username}:${password}`);
        entries.push({ name: 'Authorization', value: auth === 'bearer' ? `Bearer ${token}` : `Basic ${btoa(Array.from(basicBytes, b => String.fromCharCode(b)).join(''))}` });
      }
      if (canHaveBody && body && !entries.some(r => r.name.toLowerCase() === 'content-type'))
        entries.push({ name: 'Content-Type', value: bodyMode === 'json' ? 'application/json' : 'text/plain; charset=utf-8' });
      active.current = id;
      setSending(true); setResult(null);
      const response = await request<HttpResult>({ action: 'httpSend', input: { id, projectId, method, url: target.href, headers: entries, body: canHaveBody ? body : '', timeoutMs: timeout * 1000 } });
      if (currentProject.current === sourceProject) {
        setResult(response);
        const nextHistory = await request<HttpHistoryEntry[]>({ action: 'httpHistory', projectId: sourceProject });
        if (currentProject.current === sourceProject) setHistory(nextHistory);
      }
    } catch (e) { if (currentProject.current === sourceProject) setError(e instanceof Error ? e.message : String(e)); }
    finally { active.current = null; setSending(false); }
  }
  let responseBody = result?.body ?? '';
  if (pretty && responseBody) { try { responseBody = JSON.stringify(JSON.parse(responseBody), null, 2); } catch { /* Plain text stays unchanged. */ } }
  return <section className="http-client" aria-label="Cliente HTTP">
    <header className="http-title"><div><Globe size={20} /><div><h1>Cliente HTTP</h1><p>Teste as APIs do seu projeto.</p></div></div>
      <label>Projeto <Select aria-label="Projeto do cliente HTTP" disabled={sending} value={projectId} onChange={e => setProjectId(e.target.value)}>
        {!projects.length && <option value="">Nenhum projeto</option>}{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select></label>
    </header>
    {!projects.length ? <div className="http-placeholder">Adicione um projeto na barra lateral para começar.</div> : <div className="http-layout">
      <aside className="http-history" aria-label="Coleções e histórico HTTP">
        <div className="http-sidebar-tabs" aria-label="Navegação do Cliente HTTP">
          <Button aria-pressed={sidebarPanel === "collections"} onClick={() => setSidebarPanel("collections")}>Coleções</Button>
          <Button aria-pressed={sidebarPanel === "history"} onClick={() => setSidebarPanel("history")}>Histórico</Button>
        </div>
        <div hidden={sidebarPanel !== "collections"}>
          <HttpEndpointDiscovery key={projectId} projectId={projectId} disabled={sending} selected={selectedEndpoint} onPick={(endpoint, origin) => {
            setSelectedEndpoint(endpoint);
            setMethod(endpoint.method);
            setUrl(`${origin || httpOrigin(url)}${endpoint.path}`);
            setResult(null);
            setError("");
          }} />
        </div>
        <div hidden={sidebarPanel !== "history"}>
        <div className="http-history-heading"><strong>Histórico</strong><Button title="Limpar histórico" aria-label="Limpar histórico HTTP" disabled={sending || !history.length}
        onClick={() => { void request({ action: 'httpHistoryClear', projectId }).then(() => setHistory([])).catch(e => setError(e.message)); }}><Trash2 size={13} /></Button></div>
        <p>Últimas 100 respostas. Corpos, parâmetros e credenciais não são salvos.</p>
        {!history.length && <span className="http-muted">Suas requisições aparecerão aqui.</span>}
        {history.map(h => <Button className="http-history-item" key={h.id} disabled={sending} title={`${h.url}\n${new Date(h.createdAt).toLocaleString()}`} onClick={() => {
          setSelectedEndpoint(null);
          setMethod(h.method); setUrl(h.url); setParams([emptyRow()]); setHeaders([emptyRow()]); setBody(''); setAuth('none'); setToken(''); setUsername(''); setPassword(''); setResult(null); setError('');
        }}><span><b data-method={h.method}>{h.method}</b><small>{h.status} · {h.durationMs} ms</small></span><span>{h.url}</span></Button>)}
        </div>
      </aside>
      <div className="http-workbench">
        {selectedEndpoint && <h2 className="http-request-name">{selectedEndpoint.name}</h2>}
        <form className="http-address" onSubmit={e => { e.preventDefault(); void send(); }}>
          <Select aria-label="Método HTTP" data-method={method} value={method} disabled={sending} onChange={e => setMethod(e.target.value as HttpRequestInput['method'])}>{HTTP_METHODS.map(m => <option key={m} data-method={m}>{m}</option>)}</Select>
          <TextInput aria-label="URL da requisição" placeholder="http://localhost:3000/api" value={url} disabled={sending} onChange={e => setUrl(e.target.value)} required />
          {sending ? <Button type="button" onClick={() => { if (active.current) void request({ action: 'httpCancel', id: active.current }).catch(e => setError(e.message)); }}><Square size={14} />Cancelar</Button>
            : <Button type="submit" variant="primary" disabled={!url.trim()}><Send size={14} />Enviar</Button>}
        </form>
        <div className="http-request-tabs" role="tablist" aria-label="Configuração da requisição">
          {[['params', 'Parâmetros'], ['headers', 'Headers'], ['body', 'Body'], ['auth', 'Autenticação']].map(([key, title]) => <Button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{title}</Button>)}
          <label>Timeout <TextInput aria-label="Timeout em segundos" type="number" min={1} max={120} value={timeout} disabled={sending} onChange={e => setTimeoutValue(Math.min(120, Math.max(1, Number(e.target.value) || 30)))} />s</label>
        </div>
        <div className="http-request-content">
          {tab === 'params' && <Rows label="Parâmetro" rows={params} onChange={setParams} disabled={sending} />}
          {tab === 'headers' && <Rows label="Header" rows={headers} onChange={setHeaders} disabled={sending} />}
          {tab === 'body' && <><div className="http-body-tools"><Select aria-label="Formato do body" value={bodyMode} disabled={sending} onChange={e => setBodyMode(e.target.value)}><option value="json">JSON</option><option value="text">Texto</option></Select>
            <span className="http-muted">{method === 'GET' || method === 'HEAD' ? 'GET e HEAD são enviados sem corpo.' : 'Até 2 MiB. Content-Type adicionado automaticamente.'}</span></div>
            <TextArea className="http-code" aria-label="Corpo da requisição" spellCheck={false} placeholder={'{\n  "nome": "Golfinho"\n}'} value={body} disabled={sending || method === 'GET' || method === 'HEAD'} onChange={e => setBody(e.target.value)} /></>}
          {tab === 'auth' && <div className="http-auth"><label>Tipo<Select aria-label="Tipo de autenticação" value={auth} disabled={sending} onChange={e => setAuth(e.target.value)}><option value="none">Sem autenticação</option><option value="bearer">Bearer token</option><option value="basic">Basic Auth</option></Select></label>
            {auth === 'bearer' && <label>Token<TextInput aria-label="Bearer token" type="password" autoComplete="off" value={token} disabled={sending} onChange={e => setToken(e.target.value)} /></label>}
            {auth === 'basic' && <><label>Usuário<TextInput aria-label="Usuário Basic Auth" autoComplete="off" value={username} disabled={sending} onChange={e => setUsername(e.target.value)} /></label><label>Senha<TextInput aria-label="Senha Basic Auth" type="password" autoComplete="off" value={password} disabled={sending} onChange={e => setPassword(e.target.value)} /></label></>}
          </div>}
        </div>
        {error && <div className="http-error" role="alert">{error}</div>}
        <section className="http-response" aria-label="Resposta HTTP"><div className="http-response-toolbar"><strong>Resposta</strong>
          {result && <><span className={result.status < 400 ? 'http-status-ok' : 'http-status-error'}>{result.status} {result.statusText}</span><span>{result.durationMs} ms</span><span>{result.size.toLocaleString()} bytes</span></>}
        </div>
          {result ? <><div className="http-response-tabs"><Button aria-pressed={responseTab === 'body'} onClick={() => setResponseTab('body')}>Body</Button><Button aria-pressed={responseTab === 'headers'} onClick={() => setResponseTab('headers')}>Headers ({result.headers.length})</Button>
            {responseTab === 'body' && <label><input type="checkbox" checked={pretty} onChange={e => setPretty(e.target.checked)} />Formatar JSON</label>}</div>
            <pre className="http-response-code">{responseTab === 'headers' ? result.headers.map(h => `${h.name}: ${h.value}`).join('\n') : result.binary ? 'Resposta binária ou comprimida. Veja o tipo e a codificação nos headers.' : responseBody || 'Resposta sem corpo.'}</pre>
            {result.status >= 300 && result.status < 400 && <p className="http-muted">Redirecionamento recebido. Consulte o header Location para abrir o destino em uma nova requisição.</p>}
          </> : <div className="http-placeholder"><Globe size={28} /><span>{sending ? 'Aguardando resposta…' : 'Envie uma requisição para ver a resposta.'}</span></div>}
        </section>
      </div>
    </div>}
  </section>;
}
