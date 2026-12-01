export type OfficePosition = { x: number; z: number; rotation: number };

// Planta padrão do Golfinho Call (228205b, app/src/layout.ts e app/src/world.ts).
export const ROOM = { minX: -15, maxX: 24, minZ: -24, maxZ: 13, height: 5 };
export const MEETING = { minX: 15.5, maxX: 24, minZ: -12, maxZ: -1, doorMinZ: -7.6, doorMaxZ: -5.4 };
export const QUIET = { minX: -15, maxX: -9.6, minZ: -24, maxZ: -16.5 };
export const DESK_COUNT = 16;
export const CHAIR_Z = 1.25;

export function deskPosition(index: number) {
  const row = Math.floor(index / 4);
  return { x: (index % 4 - 1.5) * 6, z: row === 0 ? 0 : -row * 6 };
}

export function seatPosition(desk: number): OfficePosition {
  const { x, z } = deskPosition(desk);
  return { x, z: z + CHAIR_Z - 0.23, rotation: Math.PI };
}

export function movePosition(origin: OfficePosition, x: number, z: number): OfficePosition {
  x = Math.max(ROOM.minX, Math.min(ROOM.maxX, x));
  z = Math.max(ROOM.minZ, Math.min(ROOM.maxZ, z));
  if (x === origin.x && z === origin.z) return origin;
  return { x, z, rotation: Math.atan2(x - origin.x, z - origin.z) };
}

export function nearbyOfficeDesk<T extends { desk: number }>(player: Pick<OfficePosition, "x" | "z">, peers: readonly T[]) {
  let nearest: T | undefined;
  let distance = 2;
  for (const peer of peers) {
    const desk = deskPosition(peer.desk);
    const candidate = Math.hypot(desk.x - player.x, desk.z + 1.65 - player.z);
    if (candidate < distance) {
      nearest = peer;
      distance = candidate;
    }
  }
  return nearest;
}
