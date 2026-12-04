import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder, FolderTree, RefreshCw, Search, Sparkles, Square } from "lucide-react";
import type { HttpDiscoveredCollection, HttpDiscoveredEndpoint } from "../shared/httpClient";
import { Button, TextInput } from "./ui";

export function httpOrigin(value: string): string {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.origin : "";
  } catch {
    return "";
  }
}

type FolderNode = {
  count: number;
  children: Map<string, FolderNode>;
  endpoints: HttpDiscoveredEndpoint[];
};

function makeFolder(): FolderNode {
  return { count: 0, children: new Map(), endpoints: [] };
}

function FolderSummary({ name, count, root = false, title }: {
  name: string;
  count?: number;
  root?: boolean;
  title?: string;
}) {
  const Icon = root ? FolderTree : Folder;
  return <summary className="http-folder-summary" title={title ?? name}>
    <ChevronRight className="http-folder-chevron" size={13} aria-hidden="true" />
    <Icon className="http-folder-icon" size={15} aria-hidden="true" />
    <span className="http-folder-name">{name}</span>
    {count !== undefined && <span className="http-folder-count">{count}</span>}
  </summary>;
}

function FolderContents({ node, renderEndpoint, filtering }: {
  node: FolderNode;
  renderEndpoint: (entry: HttpDiscoveredEndpoint) => React.ReactNode;
  filtering: boolean;
}) {
  return <>
    {node.endpoints.map(renderEndpoint)}
    {[...node.children].map(([name, folder]) => <details className="http-endpoint-group" key={name}
      open={filtering}>
      <FolderSummary name={name} />
      <div className="http-folder-contents">
        <FolderContents node={folder} renderEndpoint={renderEndpoint} filtering={filtering} />
      </div>
    </details>)}
  </>;
}

export function HttpEndpointDiscovery({ projectId, disabled, selected, onPick }: {
  projectId: string;
  disabled: boolean;
  selected: HttpDiscoveredEndpoint | null;
  onPick: (endpoint: HttpDiscoveredEndpoint, origin: string) => void;
}) {
  const current = useRef<string | null>(null);
  const revision = useRef(0);
  const [running, setRunning] = useState(false);
  const [collection, setCollection] = useState<HttpDiscoveredCollection | null>(null);
  const [emptyAnalysis, setEmptyAnalysis] = useState(false);
  const [error, setError] = useState("");
  const [origin, setOrigin] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    let mounted = true;
    const version = revision.current;
    void window.golfinho.request({ action: "httpDiscoveredCollection", projectId }).then((saved) => {
      if (mounted && revision.current === version && saved && typeof saved === "object" &&
        "endpoints" in saved && Array.isArray(saved.endpoints)) setCollection(saved as HttpDiscoveredCollection);
    }).catch((caught) => {
      if (mounted && revision.current === version) setError(caught instanceof Error ? caught.message : String(caught));
    });
    return () => {
      mounted = false;
      const id = current.current;
      current.current = null;
      if (id) void window.golfinho.request({ action: "httpCancelDiscovery", id }).catch(() => {});
    };
  }, [projectId]);
  async function discover() {
    if (current.current) return;
    const id = crypto.randomUUID();
    current.current = id;
    setError("");
    setEmptyAnalysis(false);
    setRunning(true);
    try {
      const answer = await window.golfinho.request({ action: "httpDiscoverEndpoints", id, projectId }) as HttpDiscoveredCollection | null;
      if (current.current === id) {
        if (answer) {
          revision.current += 1;
          setCollection(answer);
          setQuery("");
        } else setEmptyAnalysis(true);
      }
    } catch (caught) {
      if (current.current === id) setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (current.current === id) { current.current = null; setRunning(false); }
    }
  }
  async function cancel() {
    if (!current.current) return;
    try { await window.golfinho.request({ action: "httpCancelDiscovery", id: current.current }); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  const folders = useMemo(() => {
    const search = query.trim().toLocaleLowerCase("pt-BR");
    const root = makeFolder();
    for (const entry of collection?.endpoints ?? []) {
      if (search && !`${entry.name} ${entry.method} ${entry.path} ${entry.group} ${entry.source}`.toLocaleLowerCase("pt-BR").includes(search)) continue;
      const [parent, ...rest] = entry.group.split(" · ");
      const group = rest.length ? [parent, rest.join(" · ")] : [parent];
      let folder = root;
      folder.count++;
      for (const name of group) {
        const child = folder.children.get(name) ?? makeFolder();
        folder.children.set(name, child);
        folder = child;
        folder.count++;
      }
      folder.endpoints.push(entry);
    }
    return root;
  }, [collection, query]);
  const originInvalid = Boolean(origin.trim()) && !httpOrigin(origin.trim());
  const filtering = Boolean(query.trim());
  const source = collection?.basis && { source: "Código do projeto", openapi: "Contrato OpenAPI", codex: "Análise do Codex" }[collection.basis];
  return (
    <section className="http-discovery" aria-label="Coleções de endpoints">
      <div className="http-discovery-body">
        {!collection && <p>Descubra rotas no código e salve-as em uma coleção do projeto.</p>}
        {!collection && (running ? <Button type="button" onClick={() => void cancel()}><Square size={13} /> Cancelar análise</Button> :
          <Button type="button" disabled={!projectId} onClick={() => void discover()}><Sparkles size={13} />Analisar projeto</Button>)}
        {running && <span role="status" className="http-muted">Analisando rotas…</span>}
        {error && <p role="alert" className="http-discovery-error">{error}</p>}
        {collection && <>
          <div className="http-collection-tools">
            <label className="http-discovery-search"><Search size={13} aria-hidden="true" /><TextInput type="search"
              aria-label="Filtrar endpoints" placeholder="Filtrar rotas" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            {running ? <Button type="button" variant="ghost" aria-label="Cancelar análise" title="Cancelar análise" onClick={() => void cancel()}>
              <Square size={14} />
            </Button> : <Button type="button" variant="ghost" aria-label="Atualizar coleção" title="Atualizar coleção"
              disabled={!projectId} onClick={() => void discover()}><RefreshCw size={14} /></Button>}
          </div>
          <details className="http-discovery-list" key={filtering ? "filtered" : "all"} open>
            <FolderSummary root name={collection.name} count={folders.count}
              title={[`Atualizada em ${new Date(collection.updatedAt).toLocaleString("pt-BR")}`, source].filter(Boolean).join("\n")} />
            <div className="http-folder-contents">
              <FolderContents node={folders} filtering={filtering} renderEndpoint={(entry) => (
                <Button className="http-endpoint-item" variant="ghost" type="button" key={`${entry.method} ${entry.path}`}
                  aria-current={selected?.method === entry.method && selected.path === entry.path ? "true" : undefined}
                  aria-label={`${entry.method} ${entry.name} ${entry.path}`}
                  disabled={disabled || originInvalid} title={`${entry.name}\n${entry.method} ${entry.path}\n${entry.source}`}
                  onClick={() => onPick(entry, httpOrigin(origin.trim()))}>
                  <span className="http-endpoint-method" data-method={entry.method}>{entry.method}</span>
                  <span className="http-endpoint-name">{entry.name}</span>
                </Button>
              )} />
              {!folders.count && <p className="http-tree-empty">Nenhum endpoint corresponde ao filtro.</p>}
            </div>
          </details>
          <details className="http-origin-settings">
            <summary>Origem da API</summary>
            <TextInput type="url" aria-label="Origem (opcional)" value={origin}
              onChange={(event) => setOrigin(event.target.value)} aria-invalid={originInvalid} placeholder="http://localhost:3000" />
          </details>
        </>}
        {emptyAnalysis && <p className="http-muted">A análise não confirmou nenhum endpoint.</p>}
      </div>
    </section>
  );
}
