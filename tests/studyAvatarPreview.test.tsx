// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudyAvatarPreview } from "../src/renderer/office3d/studyAvatarPreview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("offers a fallback and clears its thumbnail provider when WebGL is unavailable", () => {
  vi.stubGlobal("WebGL2RenderingContext", undefined);
  const onThumbnail = vi.fn();
  render(<StudyAvatarPreview look={{ body: "female" }} onThumbnail={onThumbnail} />);
  expect(screen.getByText("Prévia 3D indisponível.")).toBeVisible();
  expect(onThumbnail).toHaveBeenLastCalledWith(null);
});
