import { it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { invocation } from "../src/main/agents";
import { OpenCodeChatSession } from "../src/main/opencode";
import type { ChatEvent } from "../src/shared/contracts";

it("abre o terminal na sessão explícita e só envia o prompt inicial quando solicitado", () => {
  expect(invocation("opencode", "/repo", "instruções antigas", "ses_terminal").args).toEqual(["--session", "ses_terminal"]);
  expect(invocation("opencode", "/repo", "instruções iniciais").args).toEqual(["--prompt", "instruções iniciais"]);
});

it("retoma o chat por ACP, ignora o replay e responde à aprovação com o identificador oferecido", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  const incoming = (message: Record<string, unknown>) => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const calls: Record<string, unknown>[] = [];
  child.stdin.on("data", (chunk: Buffer) => {
    const request = JSON.parse(chunk.toString());
    calls.push(request);
    queueMicrotask(() => {
      if (request.method === "initialize") incoming({ id: request.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      if (request.method === "session/load") {
        incoming({ method: "session/update", params: { sessionId: "ses_chat", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Antiga" } } } });
        incoming({ id: request.id, result: { models: { currentModelId: "provider/default" } } });
      }
      if (request.method === "session/set_model") incoming({ id: request.id, result: {} });
      if (request.method === "session/prompt") {
        incoming({ id: 91, method: "session/request_permission", params: {
          sessionId: "ses_chat", toolCall: { title: "Editar arquivo" },
          options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
        } });
      }
      if (request.id === 91) {
        const prompt = calls.find((call) => call.method === "session/prompt")!;
        incoming({ method: "session/update", params: { sessionId: "ses_chat", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Nova" } } } });
        incoming({ id: prompt.id, result: { stopReason: "end_turn" } });
      }
    });
  });
  const events: ChatEvent[] = [];
  const session = new OpenCodeChatSession("/repo", "opencode", (event) => events.push(event), {
    resume: "ses_chat", model: "provider/selected",
  }, () => child as never);
  try {
    session.send("Continuar");
    await vi.waitFor(() => expect(events.some((event) => event.type === "approval")).toBe(true));
    const approval = events.find((event) => event.type === "approval")!;
    session.decide(approval.id, "allow", false);
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: "status", state: "idle" }));
    expect(calls).toContainEqual(expect.objectContaining({ method: "session/load", params: expect.objectContaining({ sessionId: "ses_chat", cwd: "/repo" }) }));
    expect(calls).toContainEqual(expect.objectContaining({ method: "session/set_model", params: { sessionId: "ses_chat", modelId: "provider/selected" } }));
    expect(calls).toContainEqual(expect.objectContaining({ id: 91, result: { outcome: { outcome: "selected", optionId: "yes" } } }));
    expect(events).toContainEqual({ type: "assistant", blocks: [{ kind: "text", text: "Nova" }] });
    expect(JSON.stringify(events)).not.toContain("Antiga");
  } finally {
    session.stop();
  }
});

it("mostra a pergunta ACP e devolve opções estruturadas após revisão", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  const incoming = (message: Record<string, unknown>) => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const calls: Record<string, unknown>[] = [];
  child.stdin.on("data", (chunk: Buffer) => {
    const request = JSON.parse(chunk.toString());
    calls.push(request);
    queueMicrotask(() => {
      if (request.method === "initialize") incoming({ id: request.id, result: { protocolVersion: 1 } });
      if (request.method === "session/new") incoming({ id: request.id, result: { sessionId: "ses_question" } });
      if (request.method === "session/prompt") incoming({ id: 92, method: "elicitation/create", params: {
        sessionId: "ses_question", mode: "form", message: "Como seguir?",
        requestedSchema: { type: "object", required: ["pm"], properties: {
          pm: { type: "array", items: { oneOf: [{ const: "bun", title: "Bun, rápido" }, { const: "npm", title: "npm" }] } },
          pm_custom: { type: "string" },
        } },
      } });
    });
  });
  const events: ChatEvent[] = [];
  const session = new OpenCodeChatSession("/repo", "opencode", (event) => events.push(event), {}, () => child as never);
  try {
    session.send("Pergunte antes");
    await vi.waitFor(() => expect(events.some((event) => event.type === "approval" && event.questions)).toBe(true));
    const event = events.find((event) => event.type === "approval")!;
    expect(calls[0]).toMatchObject({ params: { clientCapabilities: { elicitation: { form: {} } } } });
    expect(event.questions?.[0]).toMatchObject({ id: "pm", multiSelect: true });
    session.answer(event.id, { pm: JSON.stringify({ picked: ["Bun, rápido"], other: "pnpm" }) });
    expect(calls.at(-1)).toMatchObject({ id: 92, result: { action: "accept", content: { pm: ["bun"], pm_custom: "pnpm" } } });
  } finally {
    session.stop();
  }
});

it("recupera uma retomada recusada com uma nova sessão e mantém uma única mensagem do usuário", async () => {
  const calls: Record<string, unknown>[] = [];
  const launch = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    child.stdin.on("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString());
      calls.push(request);
      const reply = request.method === "session/load" ? { error: { code: -32602, message: "Sessão ausente" } }
        : { result: { protocolVersion: 1, sessionId: "ses_fresh" } };
      queueMicrotask(() => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...reply }) + "\n"));
    });
    return child as never;
  };
  const events: ChatEvent[] = [];
  const saved = vi.fn();
  const session = new OpenCodeChatSession("/repo", "opencode", (event) => events.push(event), { resume: "ses_missing", onSession: saved }, launch);
  try {
    session.send("Continuar");
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "status", state: "error", recovery: "resume" }));
    session.recover("new");
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "status", state: "idle" }));
    expect(saved).toHaveBeenCalledExactlyOnceWith("ses_fresh");
    expect(events.filter((event) => event.type === "user")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "session/prompt")).toHaveLength(1);
  } finally {
    session.stop();
  }
});
