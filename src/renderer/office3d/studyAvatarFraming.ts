import { MathUtils, Vector3 } from "three";

export type AvatarFrame = "full" | "head" | "neck" | "torso" | "back" | "hands" | "legs" | "feet" | "pet";

type BonePosition = (name: string, position: Vector3) => Vector3 | undefined;
const PARTS = {
  head: { bones: [["Head"]], center: 1.68, offset: 0.07, radius: 0.25, width: 0.9 },
  neck: { bones: [["Neck", "neck_01"]], center: 1.44, offset: -0.06, radius: 0.32, width: 0.95 },
  torso: { bones: [["Spine1", "spine_02"]], center: 1.16, offset: 0.12, radius: 0.48, width: 1.12 },
  back: { bones: [["Spine1", "spine_02"]], center: 1.2, offset: 0.12, radius: 0.53, width: 1.45 },
  hands: { bones: [["L_Hand", "hand_l"], ["R_Hand", "hand_r"]], center: 0.95, offset: 0.1, radius: 0.49, width: 1.15 },
  legs: { bones: [["L_Calf", "calf_l"], ["R_Calf", "calf_r"]], center: 0.63, offset: 0.25, radius: 0.63, width: 0.62 },
  feet: { bones: [["L_Foot", "foot_l"], ["R_Foot", "foot_r"]], center: 0.16, offset: 0.07, radius: 0.31, width: 1.13 },
};

export function avatarFraming(frame: AvatarFrame, bonePosition: BonePosition, center: Vector3, showcase = false) {
  let yaw = Math.PI;
  if (frame === "back") yaw = showcase ? 0.35 : 0;
  if (frame === "hands") yaw -= 0.9;
  if (frame === "head" && showcase) yaw -= 0.3;
  if (frame === "full" || frame === "pet") {
    const head = bonePosition("Head", center);
    const height = head ? head.y + 0.19 : 1.85;
    center.set(0, height / 2 - 0.045, 0);
    return { yaw, radius: height * 0.6, width: 0.57 };
  }
  const part = PARTS[frame];
  let sum = 0;
  let count = 0;
  for (const candidates of part.bones) {
    for (const name of candidates) {
      if (!bonePosition(name, center)) continue;
      sum += center.y;
      count++;
      break;
    }
  }
  center.set(0, count ? sum / count + part.offset : part.center, 0);
  return { yaw, radius: part.radius, width: part.width };
}

export function avatarCameraDistance(radius: number, fov: number, aspect: number, width: number) {
  const halfFov = Math.tan(MathUtils.degToRad(fov / 2));
  return (radius / halfFov) * Math.max(1, width / aspect);
}
