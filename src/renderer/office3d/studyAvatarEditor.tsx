import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  BACKS, CLOTH_COLORS, FACES, GLASSES, GLASSES_LED_COLORS, HAIRS, HAIR_COLORS, HANDS, HATS, NECKS,
  OUTFITS, SKIN_TONES, defaultLook, hasLed, hasTint, type Body, type Look,
} from "./avatar";
import { PETS, PET_COLORS } from "./pets";
import { studyAvatarAvailability } from "./studyAvatar";
import { GTA_ACC_SLOTS, GTA_CLOTHES, GTA_ESTAMPAS, GTA_FACES, GTA_LAYERS, GTA_SKINS, type GtaLayer, type GtaSlot } from "./studyAvatarCatalog";
import { parseStudyAvatarLook, type StudyAvatarLook } from "./studyAvatarLook";
import { StudyAvatarPreview, type AvatarFrame, type AvatarThumbnail } from "./studyAvatarPreview";

type Choice<T extends string | number> = { id: T; label: string; badge?: string };
type Tile<T extends string | number> = Choice<T> & { look: Record<string, unknown>; caption?: string };
type ColorKey = "skin" | "hairColor" | "shirt" | "pants" | "shoes" | "hatColor" | "outfitColor" | "petColor" | "led";

const TABS = [
  { id: "body", label: "Corpo", frame: "full" },
  { id: "face", label: "Rosto", frame: "head" },
  { id: "hair", label: "Cabelo", frame: "head" },
  { id: "clothes", label: "Roupas", frame: "full" },
  { id: "accessories", label: "Acessórios", frame: "neck" },
  { id: "tattoos", label: "Tatuagens", frame: "full", badge: "💎" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const BODY_CHOICES = [{ id: "male", label: "Masculino" }, { id: "female", label: "Feminino" }] as const;
const SLEEVE_CHOICES = [{ id: "short", label: "Curtas" }, { id: "long", label: "Compridas" }] as const;
const LED_CHOICES = [{ id: "fixo", label: "Cor fixa" }, { id: "rgb", label: "RGB" }, { id: "pulsar", label: "Pulsar" }] as const;
const BEARD_CHOICES = [{ id: "no", label: "Sem barba" }, { id: "yes", label: "Com barba" }] as const;

const SLOT_DETAILS: Record<GtaSlot, { title: string; item: string; frame: AvatarFrame }> = {
  top: { title: "Parte de cima", item: "Camisa", frame: "torso" },
  vest: { title: "Colete", item: "Colete", frame: "torso" },
  legs: { title: "Calça", item: "Calça", frame: "legs" },
  feet: { title: "Calçado", item: "Calçado", frame: "feet" },
  hair: { title: "Cabelo", item: "Cabelo", frame: "head" },
  head: { title: "Na cabeça", item: "Acessório", frame: "head" },
  glasses: { title: "Óculos", item: "Óculos", frame: "head" },
  neck: { title: "Pescoço", item: "Acessório", frame: "neck" },
  wrist: { title: "Pulso", item: "Acessório", frame: "torso" },
  back: { title: "Costas", item: "Acessório", frame: "back" },
};

const CLASSIC_ACCESSORIES = [
  ["hat", "Na cabeça", HATS, "head"],
  ["glasses", "Óculos", GLASSES, "head"],
  ["neck", "Pescoço", NECKS, "neck"],
  ["back", "Costas", BACKS, "back"],
  ["hands", "Mãos e pulsos", HANDS, "torso"],
] as const;

const STUDY_CLOTHING_SLOTS = ["top", "vest", "legs", "feet"] as const;
const STUDY_ACCESSORY_SLOTS = ["head", "glasses", "neck", "wrist", "back"] as const;
const STUDY_RANDOM_SLOTS = ["top", "legs", "feet", "hair"] as const;
const PREMIUM_BEARDS = new Set([3, 4, 9, 10, 11, 12, 13, 19]);

const visibleTiles = new WeakMap<Element, (visible: boolean) => void>();
let tileObserver: IntersectionObserver | undefined;

function observeTile(element: HTMLButtonElement, setVisible: (visible: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") {
    setVisible(true);
    return;
  }
  tileObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) visibleTiles.get(entry.target)?.(entry.isIntersecting);
  });
  visibleTiles.set(element, setVisible);
  tileObserver.observe(element);
  return () => {
    visibleTiles.delete(element);
    tileObserver?.unobserve(element);
  };
}

function Group({ label, children, badge }: { label: string; children: ReactNode; badge?: string }) {
  const id = useId();
  return <div className="char-group" role="group" aria-labelledby={id}>
    <span className="field-label" id={id}>{label}{badge && <span aria-hidden="true"> {badge}</span>}</span>
    {children}
  </div>;
}

function Segmented<T extends string>({ choices, value, onChange, className = "" }: {
  choices: readonly Choice<T>[]; value: T; onChange: (value: T) => void; className?: string;
}) {
  return <div className={`segmented ${className}`.trim()}>
    {choices.map(({ id, label, badge }) => <button
      key={id} type="button" className={id === value ? "on" : undefined}
      aria-pressed={id === value} onClick={() => onChange(id)}
    >
      {label}{badge && <span aria-hidden="true"> {badge}</span>}
    </button>)}
  </div>;
}

function Swatches({ colors, value, onChange, round }: {
  colors: readonly string[]; value: string; onChange: (color: string) => void; round?: boolean;
}) {
  return <div className={round ? "swatches round" : "swatches"}>
    {colors.map((color) => {
      const selected = color.toLowerCase() === value.toLowerCase();
      return <button
        key={color} type="button" className={selected ? "swatch on" : "swatch"} style={{ backgroundColor: color }}
        aria-label={color} title={color} aria-pressed={selected} onClick={() => onChange(color)}
      />;
    })}
    <input
      className="swatch-custom" type="color" aria-label="Outra cor" title="Outra cor"
      value={value} onChange={(event) => onChange(event.currentTarget.value)}
    />
  </div>;
}

function TileButton({ tile, selected, frame, onSelect, thumbnail }: {
  tile: Tile<string | number>; selected: boolean; frame: AvatarFrame; onSelect: () => void; thumbnail?: AvatarThumbnail;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState<string>();
  const [missing, setMissing] = useState(false);
  const recipe = JSON.stringify(tile.look);

  useEffect(() => {
    if (button.current) return observeTile(button.current, setVisible);
  }, []);

  useEffect(() => {
    if (!visible || !thumbnail) return;
    let active = true;
    void thumbnail(JSON.parse(recipe), frame).then((result) => {
      if (!active) return;
      if (result) setImage(result);
      setMissing(!result);
    }, () => {
      if (active) setMissing(true);
    });
    return () => { active = false; };
  }, [thumbnail, frame, recipe, visible]);

  return <button
    ref={button} type="button" className={selected ? "char-tile on" : "char-tile"} title={tile.label}
    aria-label={tile.label} aria-pressed={selected} onClick={onSelect}
  >
    {(image || (thumbnail && !missing)) && <img src={image} alt="" draggable={false} />}
    <span className="char-tile-cap">{tile.caption ?? tile.label}</span>
    {tile.badge && <span className="char-tile-badge" aria-hidden="true">{tile.badge}</span>}
  </button>;
}

function Tiles<T extends string | number>({ choices, value, frame, onChange, thumbnail }: {
  choices: readonly Tile<T>[]; value: T | undefined; frame: AvatarFrame;
  onChange: (value: T) => void; thumbnail?: AvatarThumbnail;
}) {
  return <div className="char-tiles">
    {choices.map((tile) => <TileButton
      key={tile.id} tile={tile} selected={tile.id === value} frame={frame}
      thumbnail={thumbnail} onSelect={() => onChange(tile.id)}
    />)}
  </div>;
}

function withSlot(look: StudyAvatarLook, slot: GtaSlot, item: number, stamp?: string): StudyAvatarLook {
  return { ...look, gta: { ...look.gta, [slot]: item }, gx: { ...look.gx, tex: { ...look.gx.tex, [slot]: stamp } } };
}

function withExtras(look: StudyAvatarLook, patch: Partial<StudyAvatarLook["gx"]>): StudyAvatarLook {
  return { ...look, gx: { ...look.gx, ...patch } };
}

function thumbnailLook(look: StudyAvatarLook, study: boolean): StudyAvatarLook {
  return {
    ...look, glasses: "none", hat: "none", face: "none", neck: "none", back: "none", hands: "none", pet: "none",
    gta: { ...look.gta, head: 0, glasses: 0, neck: 0, wrist: 0, vest: 0, back: 0 },
    gx: { skin: look.gx.skin, face: look.gx.face, layers: {}, tex: {} },
    ...(study && { outfit: "none", beard: false }),
  };
}

function randomLook(look: StudyAvatarLook, study: boolean, availability: Record<Body, boolean> | null): StudyAvatarLook {
  const base = defaultLook(Math.floor(Math.random() * 1e9));
  const body = availability?.[base.body] === study ? base.body : look.body;
  const randomized = {
    ...look, body, skin: base.skin, hair: base.hair, hairColor: base.hairColor,
    beard: body === "male" && base.beard, shirt: base.shirt, sleeves: base.sleeves, pants: base.pants, shoes: base.shoes,
  };
  if (!study) return randomized;

  const gta = { ...look.gta };
  const tex = { ...look.gx.tex };
  for (const slot of STUDY_RANDOM_SLOTS) {
    const choices = GTA_CLOTHES[body].items.filter((item) => item.slot === slot && !item.premium);
    gta[slot] = choices[Math.floor(Math.random() * choices.length)]?.n ?? 0;
    delete tex[slot];
  }
  return { ...randomized, gta, gx: { layers: {}, tex } };
}

interface StudyAvatarEditorProps {
  look: Record<string, unknown>;
  onChange: (look: Record<string, unknown>) => void;
  seed?: number;
}

export function StudyAvatarEditor({ look, onChange, seed = 0 }: StudyAvatarEditorProps) {
  const [availability, setAvailability] = useState<Record<Body, boolean> | null>(null);
  const [tab, setTab] = useState<Tab>("body");
  const [categories, setCategories] = useState<Partial<Record<GtaSlot, string>>>({});
  const [focus, setFocus] = useState<{ frame: AvatarFrame; revision: number }>({ frame: "full", revision: 0 });
  const [dance, setDance] = useState(0);
  const [thumbnail, setThumbnail] = useState<AvatarThumbnail>();
  const registerThumbnail = useCallback((fn: AvatarThumbnail | null) => setThumbnail(() => fn ?? undefined), []);
  const panel = useRef<HTMLDivElement>(null);
  const tabId = useId();

  useEffect(() => {
    let active = true;
    void studyAvatarAvailability().then((result) => { if (active) setAvailability(result); });
    return () => { active = false; };
  }, []);

  const visual = useMemo(() => parseStudyAvatarLook(look, seed), [look, seed]);
  const study = availability?.[visual.body] === true;
  const tabs = TABS.filter((item) => study || item.id !== "tattoos");
  const activeTab = tabs.find((item) => item.id === tab) ?? tabs[0];
  const sample = thumbnailLook(visual, study);
  const items = GTA_CLOTHES[visual.body].items;
  const update = (next: StudyAvatarLook) => onChange(parseStudyAvatarLook(next, seed));
  const frameAt = (frame: AvatarFrame) => setFocus((previous) => ({ frame, revision: previous.revision + 1 }));
  const switchTab = (next: (typeof TABS)[number]) => {
    if (next.id === activeTab.id) return;
    setTab(next.id);
    frameAt(next.frame);
    if (panel.current) panel.current.scrollTop = 0;
  };
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
    const next = keys[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    const nextTab = tabs[(next + tabs.length) % tabs.length];
    switchTab(nextTab);
    document.getElementById(`${tabId}-${nextTab.id}`)?.focus();
  };

  const colors = (key: ColorKey, title: string, frame: AvatarFrame, palette = CLOTH_COLORS, round = false, tint = false) =>
    <Group label={title} badge={tint ? "🎨" : undefined}>
      <Swatches colors={palette} value={visual[key]} round={round} onChange={(color) => {
        frameAt(frame);
        update({ ...visual, [key]: color });
      }} />
    </Group>;

  const tiles = <T extends string | number,>(
    choices: readonly Tile<T>[], value: T | undefined, frame: AvatarFrame, next: (value: T) => StudyAvatarLook,
  ) => <Tiles choices={choices} value={value} frame={frame} thumbnail={thumbnail} onChange={(chosen) => {
    frameAt(frame);
    update(next(chosen));
  }} />;

  const classicOptions = <K extends keyof Look,>(
    key: K, label: string, choices: readonly { id: Look[K] & string; label: string; premium?: boolean }[], frame: AvatarFrame,
  ) => <Group key={key} label={label}>
    {tiles(choices.map((choice) => ({
      ...choice, badge: choice.premium ? "💎" : undefined, look: { ...sample, [key]: choice.id },
    })), visual[key] as Look[K] & string, frame, (chosen) => ({ ...visual, [key]: chosen }))}
  </Group>;

  const renderSlot = (slot: GtaSlot) => {
    const availableItems = items.filter((item) => item.slot === slot);
    if (!availableItems.length) return null;

    const { title, frame, item: itemName } = SLOT_DETAILS[slot];
    const plain: Tile<number>[] = availableItems.map((item) => {
      const matches = item.label ? availableItems.filter((other) => other.label === item.label) : [];
      const label = matches.length > 1
        ? `${item.label} ${matches.indexOf(item) + 1}`
        : item.label || `${itemName} ${item.n}`;
      return {
        id: item.n, label, badge: (item.gray ? "🎨" : "") + (item.premium ? "💎" : ""),
        look: withSlot(sample, slot, item.n),
      };
    });
    if (slot === "hair" || GTA_ACC_SLOTS.includes(slot)) {
      plain.unshift({ id: 0, label: slot === "hair" ? "Sem cabelo" : "Nada", look: withSlot(sample, slot, 0) });
    }

    const stamped = new Map<string, (Tile<string> & { model: number })[]>();
    for (const stamp of GTA_ESTAMPAS) {
      const base = availableItems.find((item) => item.node === stamp.on[visual.body]);
      if (!base) continue;
      const list = stamped.get(stamp.group) ?? [];
      list.push({ id: stamp.id, label: stamp.label, model: base.n, badge: "💎", look: withSlot(sample, slot, base.n, stamp.id) });
      stamped.set(stamp.group, list);
    }
    const currentStamp = visual.gx.tex[slot];
    const equippedCategory = [...stamped].find(([, list]) => list.some((stamp) => stamp.id === currentStamp))?.[0] ?? "";
    const chosenCategory = categories[slot];
    const category = chosenCategory === "" || (chosenCategory && stamped.has(chosenCategory)) ? chosenCategory : equippedCategory;
    const activeStamps = stamped.get(category);

    return <Group key={slot} label={title}>
      {stamped.size > 0 && <Segmented
        className="char-cats" value={category}
        choices={[{ id: "", label: "Comuns" }, ...Array.from(stamped.keys(), (id) => ({ id, label: id, badge: "💎" }))]}
        onChange={(id) => setCategories((previous) => ({ ...previous, [slot]: id }))}
      />}
      {activeStamps
        ? tiles(activeStamps, currentStamp, frame, (chosen) => {
          const stamp = activeStamps.find((item) => item.id === chosen);
          return stamp ? withSlot(visual, slot, stamp.model, stamp.id) : visual;
        })
        : tiles(plain, currentStamp ? undefined : visual.gta[slot], frame, (chosen) => withSlot(visual, slot, chosen))}
    </Group>;
  };

  const tintable = (...slots: readonly GtaSlot[]) =>
    items.some((item) => slots.includes(item.slot) && item.gray && visual.gta[item.slot] === item.n && !visual.gx.tex[item.slot]);

  const layerGroup = (layer: GtaLayer) => {
    const frame = layer.kind.includes("back") ? "back" : layer.region;
    const choices = Array.from({ length: layer.count + 1 }, (_, index) => ({
      id: index, label: index ? `${layer.label} ${index}` : "Nada",
      caption: index ? String(index) : undefined,
      badge: layer.kind === "beard" && PREMIUM_BEARDS.has(index) ? "💎" : undefined,
      look: withExtras(sample, { layers: index ? { [layer.kind]: index } : {} }),
    }));
    return <Group key={layer.kind} label={layer.label} badge={layer.premium ? "💎" : undefined}>
      {tiles(choices, visual.gx.layers[layer.kind] ?? 0, frame, (chosen) =>
        withExtras(visual, { layers: { ...visual.gx.layers, [layer.kind]: chosen } }))}
    </Group>;
  };

  const layers = (premium: boolean) => GTA_LAYERS
    .filter((layer) => layer.premium === premium && layer.bodies.includes(visual.body))
    .map(layerGroup);

  const studyControls = () => {
    switch (activeTab.id) {
      case "body":
        return <>
          <Group label="Pele">
            {tiles([{ id: "", label: "Cor da paleta" }, ...GTA_SKINS].map((skin) => ({
              ...skin, look: withExtras(sample, { skin: skin.id || undefined, face: undefined }),
            })), visual.gx.skin ?? "", "head", (skin) => withExtras(visual, { skin: skin || undefined, face: undefined }))}
          </Group>
          {!visual.gx.skin && colors("skin", "Tom de pele", "full", SKIN_TONES, true)}
        </>;
      case "face": {
        const count = GTA_FACES[visual.body][visual.gx.skin ?? "whi"];
        const faces = Array.from({ length: count }, (_, index) => ({
          id: index + 1, label: `Rosto ${index + 1}`, caption: String(index + 1),
          look: withExtras(sample, { face: index ? index + 1 : undefined }),
        }));
        return <>
          <Group label="Rosto">{tiles(faces, visual.gx.face ?? 1, "head", (face) =>
            withExtras(visual, { face: face === 1 ? undefined : face }))}</Group>
          {layers(false)}
        </>;
      }
      case "hair":
        return <>{renderSlot("hair")}{tintable("hair") && colors("hairColor", "Cor do cabelo", "head", HAIR_COLORS, true)}</>;
      case "clothes":
        return <>
          {STUDY_CLOTHING_SLOTS.map(renderSlot)}
          {tintable("top") && colors("shirt", "Cor da camisa", "torso", CLOTH_COLORS, false, true)}
          {tintable("legs") && colors("pants", "Cor da calça", "legs", CLOTH_COLORS, false, true)}
          {tintable("feet") && colors("shoes", "Cor do calçado", "feet", CLOTH_COLORS, false, true)}
        </>;
      case "accessories":
        return <>
          {STUDY_ACCESSORY_SLOTS.map(renderSlot)}
          {tintable(...STUDY_ACCESSORY_SLOTS) && colors("hatColor", "Cor dos acessórios", "full", CLOTH_COLORS, false, true)}
        </>;
      case "tattoos":
        return layers(true);
    }
  };

  const classicControls = () => {
    switch (activeTab.id) {
      case "body":
        return <>
          {colors("skin", "Tom de pele", "full", SKIN_TONES, true)}
          {availability && <p className="study-avatar-status">Avatar clássico neste computador.</p>}
        </>;
      case "face":
        return <>
          {visual.body === "male" && <Group label="Barba">
            <Segmented choices={BEARD_CHOICES} value={visual.beard ? "yes" : "no"} onChange={(beard) => {
              frameAt("head");
              update({ ...visual, beard: beard === "yes" });
            }} />
          </Group>}
          {classicOptions("face", "Acessório facial", FACES, "head")}
        </>;
      case "hair":
        return <>
          {classicOptions("hair", "Cabelo", HAIRS, "head")}
          {colors("hairColor", "Cor do cabelo", "head", HAIR_COLORS, true)}
        </>;
      case "clothes":
        return <>
          {colors("shirt", "Camisa", "torso")}
          <Group label="Mangas"><Segmented choices={SLEEVE_CHOICES} value={visual.sleeves} onChange={(sleeves) => {
            frameAt("torso");
            update({ ...visual, sleeves });
          }} /></Group>
          {colors("pants", "Calça", "legs")}
          {colors("shoes", "Calçado", "feet")}
          {classicOptions("outfit", "Por cima", OUTFITS, "torso")}
          {visual.outfit !== "none" && colors("outfitColor", "Cor da roupa", "torso")}
        </>;
      case "accessories":
        return <>
          {CLASSIC_ACCESSORIES.map(([key, label, choices, frame]) => classicOptions(key, label, choices, frame))}
          {classicOptions("pet", "Pet", PETS, "pet")}
          {visual.pet !== "none" && colors("petColor", visual.pet === "robot" ? "Cor do drone" : "Cor do pet", "pet", PET_COLORS)}
          {hasTint(visual) && colors("hatColor", "Cor dos acessórios", "full")}
          {hasLed(visual) && <>
            <Group label="LED"><Segmented choices={LED_CHOICES} value={visual.ledMode} onChange={(ledMode) => update({ ...visual, ledMode })} /></Group>
            {colors("led", "Cor do LED", "full", GLASSES_LED_COLORS, true)}
          </>}
        </>;
    }
  };

  return <div className="study-avatar-editor">
    <div className="study-avatar-visual">
      <StudyAvatarPreview
        look={visual} seed={seed} frame={activeTab.id === tab ? focus.frame : activeTab.frame} focusRevision={focus.revision}
        dance={dance} onThumbnail={registerThumbnail}
      />
      <div className="char-tools">
        <button className="char-tool" type="button" title="Ver o personagem inteiro" onClick={() => frameAt("full")}>Corpo inteiro</button>
        <button className="char-tool" type="button" title="Sortear visual" onClick={() => {
          frameAt("full");
          update(randomLook(visual, study, availability));
        }}>Sortear</button>
        <button className="char-tool" type="button" onClick={() => { frameAt("full"); setDance((count) => count + 1); }}>Dançar</button>
      </div>
    </div>
    <div className="char-panel">
      <div className="char-tabs" role="tablist" aria-label="Personalização do avatar">
        {tabs.map((item, index) => <button
          key={item.id} id={`${tabId}-${item.id}`} type="button" role="tab" aria-controls={`${tabId}-panel`}
          aria-selected={item.id === activeTab.id} tabIndex={item.id === activeTab.id ? 0 : -1}
          className={item.id === activeTab.id ? "on" : undefined}
          onClick={() => switchTab(item)} onKeyDown={(event) => handleTabKey(event, index)}
        >
          {item.label}{"badge" in item && <span aria-hidden="true"> {item.badge}</span>}
        </button>)}
      </div>
      <div
        className="char-controls" ref={panel} role="tabpanel" id={`${tabId}-panel`}
        aria-labelledby={`${tabId}-${activeTab.id}`}
      >
        {activeTab.id === "body" && <Group label="Corpo">
          <Segmented choices={BODY_CHOICES} value={visual.body} onChange={(body) => {
            setCategories({});
            frameAt("full");
            update({ ...visual, body });
          }} />
        </Group>}
        {study ? studyControls() : classicControls()}
      </div>
    </div>
  </div>;
}
