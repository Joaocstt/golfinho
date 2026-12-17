import { z } from "zod";
import { globalOfficeActionSchema } from "../shared/globalOffice";
const id = z.uuid();
const provider = z.enum(["codex", "claude", "antigravity", "opencode"]);
// Caminho dentro da árvore da tarefa, relativo à raiz.
const treePath = z.string().min(1).max(4096);
const settings = z
  .object({
    executables: z
      .object({
        codex: z.string().trim().min(1).max(4096),
        claude: z.string().trim().min(1).max(4096),
        antigravity: z.string().trim().min(1).max(4096),
        opencode: z.string().trim().min(1).max(4096).optional(),
      })
      .strict(),
    setup: z.record(id, z.string().trim().max(2000)),
    ssh: z
      .array(
        z
          .object({
            id,
            name: z.string().trim().min(1).max(80),
            host: z.string().regex(/^[A-Za-z0-9._-]{1,253}$/, "Endereço inválido."),
            user: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, "Usuário inválido."),
            port: z.number().int().min(1).max(65535),
            identityFile: z
              .string()
              .max(4096)
              .refine((p) => p.startsWith("/"), "Use o caminho absoluto da chave.")
              .nullable(),
            allowAi: z.boolean().optional(),
          })
          .strict(),
      )
      .max(100)
      .default([]),
    memory: z.object({ enabled: z.boolean() }).strict().optional(),
    office: z.object({ enabled: z.boolean(), tutorial: z.boolean() }).strict().optional(),
  })
  .strict();
// Sala do Escritório: o formato aqui, as regras (sobreposição, caminhos) em layoutProblems.
const officeId = z.string().regex(/^[a-z0-9-]{1,40}$/, "Identificador de agente inválido.");
const cell = z.number().int().min(0).max(63);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida.");
// Personagem e mesa 3D: campos curtos (texto, número, sim/não). Quem desenha valida cada um e
// cai no padrão quando não reconhece; aqui só se garante que é pequeno e sem estrutura aninhada.
const officeStyle = z
  .record(z.string().regex(/^[a-zA-Z]{1,24}$/), z.union([z.string().max(40), z.number().finite(), z.boolean()]))
  .refine((v) => Object.keys(v).length <= 40, "Estilo com campos demais.");
const officeLayout = z
  .object({
    cols: z.number().int().min(10).max(40),
    rows: z.number().int().min(8).max(30),
    tiles: z.string().max(1200).regex(/^[fctwj]*$/),
    furniture: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9-]{1,40}$/),
            kind: z.enum(["planta", "quadro", "chefe", "sofa", "estante", "bebedouro", "telao", "reuniao"]),
            col: cell,
            row: cell,
          })
          .strict(),
      )
      .max(80),
    agents: z
      .array(
        z
          .object({
            id: officeId,
            name: z.string().trim().min(1, "Todo agente precisa de um nome.").max(30),
            article: z.enum(["a", "o"]),
            role: z.string().trim().min(1, "Dê um cargo ao agente.").max(40),
            area: z.string().trim().min(1, "Diga a área do agente.").max(60),
            scope: z.string().trim().min(1, "Diga do que o agente cuida.").max(400),
            personality: z.string().trim().max(200),
            mode: z.enum(["deliver", "task"]),
            web: z.boolean(),
            model: z.enum(["padrao", "haiku", "sonnet", "opus"]),
            provider: z.enum(["claude", "codex"]).optional(),
            look: officeStyle.optional(),
            deskStyle: officeStyle.optional(),
            color,
            hair: color,
            desk: z.object({ col: cell, row: cell }).strict(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    reviewer: officeId.nullable(),
    bossLook: officeStyle.optional(),
  })
  .strict();
const memoryKind = z.enum(["decisao", "convencao", "armadilha", "contexto", "tarefa"]);
export const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("httpSend"), input: z.object({
    id, projectId: id,
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
    url: z.string().trim().min(1).max(8192),
    headers: z.array(z.object({ name: z.string().min(1).max(256), value: z.string().max(16384) }).strict()).max(100),
    body: z.string().max(2 * 1024 * 1024), timeoutMs: z.number().int().min(1000).max(120000),
  }).strict() }).strict(),
  z.object({ action: z.literal("httpCancel"), id }).strict(),
  z.object({ action: z.literal("httpHistory"), projectId: id }).strict(),
  z.object({ action: z.literal("httpHistoryClear"), projectId: id }).strict(),
  z.object({ action: z.literal("httpDiscoverEndpoints"), projectId: id, id }).strict(),
  z.object({ action: z.literal("httpCancelDiscovery"), id }).strict(),
  z.object({ action: z.literal("httpDiscoveredCollection"), projectId: id }).strict(),
  z.object({ action: z.literal("readClipboard") }).strict(),
  z.object({ action: z.literal("pasteImage") }).strict(),
  z.object({ action: z.literal("chatImportImages"), paths: z.array(z.string().min(1).max(4096)).min(1).max(8) }).strict(),
  z.object({ action: z.literal("writeClipboard"), text: z.string().max(2*1024*1024).refine(text => Buffer.byteLength(text,"utf8") <= 2*1024*1024, "Seleção excede 2 MiB.") }).strict(),
  z.object({ action: z.literal("snapshot") }).strict(),
  z.object({ action: z.literal("globalOffice"), input: globalOfficeActionSchema }).strict(),
  z.object({ action: z.literal("officeState"), projectId: id }).strict(),
  z.object({ action: z.literal("officeRead"), projectId: id }).strict(),
  z
    .object({
      action: z.literal("officeDecide"),
      projectId: id,
      jobId: id,
      behavior: z.enum(["allow", "deny"]),
      always: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal("officeCommit"), projectId: id, jobId: id }).strict(),
  z
    .object({ action: z.literal("officeImplement"), projectId: id, jobId: id, branch: z.string().min(1).max(250).optional() })
    .strict(),
  z.object({ action: z.literal("officeCancel"), projectId: id, jobId: id }).strict(),
  z
    .object({
      action: z.literal("officeMeeting"),
      projectId: id,
      agentIds: z.array(officeId).min(2, "Chame pelo menos duas pessoas.").max(4, "No máximo quatro pessoas por reunião."),
      text: z.string().trim().min(1, "Diga o assunto da reunião.").max(4000),
    })
    .strict(),
  z.object({ action: z.literal("officeRetry"), projectId: id, jobId: id }).strict(),
  z.object({ action: z.literal("officeSaveLayout"), projectId: id, layout: officeLayout }).strict(),
  z
    .object({
      action: z.literal("officeAsk"),
      projectId: id,
      agentId: officeId,
      text: z.string().trim().min(1, "Escreva o pedido.").max(4000),
    })
    .strict(),
  z
    .object({ action: z.literal("addProject"), path: z.string().min(1).max(4096).optional() })
    .strict(),
  z.object({ action: z.literal("removeProject"), projectId: id }).strict(),
  z.object({ action: z.literal("archiveProject"), projectId: id, archived: z.boolean() }).strict(),
  z.object({ action: z.literal("initGit"), projectId: id }).strict(),
  z.object({ action: z.literal("wslAgents"), projectId: id }).strict(),
  z.object({ action: z.literal("branches"), projectId: id }).strict(),
  z.object({ action: z.literal("quota"), provider, refresh: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("cliLogout"), provider: z.enum(["codex", "claude"]) }).strict(),
  z.object({ action: z.literal("deleteInfo"), taskId: id }).strict(),
  z.object({ action: z.literal("deleteTask"), taskId: id }).strict(),
  z.object({ action: z.literal("archiveTask"), taskId: id, archived: z.boolean() }).strict(),
  z
    .object({
      action: z.literal("createTask"),
      input: z
        .object({
          projectId: id,
          adopt: z.boolean().optional(),
          // Título e instruções são opcionais: sem título, a tarefa usa o nome da branch.
          title: z.string().trim().max(200),
          prompt: z.string().trim().max(16000),
          provider,
          // Vazios numa tarefa de pasta (sem Git); o serviço exige os três em projetos Git.
          branch: z.string().max(200),
          base: z.string().max(200),
          remote: z.string().max(200),
          timeoutMinutes: z.number().int().min(0).max(1440),
        })
        .strict(),
    })
    .strict(),
  ...(
    [
      "queue",
      "cancel",
      "review",
      "events",
      "checks",
      "terminal",
      "publish",
      "finish",
      "activate",
      "stashPending",
      "retryStart",
    ] as const
  ).map((action) => z.object({ action: z.literal(action), taskId: id }).strict()),
  z.object({ action: z.literal("input"), taskId: id, data: z.string().max(65536) }).strict(),
  z
    .object({
      action: z.literal("resize"),
      taskId: id,
      cols: z.number().int().min(2).max(500),
      rows: z.number().int().min(2).max(200),
    })
    .strict(),
  z
    .object({ action: z.literal("readFile"), taskId: id, path: z.string().min(1).max(4096) })
    .strict(),
  z
    .object({ action: z.literal("tree"), taskId: id, path: z.string().max(4096) })
    .strict(),
  z
    .object({ action: z.literal("readTree"), taskId: id, path: z.string().min(1).max(4096) })
    .strict(),
  z.object({ action: z.literal("changes"), taskId: id }).strict(),
  z.object({ action: z.literal("changeDiff"), taskId: id, path: z.string().min(1).max(4096) }).strict(),
  z
    .object({
      action: z.literal("commitFiles"),
      taskId: id,
      paths: z.array(z.string().min(1).max(4096)).min(1).max(1000),
      message: z.string().max(5000),
      push: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("shellOpen"),
      taskId: id,
      provider: provider.optional(),
      prompt: z.string().trim().max(16000).optional(),
    })
    .strict(),
  z.object({ action: z.literal("uncommitted"), taskId: id }).strict(),
  z.object({ action: z.literal("shellInput"), shellId: id, data: z.string() }).strict(),
  z
    .object({
      action: z.literal("shellResize"),
      shellId: id,
      cols: z.number().int().min(1).max(500),
      rows: z.number().int().min(1).max(200),
    })
    .strict(),
  z.object({ action: z.literal("shellClose"), shellId: id }).strict(),
  z
    .object({
      action: z.literal("chatSend"),
      taskId: id,
      text: z.string(),
      images: z.array(z.string().min(1).max(4096)).max(8).optional(),
    })
    .strict(),
  z.object({ action: z.literal("chatPickImages") }).strict(),
  z.object({ action: z.literal("chatImage"), path: z.string().min(1).max(4096) }).strict(),
  z
    .object({
      action: z.literal("chatAnswer"),
      taskId: id,
      id,
      answers: z.record(z.string().max(2000), z.string().max(4000)),
    })
    .strict(),
  z
    .object({
      action: z.literal("chatDecide"),
      taskId: id,
      id,
      behavior: z.enum(["allow", "deny"]),
      always: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal("chatStop"), taskId: id }).strict(),
  z.object({ action: z.literal("chatRecover"), taskId: id, mode: z.enum(["retry", "new"]) }).strict(),
  z.object({ action: z.literal("chatReset"), taskId: id }).strict(),
  z.object({ action: z.literal("setChatModel"), taskId: id, model: z.string().min(1).max(200).nullable() }).strict(),
  z
    .object({
      action: z.literal("setChatPermissionMode"),
      taskId: id,
      mode: z.enum(["default", "acceptEdits", "plan", "auto", "bypassPermissions"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("setChatEffort"),
      taskId: id,
      effort: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/).nullable(),
    })
    .strict(),
  z.object({ action: z.literal("setTaskAgent"), taskId: id, provider }).strict(),
  z.object({ action: z.literal("chatCompact"), taskId: id }).strict(),
  z.object({ action: z.literal("chatInterrupt"), taskId: id }).strict(),
  z.object({ action: z.literal("chatHistory"), taskId: id }).strict(),
  z.object({ action: z.literal("chatModels"), taskId: id, refresh: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("chatCommands"), taskId: id }).strict(),
  z.object({ action: z.literal("endSession"), taskId: id }).strict(),
  z.object({ action: z.literal("testActivate"), taskId: id }).strict(),
  z.object({ action: z.literal("testRestore"), taskId: id }).strict(),
  z.object({ action: z.literal("sshList"), connectionId: id, path: z.string().max(4096) }).strict(),
  z.object({ action: z.literal("sshTerminal"), connectionId: id }).strict(),
  z
    .object({
      action: z.literal("sshSavePassword"),
      connectionId: id,
      password: z.string().min(1).max(1024),
    })
    .strict(),
  z.object({ action: z.literal("sshForgetPassword"), connectionId: id }).strict(),
  z.object({ action: z.literal("sshRoots"), connectionId: id }).strict(),
  z.object({ action: z.literal("sshStat"), connectionId: id, path: z.string().min(1).max(4096) }).strict(),
  z
    .object({
      action: z.literal("sshWrite"),
      connectionId: id,
      path: z.string().min(1).max(4096),
      content: z.string().max(512 * 1024),
      expectedMtime: z.number().int().nonnegative(),
    })
    .strict(),
  z.object({ action: z.literal("sshRead"), connectionId: id, path: z.string().min(1).max(4096) }).strict(),
  z
    .object({
      action: z.literal("shellOpenGeneral"),
      projectId: id.optional(),
      provider: provider.optional(),
      login: z.boolean().optional(),
    })
    .strict(),
  z
    .object({ action: z.literal("fileCreate"), taskId: id, path: treePath, kind: z.enum(["file", "directory"]) })
    .strict(),
  z.object({ action: z.literal("fileMove"), taskId: id, from: treePath, to: treePath }).strict(),
  z.object({ action: z.literal("fileCopy"), taskId: id, from: treePath, dir: z.string().max(4096) }).strict(),
  z
    .object({
      action: z.literal("fileImport"),
      taskId: id,
      sources: z.array(z.string().min(1).max(4096)).min(1).max(500),
      dir: z.string().max(4096),
    })
    .strict(),
  z.object({ action: z.literal("fileDelete"), taskId: id, path: treePath, permanent: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("filePath"), taskId: id, path: z.string().max(4096) }).strict(),
  z.object({ action: z.literal("fileReveal"), taskId: id, path: z.string().max(4096) }).strict(),
  z.object({ action: z.literal("clipboardFiles") }).strict(),
  z
    .object({
      action: z.literal("saveFile"),
      taskId: id,
      path: z.string().min(1).max(4096),
      content: z.string().max(2 * 1024 * 1024),
    })
    .strict(),
  z
    .object({
      action: z.literal("runCheck"),
      taskId: id,
      command: z.string().trim().min(1).max(8192),
    })
    .strict(),
  z.object({ action: z.literal("summary"), taskId: id, summary: z.string().max(16000) }).strict(),
  z.object({ action: z.literal("settings"), settings }).strict(),
  z
    .object({
      action: z.literal("memoryList"),
      projectId: id,
      query: z.string().max(500).optional(),
      kind: memoryKind.optional(),
      archived: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("memorySave"),
      memory: z
        .object({
          id: id.optional(),
          projectId: id,
          kind: memoryKind,
          title: z.string().trim().min(1, "Dê um título à nota.").max(200),
          content: z.string().trim().min(1, "Escreva o conteúdo da nota.").max(8000),
          pinned: z.boolean(),
          archived: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z.object({ action: z.literal("memoryDelete"), id }).strict(),
  z
    .object({ action: z.literal("memoryFromChat"), taskId: id, text: z.string().trim().min(1).max(200_000) })
    .strict(),
  z
    .object({
      action: z.literal("chatSearch"),
      query: z.string().trim().min(1).max(300),
      taskId: id.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
]);
