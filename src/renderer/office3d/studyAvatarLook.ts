import { parseLook, type Look } from "./avatar";
import { GTA_ACC_SLOTS, GTA_CLOTHES, GTA_ESTAMPAS, GTA_FACES, GTA_LAYERS, GTA_SKINS, type GtaItem, type GtaRegion, type GtaSlot } from "./studyAvatarCatalog";

export const STUDY_AVATAR_URL = "golfinho-asset://office/study/avatars/";
export const STUDY_AVATAR_SLOTS: GtaSlot[] = ["top", "legs", "feet", "hair", "head", "glasses", "neck", "wrist", "vest", "back"];

type TextureChoices = Partial<Record<GtaSlot, string>>;
export type StudyAvatarLook = Look & Record<string, unknown> & {
  gta: Record<GtaSlot, number>;
  gx: { skin?: string; face?: number; layers: Record<string, number>; tex: TextureChoices };
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function parseStudyAvatarLook(value: unknown, seed: number): StudyAvatarLook {
  const classic = parseLook(value, seed);
  const raw = fields(value);
  const data = GTA_CLOTHES[classic.body];
  const gta = {} as StudyAvatarLook["gta"];
  const selection = fields(raw.gta);
  for (const slot of STUDY_AVATAR_SLOTS) {
    const previous = selection[slot];
    const items = data.items.filter((item) => item.slot === slot);
    gta[slot] = items.find((item) => item.n === previous)?.n
      ?? (GTA_ACC_SLOTS.includes(slot) || (slot === "hair" && previous === 0) ? 0 : items.find((item) => !item.premium)?.n ?? 0);
  }

  const extra = fields(raw.gx);
  const skin = GTA_SKINS.find((item) => item.id === extra.skin)?.id;
  const maxFace = GTA_FACES[classic.body][skin ?? "whi"];
  const face = typeof extra.face === "number"
    ? Number.isInteger(extra.face) && extra.face >= 1 && extra.face <= maxFace ? extra.face : 1
    : undefined;
  const layers: Record<string, number> = {};
  const selectedLayers = fields(extra.layers);
  for (const layer of GTA_LAYERS) {
    const n = selectedLayers[layer.kind];
    if (layer.bodies.includes(classic.body) && typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= layer.count) {
      layers[layer.kind] = n;
    }
  }
  const tex: TextureChoices = {};
  const selectedTextures = fields(extra.tex);
  for (const slot of STUDY_AVATAR_SLOTS) {
    const node = data.items.find((item) => item.slot === slot && item.n === gta[slot])?.node;
    if (!node) continue;
    const stamp = GTA_ESTAMPAS.find((item) => item.id === selectedTextures[slot] && item.on[classic.body] === node);
    if (stamp) tex[slot] = stamp.id;
  }
  return { ...classic, gta, gx: { ...(skin ? { skin } : {}), ...(face ? { face } : {}), layers, tex } };
}

export function studyAvatarParts(look: StudyAvatarLook): Map<string, GtaItem | null> {
  const catalog = GTA_CLOTHES[look.body];
  const selection = catalog.items.filter((item) => look.gta[item.slot] === item.n);
  const coverHair = selection.some((item) => item.hidesHair);
  const hidden = new Set(selection.flatMap((item) => item.hides));
  const parts = new Map<string, GtaItem | null>();
  for (const node of catalog.base) {
    if (!hidden.has(node)) parts.set(node, null);
  }
  for (const item of selection) {
    if (!(coverHair && item.slot === "hair")) parts.set(item.node, item);
  }
  return parts;
}

export function studyAvatarSkinPaths(look: StudyAvatarLook, region: GtaRegion): string[] {
  const { skin, face, layers } = look.gx;
  const overlays = GTA_LAYERS.filter((layer) => layer.region === region && layers[layer.kind] && layer.bodies.includes(look.body));
  if (!skin && !overlays.length && !(region === "head" && face)) return [];
  const base = region === "head" ? `face/${skin ?? "whi"}_${face ?? 1}` : `skin/${skin ?? "whi"}_${region}`;
  return [`${look.body}/${base}`, ...overlays.map((layer) => `layer/${layer.kind}/${layers[layer.kind]}`)];
}
