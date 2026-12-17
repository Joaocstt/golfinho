import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Armchair, ArrowLeft, CircleHelp, Copy, FileText, Folder, LogOut, Maximize2, Minimize2, Monitor, PanelRightClose, PanelRightOpen, Radio, Shirt, UserPlus, UserRound, Users, X } from "lucide-react";
import type { Project, Provider, Task } from "../shared/contracts";
import type { GlobalOfficeAction, GlobalOfficeFile, GlobalOfficePeer, GlobalOfficeRoom, GlobalOfficeState } from "../shared/globalOffice";
import { Button } from "./ui";
import { GlobalOfficeTutorial } from "./GlobalOfficeTutorial";
import type { GlobalOfficeAvatarTab } from "./GlobalOfficeAvatarDialog";
import { OfficeLookEditor, type LookTarget } from "./OfficeLookEditor";
import { parseDesk, accentFor } from "./office3d/desk3d";
import { seedOf } from "./office3d/officeLooks";
import "./globalOffice.css";

const GlobalOfficeScene = lazy(async () => ({ default: (await import("./GlobalOfficeScene")).GlobalOfficeScene }));
const GlobalOfficeAvatarDialog = lazy(async () => ({ default: (await import("./GlobalOfficeAvatarDialog")).GlobalOfficeAvatarDialog }));
const endpointKey = "golfinho.globalOffice.endpoint";
const request = <T,>(input: GlobalOfficeAction) =>
  window.golfinho.request({ action: "globalOffice", input }) as Promise<T>;
const label: Record<GlobalOfficePeer["activity"]["state"], string> = {
  idle: "Livre", running: "Trabalhando", approval: "Aguardando aprovação", error: "Interrompido",
};
const tone = { idle: "neutro", running: "ativo", approval: "atencao", error: "erro" } as const;
const agentName: Record<Provider, string> = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity", opencode: "OpenCode" };
type Listing = Extract<GlobalOfficeFile, { entries: unknown }>;

function initialEndpoint() {
  try {
    return localStorage.getItem(endpointKey) || "ws://127.0.0.1:8787";
  } catch {
    return "ws://127.0.0.1:8787";
  }
}

export function GlobalOfficePane({ projects, tasks, initialTaskId }: {
  projects: Project[];
  tasks: Task[];
  initialTaskId?: string;
}) {
  const [state, setState] = useState<GlobalOfficeState>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [url, setUrl] = useState(initialEndpoint);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [roomName, setRoomName] = useState("");
  const [guide, setGuide] = useState(false);
  const [mode, setMode] = useState<"join" | "create">("join");
  const [rooms, setRooms] = useState<GlobalOfficeRoom[]>([]);
  const [invitation, setInvitation] = useState("");
  const [copied, setCopied] = useState(false);
  const [selectedId, setSelected] = useState("");
  const [section, setSection] = useState<"monitor" | "files">("monitor");
  const [avatarTab, setAvatarTab] = useState<GlobalOfficeAvatarTab | null>(null);
  const [desk, setDesk] = useState<Extract<LookTarget, { kind: "mesa" }> | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [sideOpen, setSideOpen] = useState(() => {
    try { return localStorage.getItem("golfinho.escritorio.painel") !== "fechado"; } catch { return true; }
  });
  const toggleSide = () => {
    const next = !sideOpen;
    setSideOpen(next);
    try { localStorage.setItem("golfinho.escritorio.painel", next ? "aberto" : "fechado"); } catch {}
  };
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement === pane.current) void document.exitFullscreen?.().catch(() => undefined);
    else void pane.current?.requestFullscreen?.().catch(() => undefined);
  }, []);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === pane.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const report = useCallback((issue: unknown) => setError(issue instanceof Error ? issue.message : String(issue)), []);

  useEffect(() => {
    let live = true;
    let received = false;
    const unsubscribe = window.golfinho.subscribe((signal) => {
      if (signal.kind === "globalOffice") {
        received = true;
        setState(signal.state);
      }
    });
    void request<GlobalOfficeState>({ type: "state" }).then((value) => {
      if (live && !received) setState(value);
    }, (issue) => { if (live) report(issue); });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [report]);

  const self = state?.peers.find((peer) => peer.id === state.selfId);
  const peer = state?.peers.find((candidate) => candidate.id === selectedId);
  const chat = state?.chats[peer?.id ?? ""];
  useEffect(() => {
    if (state?.connection === "online") {
      setCode("");
      setRoomName("");
    }
  }, [state?.connection]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [chat]);

  const choosePeer = (id: string) => {
    setSelected(id);
    setSection("monitor");
  };

  const act = async (input: GlobalOfficeAction) => {
    setError("");
    try {
      return await request(input);
    } catch (issue) {
      report(issue);
      return null;
    }
  };

  const inviteMember = () => {
    void act({ type: "invite" }).then((value) => {
      if (typeof value === "string") {
        setInvitation(value);
        setCopied(false);
      }
    });
  };
  const closeGuide = () => {
    setGuide(false);
    void act({ type: "dismissTutorial" });
  };
  const editDesk = () => {
    if (!self) return;
    setDesk({
      kind: "mesa", title: "Sua mesa e cadeira", style: parseDesk(self.deskStyle),
      accent: "#" + accentFor(seedOf(self.id)).toString(16).padStart(6, "0"), name: self.name,
    });
  };

  const status = state?.connection ?? "offline";
  const ready = state != null && Object.hasOwn(state, "room");
  const online = ready && status === "online";
  useEffect(() => {
    if (!ready || status !== "offline") return;
    let live = true;
    void request<GlobalOfficeRoom[]>({ type: "rooms", url: url.trim() }).then(
      (list) => { if (live) setRooms(list); },
      () => { if (live) setRooms([]); },
    );
    return () => { live = false; };
  }, [ready, status, url]);

  const availableTasks = tasks.filter((task) => !task.archived && projects.some((p) => p.id === task.projectId && !p.archived));
  const enter = (membership: { name?: string; invite?: string; roomName?: string; roomId?: string }) => {
    setPending(true);
    const taskId = availableTasks.some((task) => task.id === initialTaskId) ? initialTaskId : undefined;
    void act({ type: "join", url: url.trim(), ...membership, taskId }).then((value) => {
      if (value) {
        try { localStorage.setItem(endpointKey, url.trim()); } catch {}
      }
    }).finally(() => setPending(false));
  };
  const inRoom = online && !!self;
  const leave = () => {
    if (document.fullscreenElement === pane.current) void document.exitFullscreen?.().catch(() => undefined);
    setInvitation("");
    setSelected("");
    setAvatarTab(null);
    setDesk(null);
    setGuide(false);
    void act({ type: "leave" });
  };
  return <section ref={pane} className={inRoom ? `office-pane global-office-play${fullscreen ? " fullscreen" : ""}` : "global-office"}
    aria-label="Escritório Global">
    {!inRoom && <header className="global-office-heading"><h1>{state?.room?.name ?? "Escritório Global"}</h1></header>}
    {!inRoom && (error || state?.error) && <p className="global-office-error" role="alert">{error || state?.error}</p>}
    {!state && !error && <p className="global-office-muted" role="status">Carregando o Escritório…</p>}
    {state && !ready && <p className="global-office-error" role="alert">
      Esta janela está com uma versão anterior do Golfinho. Use a janela de teste atualizada para criar ou entrar em salas.
    </p>}
    {ready && !online && <div className="global-office-entrance">
      {(status === "connecting" || status === "reconnecting") ? <>
        <p role="status">{status === "connecting" ? "Entrando no Escritório…" : "Reconectando ao Escritório…"}</p>
        <Button onClick={() => void act({ type: "leave" })}>Cancelar</Button>
      </> : <form onSubmit={(event) => {
        event.preventDefault();
        const displayName = name.trim() || undefined;
        if (mode === "create") enter({ name: displayName, roomName: roomName.trim() });
        else enter({ name: displayName, invite: code.trim() || undefined });
      }}>
        <h2><Users size={21} /> Salas do Escritório</h2>
        <p>Ao entrar, a tela da IA fica ao vivo para quem estiver na sala, mesmo em outra aba.</p>
        <label>Endereço do servidor <input value={url} onChange={(event) => setUrl(event.target.value)} required maxLength={512} /></label>
        {rooms.length > 0 && <div className="global-office-roster" aria-label="Suas salas">
          <h2>Suas salas</h2>
          {rooms.map((room) => <button type="button" key={room.id} className="global-office-member" disabled={pending}
            onClick={() => enter({ roomId: room.id })}>
            <Monitor size={14} /><strong>{room.name}</strong><span>Entrar</span>
          </button>)}
        </div>}
        <div className="global-office-actions" aria-label="Opções de entrada">
          <Button size="sm" aria-pressed={mode === "join"} onClick={() => setMode("join")}>Usar convite</Button>
          <Button size="sm" aria-pressed={mode === "create"} onClick={() => setMode("create")}>Criar sala</Button>
        </div>
        {mode === "create" && <label>Nome da sala <input value={roomName} onChange={(event) => setRoomName(event.target.value)} required maxLength={80} /></label>}
        <label>Seu nome <input value={name} onChange={(event) => setName(event.target.value)} required={mode === "create" || Boolean(code.trim())} maxLength={80} /></label>
        {mode === "join" && <label>Código do convite <input value={code} onChange={(event) => setCode(event.target.value)} maxLength={512} autoComplete="off" /></label>}
        <Button type="submit" variant="primary" disabled={pending}>{mode === "create" ? "Criar e entrar" : "Entrar no Escritório"}</Button>
      </form>}
    </div>}
    {online && (state?.tutorial || guide) && <GlobalOfficeTutorial onClose={closeGuide}
      onInvite={state?.admin ? () => { closeGuide(); inviteMember(); } : undefined} />}
    {invitation && online && <GlobalOfficeDialog label="Convite da sala" onClose={() => setInvitation("")}>
      <div className="office-log global-office-invite">
        <label>Código de uso único <input value={invitation} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
        <Button size="sm" icon={<Copy size={14} />} onClick={() => {
          void window.golfinho.request({ action: "writeClipboard", text: invitation }).then(() => setCopied(true), report);
        }}>{copied ? "Copiado" : "Copiar convite"}</Button>
      </div>
    </GlobalOfficeDialog>}
    {inRoom && state && self && <>
      <div className="office-room global-office-room">
        <div className="office-3d global-office-stage">
          <Suspense fallback={<p className="office-muted">Carregando a sala…</p>}>
            <GlobalOfficeScene peers={state.peers} selfId={self.id} selectedId={selectedId} onSelect={choosePeer}
              onMove={(position) => void request({ type: "move", position }).catch(report)}
              onFullscreen={toggleFullscreen} blocked={!!(peer || avatarTab || desk || invitation || guide || state.tutorial)}
              toolbar={<>
                <button type="button" title={sideOpen ? "Minimizar o painel" : "Mostrar o painel"}
                  aria-label={sideOpen ? "Minimizar o painel" : "Mostrar o painel"} aria-expanded={sideOpen} onClick={toggleSide}>
                  {sideOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                </button>
                <button type="button" title="Como funciona" aria-label="Como funciona" onClick={() => setGuide(true)}>
                  <CircleHelp size={14} />
                </button>
                <button type="button" onClick={toggleFullscreen} title={fullscreen ? "Sair da tela cheia (F)" : "Tela cheia (F)"}
                  aria-label={fullscreen ? "Sair da tela cheia" : "Tela cheia"}>
                  {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
                <button type="button" title="Sair da sala" aria-label="Sair da sala" onClick={leave}><LogOut size={14} /></button>
              </>} />
          </Suspense>
        </div>
        {(error || state.error) && <p className="global-office-room-error" role="alert">{error || state.error}</p>}
      </div>
      <aside className="office-side" aria-label="Painel da sala" hidden={!sideOpen}>
        <div className="side">
          <section className="side-section">
            <h3>{state.room?.name ?? "Escritório"} <small className="global-office-live"><Radio size={13} /> IA ao vivo</small></h3>
            <label className="side-project">
              <span>Conversa na tela da IA</span>
              <select value={state.taskId ?? ""} onChange={(event) => {
                void act({ type: "task", taskId: event.currentTarget.value || null });
              }}>
                <option value="">Nenhuma conversa</option>
                {availableTasks.map((task) => <option key={task.id} value={task.id}>
                  {projects.find((project) => project.id === task.projectId)?.name} · {task.title}
                </option>)}
              </select>
            </label>
            {state.taskId && <label className="global-office-check">
              <input type="checkbox" checked={state.files} disabled={!state.canShare} onChange={(event) => {
                void act({ type: "share", enabled: event.currentTarget.checked });
              }} /> Liberar arquivos de {state.projectName} para a sala
            </label>}
          </section>
          <div className="side-actions global-office-side-actions">
            <button type="button" onClick={() => setAvatarTab("personagem")}><UserRound size={15} /><span>Personagem</span></button>
            <button type="button" onClick={() => setAvatarTab("vitrine")}><Shirt size={15} /><span>Vitrine</span></button>
            <button type="button" onClick={editDesk}><Armchair size={15} /><span>Mesa e cadeira</span></button>
            {state.admin && <button type="button" onClick={inviteMember} aria-label="Gerar convite"><UserPlus size={15} /><span>Convidar</span></button>}
          </div>
          <section className="side-section">
            <h3>Participantes <small>{state.peers.length} na sala</small></h3>
            <ul className="side-team" aria-label="Pessoas na sala">
              {[...state.peers].sort((a, b) => a.desk - b.desk).map((person) => <li key={person.id}>
                <button type="button" aria-label={"Monitor de " + person.name} onClick={() => choosePeer(person.id)}>
                  <span className="side-avatar" style={{ background: "#" + accentFor(seedOf(person.id)).toString(16).padStart(6, "0") }}>
                    {person.name.charAt(0)}<i className={`side-dot ${tone[person.activity.state]}`} />
                  </span>
                  <span className="side-who"><b>{person.name}{person.id === self.id ? " (você)" : ""}</b>
                    <small title={person.activity.project}>
                      {person.activity.project && person.activity.project + " · "}
                      <span className={`side-state ${tone[person.activity.state]}`}>{label[person.activity.state]}</span>
                    </small>
                  </span>
                </button>
              </li>)}
            </ul>
          </section>
          <p className="side-help"><kbd>WASD</kbd> andar · <kbd>E</kbd> interagir · <kbd>C</kbd> sentar · <kbd>F</kbd> tela cheia · arraste com o botão direito para girar</p>
        </div>
      </aside>
      {peer && <GlobalOfficeDialog label={"Monitor de " + peer.name} wide onClose={() => setSelected("")}>
        <div className="office-tabs" role="tablist" aria-label="Mesa de participante">
          <button type="button" role="tab" className={section === "monitor" ? "active" : ""}
            aria-selected={section === "monitor"} onClick={() => setSection("monitor")}>Monitor</button>
          {peer.id !== self.id && peer.activity.files && <button type="button" role="tab" className={section === "files" ? "active" : ""}
            aria-selected={section === "files"} onClick={() => setSection("files")}>Arquivos</button>}
        </div>
        <div className="office-log global-office-monitor" ref={scroll}>
          <p className="office-muted">{[peer.activity.project, peer.activity.provider && agentName[peer.activity.provider], label[peer.activity.state]]
            .filter(Boolean).join(" · ")}</p>
          {section === "files" && peer.id !== self.id && peer.activity.files
            ? <SharedFiles key={peer.id + ":" + peer.activity.revision} peer={peer} />
            : <div className="global-office-transcript">
              {chat?.lines.map((line, index) => <pre key={index}>{line}</pre>)}
              {chat?.draft && <pre>{chat.draft}</pre>}
              {!chat?.lines.length && !chat?.draft && <p className="office-muted">
                {peer.id === self.id ? "Seu monitor está visível aos outros participantes." : "Aguardando uma resposta da IA."}
              </p>}
            </div>}
        </div>
      </GlobalOfficeDialog>}
      {avatarTab && <Suspense fallback={null}>
        <GlobalOfficeAvatarDialog look={self.look} seed={seedOf(self.id)} initialTab={avatarTab} inactive={Boolean(desk)}
          onClose={() => setAvatarTab(null)} onEditDesk={editDesk} onSave={async (look) => {
            await request({ type: "profile", look, deskStyle: self.deskStyle });
          }} />
      </Suspense>}
      {desk && <OfficeLookEditor target={desk} onApply={(style) => {
        void act({ type: "profile", look: self.look, deskStyle: { ...style } });
        setDesk(null);
      }} onClose={() => setDesk(null)} />}
    </>}
  </section>;
}

function GlobalOfficeDialog({ label, wide, onClose, children }: {
  label: string;
  wide?: boolean;
  onClose(): void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);
  return <div className="office-modal" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <div className={`office-dialog${wide ? " wide" : ""}`} ref={dialog} role="dialog" aria-modal="true"
      aria-label={label} tabIndex={-1} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
      <header><span>{label}</span><button type="button" aria-label="Fechar" onClick={onClose}><X size={14} /></button></header>
      {children}
    </div>
  </div>;
}

function SharedFiles({ peer }: { peer: GlobalOfficePeer }) {
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState("");
  const [data, setData] = useState<GlobalOfficeFile>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setData(undefined);
    void request<GlobalOfficeFile>({
      type: "file", targetId: peer.id, revision: peer.activity.revision,
      operation: file ? "read" : "list", path: file || folder,
    }).then((value) => {
      if (live) setData(value);
    }, (issue) => {
      if (live) setError(issue instanceof Error ? issue.message : String(issue));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [peer.id, peer.activity.revision, file, folder]);

  const listing: Listing["entries"] = data && "entries" in data ? data.entries : [];
  return <div className="global-office-files">
    <div className="global-office-file-path">
      {(folder || file) && <Button size="sm" icon={<ArrowLeft size={14} />} onClick={() => {
        if (file) setFile("");
        else setFolder(folder.split("/").slice(0, -1).join("/"));
      }}>Voltar</Button>}
      <code>{file || folder || "/"}</code>
    </div>
    {loading && <p role="status">Carregando…</p>}
    {error && <p role="alert" className="global-office-error">{error}</p>}
    {!loading && data && "text" in data && <pre>{data.text}</pre>}
    {!loading && data && "entries" in data && (listing.length ? listing.map((entry) => <button type="button" key={entry.name}
      className="global-office-member" onClick={() => {
        const path = folder ? folder + "/" + entry.name : entry.name;
        if (entry.kind === "directory") setFolder(path);
        else setFile(path);
      }}>
      {entry.kind === "directory" ? <Folder size={14} /> : <FileText size={14} />} <strong>{entry.name}</strong>
    </button>) : <p className="global-office-muted">Pasta vazia.</p>)}
  </div>;
}
