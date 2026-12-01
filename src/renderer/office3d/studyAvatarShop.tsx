import { useEffect, useRef, useState } from "react";
import { CLOTH_COLORS, GLASSES_LED_COLORS, HAIR_COLORS, type Body, type GlassesLed } from "./avatar";
import { PET_COLORS } from "./pets";
import { studyAvatarAvailability } from "./studyAvatar";
import { GTA_ACC_SLOTS, GTA_CLOTHES, type GtaSlot } from "./studyAvatarCatalog";
import { parseStudyAvatarLook, type StudyAvatarLook } from "./studyAvatarLook";
import { StudyAvatarPreview } from "./studyAvatarPreview";
import { getAvatarShopItems, SHOP_CATEGORIES, type ShopCategory, type ShopItem } from "./studyAvatarShopCatalog";

interface StudyAvatarShopProps {
  look: Record<string, unknown>;
  baseLook?: Record<string, unknown>;
  onChange: (look: Record<string, unknown>) => void;
  onEditDesk: () => void;
  onDiscard?: () => void;
  seed?: number;
}

const LED_MODES: { value: GlassesLed; label: string }[] = [
  { value: "fixo", label: "Cor fixa" },
  { value: "rgb", label: "RGB" },
  { value: "pulsar", label: "Pulsar" },
];

function isWearing(item: ShopItem, look: StudyAvatarLook): boolean {
  if (item.kind === "desk") return false;
  if (item.kind === "classic") return look[item.slot] === item.value;
  return look.gta[item.slot] === item.value
    && (!item.requiresVariant || item.variants.some(({ id }) => id === look.gx.tex[item.slot]));
}

function Swatches({ label, colors, value, onChange }: {
  label: string;
  colors: string[];
  value: string;
  onChange: (color: string) => void;
}) {
  return <div className="shop-swatches" role="group" aria-label={label}>
    {colors.map((color) => <button key={color} type="button" title={color} aria-label={color}
      aria-pressed={color === value} className={`shop-swatch${color === value ? " on" : ""}`}
      style={{ backgroundColor: color }} onClick={() => onChange(color)} />)}
  </div>;
}

export function StudyAvatarShop({ look, baseLook, onChange, onEditDesk, onDiscard, seed = 0 }: StudyAvatarShopProps) {
  const initialLook = useRef(look);
  const [available, setAvailable] = useState<Record<Body, boolean> | null>(null);
  const [category, setCategory] = useState<ShopCategory>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [focusRevision, setFocusRevision] = useState(0);
  useEffect(() => {
    let mounted = true;
    void studyAvatarAvailability().then((result) => { if (mounted) setAvailable(result); });
    return () => { mounted = false; };
  }, []);

  const visual = parseStudyAvatarLook(look, seed);
  const saved = parseStudyAvatarLook(baseLook ?? initialLook.current, seed);
  const items = available ? getAvatarShopItems(visual.body, available[visual.body]) : [];
  const item = items.find((entry) => entry.key === selected && isWearing(entry, visual));
  const activeCategory = category !== "all" && items.some((entry) => entry.category === category) ? category : "all";
  const change = (patch: Record<string, unknown>) => onChange({ ...look, ...patch });

  const changeStudy = (slot: GtaSlot, value: number, variant?: string) => {
    const tex = { ...visual.gx.tex };
    if (variant) tex[slot] = variant;
    else delete tex[slot];
    change({ gta: { ...visual.gta, [slot]: value }, gx: { ...visual.gx, tex } });
  };

  const remove = (entry: Exclude<ShopItem, { kind: "desk" }>) => {
    const restoresSaved = !isWearing(entry, saved) && saved.body === visual.body;
    if (entry.kind === "study") {
      const { slot } = entry;
      if (restoresSaved) changeStudy(slot, saved.gta[slot], saved.gx.tex[slot]);
      else {
        const standard = GTA_ACC_SLOTS.includes(slot) ? 0
          : GTA_CLOTHES[visual.body].items.find((part) => part.slot === slot && !part.premium)?.n ?? 0;
        changeStudy(slot, standard);
      }
    } else {
      const withoutItem = entry.slot === "hair" ? (visual.body === "female" ? "hair_buzzedfemale" : "hair_buzzed") : "none";
      change({ [entry.slot]: restoresSaved ? saved[entry.slot] : withoutItem });
    }
    setSelected(null);
  };

  const select = (entry: ShopItem) => {
    if (entry.kind === "desk") { onEditDesk(); return; }
    if (isWearing(entry, visual)) { remove(entry); return; }
    if (entry.kind === "study") {
      const original = entry.variants.find(({ id }) => id === saved.gx.tex[entry.slot])?.id;
      changeStudy(entry.slot, entry.value, original ?? (entry.requiresVariant ? entry.variants[0]?.id : undefined));
    } else change({ [entry.slot]: entry.value });
    setSelected(entry.key);
    setFocusRevision((revision) => revision + 1);
  };

  const selectedColor = item?.color;
  const variants = item?.kind === "study" ? item.variants : [];
  const variant = item?.kind === "study" ? visual.gx.tex[item.slot] : undefined;

  return <div className="study-avatar-shop">
    <div className="shop-left">
      <div className="shop-stage">
        <StudyAvatarPreview look={look} seed={seed} frame={item?.frame ?? "full"} focusRevision={focusRevision} showcase />
        <span className="shop-hint">{item?.label ?? "Escolha um item para experimentar"} · arraste para girar</span>
      </div>
      <div className="shop-panel">
        <div className="shop-info" aria-live="polite">
          {item && item.kind !== "desk" ? <>
            <div className="shop-panel-head">
              <span className="shop-panel-emoji" aria-hidden="true">{item.emoji}</span>
              <div className="shop-panel-description">
                <strong>{item.label}</strong>
                <span>{item.description}</span>
              </div>
              <button className="shop-remove" type="button" onClick={() => remove(item)}>Tirar</button>
            </div>
            {item.kind === "study" && variants.length > 0 && <label className="shop-options">
              <span>Estampa</span>
              <select value={variant ?? ""} onChange={(event) => changeStudy(item.slot, item.value, event.currentTarget.value)}>
                {!item.requiresVariant && <option value="">Padrão</option>}
                {variants.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
              </select>
            </label>}
            {selectedColor && !variant && <div className="shop-options">
              <span>Cor</span>
              <Swatches label="Cor" colors={selectedColor === "hairColor" ? HAIR_COLORS : selectedColor === "petColor" ? PET_COLORS : CLOTH_COLORS}
                value={visual[selectedColor]} onChange={(color) => change({ [selectedColor]: color })} />
            </div>}
            {item.led && <div className="shop-options">
              <span>LED</span>
              <div className="shop-led-modes" role="group" aria-label="Efeito do LED">
                {LED_MODES.map(({ value, label }) => <button type="button" key={value} aria-pressed={visual.ledMode === value}
                  className={visual.ledMode === value ? "on" : undefined} onClick={() => change({ ledMode: value })}>{label}</button>)}
              </div>
              <Swatches label="Cor do LED" colors={GLASSES_LED_COLORS} value={visual.led} onChange={(led) => change({ led })} />
            </div>}
            {item.coversHair && <p>Cobre o cabelo enquanto você usa.</p>}
          </> : <p>Experimente um item da vitrine. Você pode combinar peças de várias categorias.</p>}
        </div>
        {onDiscard && JSON.stringify(visual) !== JSON.stringify(saved) && <button type="button" className="shop-discard"
          onClick={() => { setSelected(null); onDiscard(); }}>Descartar alterações</button>}
      </div>
    </div>
    <div className="shop-side">
      <div className="shop-cats" role="group" aria-label="Categorias da loja">
        {SHOP_CATEGORIES.map(({ id, label }) => {
          const count = id === "all" ? items.length : items.filter((entry) => entry.category === id).length;
          if (!count) return null;
          const active = activeCategory === id;
          return <button type="button" className={`shop-cat${active ? " on" : ""}`} aria-pressed={active} key={id}
            onClick={() => setCategory(id)}><span>{label}</span>{" "}<span className="shop-count">{count}</span></button>;
        })}
      </div>
      <div className="shop-grid">
        {!available && <p role="status">Carregando a vitrine…</p>}
        {items.filter((entry) => activeCategory === "all" || entry.category === activeCategory).map((entry) => {
          const wearing = isWearing(entry, visual);
          const wasWearing = isWearing(entry, saved);
          return <button type="button" key={entry.key} className={`shop-tile${item?.key === entry.key ? " sel" : ""}${wearing ? " wearing" : ""}`}
            aria-pressed={entry.kind === "desk" ? undefined : wearing} onClick={() => select(entry)}>
            <span className="shop-emoji" aria-hidden="true">{entry.emoji}</span>
            <strong className="shop-name">{entry.label}</strong>{" "}
            <span className="shop-tags">
              {entry.led && <><span className="shop-tag led">LED</span>{" "}</>}
              {entry.color && <><span className="shop-tag">Cor à escolha</span>{" "}</>}
              {entry.kind === "study" && entry.variants.length > 0 && <><span className="shop-tag">Estampas</span>{" "}</>}
              {wearing && <span className={`shop-tag ${wasWearing ? "on" : "pv"}`}>{wasWearing ? "Vestindo" : "Prévia"}</span>}
              {!wearing && wasWearing && <span className="shop-tag off">Removido</span>}
            </span>
          </button>;
        })}
      </div>
    </div>
  </div>;
}
