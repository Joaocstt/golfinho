import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ChatEffort, ChatEvent, ChatModelOption, ChatPermissionMode } from "../shared/contracts";
import { codexMcpArgs, codexSshMcpArgs, executablePath } from "./agents";
import { MEMORY_TOKEN_ENV } from "./memory";
import { SSH_TOKEN_ENV } from "./sshMcpTypes";
import { launchTarget } from "./shellCommand";
import { linuxArg, wslChild, wslTarget } from "./wsl";
import type { ChatBackend, ChatOptions } from "./chat";
import type { ChatImage } from "./chatImages";
// Versão do cliente informada ao app-server. Acompanha a versão do app em package.json.
const CLIENT_VERSION = "0.1.5";
type Json = Record<string, any>;
interface Waiting {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
}
interface Approval {
  requestId: number | string;
  method: string;
}
interface CatalogModel {
  model: string;
  displayName?: string;
  description?: string;
  hidden?: boolean;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
}
function codexAccess(mode: ChatPermissionMode | null | undefined) {
  if (mode === "plan") return { sandbox: "read-only", sandboxPolicy: { type: "readOnly", networkAccess: false }, approvalPolicy: "never" };
  if (mode === "bypassPermissions") return { sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" }, approvalPolicy: "never" };
  return { sandbox: "workspace-write", sandboxPolicy: { type: "workspaceWrite", networkAccess: false }, approvalPolicy: "on-request" };
}
const modelUnavailable = (message: string) => /model_not_found|model_not_in_accessible_catalog/.test(message);
type TurnInput = { text: string; images: ChatImage[] };
type TurnSettings = Pick<ChatOptions, "model" | "effort" | "permissionMode">;
// Uma conversa da Codex por tarefa, falando com `codex app-server` por JSON linha a linha.
// Os formatos seguem o schema gerado pela própria CLI (codex app-server generate-json-schema).
export class CodexChatSession implements ChatBackend {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<void> | null = null;
  private connecting: Promise<void> | null = null;
  private threadId: string | null = null;
  private nextId = 1;
  private calls = new Map<number, Waiting>();
  private pending = new Map<string, Approval>();
  private buffer = "";
  private turnActive = false;
  private turnId: string | null = null;
  private defaultModel: string | undefined;
  private models: CatalogModel[] = [];
  private rejectedModels = new Set<string>();
  private turnError: string | undefined;
  private currentTurn: { input: TurnInput; settings: TurnSettings; model?: string; receivedOutput: boolean } | undefined;
  private interrupted = false;
  private queue: TurnInput[] = [];
  private closed = false;
  constructor(
    private readonly cwd: string,
    private readonly executable: string,
    private readonly emit: (event: ChatEvent) => void,
    private readonly options: ChatOptions = {},
  ) {}
  // O modelo vai em cada turno, então a troca vale a partir da próxima mensagem, sem fechar a conversa.
  setModel(model: string | null) {
    this.options.model = model;
  }
  setEffort(effort: ChatEffort | null) {
    this.options.effort = effort;
  }
  setPermissionMode(mode: ChatPermissionMode) {
    this.options.permissionMode = mode;
  }
  async catalog(): Promise<ChatModelOption[]> {
    await this.connect();
    const options = this.models.map((entry) => ({
      value: entry.model,
      label: entry.displayName || entry.model,
      description: entry.description,
      recommended: entry.model === this.defaultModel,
      efforts: entry.supportedReasoningEfforts?.map((option) => option.reasoningEffort) ?? [],
    }));
    const recommended = options.find((entry) => entry.value === this.defaultModel);
    return [{ ...recommended, value: "", label: recommended ? `Padrão (${recommended.label})` : "Padrão" }, ...options];
  }
  send(text: string, images: ChatImage[] = [], wire: string = text) {
    this.emit({ type: "user", text, ...(images.length ? { images: images.map((image) => image.path) } : {}) });
    const entry = { text: wire, images };
    if (this.turnActive) this.queue.push(entry);
    else void this.runTurn(entry);
  }
  decide(id: string, behavior: "allow" | "deny", always: boolean) {
    const approval = this.pending.get(id);
    if (!approval) return;
    this.pending.delete(id);
    const decision =
      behavior === "deny" ? "decline" : always ? "acceptForSession" : "accept";
    this.write({ id: approval.requestId, result: { decision } });
    this.emit({ type: "approval_resolved", id, behavior });
  }
  // Compactação nativa do Codex: a conversa continua, com o histórico resumido pela própria CLI.
  async compact() {
    if (!this.threadId) throw new Error("Envie uma mensagem antes de compactar.");
    if (this.turnActive) throw new Error("Aguarde o turno terminar para compactar.");
    await this.request("thread/compact/start", { threadId: this.threadId });
    this.emit({ type: "status", state: "idle", message: "Contexto compactado." });
  }
  // Para o turno atual sem fechar a conversa. Sem o id do turno ainda, a interrupção sai
  // assim que o turn/start responder.
  interrupt() {
    if (!this.turnActive) return;
    this.interrupted = true;
    this.queue.length = 0;
    for (const id of [...this.pending.keys()]) this.decide(id, "deny", false);
    this.sendInterrupt();
  }
  private sendInterrupt() {
    if (this.threadId && this.turnId)
      void this.request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }).catch(() => undefined);
  }
  stop() {
    this.closed = true;
    for (const id of [...this.pending.keys()]) this.decide(id, "deny", false);
    for (const waiting of this.calls.values()) waiting.reject(new Error("Conversa encerrada."));
    this.calls.clear();
    this.queue.length = 0;
    this.child?.kill();
    this.child = null;
  }
  private async runTurn(input: TurnInput, settings: TurnSettings = {
    model: this.options.model,
    effort: this.options.effort,
    permissionMode: this.options.permissionMode,
  }) {
    const { text, images } = input;
    this.turnActive = true;
    this.turnError = undefined;
    this.emit({ type: "status", state: "running" });
    try {
      await this.start();
      if (this.closed) return;
      const model = settings.model ?? this.defaultModel;
      const turn = { input, settings, model, receivedOutput: false };
      this.currentTurn = turn;
      const options = this.models.find((entry) => entry.model === model);
      const requestedEffort = settings.effort;
      const effort = requestedEffort && (!options?.supportedReasoningEfforts ||
        options.supportedReasoningEfforts.some((entry) => entry.reasoningEffort === requestedEffort))
        ? requestedEffort : options?.defaultReasoningEffort;
      const { approvalPolicy, sandboxPolicy } = codexAccess(settings.permissionMode);
      const started = await this.request("turn/start", {
        threadId: this.threadId,
        cwd: this.workDir,
        model,
        effort,
        approvalPolicy,
        sandboxPolicy,
        // A Codex lê a imagem do disco pelo caminho; o texto vem depois, como no chat do Claude.
        input: [
          ...images.map((image) => ({ type: "localImage", path: this.wsl ? linuxArg(image.path) : image.path })),
          ...(text ? [{ type: "text", text }] : []),
        ],
      });
      if (this.currentTurn !== turn) return;
      this.turnId = started.turn?.id ?? null;
      if (this.interrupted) this.sendInterrupt();
    } catch (error) {
      const message = (error as Error).message;
      if (this.retryDefault(message)) return;
      this.turnActive = false;
      this.currentTurn = undefined;
      if (!this.closed) this.reportTurnError(message);
    }
  }
  private start(): Promise<void> {
    if (!this.starting) this.starting = this.startThread();
    return this.starting;
  }
  private connect(): Promise<void> {
    if (!this.connecting) this.connecting = this.launch();
    return this.connecting;
  }
  private retryDefault(message: string) {
    const turn = this.currentTurn;
    if (!turn || turn.settings.model || !turn.model || turn.receivedOutput || this.interrupted || this.closed || !modelUnavailable(message)) return false;
    this.rejectedModels.add(turn.model);
    const next = this.models.find((entry) => !this.rejectedModels.has(entry.model));
    if (!next) return false;
    this.defaultModel = next.model;
    void this.runTurn(turn.input, turn.settings);
    return true;
  }
  // Projeto no WSL: a Codex roda dentro da distro e recebe a pasta pelo caminho Linux.
  private get wsl() {
    return wslTarget(this.cwd);
  }
  private get workDir() {
    return this.wsl ? this.wsl.linux : this.cwd;
  }
  private async launch() {
    // A memória do projeto e a análise SSH entram como servidores MCP só desta conversa; os tokens vão pelo ambiente.
    const mcp = this.options.mcp;
    const sshMcp = this.options.sshMcp;
    const args = ["app-server", ...codexMcpArgs(mcp), ...codexSshMcpArgs(sshMcp)];
    const extraEnv: Record<string, string> = {
      ...(mcp ? { [MEMORY_TOKEN_ENV]: mcp.token } : {}),
      ...(sshMcp ? { [SSH_TOKEN_ENV]: sshMcp.token } : {}),
    };
    const extraKeys = Object.keys(extraEnv);
    const wsl = this.wsl;
    let child: ChildProcessWithoutNullStreams;
    if (wsl) {
      const env = extraKeys.length ? { ...process.env, ...extraEnv } : process.env;
      const target = wslChild(wsl, this.executable, args, env, extraKeys);
      child = spawn(target.file, target.args, { ...target.options, stdio: ["pipe", "pipe", "pipe"] });
    } else {
      const path = executablePath(this.executable);
      if (!path) throw new Error(`Executável não encontrado: ${this.executable}. Configure seu caminho em Configurações.`);
      const target = launchTarget(path, args);
      child = spawn(target.file, target.args, {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        ...(extraKeys.length ? { env: { ...process.env, ...extraEnv } } : {}),
      });
    }
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.read(chunk));
    child.stderr.resume();
    child.on("error", (error) => this.die(error.message));
    child.on("exit", (code) => {
      if (!this.closed) this.die(`A Codex encerrou (código ${code}).`);
    });
    await this.request("initialize", {
      clientInfo: { name: "golfinho", title: "Golfinho", version: CLIENT_VERSION },
    }, 8000);
    this.write({ method: "initialized" });
    // O padrão do catálogo da conta pode ser diferente do modelo no config.toml.
    // Se a CLI não oferece catálogo, mantém o fallback nativo dela.
    const seenCursors = new Set<string>();
    const models = new Map<string, CatalogModel>();
    let cursor: string | undefined;
    do {
      const page = await this.request("model/list", { limit: 100, cursor }, 3000).catch(() => null);
      if (!Array.isArray(page?.data)) break;
      for (const item of page.data as CatalogModel[]) {
        if (item && !item.hidden && typeof item.model === "string" && item.model) models.set(item.model, item);
      }
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
      if (!cursor || seenCursors.has(cursor)) break;
      seenCursors.add(cursor);
    } while (cursor);
    this.models = [...models.values()];
    this.defaultModel = (this.models.find((item) => item.isDefault) ?? this.models[0])?.model;
  }
  private async startThread() {
    await this.connect();
    // Com uma conversa salva, a thread é retomada; se ela não existir mais, abre outra.
    const { approvalPolicy, sandbox } = codexAccess(this.options.permissionMode);
    const params = { cwd: this.workDir, approvalPolicy, sandbox,
      model: this.options.model ?? this.defaultModel };
    let started: Json;
    if (this.options.resume) {
      try {
        started = await this.request("thread/resume", { threadId: this.options.resume, ...params });
      } catch {
        started = await this.request("thread/start", params);
      }
    } else started = await this.request("thread/start", params);
    this.threadId = started.thread.id;
    this.options.onSession?.(started.thread.id);
  }
  private die(message: string) {
    this.child = null;
    this.starting = null;
    this.connecting = null;
    this.turnActive = false;
    this.currentTurn = undefined;
    for (const waiting of this.calls.values()) waiting.reject(new Error(message));
    this.calls.clear();
    if (!this.closed) this.emit({ type: "status", state: "error", message });
  }
  private request(method: string, params: Json, timeoutMs?: number): Promise<Json> {
    const id = this.nextId++;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = new Promise<Json>((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      if (timeoutMs) timeout = setTimeout(() => {
        this.calls.delete(id);
        reject(new Error(`A Codex não respondeu a ${method}.`));
      }, timeoutMs);
      this.write({ id, method, params });
    });
    return timeoutMs ? result.finally(() => clearTimeout(timeout)) : result;
  }
  private reportTurnError(raw: string) {
    const message = modelUnavailable(raw)
      ? "O modelo escolhido não está disponível para esta conta. Selecione Padrão ou outro modelo no seletor do Chat."
      : raw;
    if (message === this.turnError) return;
    this.turnError = message;
    this.emit({ type: "status", state: "error", message });
  }
  private write(message: Json) {
    this.child?.stdin.write(JSON.stringify(message) + "\n");
  }
  private read(chunk: string) {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      let message: Json;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.dispatch(message);
    }
  }
  private dispatch(message: Json) {
    if (message.method !== undefined && message.id !== undefined) this.serverRequest(message.id, message.method, message.params ?? {});
    else if (message.method !== undefined) this.notification(message.method, message.params ?? {});
    else if (message.id !== undefined) {
      const waiting = this.calls.get(message.id);
      if (!waiting) return;
      this.calls.delete(message.id);
      if (message.error) waiting.reject(new Error(message.error.message ?? "Erro da Codex."));
      else waiting.resolve(message.result ?? {});
    }
  }
  private serverRequest(requestId: number | string, method: string, params: Json) {
    if (this.currentTurn) this.currentTurn.receivedOutput = true;
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      const id = randomUUID();
      const isCommand = method === "item/commandExecution/requestApproval";
      this.pending.set(id, { requestId, method });
      this.emit({
        type: "approval",
        id,
        toolName: isCommand ? "Comando" : "Alterar arquivos",
        summary: isCommand
          ? String(params.command ?? "")
          : [params.grantRoot, params.reason].filter(Boolean).join(" — ") || "Alterações de arquivos",
        canAlwaysAllow: true,
      });
      return;
    }
    // Outros pedidos (permissões, perguntas, elicitação) não têm tela no chat ainda: recusa para
    // o turno não ficar esperando uma resposta que ninguém vai dar.
    this.write({ id: requestId, error: { code: -32601, message: "Pedido não suportado pelo chat do Golfinho." } });
    this.emit({ type: "status", state: "error", message: `A Codex pediu algo que o chat ainda não cobre (${method}).` });
  }
  private notification(method: string, params: Json) {
    if (method === "thread/tokenUsage/updated") {
      const usage = params.tokenUsage ?? {};
      this.emit({
        type: "context",
        used: Number(usage.last?.inputTokens ?? 0),
        limit: typeof usage.modelContextWindow === "number" ? usage.modelContextWindow : null,
      });
      return;
    }
    if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
      if (this.currentTurn) this.currentTurn.receivedOutput = true;
      this.emit({ type: "delta", kind: "text", text: params.delta });
    } else if (method === "item/reasoning/summaryTextDelta" && typeof params.delta === "string") {
      if (this.currentTurn) this.currentTurn.receivedOutput = true;
      this.emit({ type: "delta", kind: "thinking", text: params.delta });
    } else if (method === "item/started") {
      const item = params.item ?? {};
      if (this.currentTurn && item.type !== "userMessage") this.currentTurn.receivedOutput = true;
      if (item.type === "commandExecution") {
        const id = typeof item.id === "string" && item.id ? item.id : undefined;
        this.emit({ type: "assistant", blocks: [{ kind: "tool", ...(id ? { id } : {}), name: "Comando", summary: String(item.command ?? "") }] });
      }
    } else if (method === "item/completed") {
      const item = params.item ?? {};
      if (this.currentTurn && item.type !== "userMessage") this.currentTurn.receivedOutput = true;
      if (item.type === "agentMessage" && item.text)
        this.emit({ type: "assistant", blocks: [{ kind: "text", text: String(item.text) }] });
      else if (item.type === "commandExecution") {
        const toolUseId = typeof item.id === "string" && item.id ? item.id : undefined;
        this.emit({
          type: "tool_result",
          ...(toolUseId ? { toolUseId } : {}),
          text: String(item.aggregatedOutput ?? ""),
          isError: typeof item.exitCode === "number" && item.exitCode !== 0,
        });
      }
      else if (item.type === "fileChange") {
        const paths = Array.isArray(item.changes)
          ? item.changes.map((change: Json) => String(change.path ?? "")).filter(Boolean).join(", ")
          : "";
        this.emit({ type: "assistant", blocks: [{ kind: "tool", name: "Alterar arquivos", summary: paths || "arquivos" }] });
      }
    } else if (method === "turn/completed") {
      this.turnActive = false;
      this.turnId = null;
      const status = params.turn?.status;
      if (this.interrupted || status === "interrupted") {
        this.currentTurn = undefined;
        this.interrupted = false;
        this.queue.length = 0;
        this.emit({ type: "status", state: "idle", message: "Interrompido." });
        return;
      }
      if (status === "failed") {
        const message = params.turn?.error?.message ?? "O turno falhou.";
        if (this.retryDefault(message)) return;
        this.currentTurn = undefined;
        this.reportTurnError(message);
        this.queue.length = 0;
        return;
      }
      this.currentTurn = undefined;
      const next = this.queue.shift();
      if (next !== undefined) void this.runTurn(next);
      else this.emit({ type: "status", state: "idle" });
    } else if (method === "error") {
      const message = String(params.error?.message ?? params.message ?? "Erro da Codex.");
      if (!params.willRetry && !(modelUnavailable(message) && this.currentTurn && !this.currentTurn.settings.model && !this.currentTurn.receivedOutput))
        this.reportTurnError(message);
    }
  }
}

const modelCatalogs = new Map<string, { expires: number; result: Promise<ChatModelOption[]> }>();
export function clearCodexModelCatalogs() {
  modelCatalogs.clear();
}
export function codexModels(cwd: string, executable: string, refresh = false): Promise<ChatModelOption[]> {
  const key = JSON.stringify([cwd, executable]);
  const existing = modelCatalogs.get(key);
  if (!refresh && existing && existing.expires > Date.now()) return existing.result;
  for (const [oldKey, entry] of modelCatalogs) if (entry.expires <= Date.now()) modelCatalogs.delete(oldKey);
  const probe = new CodexChatSession(cwd, executable, () => {});
  const result = probe.catalog().catch(() => []).finally(() => probe.stop());
  modelCatalogs.set(key, { expires: Date.now() + 60_000, result });
  return result;
}
