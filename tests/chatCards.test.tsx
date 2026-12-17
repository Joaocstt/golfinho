// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { ChatPane } from "../src/renderer/ChatPane";
import type { ChatEvent, ChatHistoryItem, Signal } from "../src/shared/contracts";

Element.prototype.scrollIntoView = () => {};

let signal: ((s: Signal) => void) | null = null;
function mountWith(events: ChatEvent[], props: Partial<React.ComponentProps<typeof ChatPane>> = {}) {
  const items: ChatHistoryItem[] = events.map((event, i) => ({ seq: i + 1, event }));
  window.golfinho = {
    request: vi.fn(async (r: { action: string }) => (r.action === "chatHistory" ? items : null)),
    subscribe: (fn: (s: Signal) => void) => {
      signal = fn;
      return () => {};
    },
  } as unknown as typeof window.golfinho;
  return render(<ChatPane taskId="t" provider="claude" draft="" onDraftChange={() => {}} onError={() => {}} {...props} />);
}

afterEach(() => cleanup());

it("volta ao fim do chat do Antigravity mesmo quando o histórico cresce com o painel oculto", async () => {
  let height = 0;
  let viewport = 0;
  let scrollTop = 0;
  const resize = vi.fn();
  vi.stubGlobal("ResizeObserver", class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { resize.mockImplementation(() => callback([], this)); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const oldScroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
    if (viewport) scrollTop = Math.max(0, height - viewport);
  });
  try {
    const { container } = mountWith([{ type: "user", text: "Mensagem anterior" }], { provider: "antigravity" });
    const log = container.querySelector<HTMLDivElement>(".chat-log")!;
    Object.defineProperties(log, {
      clientHeight: { get: () => viewport },
      scrollHeight: { get: () => viewport ? height : 0 },
      scrollTop: { get: () => scrollTop, set: (top) => { scrollTop = top; } },
    });
    viewport = 300;
    height = 900;
    await screen.findByText("Mensagem anterior");
    expect(scrollTop).toBe(600);

    viewport = 0;
    act(() => resize());
    act(() => signal!({ kind: "chat", taskId: "t", seq: 2, event: {
      type: "assistant", blocks: [{ kind: "text", text: "Última resposta" }],
    } }));
    viewport = 300;
    height = 1200;
    act(() => resize());
    expect(scrollTop).toBe(900);

    height = 1400;
    act(() => resize());
    expect(scrollTop).toBe(1100);

    scrollTop = 400;
    fireEvent.scroll(log);
    height = 1500;
    act(() => resize());
    expect(scrollTop).toBe(400);
    fireEvent.click(screen.getByRole("button", { name: "Ir para o fim da conversa" }));
    expect(scrollTop).toBe(1200);
  } finally {
    oldScroll.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each(["Enter", "botão Enviar"])("segue a nova mensagem após enviar com %s enquanto lê o histórico", async (method) => {
  const onDraftChange = vi.fn();
  const { container } = mountWith([{ type: "user", text: "Mensagem anterior" }], {
    provider: "antigravity", draft: "Minha nova mensagem", onDraftChange,
  });
  const log = container.querySelector<HTMLDivElement>(".chat-log")!;
  let height = 1000;
  Object.defineProperties(log, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => height },
  });
  await screen.findByText("Mensagem anterior");
  expect(log.scrollTop).toBe(700);

  log.scrollTop = 250;
  fireEvent.scroll(log);
  expect(screen.getByRole("button", { name: "Ir para o fim da conversa" })).toBeTruthy();
  if (method === "Enter") fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  else fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  expect(onDraftChange).toHaveBeenCalledWith("");
  expect(window.golfinho.request).toHaveBeenCalledWith({ action: "chatSend", taskId: "t", text: "Minha nova mensagem" });
  expect(log.scrollTop).toBe(700);

  height += 100;
  act(() => signal!({ kind: "chat", taskId: "t", seq: 2, event: { type: "user", text: "Minha nova mensagem" } }));
  expect(log.scrollTop).toBe(800);
  expect(screen.queryByRole("button", { name: "Ir para o fim da conversa" })).toBeNull();
});

it("não volta a um resultado antigo da busca depois de enviar", async () => {
  const revealed = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    mountWith([{ type: "user", text: "Resultado antigo" }], {
      provider: "antigravity", draft: "Continuar a conversa", jumpTarget: { seq: 1, version: 1 },
    });
    await waitFor(() => expect(revealed).toHaveBeenCalledWith({ block: "center" }));
    revealed.mockClear();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    act(() => signal!({ kind: "chat", taskId: "t", seq: 2, event: { type: "user", text: "Continuar a conversa" } }));
    expect(revealed).not.toHaveBeenCalledWith({ block: "center" });
  } finally {
    revealed.mockRestore();
  }
});

it.each([
  ["[Plano](file:///home/dev/projeto/docs/Plano%20de%20ação.md:12)", "/home/dev/projeto/docs/Plano de ação.md"],
  ["[Plano](docs/plano.md#L12)", "docs/plano.md"],
  ["[`Plano.md`](file:///C:/Projetos/Golfinho/Plano.md#L12)", "C:/Projetos/Golfinho/Plano.md"],
])("abre o arquivo citado pelo Antigravity no preview: %s", async (markdown, path) => {
  mountWith([{ type: "assistant", blocks: [{ kind: "text", text: markdown }] }], { provider: "antigravity" });
  const request = vi.mocked(window.golfinho.request);
  const original = request.getMockImplementation()!;
  request.mockImplementation((input) => input.action === "readTree" ? Promise.resolve("# Conteúdo do plano") : original(input));

  fireEvent.click(await screen.findByRole("link", { name: /Plano/ }));
  expect(request).toHaveBeenCalledWith({ action: "readTree", taskId: "t", path });
  expect(await screen.findByRole("heading", { name: "Conteúdo do plano" })).toBeTruthy();
});

it("preserva links web e impede protocolos e hosts de arquivo externos no preview", async () => {
  mountWith([{ type: "assistant", blocks: [{ kind: "text", text:
    "[Site](https://example.com/README.md) [Esquema](javascript:alert%281%29) [Remoto](file://servidor/docs/README.md)",
  }] }], { provider: "antigravity" });
  expect((await screen.findByRole("link", { name: "Site" })).getAttribute("href")).toBe("https://example.com/README.md");
  expect(screen.getByText("Esquema").getAttribute("href")).toBe("");
  expect(screen.getByText("Remoto").getAttribute("href")).toBe("");
  expect(window.golfinho.request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "readTree" }));
});

it("mostra o diff do Edit e o resultado dentro do cartão da ferramenta", async () => {
  const { container } = mountWith([
    {
      type: "assistant",
      blocks: [{ kind: "tool", name: "Edit", summary: "/r/a.ts", id: "tu1", input: { file_path: "/r/a.ts", old_string: "velho", new_string: "novo" } }],
    },
    { type: "tool_result", text: "arquivo atualizado", isError: false, toolUseId: "tu1" },
  ]);
  await waitFor(() => expect(screen.getByText("- velho")).toBeTruthy());
  expect(screen.getByText("+ novo")).toBeTruthy();
  const card = container.querySelector(".chat-tool-card")!;
  expect(card.textContent).toContain("arquivo atualizado");
  expect(container.querySelector(".chat-result-block")).toBeNull();
});

it("mostra o TodoWrite como lista e o raciocínio recolhido", async () => {
  mountWith([
    {
      type: "assistant",
      blocks: [
        { kind: "thinking", text: "primeiro olhar os testes" },
        { kind: "tool", name: "TodoWrite", summary: "{}", id: "tu2", input: { todos: [{ content: "Rodar testes", status: "completed" }, { content: "Corrigir", status: "in_progress" }] } },
      ],
    },
  ]);
  await waitFor(() => expect(screen.getByText("Raciocínio")).toBeTruthy());
  expect(screen.getByText(/Rodar testes/).closest("li")?.className).toContain("completed");
  expect(screen.getByText(/Corrigir/).closest("li")?.className).toContain("in_progress");
});

it("escreve a resposta ao vivo e troca pela mensagem completa", async () => {
  const { container } = mountWith([]);
  await waitFor(() => expect(signal).not.toBeNull());
  act(() => signal!({ kind: "chat", taskId: "t", seq: -1, event: { type: "delta", kind: "text", text: "Olá, " } }));
  act(() => signal!({ kind: "chat", taskId: "t", seq: -1, event: { type: "delta", kind: "text", text: "mundo" } }));
  expect(container.querySelector(".chat-live")?.textContent).toContain("Olá, mundo");
  act(() => signal!({ kind: "chat", taskId: "t", seq: 1, event: { type: "assistant", blocks: [{ kind: "text", text: "Olá, mundo!" }] } }));
  expect(container.querySelector(".chat-live")).toBeNull();
  expect(screen.getByText("Olá, mundo!")).toBeTruthy();
});

it("troca o modo de permissão pelo menu do chat", async () => {
  mountWith([{ type: "status", state: "running" }], { permissionMode: "acceptEdits" });
  const trigger = await screen.findByLabelText("Permissões do chat");
  expect(trigger.textContent).toBe("Aceitar edições");
  fireEvent.click(trigger);
  expect(screen.getByRole("menuitemradio", { name: /Aceitar edições/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Ignorar permissões/ }));
  expect(window.golfinho.request).toHaveBeenCalledWith({ action: "setChatPermissionMode", taskId: "t", mode: "bypassPermissions" });
  expect(screen.queryByRole("menu")).toBeNull();
});

it("mostra catálogo, esforço anunciado e acesso do Codex", async () => {
  cleanup();
  const request = vi.fn(async (r: { action: string }) => r.action === "chatModels" ? [
    { value: "", label: "Padrão (Modelo da conta)", efforts: ["low", "ultra"] },
    { value: "account-model", label: "Modelo da conta", efforts: ["low", "ultra"] },
  ] : []);
  window.golfinho = { request, subscribe: () => () => {} } as unknown as typeof window.golfinho;
  render(<ChatPane taskId="t" provider="codex" draft="" onDraftChange={() => {}} onError={() => {}} />);
  fireEvent.click(await screen.findByLabelText("Esforço do Codex"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Ultra" }));
  expect(request).toHaveBeenCalledWith({ action: "setChatEffort", taskId: "t", effort: "ultra" });
  fireEvent.click(screen.getByLabelText("Modelo do chat"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Modelo da conta" }));
  expect(request).toHaveBeenCalledWith({ action: "setChatModel", taskId: "t", model: "account-model" });
  fireEvent.click(screen.getByLabelText("Permissões do chat"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Somente leitura/ }));
  expect(request).toHaveBeenCalledWith({ action: "setChatPermissionMode", taskId: "t", mode: "plan" });
});

it("menu de modelos como no Claude: versões, número, esforço e mais modelos", async () => {
  cleanup();
  const request = vi.fn(async (r: { action: string }) =>
    r.action === "chatModels"
      ? [
          { value: "", label: "Padrão (Opus 5.5)", efforts: ["low", "medium", "high"] },
          { value: "opus", label: "Opus 5.5", efforts: ["low", "medium", "high"] },
          { value: "sonnet", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
        ]
      : [],
  );
  window.golfinho = { request, subscribe: () => () => {} } as unknown as typeof window.golfinho;
  render(<ChatPane taskId="t" provider="claude" model="opus" effort="medium" draft="" onDraftChange={() => {}} onError={() => {}} />);
  const trigger = await screen.findByLabelText("Modelo do chat");
  await waitFor(() => expect(trigger.textContent).toBe("Opus 5.5Médio"));
  fireEvent.click(trigger);
  expect(screen.getByRole("menuitemradio", { name: "Opus 5.5" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("menuitemradio", { name: /Sonnet 5.5/ }).textContent).toContain("2");
  fireEvent.click(screen.getByRole("menuitem", { name: /Esforço/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Alto" }));
  expect(request).toHaveBeenCalledWith({ action: "setChatEffort", taskId: "t", effort: "high" });
  fireEvent.click(trigger);
  fireEvent.keyDown(document, { key: "2" });
  expect(request).toHaveBeenCalledWith({ action: "setChatModel", taskId: "t", model: "sonnet" });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: /Mais modelos/ }));
  expect(screen.getByRole("menuitemradio", { name: "Padrão (Opus 5.5)" })).toBeTruthy();
});

it("menu de comandos ao digitar /: filtra, setas escolhem e Enter roda", async () => {
  cleanup();
  const request = vi.fn(async (r: { action: string }) =>
    r.action === "chatCommands"
      ? [
          { name: "compact", description: "Resume a conversa" },
          { name: "context", description: "Uso do contexto" },
          { name: "code-review", description: "Revisa o diff", hint: "[nível]" },
          { name: "usage", description: "Custo da sessão" },
        ]
      : [],
  );
  window.golfinho = { request, subscribe: () => () => {} } as unknown as typeof window.golfinho;
  const onDraftChange = vi.fn();
  const { rerender } = render(<ChatPane taskId="t" provider="claude" draft="/co" onDraftChange={onDraftChange} onError={() => {}} />);
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.querySelector(".chat-command-name")?.textContent)).toEqual(["/compact", "/context", "/code-review [nível]"]);
  const box = screen.getByPlaceholderText(/Mensagem para/);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(request).toHaveBeenCalledWith({ action: "chatSend", taskId: "t", text: "/context" });
  // Com argumentos, o comando entra no campo para completar.
  rerender(<ChatPane taskId="t" provider="claude" draft="/code" onDraftChange={onDraftChange} onError={() => {}} />);
  fireEvent.keyDown(box, { key: "Tab" });
  expect(onDraftChange).toHaveBeenLastCalledWith("/code-review ");
  // Esc fecha; com espaço o menu não aparece.
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  rerender(<ChatPane taskId="t" provider="claude" draft="/usage agora" onDraftChange={onDraftChange} onError={() => {}} />);
  expect(screen.queryByRole("listbox")).toBeNull();
});

const QUESTION = {
  type: "approval" as const,
  id: "q1",
  toolName: "AskUserQuestion",
  summary: "Qual banco?",
  canAlwaysAllow: false,
  questions: [{ question: "Qual banco?", header: "Banco", multiSelect: false, options: [{ label: "Postgres", description: "Relacional" }, { label: "SQLite" }] }],
};

it("pergunta do Claude: clicar na opção já responde", async () => {
  mountWith([QUESTION]);
  fireEvent.click(await screen.findByRole("radio", { name: /SQLite/ }));
  expect(window.golfinho.request).toHaveBeenCalledWith({ action: "chatAnswer", taskId: "t", id: "q1", answers: { "Qual banco?": "SQLite" } });
});

it("pergunta com várias escolhas e Outro; respondida mostra a resposta", async () => {
  mountWith([
    {
      ...QUESTION,
      questions: [
        { question: "Quais testes?", header: "Testes", multiSelect: true, options: [{ label: "Unidade" }, { label: "E2E" }] },
        QUESTION.questions[0],
      ],
    },
  ]);
  const send = await screen.findByRole("button", { name: "Responder" });
  fireEvent.click(screen.getByRole("checkbox", { name: /Unidade/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /E2E/ }));
  expect((send as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Outra resposta: Qual banco?"), { target: { value: "MySQL" } });
  fireEvent.click(send);
  expect(window.golfinho.request).toHaveBeenCalledWith({
    action: "chatAnswer",
    taskId: "t",
    id: "q1",
    answers: { "Quais testes?": "Unidade, E2E", "Qual banco?": "MySQL" },
  });
  cleanup();
  mountWith([QUESTION, { type: "approval_resolved", id: "q1", behavior: "allow", answers: { "Qual banco?": "SQLite" } }]);
  expect(await screen.findByText("→ SQLite")).toBeTruthy();
  expect(screen.queryByRole("radio")).toBeNull();
});

it("chat do Antigravity usa a marca própria em vez do símbolo do Claude", async () => {
  const { container } = mountWith([], { provider: "antigravity" });
  expect(container.querySelector(".chat-pane.chat-antigravity")).not.toBeNull();
  expect(container.querySelector(".chat-welcome .agent-icon--antigravity")).not.toBeNull();
  expect(container.querySelector(".chat-spark")).toBeNull();
  expect(screen.getByRole("heading", { name: "Antigravity" })).toBeTruthy();

  cleanup();
  const busy = mountWith([{ type: "status", state: "running" }], { provider: "antigravity" });
  await waitFor(() => expect(busy.container.querySelector(".chat-busy .agent-icon--antigravity")).not.toBeNull());
  expect(busy.container.querySelector(".chat-spark")).toBeNull();

  cleanup();
  const claude = mountWith([], { provider: "claude" });
  expect(claude.container.querySelector(".chat-welcome .chat-spark")?.textContent).toBe("✻");
});

it("Ctrl+F e Cmd+F abrem busca na conversa atual e em todas as conversas", async () => {
  const onOpenConversation = vi.fn();
  const events: ChatEvent[] = [
    { type: "user", text: "Verifique a configuração do Nginx" },
    { type: "assistant", blocks: [{ kind: "text", text: "A configuração está em /etc/nginx/site.conf" }] },
  ];
  const items: ChatHistoryItem[] = events.map((event, i) => ({ seq: i + 1, event }));
  const request = vi.fn(async (r: { action: string; query?: string }) => {
    if (r.action === "chatHistory") return items;
    if (r.action === "chatSearch") {
      return [
        {
          taskId: "other-task",
          taskTitle: "Deploy VPS",
          projectId: "p2",
          projectName: "Infra",
          seq: 42,
          who: "agente",
          excerpt: "…recarregando configuracao do Nginx…",
        },
      ];
    }
    return null;
  });
  window.golfinho = {
    request,
    subscribe: () => () => {},
  } as unknown as typeof window.golfinho;

  const { container } = render(
    <ChatPane taskId="t" provider="antigravity" draft="" onDraftChange={() => {}} onError={() => {}} onOpenConversation={onOpenConversation} />,
  );
  await screen.findByText(/Verifique a configuração/);

  // Abre com Ctrl+F (Linux/Windows)
  fireEvent.keyDown(window, { key: "f", ctrlKey: true });
  const input = await screen.findByLabelText("Buscar mensagens");
  fireEvent.change(input, { target: { value: "configuracao" } });
  expect(screen.getByRole("status").textContent).toBe("1 de 2");
  expect(container.querySelectorAll(".chat-match")).toHaveLength(2);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("status").textContent).toBe("2 de 2");

  // Fecha com Esc e reabre com Cmd+F (macOS)
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByLabelText("Buscar mensagens")).toBeNull();
  fireEvent.keyDown(window, { key: "f", metaKey: true });
  const macInput = await screen.findByLabelText("Buscar mensagens");

  // Muda para "Todas" e clica num resultado de outra conversa
  fireEvent.click(screen.getByRole("tab", { name: "Todas" }));
  fireEvent.change(macInput, { target: { value: "nginx" } });
  const hit = await screen.findByRole("option", { name: /Deploy VPS/ });
  fireEvent.click(hit);
  expect(onOpenConversation).toHaveBeenCalledWith("other-task", 42);
});

it("deixa revisar a escolha do OpenCode antes de enviar a resposta", async () => {
  mountWith([{ type: "approval", id: "question", toolName: "OpenCode", summary: "Como seguir?",
    canAlwaysAllow: false, questions: [{ id: "strategy", question: "Estratégia", header: "",
      options: [{ label: "Conservadora" }, { label: "Ampla" }], multiSelect: false, allowCustom: false }],
  }], { provider: "opencode" });
  fireEvent.click(await screen.findByRole("radio", { name: /Conservadora/ }));
  expect(window.golfinho.request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "chatAnswer" }));
  expect(screen.queryByRole("textbox", { name: /Outra resposta/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Responder" }));
  expect(window.golfinho.request).toHaveBeenCalledWith({
    action: "chatAnswer", taskId: "t", id: "question",
    answers: { strategy: JSON.stringify({ picked: ["Conservadora"], other: "" }) },
  });
});

it("oferece recuperação só no erro atual do OpenCode e mantém o histórico visível", async () => {
  mountWith([
    { type: "status", state: "error", message: "Falha anterior", recovery: "resume" },
    { type: "user", text: "Mensagem mantida" },
    { type: "status", state: "error", message: "Sessão indisponível", recovery: "resume" },
  ], { provider: "opencode" });
  fireEvent.click(await screen.findByRole("button", { name: "Abrir nova sessão" }));
  expect(window.golfinho.request).toHaveBeenCalledWith({ action: "chatRecover", taskId: "t", mode: "new" });
  expect(screen.getByText("Mensagem mantida")).toBeTruthy();
});
