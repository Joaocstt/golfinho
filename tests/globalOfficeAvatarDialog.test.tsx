// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalOfficeAvatarDialog } from "../src/renderer/GlobalOfficeAvatarDialog";

vi.mock("../src/renderer/office3d/studyAvatarEditor", () => ({
  StudyAvatarEditor: ({ onChange }: { onChange: (look: Record<string, unknown>) => void }) =>
    <button type="button" onClick={() => onChange({ body: "female", gx: { face: 3 } })}>Escolher rosto</button>,
}));
vi.mock("../src/renderer/office3d/studyAvatarShop", () => ({
  StudyAvatarShop: ({ onChange }: { onChange: (look: Record<string, unknown>) => void }) =>
    <button type="button" onClick={() => onChange({ body: "female", gta: { top: 5 }, gx: { face: 3 } })}>Experimentar camisa</button>,
}));

afterEach(cleanup);

it("experimenta peças e mantém o rascunho entre a vitrine e o criador, publicando só ao salvar", async () => {
  const save = vi.fn(async () => {});
  const close = vi.fn();
  render(<GlobalOfficeAvatarDialog look={{ body: "female" }} seed={1} initialTab="vitrine" onSave={save} onClose={close} onEditDesk={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Experimentar camisa" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "Personagem" }));
  fireEvent.click(await screen.findByRole("button", { name: "Salvar personagem" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    body: "female", gta: expect.objectContaining({ top: 5 }), gx: expect.objectContaining({ face: 3 }),
  })));
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "Personagem salvo.");
  expect(close).not.toHaveBeenCalled();
});

it("descarta a prova sem alterar o perfil", async () => {
  const save = vi.fn(async () => {});
  render(<GlobalOfficeAvatarDialog look={{ body: "female" }} seed={1} initialTab="vitrine" onSave={save} onClose={vi.fn()} onEditDesk={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Experimentar camisa" }));
  fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
  expect((screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});
