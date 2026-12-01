import { BACKS, FACES, GLASSES, HAIRS, HANDS, HATS, NECKS, OUTFITS, type Body } from "./avatar";
import { PETS } from "./pets";
import { GTA_CLOTHES, GTA_ESTAMPAS, type GtaEstampa, type GtaSlot } from "./studyAvatarCatalog";
import type { AvatarFrame } from "./studyAvatarPreview";

export const SHOP_CATEGORIES = [
  { id: "all", label: "Tudo" },
  { id: "head", label: "Cabeça" },
  { id: "face", label: "Rosto e óculos" },
  { id: "neck", label: "Pescoço" },
  { id: "back", label: "Costas" },
  { id: "hands", label: "Mãos" },
  { id: "clothes", label: "Roupas" },
  { id: "pets", label: "Pets" },
  { id: "desk", label: "Mesa" },
] as const;

export type ShopCategory = typeof SHOP_CATEGORIES[number]["id"];
export type ShopColor = "hairColor" | "hatColor" | "outfitColor" | "petColor" | "shirt" | "pants" | "shoes";
type ClassicSlot = "hair" | "hat" | "glasses" | "face" | "neck" | "back" | "hands" | "outfit" | "pet";

interface ShopItemDetails {
  key: string;
  category: Exclude<ShopCategory, "all">;
  frame: AvatarFrame;
  label: string;
  emoji: string;
  description: string;
  led?: boolean;
  coversHair?: boolean;
  color?: ShopColor;
}

export type ShopItem = ShopItemDetails & (
  | { kind: "classic"; slot: ClassicSlot; value: string }
  | { kind: "study"; slot: GtaSlot; value: number; variants: GtaEstampa[]; requiresVariant?: boolean }
  | { kind: "desk" }
);

const CLASSIC_SECTIONS = [
  { slot: "hat", category: "head", frame: "head", items: HATS },
  { slot: "hair", category: "head", frame: "head", items: HAIRS },
  { slot: "glasses", category: "face", frame: "head", items: GLASSES },
  { slot: "face", category: "face", frame: "head", items: FACES },
  { slot: "neck", category: "neck", frame: "neck", items: NECKS },
  { slot: "back", category: "back", frame: "back", items: BACKS },
  { slot: "hands", category: "hands", frame: "hands", items: HANDS },
  { slot: "outfit", category: "clothes", frame: "torso", items: OUTFITS },
] as const;

const CLASSIC_DETAILS: Record<string, [emoji: string, description: string]> = {
  "hair:hair_afro": ["🌀", "Cabelo volumoso com textura de cachos."],
  "glasses:gamer": ["🕶️", "Óculos com faixa de LED em cor fixa, RGB ou pulso."],
  "glasses:round": ["👓", "Armação redonda dourada."],
  "glasses:aviator": ["😎", "Lentes escuras e ponte dupla."],
  "glasses:vr": ["🥽", "Viseira de realidade virtual com luzes de LED."],
  "hat:cap_front": ["🧢", "Boné com a aba para a frente."],
  "hat:cap_back": ["🧢", "Boné com a aba virada para trás."],
  "hat:beanie": ["🧶", "Gorro de tricô com a barra dobrada."],
  "hat:headset": ["🎧", "Headset com microfone e anéis de LED."],
  "hat:bandana": ["🏴‍☠️", "Bandana estampada com nó atrás."],
  "hat:bucket": ["👒", "Chapéu de aba caída."],
  "hat:cat_ears": ["🐱", "Touca de tricô com orelhas iluminadas."],
  "hat:halo": ["😇", "Auréola luminosa que flutua sobre a cabeça."],
  "hat:horns": ["😈", "Chifres com espiral de LED."],
  "face:mask_led": ["😷", "Máscara com um sorriso no painel de LED."],
  "neck:dj": ["🎵", "Fones de ouvido apoiados no pescoço."],
  "neck:chain": ["📿", "Corrente dourada com pingente do Golfinho."],
  "neck:scarf": ["🧣", "Cachecol de tricô com franjas."],
  "back:backpack": ["🎒", "Mochila com contorno de LED e logo do Golfinho."],
  "back:wings": ["🪽", "Asas translúcidas de LED com faíscas."],
  "hands:watch": ["⌚", "Relógio com tela iluminada."],
  "hands:bracelet": ["💠", "Pulseira de silicone com pontos de LED."],
  "hands:gloves": ["🧤", "Luvas de couro sem dedos, com punho colorido."],
  "outfit:jacket": ["🧥", "Jaqueta com zíper e logo do Golfinho."],
  "outfit:hoodie": ["👕", "Moletom com gola redonda e logo na frente."],
  "outfit:tee": ["👕", "Camiseta de manga curta com logo."],
  "outfit:vest": ["🦺", "Colete puffer sem mangas, com zíper."],
  "outfit:college": ["🧥", "Jaqueta college com mangas creme."],
};

const STUDY_DETAILS: Record<string, [emoji: string, description: string]> = {
  Moicano: ["🤘", "Moicano espetado na cor de cabelo escolhida."],
  Boné: ["🧢", "Boné com a aba para trás."],
  Balaclava: ["🥷", "Balaclava cobrindo o rosto, na cor dos acessórios."],
  Óculos: ["🕶️", "Óculos escuros esportivos."],
  Cordão: ["📿", "Cordão no pescoço."],
  Distintivo: ["🛡️", "Distintivo pendurado no pescoço."],
  Relógio: ["⌚", "Relógio no pulso."],
  Colete: ["🦺", "Colete tático sobre a roupa."],
  "Colete policial": ["👮", "Colete policial com bolsos."],
  Mochila: ["🎒", "Mochila de paraquedas com opções de estampa."],
  Asas: ["🪽", "Asas grandes nas costas."],
  Bota: ["👢", "Bota de cano alto."],
};

const STUDY_SECTIONS: Record<GtaSlot, [ShopItem["category"], AvatarFrame, ShopColor]> = {
  hair: ["head", "head", "hairColor"], head: ["head", "head", "hatColor"], glasses: ["face", "head", "hatColor"],
  neck: ["neck", "neck", "hatColor"], back: ["back", "back", "hatColor"], wrist: ["hands", "hands", "hatColor"],
  vest: ["clothes", "torso", "hatColor"], top: ["clothes", "torso", "shirt"], legs: ["clothes", "legs", "pants"], feet: ["clothes", "feet", "shoes"],
};

const SHIRT_COLLECTIONS = [
  { group: "Times", label: "Camisas de time", emoji: "⚽", description: "Camisa de futebol com estampas de clubes." },
  { group: "Seleções", label: "Camisas de seleção", emoji: "👕", description: "Uniformes de seleções de futebol." },
  { group: "NBA", label: "Regatas de basquete", emoji: "🏀", description: "Regatas com estampas da NBA." },
];

function classicItems(): ShopItem[] {
  return CLASSIC_SECTIONS.flatMap(({ slot, category, frame, items }) => items.filter((item) => item.premium).map((item) => {
    const key = `${slot}:${item.id}`;
    const [emoji, description] = CLASSIC_DETAILS[key] ?? ["👕", ""];
    const color = slot === "outfit" ? "outfitColor" : slot === "hair" ? "hairColor" : "tint" in item && item.tint ? "hatColor" : undefined;
    return {
      kind: "classic", key, slot, category, frame, label: item.label, value: item.id, emoji, description, color,
      led: ("led" in item && item.led) || (slot === "glasses" && (item.id === "gamer" || item.id === "vr")),
      coversHair: "covers" in item && item.covers,
    };
  }));
}

function studyItems(body: Body): ShopItem[] {
  const models = GTA_CLOTHES[body].items;
  const featured = models.filter((item) => item.premium);
  const items: ShopItem[] = featured.map((item) => {
    const [category, frame, color] = STUDY_SECTIONS[item.slot];
    const [emoji, description] = STUDY_DETAILS[item.label] ?? ["👕", ""];
    const matches = featured.filter((other) => other.label === item.label);
    return {
      kind: "study", key: `study:${item.slot}:${item.n}`, slot: item.slot, value: item.n,
      label: matches.length > 1 ? `${item.label} ${matches.indexOf(item) + 1}` : item.label,
      category, frame, emoji, description, color: item.gray ? color : undefined, coversHair: item.hidesHair,
      variants: GTA_ESTAMPAS.filter((variant) => variant.on[body] === item.node),
    };
  });
  for (const { group, ...details } of SHIRT_COLLECTIONS) {
    const variants = GTA_ESTAMPAS.filter((variant) => variant.group === group && variant.on[body]?.startsWith("top_"));
    const model = models.find((item) => item.node === variants[0]?.on[body]);
    if (!model) continue;
    items.push({ kind: "study", key: `shirt:${group}`, slot: "top", value: model.n, requiresVariant: true,
      category: "clothes", frame: "torso", variants, ...details });
  }
  return items;
}

export function getAvatarShopItems(body: Body, study: boolean): ShopItem[] {
  const items = study ? studyItems(body) : classicItems();
  for (const pet of PETS) {
    if (!pet.premium) continue;
    items.push({ kind: "classic", key: `pet:${pet.id}`, slot: "pet", value: pet.id,
      category: "pets", frame: "pet", label: pet.label, emoji: pet.emoji, description: pet.desc, led: pet.led, color: "petColor" });
  }
  items.push({ kind: "desk", key: "desk", category: "desk", frame: "full", label: "Mesa personalizada", emoji: "🖥️",
    description: "Personalize a iluminação e os acessórios da sua mesa." });
  return items;
}
