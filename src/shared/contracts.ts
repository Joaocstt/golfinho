import type { GlobalOfficeAction, GlobalOfficeFile, GlobalOfficeRoom, GlobalOfficeState } from "./globalOffice";
import type { OfficeAgentId, OfficeDecision, OfficeLayout, OfficeState } from "./office";
export type Provider = "codex" | "claude" | "antigravity" | "opencode";
export type Status =
  | "draft"
  | "queued"
  | "running"
  | "waiting"
  | "interrupted"
  | "review"
  | "completed"
  | "failed"
  | "cancelled";
export interface Project {
  id: string;
  name: string;
  path: string;
  remotes: string[];
  /** "folder": pasta sem Git (pode conter vários projetos). Ausente = repositório Git. */
  kind?: "git" | "folder";
  /** Escondido da barra lateral junto com as tarefas; aparece no filtro "Arquivadas". */
  archived?: boolean;
}
/** Modelo oferecido no seletor do chat; value vazio = padrão da CLI. */
export interface ChatModelOption {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
  /** Níveis de esforço que o modelo aceita, quando a CLI informa. */
  efforts?: ChatEffort[];
}
/** Pergunta de múltipla escolha do Claude (ferramenta AskUserQuestion). */
export interface ChatQuestion {
  /** Campo estruturado do ACP, independente do texto mostrado no cartão. */
  id?: string;
  allowCustom?: boolean;
  required?: boolean;
  question: string;
  /** Rótulo curto, mostrado como etiqueta. */
  header: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}
/** Comando de barra do Claude (/usage, /compact, skills…) oferecido no menu do chat. */
export interface ChatCommandOption {
  name: string;
  description: string;
  /** Dica de argumentos, como "<arquivo>". */
  hint?: string;
}
/** Nível de esforço anunciado pelo modelo da CLI. */
export type ChatEffort = string;
/** Modo de permissão salvo por tarefa. Cada provedor oferece seu próprio conjunto. */
export type ChatPermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";
export interface Task {
  id: string;
  /** Modelo escolhido no chat; null usa o padrão da CLI. */
  model?: string | null;
  /** Modo de permissão do chat; null usa o padrão do Golfinho para o provedor. */
  permissionMode?: ChatPermissionMode | null;
  /** Esforço escolhido no chat; null = padrão do modelo. */
  effort?: ChatEffort | null;
  projectId: string;
  title: string;
  prompt: string;
  provider: Provider;
  branch: string;
  base: string;
  remote: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  branchCreated: boolean;
  published: boolean;
  error: string | null;
  timeoutMinutes: number;
  reviewSummary: string;
  baseCommit: string | null;
  /** Sessão da CLI para retomar a conversa; null quando não foi possível descobrir. */
  sessionId?: string | null;
  /** Id da conversa do chat (Claude ou Codex), para retomar ao reabrir o app. */
  chatSessionId?: string | null;
  /** Pasta de trabalho própria da tarefa (git worktree). Null em tarefas antigas, que usam o checkout do projeto. */
  worktreePath?: string | null;
  /** O setup da pasta já terminou com sucesso, então não roda de novo numa retomada. */
  setupDone?: boolean;
  /** Branch que já existia quando a tarefa foi criada: o app nunca a apaga. */
  adoptedBranch?: boolean;
  /** Resumo da conversa e do estado para o agente novo, guardado até a primeira entrega após a troca. */
  handoff?: string | null;
  /** Onde a pasta do projeto estava antes do teste desta tarefa. Null quando ela não está em teste. */
  testCheckout?: { branch: string; sha: string } | null;
  terminalReady?: boolean;
  /** Tarefa de pasta: HEAD de cada repositório de dentro quando ela começou, para a revisão. */
  folderBases?: Record<string, string> | null;
  /** Escondida da barra lateral e da lista; branch, pasta e histórico continuam como estão. */
  archived?: boolean;
}
export interface TaskEvent {
  id: number;
  taskId: string;
  sequence: number;
  kind: string;
  message: string;
  createdAt: string;
}
export interface Check {
  id: string;
  taskId: string;
  command: string;
  status: "running" | "passed" | "failed" | "interrupted";
  exitCode: number | null;
  output: string;
  startedAt: string;
  finishedAt: string | null;
  revision?: string | null;
}
export interface SshConnection {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  /** Chave privada, se houver. Senhas nunca são guardadas pelo app. */
  identityFile: string | null;
  /** Libera este servidor para consulta pela IA no chat (comandos sempre pedem confirmação). */
  allowAi?: boolean;
}
export interface SshListing {
  path: string;
  entries: { name: string; kind: "directory" | "file" }[];
  truncated: boolean;
}
export interface SshWriteResult {
  /** Nova data de modificação do arquivo no servidor. */
  mtime: number;
  /** Cópia do arquivo anterior, criada na mesma pasta antes de gravar. */
  backup: string;
}
export interface SshRoots {
  /** Pasta inicial do usuário no servidor. */
  home: string;
  /** Discos e pontos de montagem reais, sem sistemas virtuais. */
  mounts: string[];
}
export interface Settings {
  ssh: SshConnection[];
  executables: Record<Exclude<Provider, "opencode">, string> & { opencode?: string };
  /** Comando de setup por projeto (id do projeto → comando). Roda na pasta nova, antes da CLI. */
  setup: Record<string, string>;
  /** Memória do projeto. Sem o campo, vale como ligada. */
  memory?: { enabled: boolean };
  /**
   * Escritório 3D: se está em uso (sempre ligado ao chat das tarefas) e se o tutorial de primeiro
   * acesso já foi feito. Sem o campo, o tutorial aparece ao abrir o Escritório.
   */
  office?: { enabled: boolean; tutorial: boolean };
}
export type MemoryKind = "decisao" | "convencao" | "armadilha" | "contexto" | "tarefa";
export type MemoryOrigin = "usuario" | "agente" | "automatica";
// Nota da memória de um projeto. Fica só no banco local; vai para o agente na primeira
// mensagem de uma conversa nova e pelas ferramentas MCP do Golfinho.
export interface Memory {
  id: string;
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  /** Tarefa de onde a nota veio; null quando foi criada à mão na tela Memória. */
  source: { taskId: string; title: string } | null;
  origin: MemoryOrigin;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  uses: number;
}
export interface MemoryInput {
  /** Sem id, cria uma nota nova. */
  id?: string;
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  pinned: boolean;
  archived: boolean;
}
export interface AgentInfo {
  provider: Provider;
  label: string;
  executable: string;
  available: boolean;
  /** Onde a CLI foi encontrada no computador, quando foi. */
  path?: string | null;
}
export interface Snapshot {
  /** Perfis que têm senha guardada no cofre. Os valores nunca saem do processo principal. */
  sshPasswords: string[];
  projects: Project[];
  tasks: Task[];
  settings: Settings;
  agents: AgentInfo[];
  /** Branch em uso na pasta de cada projeto (id do projeto → branch); vazio quando não dá para ler. */
  activeBranches?: Record<string, string>;
}
export interface FileChange {
  path: string;
  status: string;
  original: string;
  modified: string;
  binary: boolean;
  // Falha ao ler este arquivo: mostrada no lugar do diff, sem marcar como binário.
  error?: string;
}
export interface Review {
  files: FileChange[];
  overlaps: { taskId: string; title: string; paths: string[] }[];
  branch: string;
}
export interface ProjectRefs {
  current: string;
  branches: string[];
}
export interface QuotaWindow {
  window: "5h" | "weekly";
  usedPercent: number;
  /** ISO quando a CLI informa horário; texto cru quando só há rótulo legível. */
  resetsAt: string;
}
export interface QuotaGroup {
  name: string;
  windows: QuotaWindow[];
}
export interface ProviderQuota {
  provider: Provider;
  available: boolean;
  plan: string;
  /** Identidade pública informada pela CLI, quando disponível. */
  account?: string;
  auth?: "signedIn" | "signedOut" | "apiKey" | "unknown";
  groups: QuotaGroup[];
  error: string;
}
export interface DeleteInfo {
  branch: string;
  base: string;
  title: string;
  branchExists: boolean;
  /** Verdadeiro quando a branch já existia e será mantida na exclusão. */
  keepsBranch: boolean;
  active: boolean;
  /** null quando não foi possível medir; a janela precisa dizer isso. */
  ahead: number | null;
  published: boolean;
  /** Vazio quando a exclusão é permitida; caso contrário, o motivo. */
  blocked: string;
}
export interface CreateTask {
  projectId: string;
  title: string;
  prompt: string;
  provider: Provider;
  branch: string;
  base: string;
  remote: string;
  timeoutMinutes: number;
  /** Trabalhar numa branch que já existe, em vez de criar uma golfinho/... nova. */
  adopt?: boolean;
}
export type Request =
  | { action: "httpSend"; input: import("./httpClient").HttpRequestInput }
  | { action: "httpCancel"; id: string }
  | { action: "httpHistory"; projectId: string }
  | { action: "httpHistoryClear"; projectId: string }
  | { action: "httpDiscoverEndpoints"; projectId: string; id: string }
  | { action: "httpCancelDiscovery"; id: string }
  | { action: "httpDiscoveredCollection"; projectId: string }
  | { action: "snapshot" }
  | { action: "addProject"; path?: string }
  | { action: "removeProject"; projectId: string }
  | { action: "archiveProject"; projectId: string; archived: boolean }
  | { action: "initGit"; projectId: string }
  | { action: "wslAgents"; projectId: string }
  | { action: "createTask"; input: CreateTask }
  | { action: "branches"; projectId: string }
  | { action: "quota"; provider: Provider; refresh?: boolean }
  | { action: "cliLogout"; provider: "codex" | "claude" }
  | { action: "deleteInfo"; taskId: string }
  | { action: "deleteTask"; taskId: string }
  | { action: "archiveTask"; taskId: string; archived: boolean }
  | {
      action:
        | "queue"
        | "cancel"
        | "review"
        | "events"
        | "checks"
        | "terminal"
        | "publish"
        | "finish"
        | "activate"
        | "stashPending"
        | "retryStart";
      taskId: string;
    }
  | { action: "input"; taskId: string; data: string }
  | { action: "resize"; taskId: string; cols: number; rows: number }
  | { action: "readFile"; taskId: string; path: string }
  | { action: "tree"; taskId: string; path: string }
  | { action: "readTree"; taskId: string; path: string }
  | { action: "changes"; taskId: string }
  | { action: "changeDiff"; taskId: string; path: string }
  | { action: "commitFiles"; taskId: string; paths: string[]; message: string; push: boolean }
  | { action: "shellOpen"; taskId: string; provider?: Provider; prompt?: string }
  | { action: "uncommitted"; taskId: string }
  | { action: "shellOpenGeneral"; projectId?: string; provider?: Provider; login?: boolean }
  | { action: "endSession"; taskId: string }
  | { action: "testActivate"; taskId: string }
  | { action: "testRestore"; taskId: string }
  | { action: "sshList"; connectionId: string; path: string }
  | { action: "sshTerminal"; connectionId: string }
  | { action: "sshSavePassword"; connectionId: string; password: string }
  | { action: "sshForgetPassword"; connectionId: string }
  | { action: "sshRead"; connectionId: string; path: string }
  | { action: "sshRoots"; connectionId: string }
  | { action: "sshStat"; connectionId: string; path: string }
  | { action: "sshWrite"; connectionId: string; path: string; content: string; expectedMtime: number }
  | { action: "shellInput"; shellId: string; data: string }
  | { action: "shellResize"; shellId: string; cols: number; rows: number }
  | { action: "shellClose"; shellId: string }
  | { action: "chatSend"; taskId: string; text: string; images?: string[] }
  | { action: "chatPickImages" }
  | { action: "chatImportImages"; paths: string[] }
  | { action: "chatImage"; path: string }
  | { action: "chatDecide"; taskId: string; id: string; behavior: "allow" | "deny"; always?: boolean }
  | { action: "chatAnswer"; taskId: string; id: string; answers: Record<string, string> }
  | { action: "chatStop"; taskId: string }
  | { action: "chatRecover"; taskId: string; mode: "retry" | "new" }
  | { action: "chatReset"; taskId: string }
  | { action: "setChatModel"; taskId: string; model: string | null }
  | { action: "setChatPermissionMode"; taskId: string; mode: ChatPermissionMode }
  | { action: "setChatEffort"; taskId: string; effort: ChatEffort | null }
  | { action: "setTaskAgent"; taskId: string; provider: Provider }
  | { action: "chatCompact"; taskId: string }
  | { action: "chatInterrupt"; taskId: string }
  | { action: "chatHistory"; taskId: string }
  | { action: "chatSearch"; query: string; taskId?: string; limit?: number }
  | { action: "chatModels"; taskId: string; refresh?: boolean }
  | { action: "chatCommands"; taskId: string }
  | { action: "saveFile"; taskId: string; path: string; content: string }
  | { action: "fileCreate"; taskId: string; path: string; kind: "file" | "directory" }
  | { action: "fileMove"; taskId: string; from: string; to: string }
  | { action: "fileCopy"; taskId: string; from: string; dir: string }
  | { action: "fileImport"; taskId: string; sources: string[]; dir: string }
  | { action: "fileDelete"; taskId: string; path: string; permanent?: boolean }
  | { action: "filePath"; taskId: string; path: string }
  | { action: "fileReveal"; taskId: string; path: string }
  | { action: "clipboardFiles" }
  | { action: "runCheck"; taskId: string; command: string }
  | { action: "summary"; taskId: string; summary: string }
  | { action: "settings"; settings: Settings }
  | { action: "memoryList"; projectId: string; query?: string; kind?: MemoryKind; archived?: boolean }
  | { action: "memorySave"; memory: MemoryInput }
  | { action: "memoryDelete"; id: string }
  | { action: "memoryFromChat"; taskId: string; text: string }
  | { action: "readClipboard" }
  | { action: "pasteImage" }
  | { action: "writeClipboard"; text: string }
  | { action: "globalOffice"; input: GlobalOfficeAction }
  | { action: "officeState"; projectId: string }
  | { action: "officeAsk"; projectId: string; agentId: OfficeAgentId; text: string }
  | { action: "officeRead"; projectId: string }
  | { action: "officeSaveLayout"; projectId: string; layout: OfficeLayout }
  | { action: "officeDecide"; projectId: string; jobId: string; behavior: "allow" | "deny"; always?: boolean }
  | { action: "officeCommit"; projectId: string; jobId: string }
  | { action: "officeImplement"; projectId: string; jobId: string; branch?: string }
  | { action: "officeCancel"; projectId: string; jobId: string }
  | { action: "officeMeeting"; projectId: string; agentIds: string[]; text: string }
  | { action: "officeRetry"; projectId: string; jobId: string };
export interface TerminalReplay {
  data: string;
  nextOffset: number;
}
export type ChangeKind = "modified" | "added" | "deleted" | "untracked";
/** Arquivos da raiz com alteração no git, pelo caminho relativo. */
export type Changes = Record<string, ChangeKind>;
export interface TreeEntry {
  name: string;
  /** Caminho relativo à raiz, com "/" como separador. */
  path: string;
  kind: "directory" | "file" | "symlink" | "other";
}
export interface TreeListing {
  /** "task": pasta de trabalho da tarefa, editável. "project": projeto, somente leitura. */
  root: "task" | "project";
  entries: TreeEntry[];
  truncated: boolean;
}
/** CLIs encontradas dentro da distro de um projeto do WSL. */
export interface WslAgents {
  distro: string;
  available: Partial<Record<Provider, boolean>>;
}
export interface ChatSearchHit {
  taskId: string;
  taskTitle: string;
  projectId: string;
  projectName: string;
  seq: number;
  who: string;
  excerpt: string;
}
export type Response =
  | import("./httpClient").HttpResult
  | import("./httpClient").HttpHistoryEntry[]
  | import("./httpClient").HttpDiscoveredCollection
  | GlobalOfficeState
  | GlobalOfficeFile
  | GlobalOfficeRoom[]
  | OfficeState
  | OfficeDecision
  | WslAgents
  | Snapshot
  | TreeListing
  | Changes
  | FileChange
  | number
  | boolean
  | SshListing
  | SshRoots
  | SshWriteResult
  | Project
  | Task
  | Memory
  | Memory[]
  | Review
  | TaskEvent[]
  | Check[]
  | TerminalReplay
  | ChatHistoryItem[]
  | ChatSearchHit[]
  | string[]
  | ProjectRefs
  | DeleteInfo
  | ProviderQuota
  | ChatModelOption[]
  | ChatCommandOption[]
  | string
  | null;
// Eventos do chat com o Claude (Agent SDK). A aprovação de ferramenta chega como "approval" e
// é respondida pela ação chatDecide; o SDK fica esperando até a resposta.
// No Claude, o bloco de ferramenta traz o id (para ligar ao resultado) e a entrada resumida, que
// vira o cartão da ferramenta: diff do Edit, conteúdo do Write, comando do Bash, lista do TodoWrite.
export type ChatBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; summary: string; id?: string; input?: Record<string, unknown> };
export type ChatEvent =
  | { type: "user"; text: string; images?: string[] }
  | { type: "assistant"; blocks: ChatBlock[] }
  | { type: "tool_result"; text: string; isError: boolean; toolUseId?: string }
  // Texto ou raciocínio chegando token a token. Só vai para a tela: não é guardado no histórico,
  // e a mensagem completa ("assistant") substitui o que foi mostrado.
  | { type: "delta"; kind: "text" | "thinking"; text: string }
  | { type: "approval"; id: string; toolName: string; summary: string; canAlwaysAllow: boolean; questions?: ChatQuestion[] }
  | { type: "approval_resolved"; id: string; behavior: "allow" | "deny"; answers?: Record<string, string> }
  | { type: "status"; state: "running" | "idle" | "error"; message?: string; recovery?: "retry" | "resume" | "auth" }
  // Contexto em uso: tokens da última chamada e o tamanho da janela do modelo, quando a CLI informa.
  | { type: "context"; used: number; limit: number | null }
  // Marca no histórico em que a tarefa passou a usar outro agente. A conversa antiga fica visível.
  | { type: "agent_changed"; from: string; to: string; handoff?: string };
// Evento do chat com a posição dele no histórico da tarefa (usada para não repetir na tela).
export interface ChatHistoryItem {
  seq: number;
  event: ChatEvent;
}
export type Signal =
  | { kind: "changed" }
  | { kind: "chat"; taskId: string; seq: number; event: ChatEvent }
  | { kind: "terminal"; taskId: string; data: string; offset: number }
  | { kind: "shell"; id: string; data: string }
  | { kind: "shellEnded"; id: string; code: number }
  | { kind: "office"; state: OfficeState }
  | { kind: "globalOffice"; state: GlobalOfficeState };
// Atualização do próprio app. "unsupported" vale para execuções de desenvolvimento e para o
// pacote .deb, que o electron-updater não atualiza sozinho.
export type UpdateStatus =
  | { state: "unsupported" }
  | { state: "idle" }
  | { state: "checking" }
  | { state: "latest"; version: string }
  | { state: "available"; version: string }
  | { state: "error"; message: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string };
export interface YouTubeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type YouTubeCommand = "back" | "forward" | "reload" | "home" | "close" | "adblock";
export interface YouTubeState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  adblock: boolean;
}
/** Evento que o worker de um plugin mandou para o editor e o painel dele. */
export interface PluginEvent {
  key: string;
  event: string;
  data: unknown;
}
export interface GolfinhoAPI {
  /** Plugins no formato do ORCA. Os tipos dos pedidos ficam em src/renderer/plugins.ts. */
  plugins?: {
    request(r: { action: string; [field: string]: unknown }): Promise<unknown>;
    subscribe(listener: (e: PluginEvent) => void): () => void;
  };
  request(request: Request): Promise<Response>;
  getPathForFile(file: File): string;
  subscribe(listener: (signal: Signal) => void): () => void;
  update: {
    status(): Promise<UpdateStatus>;
    check(): Promise<void>;
    download(): Promise<void>;
    install(): Promise<void>;
    subscribe(listener: (status: UpdateStatus) => void): () => void;
  };
  youtube: {
    show(bounds: YouTubeBounds): Promise<void>;
    hide(): Promise<void>;
    command(command: YouTubeCommand): Promise<void>;
    subscribe(listener: (state: YouTubeState) => void): () => void;
  };
}
declare global {
  interface Window {
    golfinho: GolfinhoAPI;
  }
}
