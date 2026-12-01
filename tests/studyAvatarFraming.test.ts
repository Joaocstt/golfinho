import { expect, it } from "vitest";
import { Vector3 } from "three";
import { avatarCameraDistance, avatarFraming } from "../src/renderer/office3d/studyAvatarFraming";

it("brings the rear of the avatar into view for accessories worn on the back", () => {
  const center = new Vector3();
  const shot = avatarFraming("back", (bone, position) => {
    if (bone === "Spine1") return position.set(0, 1.1, 0);
  }, center, true);
  expect(center.y).toBeCloseTo(1.22);
  expect(shot.yaw).toBeLessThan(Math.PI / 2);
});

it("fits the same subject in a narrow stage by moving the camera away", () => {
  expect(avatarCameraDistance(0.5, 28, 0.38, 0.85)).toBeGreaterThan(avatarCameraDistance(0.5, 28, 1.6, 0.85));
});

it("keeps the selected framing when a classic model has no matching bone", () => {
  const center = new Vector3();
  const noBone = () => undefined;
  avatarFraming("feet", noBone, center);
  expect(center.y).toBeLessThan(0.25);
  avatarFraming("head", noBone, center);
  expect(center.y).toBeGreaterThan(1.5);
});
