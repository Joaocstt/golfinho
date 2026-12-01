import { ROOM } from "./globalLayout";
import { OFFICE_CAMERA } from "./officeView";

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function roomFraction(origin: number, offset: number, low: number, high: number) {
  if (Math.abs(offset) < 1e-6) return 1;
  return ((offset > 0 ? high : low) - origin) / offset;
}

export class ThirdPersonCamera {
  private yaw = 0;
  private pitch: number = OFFICE_CAMERA.pitch;
  private distance: number = OFFICE_CAMERA.distance;

  face(avatarRotation: number) {
    this.yaw = avatarRotation - Math.PI;
  }

  orbit(dx: number, dy: number) {
    this.yaw -= dx * OFFICE_CAMERA.horizontalDrag;
    this.pitch = clamp(this.pitch + dy * OFFICE_CAMERA.verticalDrag, OFFICE_CAMERA.minimumPitch, OFFICE_CAMERA.maximumPitch);
  }

  zoom(delta: number) {
    if (!delta) return;
    this.distance = clamp(this.distance * (delta > 0 ? 1.1 : 0.9), 3.2, 14);
  }

  movement(side: number, forward: number) {
    const length = Math.max(1, Math.hypot(side, forward));
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    return { x: (side * cos - forward * sin) / length, z: (-side * sin - forward * cos) / length };
  }

  placement(x: number, z: number) {
    const margin = 0.5;
    const minX = ROOM.minX + margin, maxX = ROOM.maxX - margin;
    const minZ = ROOM.minZ + margin, maxZ = ROOM.maxZ - margin;
    const forward = this.movement(0, 1);
    const target = {
      x: clamp(x + forward.x * OFFICE_CAMERA.lookAhead, minX + 0.12, maxX - 0.12),
      y: OFFICE_CAMERA.targetHeight,
      z: clamp(z + forward.z * OFFICE_CAMERA.lookAhead, minZ + 0.12, maxZ - 0.12),
    };
    const horizontal = Math.cos(this.pitch) * this.distance;
    const dx = Math.sin(this.yaw) * horizontal;
    const dy = Math.sin(this.pitch) * this.distance;
    const dz = Math.cos(this.yaw) * horizontal;
    const fraction = Math.min(
      1,
      roomFraction(target.x, dx, minX, maxX),
      roomFraction(target.z, dz, minZ, maxZ),
    );
    const position = {
      x: target.x + dx * fraction,
      y: target.y + dy * fraction,
      z: target.z + dz * fraction,
    };
    return { target, position };
  }
}
