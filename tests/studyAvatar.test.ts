import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnimationClip, Bone, BoxGeometry, Group, Mesh, MeshStandardMaterial } from "three";

const modelRequest = vi.hoisted(() => vi.fn<(url: string) => Promise<unknown>>());
const classicLook = vi.hoisted(() => vi.fn());

vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    loadAsync(url: string) {
      return modelRequest(url);
    }
  },
}));

vi.mock("../src/renderer/office3d/avatar", async (original) => {
  const real = await original<typeof import("../src/renderer/office3d/avatar")>();
  return {
    ...real,
    Character: class {
      root = new Group();
      constructor(look: unknown) {
        this.root.name = "classic";
        classicLook(look);
      }
      setLook(look: unknown) { classicLook(look); }
      setSeated() {}
      update() {}
      playEmote() {}
      dispose() { this.root.clear(); }
    },
  };
});

beforeEach(() => {
  vi.resetModules();
  modelRequest.mockReset();
  classicLook.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

function availability(male: boolean, female: boolean) {
  vi.stubGlobal("fetch", async () => Response.json({ male, female }));
}

it("uses the classic avatar when study files are absent", async () => {
  availability(false, false);
  const { StudyAvatar } = await import("../src/renderer/office3d/studyAvatar");
  const avatar = new StudyAvatar({ body: "male" }, 0);
  await avatar.ready;
  expect(avatar.root.children[0]?.name).toBe("classic");
  expect(modelRequest).not.toHaveBeenCalled();
  avatar.dispose();
});

it("uses the classic avatar when a configured model cannot be read", async () => {
  availability(true, false);
  modelRequest.mockRejectedValue(new Error("Missing model"));
  const { StudyAvatar } = await import("../src/renderer/office3d/studyAvatar");
  const avatar = new StudyAvatar({ body: "male" }, 0);
  await avatar.ready;
  expect(modelRequest).toHaveBeenCalledWith("golfinho-asset://office/study/avatars/gta_male.glb");
  expect(avatar.root.children[0]?.name).toBe("classic");
  avatar.dispose();
});

it("honors classic hair and beard choices when the study catalog also has saved choices", async () => {
  availability(false, false);
  const { StudyAvatar } = await import("../src/renderer/office3d/studyAvatar");
  const avatar = new StudyAvatar({ body: "male", hair: "hair_long", beard: false, gta: { hair: 0 }, gx: { layers: { beard: 3 } } }, 0);
  await avatar.ready;
  expect(classicLook).toHaveBeenLastCalledWith(expect.objectContaining({ hair: "hair_long", beard: false }));
  avatar.dispose();
});

it("keeps the latest look when an older request finishes after the new body loads", async () => {
  availability(true, true);
  function model(name: string) {
    const scene = new Group();
    scene.name = name;
    const pelvis = new Bone();
    pelvis.name = "Pelvis";
    const head = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    head.name = "body_head_1";
    scene.add(pelvis, head);
    return { scene, animations: [new AnimationClip("Idle_Loop", 1, [])] };
  }
  let older: ((value: unknown) => void) | undefined;
  modelRequest.mockImplementation((url) => url.endsWith("/gta_male.glb")
    ? new Promise((resolve) => { older = resolve; })
    : Promise.resolve(model("female study model")));
  const { StudyAvatar } = await import("../src/renderer/office3d/studyAvatar");
  const avatar = new StudyAvatar({ body: "male" }, 0);
  const firstLook = avatar.ready;
  await vi.waitFor(() => expect(older).toBeDefined());
  avatar.setLook({ body: "female" });
  await avatar.ready;
  expect(avatar.root.children[0]?.name).toBe("female study model");
  older?.(model("male study model"));
  await firstLook;
  expect(avatar.root.children[0]?.name).toBe("female study model");
  avatar.dispose();
  expect(avatar.root.children).toHaveLength(0);
});
