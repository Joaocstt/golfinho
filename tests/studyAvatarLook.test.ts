import { expect, it } from "vitest";
import { parseStudyAvatarLook, studyAvatarParts, studyAvatarSkinPaths } from "../src/renderer/office3d/studyAvatarLook";

it("normalizes saved body, face, clothes and colors against the local avatar catalog", () => {
  const look = parseStudyAvatarLook({
    body: "female",
    shirt: "#143256",
    gta: { top: 5, legs: -4, hair: 0, head: 777, body: "../../private" },
    gx: { skin: "lat", face: 99, layers: { beard: 2, eye: 4, "../../../off": 1 }, tex: { top: "s82", back: "../secret" } },
    url: "https://example.com/avatar.glb",
  }, 0);

  expect(look.body).toBe("female");
  expect(look.shirt).toBe("#143256");
  expect(look.gta).toMatchObject({ top: 5, legs: 1, hair: 0, head: 0 });
  expect(look.gx).toEqual({ skin: "lat", face: 1, layers: { eye: 4 }, tex: { top: "s82" } });
  expect(look).not.toHaveProperty("url");
  expect(look.gta).not.toHaveProperty("body");
});

it("uses the selected garments to hide covered skin, and the selected hat to hide hair", () => {
  const look = parseStudyAvatarLook({ body: "male", gta: { top: 5, hair: 2, head: 1 } }, 0);
  const parts = studyAvatarParts(look);
  expect(parts.has("body_torso_1")).toBe(false);
  expect(parts.has("body_head_1")).toBe(true);
  expect(parts.has("hair_2")).toBe(false);
  expect(parts.get("head_1")).toMatchObject({ slot: "head", n: 1 });
  expect(parts.get("top_5")).toMatchObject({ slot: "top", n: 5, gray: true });
});

it("uses the body-specific face and layers from the study texture pack", () => {
  const look = parseStudyAvatarLook({
    body: "male",
    gx: { face: 8, skin: "bla", layers: { beard: 2, eye: 1, legs_top: 3 } },
  }, 0);
  expect(studyAvatarSkinPaths(look, "head")).toEqual(["male/face/bla_8", "layer/eye/1", "layer/beard/2"]);
  expect(studyAvatarSkinPaths(look, "legs")).toEqual(["male/skin/bla_legs", "layer/legs_top/3"]);
  expect(studyAvatarSkinPaths(parseStudyAvatarLook({}, 0), "head")).toEqual([]);
});
