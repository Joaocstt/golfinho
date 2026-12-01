import { randomBytes, randomUUID } from "node:crypto";
import type { ChatEvent, Provider } from "../shared/contracts";
import {
  globalOfficeServerMessageSchema,
  type GlobalOfficeAction,
  type GlobalOfficeChat,
  type GlobalOfficeClientMessage,
  type GlobalOfficeFile,
  type GlobalOfficePeer,
  type GlobalOfficeRoom,
  type GlobalOfficeServerMessage,
  type GlobalOfficeState,
} from "../shared/globalOffice";
import { authorizeSharedProject, readSharedProject, verifySharedProject, type SharedProjectRoot } from "./globalOfficeFiles";

const MAX_TEXT = 16_384;
type AgentState = GlobalOfficePeer["activity"]["state"];
type TaskSource = { projectId: string; projectName: string; provider?: Provider; root: string | null; branch?: string };
type Connection = { url: string; token: string; invite?: string; name?: string; roomName?: string };
type PendingValue = GlobalOfficeFile | string;
type Pending = {
  resolve(value: PendingValue): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

export function officeEndpoint(value: string) {
  const url = new URL(value.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search ||
      (url.protocol !== "wss:" && !(local && url.protocol === "ws:"))) {
    throw new Error("Use wss:// para o escritório remoto ou ws:// para um servidor local.");
  }
  return url.href;
}

export function officeChatEvent(event: ChatEvent): { state: AgentState } | { kind: "delta" | "message"; text: string } | null {
  switch (event.type) {
    case "approval":
      return { state: "approval" };
    case "approval_resolved":
      return { state: "running" };
    case "status":
      return { state: event.state };
    case "delta":
      return event.kind === "text" && event.text ? { kind: "delta", text: event.text.slice(-MAX_TEXT) } : null;
    case "assistant": {
      const text = event.blocks.flatMap((block) => block.kind === "text" ? [block.text] : []).join("\n");
      return text ? { kind: "message", text: text.slice(-MAX_TEXT) } : null;
    }
    default:
      return null;
  }
}

export class GlobalOffice {
  private socket: WebSocket | undefined;
  private connection: Connection | undefined;
  private status: GlobalOfficeState["connection"] = "offline";
  private error = "";
  private selfId = "";
  private room: GlobalOfficeRoom | null = null;
  private tutorialRoomId = "";
  private admin = false;
  private peers = new Map<string, GlobalOfficePeer>();
  private chats = new Map<string, GlobalOfficeChat>();
  private pending = new Map<string, Pending>();
  private taskId: string | null = null;
  private task: TaskSource | null = null;
  private agentStates = new Map<string, AgentState>();
  private sharedProjects = new Map<string, SharedProjectRoot>();
  private shareAttempt = 0;
  private revision = randomUUID();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private retry = 0;
  private followNext = true;

  constructor(private deps: {
    task(id: string): TaskSource | null;
    checkCheckout?(root: string, branch: string): Promise<void>;
    token(url: string, roomId?: string): string | null;
    saveToken(url: string, token: string, room?: GlobalOfficeRoom): void;
    rooms?(url: string): GlobalOfficeRoom[];
    emit(state: GlobalOfficeState): void;
  }) {}

  snapshot(): GlobalOfficeState {
    return {
      connection: this.status, error: this.error, selfId: this.selfId, room: this.room, tutorial: !!this.room && this.room.id === this.tutorialRoomId, admin: this.admin,
      peers: [...this.peers.values()], chats: Object.fromEntries(this.chats),
      taskId: this.taskId, projectName: this.task?.projectName ?? "", files: !!this.approvedRoot(), canShare: !!this.task?.root,
    };
  }

  async request(action: GlobalOfficeAction): Promise<GlobalOfficeState | GlobalOfficeRoom[] | GlobalOfficeFile | string | null> {
    switch (action.type) {
      case "state":
        return this.snapshot();
      case "rooms":
        return this.deps.rooms?.(officeEndpoint(action.url)) ?? [];
      case "join": {
        const url = officeEndpoint(action.url);
        const newMembership = Boolean(action.invite || action.roomName);
        if ((action.invite && action.roomName) || (newMembership && action.roomId)) throw new Error("Escolha como quer entrar na sala.");
        const enrolled = newMembership ? null : this.deps.token(url, action.roomId);
        if (!enrolled && !(newMembership && action.name)) throw new Error("Informe um convite e seu nome, ou crie uma sala.");
        if (action.taskId && !this.deps.task(action.taskId)) throw new Error("Essa tarefa já não está disponível.");
        this.stop();
        const token = enrolled ?? randomBytes(32).toString("hex");
        this.connection = { url, token, invite: action.invite, name: action.name, roomName: action.roomName };
        if (!enrolled) {
          try { this.deps.saveToken(url, token); } catch { /* A sessão atual continua em memória. */ }
        }
        if (action.taskId) this.selectTask(action.taskId);
        else {
          const active = [...this.agentStates].reverse().find(([, state]) => state === "running" || state === "approval");
          if (active && this.deps.task(active[0])) this.selectTask(active[0]);
        }
        this.connect();
        return this.snapshot();
      }
      case "leave":
        this.stop();
        this.notify();
        return this.snapshot();
      case "dismissTutorial":
        this.tutorialRoomId = "";
        this.notify();
        return this.snapshot();
      case "invite":
        return this.call({ type: "invite", id: randomUUID() });
      case "profile":
        this.requireOnline();
        this.send(action);
        return null;
      case "move":
        if (this.status === "online") this.send(action);
        return null;
      case "task":
        this.requireOnline();
        this.followNext = false;
        this.selectTask(action.taskId);
        return this.snapshot();
      case "share": {
        this.requireOnline();
        this.refreshTask();
        const task = this.task;
        if (!task?.root) throw new Error("A tarefa precisa ter uma pasta de trabalho antes de liberar arquivos.");
        const attempt = ++this.shareAttempt;
        if (action.enabled) {
          await this.deps.checkCheckout?.(task.root, task.branch ?? "");
          const approved = await authorizeSharedProject(task.root);
          this.refreshTask();
          if (this.task !== task || this.shareAttempt !== attempt || this.status !== "online") return this.snapshot();
          this.sharedProjects.set(task.projectId, approved);
        } else this.sharedProjects.delete(task.projectId);
        this.revision = randomUUID();
        this.publishActivity();
        this.notify();
        return this.snapshot();
      }
      case "file":
        return this.call({
          type: "fileRequest", id: randomUUID(), targetId: action.targetId,
          revision: action.revision, operation: action.operation, path: action.path,
        });
    }
  }

  onChat(taskId: string, event: ChatEvent) {
    const update = officeChatEvent(event);
    if (!update) return;
    if ("state" in update) {
      this.agentStates.delete(taskId);
      this.agentStates.set(taskId, update.state);
    }
    if (!this.connection) return;
    if (taskId === this.taskId) this.refreshTask();
    if (this.followNext && !this.taskId && "state" in update && update.state === "running" && this.deps.task(taskId)) {
      this.selectTask(taskId);
    }
    if (taskId !== this.taskId || !this.task) return;
    if ("state" in update) this.publishActivity(update.state);
    else this.send({ type: "chat", revision: this.revision, ...update });
  }

  stop() {
    const socket = this.socket;
    this.socket = undefined;
    this.connection = undefined;
    clearTimeout(this.joinTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.notifyTimer);
    this.notifyTimer = undefined;
    socket?.close();
    this.status = "offline";
    this.error = "";
    this.retry = 0;
    this.taskId = null;
    this.task = null;
    this.followNext = true;
    this.sharedProjects.clear();
    this.tutorialRoomId = "";
    this.shareAttempt++;
    this.dropPresence();
  }

  refreshTask() {
    if (!this.taskId) return;
    const task = this.deps.task(this.taskId);
    this.updateTask(task ? this.taskId : null, task);
  }

  private approvedRoot() {
    if (!this.task?.root) return undefined;
    const approved = this.sharedProjects.get(this.task.projectId);
    return approved?.requested === this.task.root ? approved : undefined;
  }

  private selectTask(id: string | null) {
    const task = id ? this.deps.task(id) : null;
    if (id && !task) throw new Error("Essa tarefa já não está disponível.");
    this.updateTask(id, task);
  }

  private updateTask(id: string | null, task: TaskSource | null) {
    if (this.taskId === id &&
        this.task?.root === task?.root && this.task?.branch === task?.branch &&
        this.task?.projectName === task?.projectName && this.task?.projectId === task?.projectId &&
        this.task?.provider === task?.provider) return;
    this.taskId = id;
    this.task = task;
    this.shareAttempt++;
    this.revision = randomUUID();
    this.publishActivity();
    this.notify();
  }

  private publishActivity(state = this.agentStates.get(this.taskId ?? "") ?? "idle") {
    this.send({
      type: "activity",
      activity: {
        project: this.task?.projectName ?? "", provider: this.task?.provider,
        state, files: !!this.approvedRoot(), revision: this.revision,
      },
    });
  }

  private notify() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      this.deps.emit(this.snapshot());
    }, 35);
  }

  private connect() {
    const connection = this.connection;
    if (!connection) return;
    this.status = this.retry ? "reconnecting" : "connecting";
    this.error = "";
    const socket = new WebSocket(connection.url);
    this.socket = socket;
    this.notify();
    this.joinTimer = setTimeout(() => {
      if (this.socket === socket) socket.close();
    }, 9000);
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      socket.send(JSON.stringify({
        type: "join", token: connection.token, invite: connection.invite, name: connection.name, roomName: connection.roomName,
      }));
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket || typeof event.data !== "string" || event.data.length > 2_097_152) return;
      try {
        const parsed = globalOfficeServerMessageSchema.safeParse(JSON.parse(event.data));
        if (parsed.success) this.receive(parsed.data, connection);
      } catch {
        // Uma mensagem inválida é descartada. O servidor pode continuar enviando eventos válidos.
      }
    });
    socket.addEventListener("close", (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      clearTimeout(this.joinTimer);
      this.dropPresence();
      if (event.code !== 1008 && ((!connection.invite && !connection.roomName) || this.retry < 3)) {
        this.status = "reconnecting";
        this.retry += 1;
        this.reconnectTimer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** (this.retry - 1), 15_000));
      } else {
        this.connection = undefined;
        this.status = "offline";
        this.error ||= event.reason || "Não foi possível conectar ao Escritório.";
      }
      this.notify();
    });
  }

  private dropPresence() {
    this.peers.clear();
    this.chats.clear();
    this.selfId = "";
    this.room = null;
    this.admin = false;
    for (const id of this.pending.keys()) this.settle(id, undefined, "A sessão do Escritório foi encerrada.");
  }

  private receive(message: GlobalOfficeServerMessage, connection: Connection) {
    if (message.type === "error") {
      if (message.id && this.pending.has(message.id)) this.settle(message.id, undefined, message.message);
      else {
        this.error = message.message;
        this.notify();
      }
      return;
    }
    if (message.type === "welcome") {
      clearTimeout(this.joinTimer);
      connection.token = message.token;
      delete connection.invite;
      delete connection.name;
      if (connection.roomName && message.admin) this.tutorialRoomId = message.room.id;
      delete connection.roomName;
      this.status = "online";
      this.error = "";
      this.retry = 0;
      this.selfId = message.selfId;
      this.room = message.room;
      this.admin = message.admin;
      this.peers = new Map(message.peers.map((peer) => [peer.id, peer]));
      try {
        this.deps.saveToken(connection.url, message.token, message.room);
      } catch {
        this.error = "A sessão não pôde ser guardada neste computador.";
      }
      this.refreshTask();
      this.publishActivity();
      this.notify();
      return;
    }
    if (this.status !== "online") return;

    switch (message.type) {
      case "peer":
        if (this.peers.get(message.peer.id)?.activity.revision !== message.peer.activity.revision) {
          this.chats.delete(message.peer.id);
        }
        this.peers.set(message.peer.id, message.peer);
        this.notify();
        break;
      case "left":
        this.peers.delete(message.peerId);
        this.chats.delete(message.peerId);
        this.notify();
        break;
      case "chat": {
        if (this.peers.get(message.peerId)?.activity.revision !== message.revision) break;
        const previous = this.chats.get(message.peerId) ?? { lines: [], draft: "" };
        this.chats.set(message.peerId, message.kind === "delta"
          ? { lines: previous.lines, draft: (previous.draft + message.text).slice(-MAX_TEXT) }
          : { lines: [...previous.lines.slice(-11), message.text], draft: "" });
        this.notify();
        break;
      }
      case "invite":
        this.settle(message.id, message.code);
        break;
      case "fileResult":
        this.settle(message.id, message.data, message.error ?? (message.data ? undefined : "Resposta de arquivo inválida."));
        break;
      case "fileRequest":
        void this.serveFile(message);
        break;
    }
  }

  private async serveFile(message: Extract<GlobalOfficeServerMessage, { type: "fileRequest" }>) {
    this.refreshTask();
    const socket = this.socket;
    const task = this.task;
    const approved = this.approvedRoot();
    const valid = () => socket === this.socket && this.status === "online" &&
      !!task && this.task === task && this.revision === message.revision && this.approvedRoot() === approved;
    if (!task?.root || !approved || !valid()) {
      this.send({ type: "fileResult", id: message.id, error: "Projeto indisponível." });
      return;
    }
    try {
      await this.deps.checkCheckout?.(task.root, task.branch ?? "");
      const data = await readSharedProject(approved, message.operation, message.path);
      await this.deps.checkCheckout?.(task.root, task.branch ?? "");
      this.refreshTask();
      if (valid()) this.send({ type: "fileResult", id: message.id, data });
    } catch {
      if (!valid()) return;
      this.send({ type: "fileResult", id: message.id, error: "Arquivo ou pasta indisponível para leitura." });
      try {
        await verifySharedProject(approved);
      } catch {
        if (valid()) {
          this.sharedProjects.delete(task.projectId);
          this.revision = randomUUID();
          this.publishActivity();
          this.notify();
        }
      }
    }
  }

  private requireOnline() {
    if (this.status !== "online") throw new Error("Entre no Escritório primeiro.");
  }

  private send(message: GlobalOfficeClientMessage) {
    if (this.status === "online" && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private call(message: Extract<GlobalOfficeClientMessage, { type: "fileRequest" | "invite" }>) {
    this.requireOnline();
    return new Promise<PendingValue>((resolve, reject) => {
      const timer = setTimeout(() => this.settle(message.id, undefined, "O Escritório não respondeu a tempo."), 10_000);
      this.pending.set(message.id, { resolve, reject, timer });
      this.send(message);
    });
  }

  private settle(id: string, value?: PendingValue, error?: string) {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (value === undefined || error) pending.reject(new Error(error ?? "Resposta inválida do Escritório."));
    else pending.resolve(value);
  }
}
