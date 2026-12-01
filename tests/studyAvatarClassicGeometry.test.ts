import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from "three";
import { expect, it, vi } from "vitest";
import { Character, defaultLook } from "../src/renderer/office3d/avatar";

const loadAsync = vi.hoisted(() => vi.fn());
vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({ GLTFLoader: class { loadAsync = loadAsync; } }));

it("releases the classic avatar's previous materials when previewing a new look", async () => {
  const sharedMaterial = new MeshStandardMaterial({ name: "Superhero" });
  const sharedDispose = vi.spyOn(sharedMaterial, "dispose");
  const scene = new Group();
  const mesh = new Mesh(new BoxGeometry(), sharedMaterial);
  mesh.name = "Avatar body";
  scene.add(mesh);
  loadAsync.mockImplementation((url: string) => Promise.resolve({
    scene: url.includes("body_") ? scene : new Group(), animations: [],
  }));

  const look = { ...defaultLook(23), body: "male" as const };
  const avatar = new Character(look);
  await avatar.ready;
  const model = avatar.root.getObjectByName("Avatar body") as Mesh<BoxGeometry, MeshStandardMaterial>;
  const cloneDispose = vi.spyOn(model.material, "dispose");
  avatar.setLook({ ...look, shirt: "#1d4ed8" });
  await avatar.ready;
  avatar.dispose();

  expect(cloneDispose).toHaveBeenCalledOnce();
  expect(sharedDispose).not.toHaveBeenCalled();
});
