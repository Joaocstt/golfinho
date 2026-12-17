import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { ChatBlock, ChatEvent, ChatModelOption, ChatQuestion } from "../shared/contracts";
import { executablePath } from "./agents";
import type { ChatBackend, ChatOptions } from "./chat";
import type { ChatImage } from "./chatImages";
import { launchTarget } from "./shellCommand";
import { wslChild, wslTarget } from "./wsl";

type Json = Record<string, unknown>;
type RequestId = number | string;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const str = (value: unknown) => typeof value === "string" ? value : "";
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object) : [];
const CONNECT_TIMEOUT = 30_000;
const serialize = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value ?? "");

function target(cwd: string, executable: string, args: string[]) {
  const wsl = wslTarget(cwd);
  if (wsl) return wslChild(wsl, executable, args, process.env, []);
  const path = executablePath(executable);
  if (!path) throw new Error("OpenCode não encontrado. Confira o executável em Configurações → Agentes.");
  return { ...launchTarget(path, args), options: { cwd, windowsHide: true } };
}

function start(cwd: string, executable: string) {
  const launch = target(cwd, executable, ["acp"]);
  return spawn(launch.file, launch.args, { ...launch.options, stdio: "pipe" });
}

class AcpError extends Error {
  constructor(message: string, readonly code: unknown) { super(message); }
}
class ResumeError extends Error {}

class AcpConnection {
  private sequence = 0;
  private ended = false;
  private stderr = "";
  private pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();

  constructor(private child: ChildProcessWithoutNullStreams, onMessage: (message: Json) => void) {
    const fail = (error: Error) => {
      this.ended = true;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-2000);
    });
    this.child.once("error", fail);
    this.child.stdin.on("error", fail);
    this.child.once("close", (code) => fail(new Error(this.stderr.trim() || `OpenCode encerrou com código ${code}.`)));
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      let message: Json;
      try { message = object(JSON.parse(line)); } catch { return; }
      if (this.ended) return;
      const id = message.id;
      if (typeof id === "number" && !message.method) {
        const request = this.pending.get(id);
        if (!request) return;
        this.pending.delete(id);
        const error = object(message.error);
        if (message.error) {
          request.reject(new AcpError(error.code === -32000
            ? "Conecte um provedor no terminal com opencode auth login."
            : str(error.message) || "O OpenCode recusou a solicitação.", error.code));
        } else request.resolve(object(message.result));
      } else onMessage(message);
    });
  }

  get available() { return !this.ended && this.child.stdin.writable; }

  write(message: Json) {
    if (this.available) this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  request(method: string, params: Json, timeout = CONNECT_TIMEOUT): Promise<Json> {
    if (!this.available) return Promise.reject(new Error("A conexão com o OpenCode foi encerrada."));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`O OpenCode não respondeu a ${method}.`));
      }, timeout) : undefined;
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.write({ id, method, params });
    });
  }

  async initialize(clientCapabilities: Json = {}) {
    const result = await this.request("initialize", { protocolVersion: 1, clientCapabilities });
    if (result.protocolVersion !== 1) throw new Error("Versão ACP incompatível com o Golfinho.");
  }

  close() {
    this.ended = true;
    for (const request of this.pending.values()) request.reject(new Error("A conexão com o OpenCode foi encerrada."));
    this.pending.clear();
    this.child.stdin.end();
    this.child.kill();
  }
}

function sessionParams(cwd: string, options: ChatOptions = {}) {
  const mcpServers = [
    options.mcp && { name: "golfinho_memoria", url: options.mcp.url, token: options.mcp.token },
    options.sshMcp && { name: "golfinho_ssh", url: options.sshMcp.url, token: options.sshMcp.token },
  ].flatMap((server) => server ? [{
    name: server.name, type: "http", url: server.url,
    headers: [{ name: "Authorization", value: `Bearer ${server.token}` }],
  }] : []);
  return { cwd: wslTarget(cwd)?.linux ?? cwd, mcpServers };
}

export async function createOpenCodeTerminalSession(cwd: string, executable: string): Promise<string> {
  const connection = new AcpConnection(start(cwd, executable), () => undefined);
  try {
    await connection.initialize();
    const created = await connection.request("session/new", sessionParams(cwd));
    const id = str(created.sessionId);
    if (!id) throw new Error("O OpenCode não informou o identificador da sessão do terminal.");
    return id;
  } finally {
    connection.close();
  }
}

export async function openCodeModels(cwd: string, executable: string, refresh = false): Promise<ChatModelOption[]> {
  const launch = target(cwd, executable, refresh ? ["models", "--refresh"] : ["models"]);
  const output = await new Promise<string>((resolve, reject) => {
    execFile(launch.file, launch.args, { ...launch.options, timeout: CONNECT_TIMEOUT }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
  const models = [...new Set(output.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[^/\s]+\/\S+$/.test(line)))];
  return [{ value: "", label: "Padrão do OpenCode" }, ...models.map((value) => ({ value, label: value }))];
}

type FormField = {
  question: ChatQuestion;
  values: { label: string; value: string }[];
  customKey?: string;
};

function formFields(input: unknown): FormField[] {
  const schema = object(input);
  if (schema.type !== "object") return [];
  const properties = object(schema.properties);
  const required: unknown[] = Array.isArray(schema.required) ? schema.required : [];
  const fields: FormField[] = [];
  const used = new Set<string>();
  for (const [key, value] of Object.entries(properties)) {
    if (key.endsWith("_custom") && Object.hasOwn(properties, key.slice(0, -7))) continue;
    const field = object(value);
    const multiSelect = field.type === "array";
    const source = multiSelect ? object(field.items) : field;
    const choices = list(source.oneOf ?? source.anyOf);
    const values = choices.length
      ? choices.flatMap((choice) => typeof choice.const === "string" ? [{ value: choice.const, label: str(choice.title) || choice.const }] : [])
      : Array.isArray(source.enum)
        ? source.enum.flatMap((value) => typeof value === "string" ? [{ value, label: value }] : [])
        : [];
    const companion = key + "_custom";
    const customKey = object(properties[companion]).type === "string" ? companion
      : field.type === "string" && !values.length ? key : undefined;
    if (!values.length && !customKey) return [];
    if (customKey) used.add(customKey);
    used.add(key);
    fields.push({
      question: {
        id: key, question: str(field.title) || str(field.description) || key,
        header: "", options: values.map(({ label }) => ({ label })),
        multiSelect, allowCustom: Boolean(customKey), required: required.includes(key),
      },
      values,
      customKey,
    });
  }
  return required.every((key) => typeof key === "string" && used.has(key)) ? fields : [];
}

type Entry = { text: string; images: ChatImage[] };
type Approval = { requestId: RequestId; options: Json[] };
export class OpenCodeChatSession implements ChatBackend {
  private connection?: AcpConnection;
  private sessionId = "";
  private model = "";
  private initialModel = "";
  private configModel = "";
  private active = false;
  private failedEntry?: Entry;
  private forms = new Map<string, { requestId: RequestId; fields: FormField[] }>();
  private cancelled = false;
  private closed = false;
  private ready = false;
  private queue: Entry[] = [];
  private approvals = new Map<string, Approval>();
  private tools = new Map<string, string>();
  private blocks: Extract<ChatBlock, { kind: "text" | "thinking" }>[] = [];

  constructor(
    private readonly cwd: string,
    private readonly executable: string,
    private readonly emit: (event: ChatEvent) => void,
    private readonly options: ChatOptions = {},
    private readonly launch = start,
  ) {}

  setModel(model: string | null) { this.options.model = model; }

  send(text: string, images: ChatImage[] = [], wire = text) {
    if (this.closed) return;
    this.emit({ type: "user", text, ...(images.length ? { images: images.map((image) => image.path) } : {}) });
    this.queue.push({ text: wire, images });
    if (!this.active && !this.failedEntry) void this.drain();
  }

  recover(mode: "retry" | "new"): boolean {
    // Ignora cliques repetidos durante a recuperação.
    if (this.active) return true;
    if (!this.failedEntry) return false;
    if (mode === "new") this.options.resume = null;
    this.queue.unshift(this.failedEntry);
    this.failedEntry = undefined;
    void this.drain();
    return true;
  }

  answer(id: string, answers: Record<string, string>) {
    const form = this.forms.get(id);
    if (!form) return;
    const content: Json = Object.create(null);
    const shown: Record<string, string> = Object.create(null);
    for (const field of form.fields) {
      const key = field.question.id!;
      const selection = JSON.parse(answers[key] ?? "{}");
      const picked = Array.isArray(selection?.picked) ? selection.picked : [];
      const values = field.values.filter((value) => picked.includes(value.label)).map((value) => value.value);
      const other = str(selection?.other).trim();
      if ((other && !field.customKey) || (!field.question.multiSelect && values.length > 1)
        || (field.question.required && !values.length && !other)) throw new Error("Selecione uma resposta válida.");
      if (values.length && (field.question.multiSelect || !other)) content[key] = field.question.multiSelect ? values : values[0];
      if (other && field.customKey) content[field.customKey] = other;
      shown[key] = [...field.values.filter((value) => picked.includes(value.label)).map((value) => value.label), other].filter(Boolean).join(", ");
    }
    this.finishForm(id, "accept", content, shown);
  }

  private finishForm(id: string, action: "accept" | "decline" | "cancel", content?: Json, answers?: Record<string, string>) {
    const form = this.forms.get(id);
    if (!form) return;
    this.forms.delete(id);
    this.connection?.write({ id: form.requestId, result: { action, ...(content ? { content } : {}) } });
    this.emit({ type: "approval_resolved", id, behavior: action === "accept" ? "allow" : "deny", ...(answers ? { answers } : {}) });
  }

  decide(id: string, behavior: "allow" | "deny", always: boolean) {
    const approval = this.approvals.get(id);
    if (!approval) {
      if (behavior === "deny") this.finishForm(id, "decline");
      return;
    }
    const kinds = behavior === "deny" ? ["reject_once"] : always ? ["allow_always", "allow_once"] : ["allow_once"];
    const option = kinds.map((kind) => approval.options.find((item) => item.kind === kind)).find(Boolean);
    this.resolveApproval(id, approval, str(option?.optionId));
  }

  private resolveApproval(id: string, approval: Approval, optionId = "") {
    this.approvals.delete(id);
    const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
    this.connection?.write({ id: approval.requestId, result: { outcome } });
    const allowed = approval.options.some((option) => option.optionId === optionId && /^allow_/.test(str(option.kind)));
    this.emit({ type: "approval_resolved", id, behavior: allowed ? "allow" : "deny" });
  }

  interrupt() {
    if (!this.active) return;
    this.cancelled = true;
    this.queue.length = 0;
    for (const id of this.forms.keys()) this.finishForm(id, "cancel");
    for (const [id, approval] of this.approvals) this.resolveApproval(id, approval);
    if (this.sessionId) this.connection?.write({ method: "session/cancel", params: { sessionId: this.sessionId } });
    if (!this.ready) this.disconnect();
  }

  stop() {
    this.closed = true;
    this.interrupt();
    this.disconnect();
  }

  private disconnect() {
    this.ready = false;
    this.connection?.close();
    this.connection = undefined;
    this.sessionId = "";
  }

  private async connect(): Promise<AcpConnection> {
    if (this.connection?.available && this.ready) return this.connection;
    this.disconnect();
    const connection = new AcpConnection(this.launch(this.cwd, this.executable), (message) => this.receive(message));
    this.connection = connection;
    await connection.initialize({ elicitation: { form: {} } });
    const params = sessionParams(this.cwd, this.options);
    const resume = this.options.resume;
    const session = await connection.request(resume ? "session/load" : "session/new", resume ? { ...params, sessionId: resume } : params)
      .catch((error: Error) => {
        if (resume && error instanceof AcpError && error.code !== -32000) throw new ResumeError(error.message);
        throw error;
      });
    this.sessionId = resume || str(session.sessionId);
    if (!this.sessionId) throw new Error("O OpenCode não informou a sessão do chat.");
    const config = list(session.configOptions).find((option) => option.category === "model" || option.id === "model");
    this.configModel = str(config?.id);
    this.model = this.initialModel = str(config?.currentValue) || str(object(session.models).currentModelId);
    this.options.resume = this.sessionId;
    if (!resume) this.options.onSession?.(this.sessionId);
    this.ready = true;
    return connection;
  }

  private async drain() {
    this.active = true;
    while (!this.closed && this.queue.length) {
      const entry = this.queue.shift()!;
      this.cancelled = false;
      this.emit({ type: "status", state: "running" });
      let submitted = false;
      try {
        const connection = await this.connect();
        const model = this.options.model || this.initialModel;
        if (model && model !== this.model && !this.cancelled) {
          await connection.request(this.configModel ? "session/set_config_option" : "session/set_model", {
            sessionId: this.sessionId,
            ...(this.configModel ? { configId: this.configModel, value: model } : { modelId: model }),
          });
          this.model = model;
        }
        if (!this.cancelled) {
          submitted = true;
          await connection.request("session/prompt", {
            sessionId: this.sessionId,
            prompt: [
              ...(entry.text ? [{ type: "text", text: entry.text }] : []),
              ...entry.images.map((image) => ({ type: "image", data: image.base64, mimeType: image.mediaType })),
            ],
          }, 0);
        }
        this.flush();
        if (!this.closed) this.emit({ type: "status", state: "idle" });
      } catch (error) {
        this.flush();
        this.disconnect();
        if (!this.closed) {
          const auth = error instanceof AcpError && error.code === -32000;
          const recovery = error instanceof ResumeError ? "resume" : auth ? "auth" : !submitted ? "retry" : undefined;
          if (!this.cancelled && recovery) this.failedEntry = entry;
          this.emit(this.cancelled ? { type: "status", state: "idle" }
            : { type: "status", state: "error", message: (error as Error).message, ...(recovery ? { recovery } : {}) });
        }
      } finally {
        for (const [id, approval] of this.approvals) this.resolveApproval(id, approval);
        for (const id of this.forms.keys()) this.finishForm(id, "cancel");
        this.tools.clear();
      }
      if (this.failedEntry) break;
    }
    this.active = false;
  }

  private flush() {
    if (this.blocks.length && !this.closed) this.emit({ type: "assistant", blocks: this.blocks });
    this.blocks = [];
  }

  private receive(message: Json) {
    const params = object(message.params);
    const id = message.id;
    if (typeof id === "string" || typeof id === "number") {
      if (message.method === "elicitation/create") {
        if (params.mode !== "form") {
          this.connection?.write({ id, error: { code: -32602, message: "Modo de pergunta indisponível." } });
          return;
        }
        const fields = formFields(params.requestedSchema);
        if (!this.ready || !this.active || this.cancelled || !fields.length) {
          this.connection?.write({ id, result: { action: "cancel" } });
          return;
        }
        const key = randomUUID();
        this.forms.set(key, { requestId: id, fields });
        this.emit({ type: "approval", id: key, toolName: "OpenCode", summary: str(params.message),
          canAlwaysAllow: false, questions: fields.map((field) => field.question) });
        return;
      }
      if (message.method !== "session/request_permission") {
        this.connection?.write({ id, error: { code: -32601, message: "Método indisponível no Golfinho." } });
        return;
      }
      if (!this.ready || !this.active || this.cancelled) {
        this.connection?.write({ id, result: { outcome: { outcome: "cancelled" } } });
        return;
      }
      const tool = object(params.toolCall);
      const toolName = str(tool.title) || "Ferramenta do OpenCode";
      const summary = tool.rawInput == null ? toolName : serialize(tool.rawInput).slice(0, 1600);
      const options = list(params.options);
      const approval = randomUUID();
      this.approvals.set(approval, { requestId: id, options });
      this.emit({ type: "approval", id: approval, toolName, summary, canAlwaysAllow: options.some((option) => option.kind === "allow_always") });
      return;
    }
    // session/load reapresenta mensagens que o Golfinho já guardou.
    if (message.method !== "session/update" || !this.ready || !this.active || params.sessionId !== this.sessionId) return;
    this.update(object(params.update));
  }

  private update(update: Json) {
    const event = update.sessionUpdate;
    if (event === "agent_message_chunk" || event === "agent_thought_chunk") {
      const text = str(object(update.content).text);
      if (!text) return;
      const kind = event === "agent_message_chunk" ? "text" : "thinking";
      const last = this.blocks.at(-1);
      if (last?.kind === kind) last.text += text;
      else this.blocks.push({ kind, text });
      this.emit({ type: "delta", kind, text });
      return;
    }
    if (event === "usage_update" && typeof update.used === "number") {
      this.emit({ type: "context", used: update.used, limit: typeof update.size === "number" ? update.size : null });
      return;
    }
    if (event !== "tool_call" && event !== "tool_call_update") return;
    const id = str(update.toolCallId);
    if (!id) return;
    let toolUseId = this.tools.get(id);
    if (!toolUseId) {
      this.flush();
      toolUseId = randomUUID();
      this.tools.set(id, toolUseId);
      this.emit({ type: "assistant", blocks: [{
        kind: "tool", id: toolUseId, name: str(update.kind) || "OpenCode", summary: str(update.title),
        input: object(update.rawInput),
      }] });
    }
    if (update.status === "completed" || update.status === "failed") {
      const text = update.rawOutput == null ? list(update.content).map((part) => str(object(part.content).text)).filter(Boolean).join("\n") : serialize(update.rawOutput);
      this.flush();
      this.emit({ type: "tool_result", toolUseId, text, isError: update.status === "failed" });
    }
  }
}
