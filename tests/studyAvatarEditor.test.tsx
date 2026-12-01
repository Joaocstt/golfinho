// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StudyAvatarEditor } from "../src/renderer/office3d/studyAvatarEditor";
import { studyAvatarAvailability } from "../src/renderer/office3d/studyAvatar";
import type { AvatarThumbnail } from "../src/renderer/office3d/studyAvatarPreview";

vi.mock("../src/renderer/office3d/studyAvatar", () => ({ studyAvatarAvailability: vi.fn() }));
const mocks = vi.hoisted(() => ({ thumbnail: vi.fn<AvatarThumbnail>() }));
vi.mock("../src/renderer/office3d/studyAvatarPreview", async () => {
  const { useEffect } = await import("react");
  return {
    StudyAvatarPreview: ({ frame, dance, onThumbnail }: {
      frame: string; dance: number; onThumbnail: (value: AvatarThumbnail | null) => void;
    }) => {
      useEffect(() => { onThumbnail(mocks.thumbnail); }, [onThumbnail]);
      return <output aria-label="Prévia" data-dance={dance}>{frame}</output>;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.thumbnail.mockReset();
});

function renderControlled(initial: Record<string, unknown>) {
  const change = vi.fn();
  function ControlledEditor() {
    const [look, setLook] = useState(initial);
    return <StudyAvatarEditor look={look} onChange={(next) => { setLook(next); change(next); }} />;
  }
  render(<ControlledEditor />);
  return change;
}

it("chooses a study face from its own tab", async () => {
  mocks.thumbnail.mockResolvedValue(undefined);
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  const change = renderControlled({ body: "female" });

  fireEvent.click(await screen.findByRole("tab", { name: "Rosto" }));
  expect(screen.getByRole("tab", { name: "Rosto" })).toHaveAttribute("aria-selected", "true");
  const face = screen.getByRole("button", { name: "Rosto 3" });
  fireEvent.click(face);
  expect(face).toHaveAttribute("aria-pressed", "true");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    body: "female", gx: expect.objectContaining({ face: 3 }),
  }));
});

it("equips a stamp with its compatible garment and clears it when the plain version is chosen", async () => {
  mocks.thumbnail.mockResolvedValue(undefined);
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  const change = renderControlled({ body: "male", gta: { top: 2 } });

  fireEvent.click(await screen.findByRole("tab", { name: "Roupas" }));
  const tops = within(screen.getByRole("group", { name: "Parte de cima" }));
  fireEvent.click(tops.getByRole("button", { name: "Times" }));
  const team = tops.getByRole("button", { name: "Time 1" });
  fireEvent.click(team);
  expect(team).toHaveAttribute("aria-pressed", "true");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    gta: expect.objectContaining({ top: 1 }), gx: expect.objectContaining({ tex: { top: "t17" } }),
  }));
  fireEvent.click(tops.getByRole("button", { name: "Comuns" }));
  const shirt = tops.getByRole("button", { name: "Camisa 1" });
  expect(shirt).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(shirt);
  expect(shirt).toHaveAttribute("aria-pressed", "true");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    gta: expect.objectContaining({ top: 1 }), gx: expect.objectContaining({ tex: {} }),
  }));
});

it("validates study layers and clothes when the body changes", async () => {
  mocks.thumbnail.mockResolvedValue(undefined);
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  const change = renderControlled({ body: "male", gta: { top: 3 }, gx: { tex: { top: "n1" }, layers: { beard: 2 } } });

  const female = await screen.findByRole("button", { name: "Feminino" });
  fireEvent.click(female);
  expect(female).toHaveAttribute("aria-pressed", "true");
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    body: "female", gx: expect.objectContaining({ tex: {}, layers: {} }),
  }));
  fireEvent.click(screen.getByRole("tab", { name: "Roupas" }));
  const tops = within(screen.getByRole("group", { name: "Parte de cima" }));
  expect(tops.queryByRole("button", { name: "NBA" })).toBeNull();
});

it("keeps the appearance controls available without local study models", async () => {
  mocks.thumbnail.mockResolvedValue(undefined);
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: false, female: false });
  const change = renderControlled({ body: "male" });

  await screen.findByText("Avatar clássico neste computador.");
  fireEvent.click(screen.getByRole("tab", { name: "Cabelo" }));
  fireEvent.click(screen.getByRole("button", { name: "Longo" }));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ hair: "hair_long" }));
  expect(screen.queryByRole("tab", { name: "Tatuagens" })).toBeNull();
});

it("moves the camera with the tabs and can return to the full avatar or dance", async () => {
  mocks.thumbnail.mockResolvedValue(undefined);
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  renderControlled({ body: "female" });

  await screen.findByRole("tab", { name: "Tatuagens" });
  fireEvent.keyDown(screen.getByRole("tab", { name: "Corpo" }), { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "Rosto" })).toHaveFocus();
  expect(screen.getByLabelText("Prévia")).toHaveTextContent("head");
  fireEvent.click(screen.getByRole("button", { name: "Corpo inteiro" }));
  expect(screen.getByLabelText("Prévia")).toHaveTextContent("full");
  fireEvent.click(screen.getByRole("button", { name: "Dançar" }));
  expect(screen.getByLabelText("Prévia")).toHaveAttribute("data-dance", "1");
});

it("requests thumbnails as tiles become visible", async () => {
  let reveal: (target: Element) => void = () => {};
  class FakeObserver {
    constructor(callback: IntersectionObserverCallback) {
      reveal = (target) => callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    unobserve() {}
  }
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  mocks.thumbnail.mockResolvedValue("data:image/webp;base64,aW1hZ2U=");
  vi.mocked(studyAvatarAvailability).mockResolvedValue({ male: true, female: true });
  renderControlled({ body: "female" });
  const tile = await screen.findByRole("button", { name: "Clara" });

  expect(mocks.thumbnail).not.toHaveBeenCalled();
  await act(async () => reveal(tile));
  expect(mocks.thumbnail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    body: "female", gx: expect.objectContaining({ skin: "whi" }),
  }), "head");
  expect(tile.querySelector("img")).toHaveAttribute("src", "data:image/webp;base64,aW1hZ2U=");
});
