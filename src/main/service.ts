import { randomUUID } from "node:crypto";
import { HttpClient } from "./httpClient";
import { discoverHttpEndpoints } from "./httpEndpointDiscovery";
import type { Store } from "./store";
import type { GitService } from "./git";
import type { Coordinator } from "./coordinator";
import type { Logs } from "./logs";
import { agentInfo, invocation } from "./agents";
import { interactiveShell } from "./shellCommand";
import type { ChatManager } from "./chat";
import { claudeCommands, claudeModels } from "./chat";
import { clearCodexModelCatalogs, codexModels } from "./codexChat";
import type { ChatImage } from "./chatImages";
import { checkoutOf, requireCheckout } from "./checkout";
import type { Shells } from "./shells";
import { homedir } from "node:os";
import { realpath, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { linuxCommand, wslCommands, wslPath, wslTarget } from "./wsl";
import { findSubprojects, folderFingerprint, folderReview, isFolderProject, isFolderTask, workspaceMap, withWorkspace } from "./workspace";
import { remoteList, remoteRead, remoteRoots, remoteStat, remoteWrite, sshArgs, sshEnv } from "./ssh";
import { sshPromptNote, type SshMcpLink } from "./sshMcpTypes";
import type { Vault } from "./vault";
import { logoutCli, readQuota } from "./quota";
import { openCodeModels } from "./opencode";
import { buildHandoff, clip, withHandoff } from "./handoff";
import { prepareMemory, taskDigest, titleFrom, type MemoryLink } from "./memory";
import type { Office } from "./office";
import type { GlobalOffice } from "./globalOffice";
import { absolutePath, copyEntry, createEntry, deleteEntry, importEntries, moveEntry } from "./files";
import type {
  Request,
  Response,
  Review,
  ProviderQuota,
  Provider,
  WslAgents,
  Task,
} from "../shared/contracts";
import { CODEX_PERMISSION_MODES, effortLabel, isClaudeEffort, PERMISSION_LABELS } from "../shared/permissionModes";
// O chat cita arquivos pelo caminho absoluto; o leitor da árvore só aceita caminhos relativos.
// Fora da pasta o resultado começa com "..", e a leitura recusa.
async function insideRoot(root: string, path: string) {
  if (!isAbsolute(path)) return path.replace(/^\.\//, "");
  const rel = relative(root, path);
  if (!rel.startsWith("..")) return rel;
  return relative(await realpath(root), await realpath(path).catch(() => path));
}
const STATUS_LABELS: Partial<Record<Task["status"], string>> = {
  running: "em andamento",
  waiting: "em andamento",
  queued: "iniciando",
  review: "em revisão",
  completed: "concluída",
  failed: "com falha",
  interrupted: "interrompida",
  cancelled: "cancelada",
};
export class Service {
  private httpClient = new HttpClient();
  private httpDiscoveries = new Map<string, { projectId: string; control: AbortController }>();
  cancelHttpRequests() {
    this.httpClient.cancelAll();
    for (const discovery of this.httpDiscoveries.values()) discovery.control.abort();
  }
  constructor(
    private store: Store,
    private git: GitService,
    private coordinator: Coordinator,
    private logs: Logs,
    private changed: () => void,
    private chooseFolder: () => Promise<string | null>,
    private clipboard?: {
      read(): string | Promise<string>;
      write(text: string): void | Promise<void>;
      image?(): Promise<Buffer | null>;
      saveImage?(png: Buffer): Promise<string>;
      files?(): Promise<string[]>;
    },
    private shells?: Shells,
    private vault?: Vault,
    private chat?: ChatManager,
    private chatImages?: {
      pick(): Promise<string[]>;
      import(path: string): Promise<string>;
      verify(path: string): Promise<ChatImage>;
      dataUrl(path: string): Promise<string>;
    },
  ) {}
  private office: Office | null = null;
  private globalOffice?: GlobalOffice;
  useGlobalOffice(office: GlobalOffice) {
    this.globalOffice = office;
  }
  // Lixeira e gerenciador de arquivos do sistema, para o menu da árvore. Sem eles (testes),
  // excluir pede confirmação para apagar de vez e revelar avisa que não está disponível.
  private desktop: { trash?(path: string): Promise<void>; reveal?(path: string): void } = {};
  useDesktop(desktop: { trash?(path: string): Promise<void>; reveal?(path: string): void }) {
    this.desktop = desktop;
  }
  // Equipe do Escritório; sem ela, as ações do Escritório respondem que ele não está disponível.
  useOffice(office: Office | null) {
    this.office = office;
  }
  private officeOrThrow() {
    if (!this.office) throw new Error("O Escritório não está disponível.");
    return this.office;
  }
  private memoryLink: MemoryLink | null = null;
  // Servidor MCP da memória (o mesmo que o coordenador usa para o terminal).
  useMemory(link: MemoryLink | null) {
    this.memoryLink = link;
  }
  private sshMcpLink: SshMcpLink | null = null;
  // Servidor MCP de análise SSH (expõe apenas os servidores liberados pelo usuário).
  useSshMcp(link: SshMcpLink | null) {
    this.sshMcpLink = link;
  }
  sshPassword(connectionId: string): string | null {
    return this.passwordFor(connectionId);
  }
  private memoryOn() {
    return this.store.settings().memory?.enabled !== false;
  }
  private remembering = new Map<string, ReturnType<typeof setTimeout>>();
  // Atualiza o registro da tarefa na memória: chamado a cada resposta do chat e a cada fim de
  // execução no terminal. Rajadas de eventos viram uma única gravação.
  remember(taskId: string) {
    clearTimeout(this.remembering.get(taskId));
    this.remembering.set(
      taskId,
      setTimeout(() => {
        this.remembering.delete(taskId);
        let t: Task;
        try {
          t = this.store.task(taskId);
        } catch {
          return; // tarefa excluída nesse meio-tempo
        }
        void this.rememberTask(t).then(() => this.changed(), () => undefined);
      }, 1500),
    );
  }
  // Registro automático da tarefa: uma nota por tarefa, sempre atualizada. Uma falha aqui não
  // atrapalha o chat, o terminal nem a conclusão.
  private async rememberTask(t: Task) {
    try {
      // Dentro do try: um registro atrasado pode chegar com o app já fechando o banco.
      if (!this.memoryOn()) return;
      const history = this.chat?.history(t.id) ?? [];
      let files: string[] = [];
      try {
        files = (await this.reviewOf(t)).files.map((file) => file.path);
      } catch {
        // Sem diff legível, o registro segue com a conversa e os checks.
      }
      const checks = this.store.checks(t.id).map((check) => ({ command: check.command, status: check.status }));
      // Sem conversa e sem arquivos alterados, ainda não há nada a lembrar além do pedido.
      if (!history.some(({ event }) => event.type === "assistant") && !files.length) return;
      const status = STATUS_LABELS[t.status] ?? t.status;
      const first = this.store.saveTaskMemory(
        t,
        taskDigest({
          status,
          agent: agentInfo(this.store.settings()).find((a) => a.provider === t.provider)?.label ?? t.provider,
          title: t.title,
          prompt: t.prompt,
          history,
          files,
          checks,
        }),
      ).created;
      if (first) this.store.note(t.id, "Tarefa registrada na memória do projeto; o registro é atualizado a cada etapa.");
    } catch (error) {
      try {
        this.store.note(t.id, `Não foi possível registrar a tarefa na memória: ${(error as Error).message}`);
      } catch {
        // Banco já fechado: não há onde avisar.
      }
    }
  }
  private requireChatImages() {
    if (!this.chatImages) throw new Error("Imagens indisponíveis neste ambiente.");
    return this.chatImages;
  }
  private requireChat() {
    if (!this.chat) throw new Error("Chat indisponível neste ambiente.");
    return this.chat;
  }
  private passwordFor(connectionId: string): string | null {
    const body = this.store.secret(connectionId);
    if (body === null) return null;
    if (!this.vault) throw new Error("Cofre do sistema indisponível neste ambiente.");
    try {
      return this.vault.decrypt(body);
    } catch {
      throw new Error("Não foi possível ler a senha guardada. Guarde-a de novo no perfil.");
    }
  }
  private requireShells() {
    if (!this.shells) throw new Error("Terminal indisponível neste ambiente.");
    return this.shells;
  }
  private quotas = new Map<Provider, { at: number; value: ProviderQuota }>();
  private quotaRunning = new Map<Provider, Promise<ProviderQuota>>();
  // Cada leitura sobe um processo da CLI, então o resultado vale por um minuto e
  // pedidos simultâneos do mesmo fornecedor dividem a mesma chamada.
  private async quota(provider: Provider, refresh: boolean): Promise<ProviderQuota> {
    const known = this.quotas.get(provider);
    if (!refresh && known && Date.now() - known.at < 60_000) return known.value;
    const current = this.quotaRunning.get(provider);
    if (current) return current;
    const running = readQuota(provider, this.store.settings()).then((value) => {
      if (this.quotaRunning.get(provider) === running) this.quotas.set(provider, { at: Date.now(), value });
      return value;
    });
    this.quotaRunning.set(provider, running);
    try {
      return await running;
    } finally {
      if (this.quotaRunning.get(provider) === running) this.quotaRunning.delete(provider);
    }
  }
  // Mexer na árvore segue as regras de salvar arquivo: só na pasta da tarefa, com a branch
  // dela ativa e sem uma execução usando a pasta ao mesmo tempo.
  private editTree<T>(taskId: string, operation: (dir: string) => Promise<T>) {
    return this.coordinator.exclusive(taskId, async () => {
      const t = this.store.task(taskId);
      const dir = requireCheckout(t, this.store.project(t.projectId));
      await this.git.requireCurrent(dir, t.branch);
      return operation(dir);
    });
  }
  // Pasta da tarefa quando ela existe; antes disso, o projeto (somente leitura).
  private async treeRoot(taskId: string) {
    const t = this.store.task(taskId);
    const p = this.store.project(t.projectId);
    const checkout = checkoutOf(t, p);
    if (!checkout) return { root: p.path, kind: "project" as const };
    // Tarefa antiga, no checkout do projeto: só mostra os arquivos se a branch estiver ativa.
    if (!t.worktreePath) await this.git.requireCurrent(checkout, t.branch);
    return { root: checkout, kind: "task" as const };
  }
  // Pacote de handoff para o agente novo: prompt, conversa, arquivos alterados e checks.
  // Sem nada disso, devolve null e o agente novo começa só com o prompt da tarefa.
  private async handoffFor(t: Task, fromLabel: string): Promise<string | null> {
    const history = this.chat?.history(t.id) ?? [];
    let files: string[] = [];
    if (t.branchCreated) {
      try {
        files = (await this.reviewOf(t)).files.map((file) => file.path);
      } catch {
        // Sem pasta ou branch legível, o pacote segue só com a conversa e os checks.
      }
    }
    const checks = this.store.checks(t.id).map((check) => ({ command: check.command, status: check.status }));
    return buildHandoff({ prompt: t.prompt, fromLabel, history, files, checks });
  }
  // Diff da tarefa contra o commit de base, mais sobreposição com as outras tarefas do
  // projeto. Só lê; quem chama decide se precisa do bloqueio.
  private async reviewOf(t: Task): Promise<Review> {
    if (!t.branchCreated) throw new Error("Branch ainda não criada.");
    const p = this.store.project(t.projectId);
    const dir = requireCheckout(t, p);
    if (isFolderTask(t)) return folderReview(this.git, dir, t.folderBases ?? {});
    const review = await this.git.review(dir, t.branch, t.baseCommit ?? t.base);
    for (const other of this.store
      .tasks()
      .filter(
        (o) =>
          o.id !== t.id && o.projectId === t.projectId && o.branchCreated && !isFolderTask(o) && o.status !== "completed",
      )) {
      try {
        const result = await this.git.review(p.path, other.branch, other.baseCommit ?? other.base);
        const paths = result.files
          .map((f) => f.path)
          .filter((path) => review.files.some((f) => f.path === path));
        if (paths.length) review.overlaps.push({ taskId: other.id, title: other.title, paths });
      } catch {
        review.overlaps.push({
          taskId: other.id,
          title: other.title,
          paths: ["Comparação indisponível; verifique esta branch antes de integrar."],
        });
      }
    }
    return review;
  }
  private connection(id: string) {
    const connection = this.store.settings().ssh.find((c) => c.id === id);
    if (!connection) throw new Error("Conexão não encontrada. Ela pode ter sido removida.");
    return connection;
  }
  // Shell padrão ou agente sem prompt, na pasta indicada.
  private openSession(
    shells: Shells,
    taskId: string,
    dir: string,
    provider?: Provider,
    prompt?: string,
  ) {
    if (!provider) {
      const shell = interactiveShell();
      return shells.open(taskId, dir, shell.file, shell.args);
    }
    const settings = this.store.settings();
    const info = agentInfo(settings).find((a) => a.provider === provider);
    if (!info?.available)
      throw new Error(
        `${info?.label ?? provider} não está instalado. Configure o caminho em Configurações.`,
      );
    return shells.open(
      taskId,
      dir,
      info.executable,
      invocation(provider, dir, prompt ?? "").args,
    );
  }
  async request(r: Request): Promise<Response> {
    switch (r.action) {
      case "httpSend": {
        this.store.project(r.input.projectId);
        const result = await this.httpClient.send(r.input);
        // Persist only metadata: no authentication, headers, query secrets or request/response bodies.
        const url = new URL(r.input.url);
        url.search = "";
        url.hash = "";
        this.store.addHttpHistory({ id: r.input.id, projectId: r.input.projectId,
          method: r.input.method, url: url.href, status: result.status,
          durationMs: result.durationMs, createdAt: new Date().toISOString() });
        return result;
      }
      case "httpCancel": this.httpClient.cancel(r.id); return null;
      case "httpHistory": this.store.project(r.projectId); return this.store.httpHistory(r.projectId);
      case "httpHistoryClear": this.store.project(r.projectId); this.store.clearHttpHistory(r.projectId); return null;
      case "httpDiscoveredCollection":
        this.store.project(r.projectId);
        return this.store.httpDiscoveredCollection(r.projectId);
      case "httpDiscoverEndpoints": {
        const project = this.store.project(r.projectId);
        if (this.httpDiscoveries.has(r.id) || [...this.httpDiscoveries.values()].some((item) => item.projectId === project.id))
          throw new Error("Já existe uma análise em andamento para este projeto.");
        const control = new AbortController();
        this.httpDiscoveries.set(r.id, { projectId: project.id, control });
        const timeout = AbortSignal.timeout(180_000);
        const signal = AbortSignal.any([control.signal, timeout]);
        try {
          const discovery = await discoverHttpEndpoints(project.path, this.store.settings().executables.codex, signal);
          signal.throwIfAborted();
          if (!discovery.endpoints.length) return null;
          const collection = { name: `Rotas · ${project.name}`, updatedAt: new Date().toISOString(), ...discovery };
          this.store.saveHttpDiscoveredCollection(project.id, collection);
          return collection;
        } catch (error) {
          if (control.signal.aborted) throw new Error("Análise cancelada.");
          if (timeout.aborted) throw new Error("O Codex não concluiu a análise em 3 minutos. A coleção anterior foi preservada.");
          throw error;
        } finally {
          this.httpDiscoveries.delete(r.id);
        }
      }
      case "httpCancelDiscovery": this.httpDiscoveries.get(r.id)?.control.abort(); return null;
      case "readClipboard": {
        if (!this.clipboard) throw new Error("Clipboard indisponível neste ambiente.");
        const text = await this.clipboard.read(); if (Buffer.byteLength(text,"utf8") > 65536) throw new Error("Texto a colar excede 64 KiB. Cole em partes menores."); return text;
      }
      case "pasteImage": {
        const png = await this.clipboard?.image?.();
        if (!png || !this.clipboard?.saveImage) return null;
        if (png.length > 10 * 1024 * 1024) throw new Error("Imagem excede 10 MiB.");
        return this.clipboard.saveImage(png);
      }
      case "writeClipboard": {
        if (!this.clipboard) throw new Error("Clipboard indisponível neste ambiente.");
        if (Buffer.byteLength(r.text,"utf8") > 2*1024*1024) throw new Error("Seleção excede 2 MiB."); await this.clipboard.write(r.text); return null;
      }
      case "globalOffice":
        if (!this.globalOffice) throw new Error("O Escritório Global não está disponível.");
        return this.globalOffice.request(r.input);
      case "officeState":
        return this.officeOrThrow().state(r.projectId);
      case "officeRead":
        return this.officeOrThrow().markRead(r.projectId);
      case "officeDecide":
        return this.officeOrThrow().decidePermission(r.projectId, r.jobId, r.behavior, r.always ?? false);
      case "officeMeeting":
        return this.officeOrThrow().meeting(r.projectId, r.agentIds, r.text);
      case "officeCancel":
        return this.officeOrThrow().cancel(r.projectId, r.jobId);
      case "officeRetry":
        return this.officeOrThrow().retry(r.projectId, r.jobId);
      case "officeImplement":
        return this.officeOrThrow().implement(r.projectId, r.jobId, r.branch);
      case "officeCommit":
        return this.officeOrThrow().commitJob(r.projectId, r.jobId);
      case "officeSaveLayout":
        return this.officeOrThrow().saveLayout(r.projectId, r.layout);
      case "officeAsk":
        return this.officeOrThrow().ask(r.projectId, r.agentId, r.text);
      case "snapshot": {
        const projects = this.store.projects();
        // Branch atual da pasta de cada projeto, para a lateral mostrar qual tarefa está ativa.
        const active = await Promise.all(
          projects.map(async (p) => [p.id, await this.git.current(p.path).catch(() => "")] as const),
        );
        return {
          projects,
          activeBranches: Object.fromEntries(active),
          tasks: this.store.tasks().map(task => ({ ...task, terminalReady: this.coordinator.ready(task.id) })),
          settings: this.store.settings(),
          agents: agentInfo(this.store.settings()),
          sshPasswords: this.store.sshSecretIds(),
        };
      }
      case "addProject": {
        const path = r.path ?? (await this.chooseFolder());
        if (!path) return null;
        // Pasta que não é repositório vira projeto "pasta": pode ser o começo de um projeto
        // ou um workspace com vários projetos dentro, alguns com Git.
        const p = await this.git.inspect(path).catch(async () => {
          const root = await realpath(path);
          return { path: root, name: basename(root), remotes: [] as string[], kind: "folder" as const };
        });
        const project = this.store.addProject({ ...p, id: randomUUID() });
        this.changed();
        return project;
      }
      case "wslAgents": {
        // Projeto no WSL: quais CLIs existem dentro da distro, pelo mesmo nome que o app vai chamar.
        const where = wslTarget(this.store.project(r.projectId).path);
        if (!where) return null;
        const executables = this.store.settings().executables;
        const names = Object.fromEntries(
          (Object.keys(executables) as Provider[]).map((p) => [p, linuxCommand(executables[p] ?? p)]),
        ) as Record<Provider, string>;
        const found = await wslCommands(where.distro, Object.values(names));
        return {
          distro: where.distro,
          available: Object.fromEntries(Object.entries(names).map(([p, name]) => [p, found.has(name)])),
        } satisfies WslAgents;
      }
      case "initGit": {
        // Começar a versionar uma pasta: vira um projeto Git normal, com um primeiro commit.
        const project = this.store.project(r.projectId);
        if (!isFolderProject(project)) throw new Error("Este projeto já é um repositório Git.");
        if ((await findSubprojects(project.path)).some((s) => s.git))
          throw new Error(
            "Esta pasta tem projetos com Git dentro. Iniciar um repositório aqui misturaria os dois; ela continua como pasta.",
          );
        if (this.store.tasks().some((t) => t.projectId === project.id && ["running", "waiting", "queued"].includes(t.status)))
          throw new Error("Espere as tarefas desta pasta terminarem antes de iniciar o Git.");
        await this.git.run(project.path, ["init"]);
        // Sem .gitignore, o primeiro commit levaria dependências e segredos junto.
        const ignore = join(project.path, ".gitignore");
        if (!(await stat(ignore).catch(() => null))) await writeFile(ignore, "node_modules/\n.env\n.DS_Store\n");
        await this.git.run(project.path, ["add", "-A"]);
        try {
          await this.git.run(project.path, ["commit", "--allow-empty", "-m", "Primeiro commit"]);
        } catch (e) {
          throw new Error(
            `O repositório foi criado, mas o primeiro commit falhou: ${(e as Error).message}\nConfigure seu nome e e-mail no Git (git config --global user.name / user.email) e tente de novo.`,
          );
        }
        const inspected = await this.git.inspect(project.path);
        this.store.updateProject({ ...project, ...inspected, kind: "git" });
        this.changed();
        return null;
      }
      case "removeProject": {
        const project = this.store.project(r.projectId);
        // Tarefas apontam para o projeto; remover o registro deixaria elas órfãs.
        if (this.store.tasks().some((t) => t.projectId === project.id))
          throw new Error("Este projeto ainda tem tarefas. Exclua as tarefas antes de removê-lo.");
        this.store.removeProject(project.id);
        this.changed();
        return null;
      }
      // Como a tarefa arquivada: só esconde, nada muda na pasta nem nas tarefas.
      case "archiveProject": {
        const project = this.store.project(r.projectId);
        if (
          r.archived &&
          this.store.tasks().some((t) => t.projectId === project.id && ["running", "waiting", "queued"].includes(t.status))
        )
          throw new Error("Este projeto tem tarefas em execução. Cancele antes de arquivar.");
        const updated = { ...project, archived: r.archived };
        this.store.updateProject(updated);
        this.changed();
        return updated;
      }
      case "quota":
        return this.quota(r.provider, r.refresh === true);
      case "cliLogout": {
        await logoutCli(r.provider, this.store.settings());
        this.quotas.delete(r.provider);
        this.quotaRunning.delete(r.provider);
        if (r.provider === "codex") clearCodexModelCatalogs();
        for (const task of this.store.tasks()) {
          if (task.provider === r.provider) this.chat?.stop(task.id);
        }
        this.changed();
        return this.quota(r.provider, true);
      }
      case "branches": {
        const project = this.store.project(r.projectId);
        if (isFolderProject(project)) return { current: "", branches: [] };
        return this.git.branches(project.path);
      }
      case "deleteInfo": {
        const t = this.store.task(r.taskId);
        const p = this.store.project(t.projectId);
        const busy = ["running", "waiting", "queued"].includes(t.status);
        const status = t.branchCreated && !isFolderTask(t)
          ? await this.git.branchStatus(p.path, t.branch, t.baseCommit ?? t.base, t.base)
          : { exists: false, active: false, ahead: 0, dirty: false, fallback: "" };
        // A política de bloqueio mora aqui; a janela só mostra o motivo.
        // Com pasta própria, alteração não commitada seria perdida ao remover a pasta,
        // então bloqueia. Tarefa antiga, no checkout do projeto, segue a regra de troca.
        const uncommitted = t.worktreePath ? await this.git.uncommitted(t.worktreePath) : 0;
        const blocked = busy
          ? "Esta tarefa está em execução. Cancele antes de excluir."
          : uncommitted > 0
            ? `A pasta desta tarefa tem ${uncommitted} alteração(ões) não commitada(s). Faça commit ou descarte antes de excluir.`
          : status.active && !status.fallback
            ? `A branch está ativa e a base "${t.base}" não existe mais localmente. Troque para outra branch no repositório antes de excluir.`
            : "";
        return {
          branch: t.branch,
          base: t.base,
          title: t.title,
          branchExists: status.exists,
          keepsBranch: Boolean(t.adoptedBranch),
          active: status.active,
          ahead: status.ahead,
          published: t.published,
          blocked,
        };
      }
      // Arquivar só esconde a tarefa: nada muda no git nem na pasta dela.
      case "archiveTask": {
        const t = this.store.task(r.taskId);
        if (r.archived && ["running", "waiting", "queued"].includes(t.status))
          throw new Error("Esta tarefa está em execução. Cancele antes de arquivar.");
        const result = this.store.setArchived(t.id, r.archived);
        this.changed();
        return result;
      }
      case "deleteTask":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          if (["running", "waiting", "queued"].includes(t.status))
            throw new Error("Esta tarefa está em execução ou na fila. Cancele antes de excluir.");
          const p = this.store.project(t.projectId);
          // A pasta sai antes da branch: git não apaga branch que ainda está aberta numa pasta.
          if (t.testCheckout)
            throw new Error("A pasta do projeto está em teste desta tarefa. Volte antes de excluir.");
          this.shells?.closeTask(t.id);
          if (t.worktreePath) await this.git.removeWorktree(p.path, t.worktreePath);
          // Branch que já existia é do usuário: a exclusão da tarefa só remove a pasta dela.
          if (t.branchCreated && !t.adoptedBranch && !isFolderTask(t)) await this.git.deleteBranch(p.path, t.branch, t.base);
          this.store.deleteTask(t.id);
          this.logs.remove(t.id);
          this.changed();
          return null;
        });
      case "createTask": {
        const p = this.store.project(r.input.projectId);
        if (isFolderProject(p)) {
          // Pasta: a tarefa roda direto nela, sem branch, base nem remoto.
          const t = this.store.createTask({ ...r.input, branch: "", base: "", remote: "", adopt: false });
          this.changed();
          return t;
        }
        if (!r.input.branch || !r.input.base) throw new Error("Escolha a branch e a base da tarefa.");
        const remotes = (await this.git.inspect(p.path)).remotes;
        // Repositório sem remoto (ex.: acabou de nascer no Golfinho): a tarefa funciona, só não publica.
        if (remotes.length ? !remotes.includes(r.input.remote) : r.input.remote !== "")
          throw new Error("Configure o remoto selecionado no repositório antes de criar a tarefa.");
        if (r.input.adopt) {
          // Branch existente: a base é o commit atual dela, então a revisão mostra só o que a tarefa
          // fizer. Ela roda na pasta do projeto; se a branch estiver aberta em outra pasta, recusa.
          await this.git.validateName(p.path, r.input.branch);
          const existing = await this.git.existingBranch(p.path, r.input.branch);
          if (!existing.exists) throw new Error(`A branch ${r.input.branch} não existe localmente.`);
          const inProject =
            existing.openIn === null ||
            (await realpath(existing.openIn)) === (await realpath(p.path));
          if (!inProject)
            throw new Error(
              `A branch ${r.input.branch} já está aberta em ${existing.openIn}. Escolha outra, ou feche essa pasta antes.`,
            );
          const t = this.store.createTask({ ...r.input, base: r.input.branch });
          this.store.update(
            t.id,
            { baseCommit: existing.sha, branchCreated: true },
            `Trabalho direto na branch existente ${r.input.branch}, a partir de ${existing.sha.slice(0, 7)}.`,
          );
          this.changed();
          return this.store.task(t.id);
        }
        await this.git.validateBranch(p.path, r.input.branch);
        await this.git.ref(p.path, r.input.base);
        const t = this.store.createTask(r.input);
        this.changed();
        return t;
      }
      case "queue":
        this.coordinator.queue(r.taskId);
        return null;
      case "cancel":
        this.coordinator.cancel(r.taskId);
        return null;
      case "endSession":
        this.coordinator.endSession(r.taskId);
        return null;
      case "testActivate": {
        const t = this.store.task(r.taskId);
        const p = this.store.project(t.projectId);
        if (!t.worktreePath) throw new Error("Esta tarefa ainda não tem pasta própria.");
        if (t.testCheckout) throw new Error("A pasta do projeto já está em teste desta tarefa.");
        if (["running", "waiting", "queued"].includes(t.status))
          throw new Error("Aguarde a tarefa terminar antes de testar a pasta do projeto.");
        if ((await this.git.uncommitted(p.path)) > 0)
          throw new Error(
            "A pasta do projeto tem alterações não commitadas. Guarde ou faça commit antes de testar.",
          );
        const before = await this.git.head(p.path);
        const target = await this.git.ref(t.worktreePath, "HEAD");
        await this.git.checkout(p.path, { sha: target });
        this.store.update(t.id, { testCheckout: before }, `Pasta do projeto em teste no código da tarefa (${target.slice(0, 7)}).`);
        this.changed();
        return null;
      }
      case "testRestore": {
        const t = this.store.task(r.taskId);
        const p = this.store.project(t.projectId);
        if (!t.testCheckout) throw new Error("A pasta do projeto não está em teste.");
        if ((await this.git.uncommitted(p.path)) > 0)
          throw new Error(
            "A pasta do projeto tem alterações feitas durante o teste. Guarde ou faça commit antes de voltar.",
          );
        const before = t.testCheckout;
        await this.git.checkout(p.path, before.branch ? { branch: before.branch } : { sha: before.sha });
        this.store.update(t.id, { testCheckout: null }, `Pasta do projeto voltou para ${before.branch || before.sha.slice(0, 7)}.`);
        this.changed();
        return null;
      }
      case "sshList": {
        const connection = this.connection(r.connectionId);
        return remoteList(connection, r.path, this.passwordFor(connection.id));
      }
      case "sshTerminal": {
        const shells = this.requireShells();
        const connection = this.connection(r.connectionId);
        // Com senha guardada, ela segue só para o askpass deste processo. Sem ela, o ssh
        // pergunta no terminal, como faria em qualquer shell.
        return shells.open(
          "",
          homedir(),
          "ssh",
          sshArgs(connection),
          sshEnv(this.passwordFor(connection.id)),
        );
      }
      case "sshRoots": {
        const connection = this.connection(r.connectionId);
        return remoteRoots(connection, this.passwordFor(connection.id));
      }
      case "sshStat": {
        const connection = this.connection(r.connectionId);
        return remoteStat(connection, r.path, this.passwordFor(connection.id));
      }
      case "sshWrite": {
        // Gravar em servidor exige o trabalho de confirmação já feito na interface; aqui,
        // a checagem de conflito e o backup são o que protege o arquivo.
        const connection = this.connection(r.connectionId);
        return remoteWrite(connection, r.path, r.content, r.expectedMtime, this.passwordFor(connection.id));
      }
      case "sshRead": {
        const connection = this.connection(r.connectionId);
        return remoteRead(connection, r.path, this.passwordFor(connection.id));
      }
      case "sshSavePassword": {
        this.connection(r.connectionId);
        if (!this.vault?.available())
          throw new Error(
            "O cofre do sistema não está disponível neste computador. A senha não foi guardada.",
          );
        this.store.setSecret(r.connectionId, this.vault.encrypt(r.password));
        this.changed();
        return null;
      }
      case "sshForgetPassword":
        this.store.deleteSecret(r.connectionId);
        this.changed();
        return null;
      case "uncommitted": {
        if (isFolderProject(this.store.project(this.store.task(r.taskId).projectId))) return 0;
        const { root } = await this.treeRoot(r.taskId);
        return this.git.uncommitted(root);
      }
      case "input":
        this.coordinator.input(r.taskId, r.data);
        return null;
      case "resize":
        this.coordinator.resize(r.taskId, r.cols, r.rows);
        return null;
      case "terminal":
        this.store.task(r.taskId);
        return this.logs.replay(r.taskId);
      case "events":
        return this.store.events(r.taskId);
      case "checks":
        return this.store.checks(r.taskId);
      case "summary":
        this.store.update(r.taskId, { reviewSummary: r.summary }, "Resumo da revisão atualizado.");
        this.changed();
        return null;
      case "memoryList":
        return this.store.memories(r.projectId, { query: r.query, kind: r.kind, archived: r.archived });
      case "memorySave": {
        const m = this.store.saveMemory(r.memory);
        this.changed();
        return m;
      }
      case "memoryDelete":
        this.store.deleteMemory(r.id);
        this.changed();
        return null;
      case "memoryFromChat": {
        const t = this.store.task(r.taskId);
        const m = this.store.saveMemory(
          {
            projectId: t.projectId,
            kind: "contexto",
            title: titleFrom(r.text),
            content: clip(r.text.trim(), 8000),
            pinned: false,
            archived: false,
          },
          { origin: "usuario", source: { taskId: t.id, title: t.title } },
        );
        this.changed();
        return m;
      }
      case "settings": {
        // Perfil removido leva a senha guardada junto.
        const kept = new Set(r.settings.ssh.map((c) => c.id));
        for (const id of this.store.sshSecretIds()) if (!kept.has(id)) this.store.deleteSecret(id);
        this.store.saveSettings(r.settings);
        this.changed();
        this.coordinator.pump();
        return null;
      }
      case "runCheck":
        await this.coordinator.runCheck(r.taskId, r.command);
        return null;
      case "retryStart": {
        this.store.task(r.taskId);
        this.coordinator.kick();
        return null;
      }
      case "stashPending":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          if (t.status !== "queued")
            throw new Error("Só é possível guardar alterações de uma tarefa esperando a pasta do projeto.");
          const p = this.store.project(t.projectId);
          if ((await this.git.run(p.path, ["status", "--porcelain=v1", "-z"])).length === 0) {
            this.coordinator.kick();
            return null;
          }
          await this.git.run(p.path, ["stash", "push", "--include-untracked", "-m", `golfinho: antes de ${t.branch}`]);
          this.store.note(
            t.id,
            "Alterações da pasta do projeto guardadas em git stash. Para recuperar: git stash pop.",
          );
          this.coordinator.kick();
          this.changed();
          return null;
        });
      case "activate":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          if (!t.branchCreated) throw new Error("Inicie a tarefa antes de selecionar sua branch.");
          if (t.worktreePath || isFolderTask(t))
            throw new Error("Esta tarefa tem pasta própria. Não é preciso ativar a branch.");
          // A pasta é dividida: trocar a branch embaixo de um agente rodando estragaria o trabalho dele.
          const busy = this.store
            .tasks()
            .find(
              (o) =>
                o.id !== t.id &&
                o.projectId === t.projectId &&
                !o.worktreePath &&
                ["running", "waiting", "queued"].includes(o.status),
            );
          if (busy)
            throw new Error(`A tarefa "${busy.title}" está usando a pasta do projeto. Espere ela terminar para trocar a branch.`);
          const p = this.store.project(t.projectId);
          await this.git.prepare(p.path, t.branch, t.baseCommit ?? t.base, true);
          this.store.note(t.id, "Branch selecionada para edição/revisão.");
          this.changed();
          return null;
        });
      // Árvore e leitura não tomam o repositório: ver arquivos não pode esperar a CLI
      // terminar. Gravar continua exigindo o bloqueio (saveFile).
      case "tree": {
        const { root, kind } = await this.treeRoot(r.taskId);
        return { root: kind, ...(await this.git.list(root, r.path)) };
      }
      case "readTree": {
        const { root } = await this.treeRoot(r.taskId);
        return this.git.read(root, await insideRoot(root, r.path));
      }
      case "shellOpen": {
        const shells = this.requireShells();
        const { root, kind } = await this.treeRoot(r.taskId);
        // Shell só na pasta da própria tarefa: nunca no projeto, onde ele mexeria no seu repositório.
        if (kind !== "task")
          throw new Error("Inicie a tarefa antes de abrir um terminal nela.");
        if (r.prompt && !r.provider) throw new Error("Escolha um agente para enviar o pedido.");
        const id = await this.openSession(shells, r.taskId, root, r.provider, r.prompt);
        // Quando há prompt, a CLI recebe a instrução logo na abertura: fica registrado no histórico.
        if (r.prompt) this.store.note(r.taskId, "Pedido enviado ao agente para fazer os commits.");
        return id;
      }
      case "shellOpenGeneral": {
        // Terminal geral: não pertence a tarefa. Abre no projeto escolhido, ou na sua pasta pessoal.
        const shells = this.requireShells();
        const dir = r.projectId ? this.store.project(r.projectId).path : homedir();
        // O fluxo de login pede navegador e às vezes colar um código,
        // então roda num terminal de verdade em vez de por baixo dos panos.
        if (r.login) {
          if (r.provider !== "claude" && r.provider !== "codex" && r.provider !== "opencode") throw new Error("Login indisponível para este agente.");
          const settings = this.store.settings();
          if (!agentInfo(settings).find((a) => a.provider === r.provider)?.available)
            throw new Error("A CLI não está instalada. Configure o caminho em Configurações.");
          return shells.open("", homedir(), settings.executables[r.provider] ?? r.provider, r.provider === "codex" ? ["login"] : ["auth", "login"]);
        }
        return this.openSession(shells, "", dir, r.provider);
      }
      case "shellInput":
        this.requireShells().input(r.shellId, r.data);
        return null;
      case "shellResize":
        this.requireShells().resize(r.shellId, r.cols, r.rows);
        return null;
      case "shellClose":
        this.requireShells().close(r.shellId);
        return null;
      case "chatSend": {
        const task = this.store.task(r.taskId);
        // A pasta é a mesma da aba de arquivos: a worktree da tarefa, ou o projeto antes dela.
        const { root } = await this.treeRoot(r.taskId);
        const memoryOn = this.memoryOn();
        const inWsl = process.platform === "win32" && wslPath(root) !== null;
        const target = {
          provider: task.provider,
          cwd: root,
          executable: this.store.settings().executables[task.provider] ?? task.provider,
          model: task.model ?? null,
          permissionMode: task.permissionMode ?? null,
          effort: task.effort ?? null,
          // O Antigravity não aceita MCP da memória por execução: recebe só as notas na primeira mensagem.
          // Dentro do WSL, os servidores MCP são chamados pelo endereço do Windows que a distro alcança.
          mcp: memoryOn && task.provider !== "antigravity" ? (this.memoryLink?.endpoint(task.id, inWsl) ?? null) : null,
          sshMcp: this.sshMcpLink?.endpoint(task.id, inWsl) ?? null,
        };
        // Cada imagem é conferida aqui (pasta do app, tipo e tamanho) antes de ir para o agente.
        const images = await Promise.all((r.images ?? []).map((path) => this.requireChatImages().verify(path)));
        if (!r.text.trim() && !images.length) throw new Error("Escreva uma mensagem ou anexe uma imagem.");
        const fresh = this.requireChat().isFresh(r.taskId);
        // O pacote de handoff vai na primeira mensagem após a troca, e só nela.
        const handoff = this.store.pendingHandoff(r.taskId);
        // A memória do projeto vai só na primeira mensagem de uma conversa nova.
        const memory =
          memoryOn && fresh
            ? prepareMemory(this.store, task.projectId, `${task.title}\n${task.prompt}\n${r.text}`, target.mcp !== null)
            : { text: null, ids: [] };
        const joined = handoff && memory.text ? withHandoff(handoff, memory.text) : (handoff ?? memory.text);
        // Pasta com vários projetos: o mapa do workspace abre a conversa nova.
        const map =
          isFolderProject(this.store.project(task.projectId)) && fresh
            ? await workspaceMap(this.git, root)
            : null;
        const basePreamble = map ? (joined ? withWorkspace(map, joined) : map) : joined;
        const sshNote = fresh && target.sshMcp ? sshPromptNote(this.store.settings().ssh) : null;
        const preamble = sshNote ? (basePreamble ? `${basePreamble}\n\n${sshNote}` : sshNote) : basePreamble;
        this.requireChat().send(r.taskId, target, r.text, images, preamble);
        if (handoff) this.store.clearHandoff(r.taskId, "Resumo da troca de agente entregue ao chat.");
        if (memory.ids.length) {
          this.store.touchMemories(memory.ids);
          this.store.note(r.taskId, `${memory.ids.length} nota(s) da memória do projeto enviada(s) ao chat.`);
        }
        return null;
      }
      case "chatAnswer":
        this.requireChat().answer(r.taskId, r.id, r.answers);
        return null;
      case "chatDecide":
        this.requireChat().decide(r.taskId, r.id, r.behavior, r.always ?? false);
        return null;
      case "setChatModel": {
        // A tarefa fica sempre iniciada, então a troca não espera o status nem fecha a sessão:
        // o Claude troca na hora; Codex e Antigravity usam o modelo novo a partir da próxima mensagem.
        const t = this.store.task(r.taskId);
        this.store.setModel(t.id, r.model);
        this.requireChat().setModel(t.id, r.model);
        this.store.note(t.id, `Modelo do chat: ${r.model ?? "padrão"}. A conversa continua.`);
        this.changed();
        return null;
      }
      case "setChatPermissionMode": {
        const task = this.store.task(r.taskId);
        const codexMode = CODEX_PERMISSION_MODES.find((mode) => mode.value === r.mode);
        if (task.provider === "codex" && !codexMode) throw new Error("Modo de acesso indisponível no Codex.");
        this.store.setPermissionMode(r.taskId, r.mode);
        this.requireChat().setPermissionMode(r.taskId, r.mode);
        this.store.note(r.taskId, `Permissões do chat: ${task.provider === "codex" ? codexMode?.label : PERMISSION_LABELS[r.mode]}.`);
        this.changed();
        return null;
      }
      case "setChatEffort": {
        const task = this.store.task(r.taskId);
        if (task.provider === "claude" && r.effort && !isClaudeEffort(r.effort)) throw new Error("Esforço indisponível no Claude.");
        this.store.setEffort(r.taskId, r.effort);
        this.requireChat().setEffort(r.taskId, r.effort);
        this.store.note(r.taskId, `Esforço do chat: ${r.effort ? effortLabel(r.effort) : "padrão"}.`);
        this.changed();
        return null;
      }
      case "setTaskAgent": {
        const t = this.store.task(r.taskId);
        if (["running", "waiting", "queued"].includes(t.status))
          throw new Error("Aguarde a tarefa terminar antes de trocar o agente.");
        if (t.provider === r.provider) return null;
        const settings = this.store.settings();
        const info = agentInfo(settings);
        const from = info.find((a) => a.provider === t.provider)?.label ?? t.provider;
        const to = info.find((a) => a.provider === r.provider);
        if (!to?.available) throw new Error(`${to?.label ?? r.provider} não está instalado. Configure o caminho em Configurações.`);
        // O pacote é montado antes de a conversa do agente antigo ser encerrada.
        const handoff = await this.handoffFor(t, from);
        // O chat em andamento é do agente antigo: encerra antes de a conversa ser descartada.
        this.requireChat().stop(t.id);
        this.store.setProvider(
          t.id,
          r.provider,
          `Agente trocado de ${from} para ${to.label}. A conversa anterior não é retomada; a branch e os arquivos continuam.`,
          handoff,
        );
        this.requireChat().record(t.id, {
          type: "agent_changed",
          from,
          to: to.label,
          ...(handoff ? { handoff } : {}),
        });
        this.changed();
        return null;
      }
      case "chatRecover":
        if (this.store.task(r.taskId).provider !== "opencode") throw new Error("Recuperação indisponível para este agente.");
        this.requireChat().recover(r.taskId, r.mode);
        return null;
      case "chatReset":
        this.requireChat().reset(r.taskId);
        return null;
      case "chatCompact":
        await this.requireChat().compact(r.taskId);
        return null;
      case "chatStop":
        this.requireChat().stop(r.taskId);
        return null;
      case "chatInterrupt":
        this.requireChat().interrupt(r.taskId);
        return null;
      case "chatHistory":
        return this.requireChat().history(r.taskId);
      case "chatSearch":
        return this.store.searchAllChats(r.query, { currentTaskId: r.taskId, limit: r.limit });
      case "chatModels": {
        const task = this.store.task(r.taskId);
        if (task.provider === "antigravity") return [];
        const { root } = await this.treeRoot(r.taskId);
        const executables = this.store.settings().executables;
        if (task.provider === "opencode") return openCodeModels(root, executables.opencode ?? "opencode", r.refresh);
        return task.provider === "codex" ? codexModels(root, executables.codex, r.refresh) : claudeModels(root, executables.claude);
      }
      case "chatCommands": {
        const task = this.store.task(r.taskId);
        if (task.provider !== "claude") return [];
        const { root } = await this.treeRoot(r.taskId);
        return claudeCommands(root, this.store.settings().executables.claude);
      }
      case "chatPickImages":
        return this.requireChatImages().pick();
      case "chatImportImages":
        return Promise.all(r.paths.map((path) => this.requireChatImages().import(path)));
      case "chatImage":
        return this.requireChatImages().dataUrl(r.path);
      case "commitFiles":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          if (!t.branchCreated) throw new Error("Branch ainda não criada.");
          if (isFolderTask(t))
            throw new Error("Esta tarefa é de uma pasta sem Git. Faça os commits dentro de cada subprojeto.");
          const dir = requireCheckout(t, this.store.project(t.projectId));
          await this.git.requireCurrent(dir, t.branch);
          const sha = await this.git.commitPaths(dir, r.paths, r.message);
          this.store.note(
            t.id,
            `Commit ${sha}: ${r.message.split("\n")[0]} (${r.paths.length} arquivo(s)).`,
          );
          if (r.push) {
            await this.git.publish(dir, t.branch, t.remote, Boolean(t.adoptedBranch));
            this.store.update(t.id, { published: true }, `Branch publicada em ${t.remote}, sem force-push.`);
          }
          this.changed();
          return sha;
        });
      case "changeDiff":
        return this.git.workingDiff((await this.treeRoot(r.taskId)).root, r.path);
      case "changes":
        if (isFolderProject(this.store.project(this.store.task(r.taskId).projectId))) return {};
        return this.git.changes((await this.treeRoot(r.taskId)).root);
      case "readFile":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          const dir = requireCheckout(t, this.store.project(t.projectId));
          await this.git.requireCurrent(dir, t.branch);
          return this.git.read(dir, r.path);
        });
      case "saveFile":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          const dir = requireCheckout(t, this.store.project(t.projectId));
          await this.git.requireCurrent(dir, t.branch);
          await this.git.save(dir, r.path, r.content);
          this.store.note(
            t.id,
            `Arquivo salvo: ${r.path}. Execute os checks novamente para validar alterações.`,
          );
          this.changed();
          return null;
        });
      case "fileCreate":
        return this.editTree(r.taskId, (dir) => createEntry(dir, r.path, r.kind));
      case "fileMove":
        return this.editTree(r.taskId, (dir) => moveEntry(dir, r.from, r.to));
      case "fileCopy":
        return this.editTree(r.taskId, (dir) => copyEntry(dir, r.from, r.dir));
      case "fileImport":
        return this.editTree(r.taskId, (dir) => importEntries(dir, r.sources, r.dir));
      case "fileDelete":
        return this.editTree(r.taskId, async (dir) => {
          const deleted = await deleteEntry(dir, r.path, r.permanent ?? false, this.desktop.trash);
          if (deleted) this.store.note(r.taskId, `${r.permanent ? "Excluído" : "Enviado à lixeira"}: ${r.path}.`);
          return deleted;
        });
      // Copiar caminho e revelar só leem: valem também para o projeto, antes da tarefa começar.
      case "filePath":
        return absolutePath((await this.treeRoot(r.taskId)).root, r.path);
      case "fileReveal": {
        if (!this.desktop.reveal) throw new Error("O gerenciador de arquivos não está disponível.");
        this.desktop.reveal(await absolutePath((await this.treeRoot(r.taskId)).root, r.path));
        return null;
      }
      case "clipboardFiles":
        return (await this.clipboard?.files?.()) ?? [];
      case "review": {
        // Com a CLI trabalhando, a diff só lê a pasta. Não toma o bloqueio (que a execução
        // segura) e não muda o estado da tarefa, então dá para conferir o que o agente fez.
        const current = this.store.task(r.taskId);
        if (["running", "waiting"].includes(current.status)) return this.reviewOf(current);
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          const review = await this.reviewOf(t);
          if (["failed", "cancelled", "interrupted"].includes(t.status))
            this.store.transition(
              t.id,
              "review",
              "Usuário abriu revisão das alterações preservadas.",
            );
          this.changed();
          return review as Review;
        });
      }
      case "finish":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          const path = requireCheckout(t, this.store.project(t.projectId));
          await this.git.requireCurrent(path, t.branch);
          const revision = isFolderTask(t) ? await folderFingerprint(this.git, path) : await this.git.fingerprint(path);
          const result = this.store.complete(t.id, revision);
          await this.rememberTask(result);
          this.changed();
          return result;
        });
      case "publish":
        return this.coordinator.exclusive(r.taskId, async () => {
          const t = this.store.task(r.taskId);
          if (!t.branchCreated) throw new Error("Branch ainda não criada.");
          if (isFolderTask(t)) throw new Error("Esta tarefa é de uma pasta sem Git: não há branch para publicar.");
          if (!t.remote) throw new Error("Este repositório não tem remoto. Adicione um (git remote add) para publicar.");
          const dir = requireCheckout(t, this.store.project(t.projectId));
          await this.git.requireCurrent(dir, t.branch);
          if ((await this.git.run(dir, ["status", "--porcelain=v1", "-z"])).length)
            throw new Error(
              "Faça commit das alterações antes de publicar. Push publica commits, não arquivos não salvos ou não commitados.",
            );
          await this.git.publish(dir, t.branch, t.remote, Boolean(t.adoptedBranch));
          this.store.update(
            t.id,
            { published: true },
            `Branch publicada em ${t.remote}, sem force-push.`,
          );
          this.changed();
          return null;
        });
    }
  }
}
