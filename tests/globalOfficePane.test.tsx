// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GlobalOfficeState } from "../src/shared/globalOffice";
import { GlobalOfficePane } from "../src/renderer/GlobalOfficePane";

vi.mock("../src/renderer/GlobalOfficeScene", () => ({
  GlobalOfficeScene: ({ onSelect, toolbar }: { onSelect(id: string): void; toolbar: React.ReactNode }) => <>
    <button type="button" onClick={() => onSelect("peer")}>Interagir com a mesa de Bruno</button>
    {toolbar}
  </>,
}));

const offline: GlobalOfficeState = {
  connection: "offline", error: "", selfId: "", room: null, admin: false, peers: [], chats: {},
  taskId: null, projectName: "", files: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test("avisa da transmissão ao vivo e envia o convite ao entrar", async () => {
  const request = vi.fn().mockImplementation(({ input }) => Promise.resolve(input.type === "rooms" ? [] : offline));
  vi.stubGlobal("golfinho", { request, subscribe: () => () => {} });
  render(<GlobalOfficePane projects={[]} tasks={[]} />);
  expect(await screen.findByText(/tela da IA.*ao vivo/i)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Joana" } });
  fireEvent.change(screen.getByLabelText("Código do convite"), { target: { value: "abc-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar no Escritório" }));
  expect(request).toHaveBeenCalledWith({
    action: "globalOffice", input: { type: "join", url: "ws://127.0.0.1:8787", name: "Joana", invite: "abc-123", taskId: undefined },
  });
});

test("qualquer pessoa pode criar uma sala com nome próprio", async () => {
  const request = vi.fn().mockImplementation(({ input }) => Promise.resolve(input.type === "rooms" ? [] : offline));
  vi.stubGlobal("golfinho", { request, subscribe: () => () => {} });
  render(<GlobalOfficePane projects={[]} tasks={[]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Criar sala" }));
  fireEvent.change(screen.getByLabelText("Nome da sala"), { target: { value: "Estúdio" } });
  fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Joana" } });
  fireEvent.click(screen.getByRole("button", { name: "Criar e entrar" }));
  expect(request).toHaveBeenCalledWith({
    action: "globalOffice", input: { type: "join", url: "ws://127.0.0.1:8787", name: "Joana", roomName: "Estúdio", taskId: undefined },
  });
});

test("abre a visita guiada ao criar a sala e ensina a gerar o convite", async () => {
  const created = {
    ...offline,
    connection: "online",
    room: { id: "sala", name: "Estúdio" },
    admin: true,
    tutorial: true,
  };
  const request = vi.fn().mockImplementation(({ input }) =>
    Promise.resolve(input.type === "rooms" ? [] : input.type === "invite" ? "convite-sala" : created));
  vi.stubGlobal("golfinho", { request, subscribe: () => () => {} });
  render(<GlobalOfficePane projects={[]} tasks={[]} />);
  expect(await screen.findByRole("dialog", { name: "Como funciona a sua sala" })).toBeTruthy();
  expect(screen.getByText("Monte sua mesa")).toBeTruthy();
  for (let step = 0; step < 3; step++) fireEvent.click(screen.getByRole("button", { name: "Avançar" }));
  expect(screen.getByText("Convide outras pessoas")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Gerar primeiro convite" }));
  expect(await screen.findByDisplayValue("convite-sala")).toBeTruthy();
  expect(request).toHaveBeenCalledWith({ action: "globalOffice", input: { type: "dismissTutorial" } });
});

test("orienta a trocar de janela quando o processo principal é anterior às salas", async () => {
  const { room: _room, ...legacyState } = offline;
  const request = vi.fn().mockImplementation(({ input }) => Promise.resolve(input.type === "rooms" ? [] : legacyState));
  vi.stubGlobal("golfinho", { request, subscribe: () => () => {} });
  render(<GlobalOfficePane projects={[]} tasks={[]} />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/janela.*versão anterior/i);
  expect(screen.queryByRole("button", { name: "Criar sala" })).toBeNull();
});

test("usa a sala e o painel recolhível do Local e abre o monitor sobre o cenário", async () => {
  const self = { id: "self", name: "Ana", desk: 0, look: {}, deskStyle: {}, position: { x: -9, z: 2, rotation: Math.PI },
    activity: { project: "", state: "idle" as const, files: false, revision: "self" } };
  const peer = { ...self, id: "peer", name: "Bruno", desk: 1,
    activity: { project: "Golfinho", state: "running" as const, files: true, revision: "peer" } };
  const online: GlobalOfficeState = {
    ...offline, connection: "online", selfId: self.id, room: { id: "room", name: "Estúdio" }, peers: [self, peer],
  };
  const request = vi.fn().mockResolvedValue(online);
  vi.stubGlobal("golfinho", { request, subscribe: () => () => {} });
  render(<GlobalOfficePane projects={[]} tasks={[]} />);
  expect((await screen.findByRole("complementary", { name: "Painel da sala" })).classList.contains("office-side")).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Minimizar o painel" }));
  expect(screen.queryByRole("complementary", { name: "Painel da sala" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Interagir com a mesa de Bruno" }));
  const modal = screen.getByRole("dialog", { name: "Monitor de Bruno" });
  expect(modal.classList.contains("office-dialog")).toBe(true);
  expect(screen.getByRole("tab", { name: "Arquivos" })).toBeTruthy();
  fireEvent.keyDown(modal, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Monitor de Bruno" })).toBeNull();
});
