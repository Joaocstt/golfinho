// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { studyAvatarAvailability } from "../src/renderer/office3d/studyAvatar";
import { StudyAvatarShop } from "../src/renderer/office3d/studyAvatarShop";

vi.mock("../src/renderer/office3d/studyAvatar", () => ({ studyAvatarAvailability: vi.fn() }));
vi.mock("../src/renderer/office3d/studyAvatarPreview", () => ({
  StudyAvatarPreview: ({ frame, focusRevision }: { frame: string; focusRevision: number }) =>
    <div data-testid="avatar-preview" data-frame={frame} data-focus-revision={focusRevision} />,
}));
afterEach(cleanup);

function renderShop(baseLook: Record<string, unknown>) {
  const change = vi.fn();
  const editDesk = vi.fn();
  function Shop() {
    const [look, setLook] = useState(baseLook);
    return <StudyAvatarShop baseLook={baseLook} look={look} onChange={(nextLook) => { change(nextLook); setLook(nextLook); }} onEditDesk={editDesk} />;
  }
  render(<Shop />);
  return { change, editDesk };
}

it("filters compatible accessories and restores a single slot without clearing other selections", async () => {
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  const { change } = renderShop({ body: "male", gta: { head: 1, back: 1 }, gx: { tex: { back: "m9" } } });
  await screen.findByRole("button", { name: /Balaclava/ });
  fireEvent.click(screen.getByRole("button", { name: /^Cabeça 3$/ }));
  expect(screen.queryByRole("button", { name: /^Mochila/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Balaclava/ }));
  expect(screen.getByTestId("avatar-preview")).toHaveAttribute("data-frame", "head");
  expect(screen.getByRole("button", { name: /Balaclava.*Prévia/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Boné.*Removido/ })).toBeInTheDocument();
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ gta: expect.objectContaining({ head: 2, back: 1 }) }));

  fireEvent.click(screen.getByRole("button", { name: "Tirar" }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    gta: expect.objectContaining({ head: 1, back: 1 }),
    gx: expect.objectContaining({ tex: { back: "m9" } }),
  }));
  fireEvent.click(screen.getByRole("button", { name: /Boné.*Vestindo/ }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ gta: expect.objectContaining({ head: 0, back: 1 }) }));

  fireEvent.click(screen.getByRole("button", { name: /Balaclava/ }));
  const focus = screen.getByTestId("avatar-preview").getAttribute("data-focus-revision");
  expect(focus).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Moicano/ }));
  expect(screen.getByTestId("avatar-preview")).toHaveAttribute("data-frame", "head");
  expect(screen.getByTestId("avatar-preview").getAttribute("data-focus-revision")).not.toBe(focus);
});

it("previews compatible apparel variants while keeping the texture of a different slot", async () => {
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  const { change } = renderShop({ body: "female", gta: { back: 1 }, gx: { tex: { back: "m9" } } });
  fireEvent.click(await screen.findByRole("button", { name: /Camisas de seleção/ }));
  fireEvent.change(screen.getByLabelText("Estampa"), { target: { value: "s82" } });
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    gta: expect.objectContaining({ top: 5, back: 1 }),
    gx: expect.objectContaining({ tex: { top: "s82", back: "m9" } }),
  }));
  expect(screen.getByTestId("avatar-preview")).toHaveAttribute("data-frame", "torso");
  fireEvent.click(screen.getByRole("button", { name: "Tirar" }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    gta: expect.objectContaining({ top: 1, back: 1 }),
    gx: expect.objectContaining({ tex: { back: "m9" } }),
  }));
});

it("frames the hands when trying a watch", async () => {
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  renderShop({ body: "male" });
  fireEvent.click(await screen.findByRole("button", { name: "Mãos 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Relógio 2" }));
  expect(screen.getByTestId("avatar-preview")).toHaveAttribute("data-frame", "hands");
});

it("supports classic accessories, colors, LEDs, pets, and the desk with no local model", async () => {
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: false, female: false });
  const { change, editDesk } = renderShop({ body: "male", gx: { tex: { back: "m9" } }, other: "keep" });
  fireEvent.click(await screen.findByRole("button", { name: /Touca de gatinho/ }));
  fireEvent.click(screen.getByRole("button", { name: "RGB" }));
  fireEvent.click(within(screen.getByRole("group", { name: "Cor" })).getByRole("button", { name: "#ffffff" }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    hat: "cat_ears", ledMode: "rgb", hatColor: "#ffffff", gx: { tex: { back: "m9" } }, other: "keep",
  }));
  fireEvent.click(screen.getByRole("button", { name: /Pets 5/ }));
  fireEvent.click(screen.getByRole("button", { name: /Golfinho/ }));
  expect(screen.getByTestId("avatar-preview")).toHaveAttribute("data-frame", "pet");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ pet: "dolphin", hat: "cat_ears" }));
  fireEvent.click(screen.getByRole("button", { name: /Mesa 1/ }));
  fireEvent.click(screen.getByRole("button", { name: "Mesa personalizada" }));
  expect(editDesk).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledTimes(4);
});
