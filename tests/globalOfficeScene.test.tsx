// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThirdPersonCamera } from "../src/renderer/office3d/globalCamera";
import { GlobalOfficeScene } from "../src/renderer/GlobalOfficeScene";
import { deskPosition, movePosition, seatPosition } from "../src/renderer/office3d/globalLayout";

const scene = vi.hoisted(() => ({
  frame: undefined as ((dt: number, ms: number) => void) | undefined,
  move: vi.fn(),
  orbit: vi.fn(),
  pick: vi.fn(() => ({ id: "peer" })),
}));

vi.mock("../src/renderer/office3d/globalOfficeWorld", () => ({
  GlobalOfficeWorld: class {
    constructor(_canvas: unknown, _context: unknown, _overlay: unknown, frame: typeof scene.frame) { scene.frame = frame; }
    sync() {}
    move = scene.move;
    orbit = scene.orbit;
    pick = scene.pick;
    movement(side: number, forward: number) { return { x: side, z: -forward }; }
    dispose() {}
  },
}));

afterEach(cleanup);

describe("Escritório Global", () => {
  it("preserva as 16 mesas da planta padrão do Call", () => {
    expect(Array.from({ length: 16 }, (_, desk) => deskPosition(desk))).toEqual([
      { x: -9, z: 0 }, { x: -3, z: 0 }, { x: 3, z: 0 }, { x: 9, z: 0 },
      { x: -9, z: -6 }, { x: -3, z: -6 }, { x: 3, z: -6 }, { x: 9, z: -6 },
      { x: -9, z: -12 }, { x: -3, z: -12 }, { x: 3, z: -12 }, { x: 9, z: -12 },
      { x: -9, z: -18 }, { x: -3, z: -18 }, { x: 3, z: -18 }, { x: 9, z: -18 },
    ]);
    expect(seatPosition(5)).toEqual({ x: -3, z: -4.98, rotation: Math.PI });
  });

  it("mantém os avatares dentro da sala e vira o personagem na direção do movimento", () => {
    const origin = { x: 23, z: -23, rotation: 0 };
    expect(movePosition(origin, 30, -23)).toEqual({ x: 24, z: -23, rotation: Math.PI / 2 });
    expect(movePosition(origin, 23, -30)).toEqual({ x: 23, z: -24, rotation: Math.PI });
    expect(movePosition(origin, origin.x, origin.z)).toBe(origin);
  });

  it("permite selecionar colegas e mover o próprio avatar sem WebGL", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onSelect = vi.fn();
    const onMove = vi.fn();
    const peers = [
      {
        id: "self", name: "Ana", desk: 0, look: {}, deskStyle: {}, position: { x: -9, z: 2, rotation: Math.PI },
        activity: { project: "", state: "idle" as const, files: false, revision: "" },
      },
      {
        id: "peer", name: "Bruno", desk: 4, look: {}, deskStyle: {}, position: { x: -9, z: -4, rotation: Math.PI },
        activity: { project: "Golfinho", state: "running" as const, files: true, revision: "" },
      },
    ];
    try {
      const { rerender } = render(<GlobalOfficeScene peers={peers} selfId="self" selectedId="self" onSelect={onSelect} onMove={onMove} />);
      fireEvent.click(screen.getByRole("button", { name: "Mesa de Bruno" }));
      expect(onSelect).toHaveBeenCalledWith("peer");
      const room = screen.getByRole("group", { name: "Escritório Global" });
      fireEvent.keyDown(room, { key: "e" });
      expect(onSelect).toHaveBeenCalledWith("self");
      fireEvent.keyDown(room, { key: "ArrowRight" });
      const firstMove = { x: -8.35, z: 2, rotation: Math.PI / 2 };
      expect(onMove).toHaveBeenCalledWith(firstMove);
      fireEvent.keyDown(room, { key: "ArrowRight" });
      rerender(<GlobalOfficeScene peers={[{ ...peers[0], position: firstMove }, peers[1]]} selfId="self" selectedId="self" onSelect={onSelect} onMove={onMove} />);
      fireEvent.keyDown(room, { key: "ArrowRight" });
      expect(onMove.mock.lastCall?.[0].x).toBeCloseTo(-7.05);
      fireEvent.click(screen.getByRole("button", { name: "Sentar à minha mesa" }));
      expect(onMove).toHaveBeenLastCalledWith(seatPosition(0));
    } finally {
      getContext.mockRestore();
    }
  });
});

describe("Câmera em terceira pessoa", () => {
  it("começa perto e atrás do avatar, acompanhando sua posição", () => {
    const camera = new ThirdPersonCamera();
    camera.face(Math.PI);
    const start = camera.placement(-9, 2);
    expect(start.target).toEqual({ x: -9, y: 0.9, z: 0.5 });
    expect(start.position.x).toBeCloseTo(-9);
    expect(start.position.y).toBeCloseTo(0.9 + 8.5 * Math.sin(0.92));
    expect(start.position.z).toBeCloseTo(0.5 + 8.5 * Math.cos(0.92));
    expect(camera.placement(-8, 2).position.x).toBeCloseTo(start.position.x + 1);
  });

  it("faz W e D acompanharem a direção da câmera após arrastar", () => {
    const camera = new ThirdPersonCamera();
    camera.orbit(-Math.PI / (2 * 0.005), 0);
    expect(camera.movement(0, 1).x).toBeCloseTo(-1);
    expect(camera.movement(0, 1).z).toBeCloseTo(0);
    expect(camera.movement(1, 0).z).toBeCloseTo(-1);
    expect(Math.hypot(...Object.values(camera.movement(1, 1)))).toBeCloseTo(1);
  });

  it("aproxima com a roda e mantém a câmera dentro da sala ao orbitar nas bordas", () => {
    const camera = new ThirdPersonCamera();
    const far = camera.placement(-9, 2).position;
    camera.zoom(-100);
    expect(camera.placement(-9, 2).position.z).toBeLessThan(far.z);
    camera.orbit(0, 400);
    camera.zoom(1000);
    const edge = camera.placement(23.9, 12.9).position;
    expect(edge.z).toBeLessThan(13);
    expect(edge.x).toBeLessThan(24);
  });
});

describe("Controles da cena WebGL", () => {
  const self = {
    id: "self", name: "Ana", desk: 0, look: {}, deskStyle: {}, position: { x: -9, z: 2, rotation: Math.PI },
    activity: { project: "", state: "idle" as const, files: false, revision: "" },
  };

  it("gira a câmera com o botão direito e não abre uma mesa ao soltar", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as ReturnType<HTMLCanvasElement["getContext"]>);
    const onSelect = vi.fn();
    scene.orbit.mockClear();
    scene.pick.mockClear();
    try {
      render(<GlobalOfficeScene peers={[self]} selfId="self" selectedId="" onSelect={onSelect} onMove={vi.fn()} />);
      const canvas = screen.getByLabelText("Sala em 3D");
      fireEvent.pointerDown(canvas, { button: 2, pointerId: 1, clientX: 50, clientY: 50 });
      fireEvent.pointerMove(canvas, { buttons: 2, pointerId: 1, clientX: 70, clientY: 58 });
      fireEvent.pointerUp(canvas, { button: 2, pointerId: 1, clientX: 70, clientY: 58 });
      expect(scene.orbit).toHaveBeenCalledWith(20, 8);
      expect(scene.pick).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(fireEvent.contextMenu(canvas)).toBe(false);
    } finally {
      getContext.mockRestore();
    }
  });

  it("move a cada quadro e mantém a última posição ao receber um eco anterior", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as ReturnType<HTMLCanvasElement["getContext"]>);
    const onMove = vi.fn();
    const props = { selfId: "self", selectedId: "", onSelect: vi.fn(), onMove };
    scene.move.mockClear();
    try {
      const { rerender } = render(<GlobalOfficeScene {...props} peers={[self]} />);
      const room = screen.getByRole("group", { name: "Escritório Global" });
      fireEvent.keyDown(room, { key: "w" });
      scene.frame?.(0.016, 1000);
      const first = onMove.mock.lastCall![0];
      scene.frame?.(0.016, 1016);
      scene.frame?.(0.016, 1032);
      expect(onMove).toHaveBeenCalledTimes(1);
      const latest = scene.move.mock.lastCall![1];
      expect(latest.z).toBeLessThan(first.z);
      rerender(<GlobalOfficeScene {...props} peers={[{ ...self, position: first }]} />);
      expect(scene.move).toHaveBeenLastCalledWith(self.id, latest);
      fireEvent.keyUp(room, { key: "w" });
      expect(onMove).toHaveBeenLastCalledWith(latest);
    } finally {
      getContext.mockRestore();
    }
  });
});
