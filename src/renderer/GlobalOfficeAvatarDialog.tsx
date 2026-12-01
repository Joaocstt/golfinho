import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Shirt, UserRound, X } from "lucide-react";
import { Button } from "./ui";
import { parseStudyAvatarLook } from "./office3d/studyAvatarLook";
import "./globalOfficeAvatar.css";

const Editor = lazy(async () => ({ default: (await import("./office3d/studyAvatarEditor")).StudyAvatarEditor }));
const Shop = lazy(async () => ({ default: (await import("./office3d/studyAvatarShop")).StudyAvatarShop }));

export type GlobalOfficeAvatarTab = "personagem" | "vitrine";

export function GlobalOfficeAvatarDialog({ look, seed, initialTab, inactive, onClose, onSave, onEditDesk }: {
  look: Record<string, unknown>;
  seed: number;
  initialTab: GlobalOfficeAvatarTab;
  inactive?: boolean;
  onClose(): void;
  onSave(look: Record<string, unknown>): Promise<void>;
  onEditDesk(): void;
}) {
  const [saved, setSaved] = useState(() => parseStudyAvatarLook(look, seed));
  const [draft, setDraft] = useState(saved);
  const [tab, setTab] = useState(initialTab);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const creator = tab === "personagem";
  const changed = JSON.stringify(saved) !== JSON.stringify(draft);
  useEffect(() => { if (!inactive) dialog.current?.focus(); }, [inactive]);

  const change = (next: Record<string, unknown>) => {
    if (saving.current) return;
    setDraft(parseStudyAvatarLook(next, seed));
    setError("");
    setStatus("");
  };
  const discard = () => {
    change(saved);
  };
  const close = () => {
    if (!saving.current) onClose();
  };
  const save = async () => {
    if (saving.current || !changed) return;
    saving.current = true;
    setPending(true);
    setError("");
    setStatus("");
    try {
      await onSave(draft);
      setSaved(draft);
      setStatus("Personagem salvo.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  return <div className="look-modal global-office-avatar-modal" hidden={inactive}>
    <div className="look-dialog global-office-avatar" ref={dialog} tabIndex={-1}
      role="dialog" aria-modal="true" aria-label="Aparência no escritório" onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}>
      <header>
        <div className="global-office-avatar-tabs" role="tablist" aria-label="Personalização">
          <button type="button" id="office-avatar-personagem" role="tab" aria-controls="office-avatar-options"
            aria-selected={creator} onClick={() => setTab("personagem")}><UserRound size={16} />Personagem</button>
          <button type="button" id="office-avatar-vitrine" role="tab" aria-controls="office-avatar-options"
            aria-selected={!creator} onClick={() => setTab("vitrine")}><Shirt size={16} />Vitrine</button>
        </div>
        <Button icon={<X size={17} />} aria-label="Fechar personalização" disabled={pending} onClick={close} />
      </header>
      <div className="global-office-avatar-options" role="tabpanel" id="office-avatar-options" aria-labelledby={`office-avatar-${tab}`}>
        <Suspense fallback={<p className="global-office-avatar-loading">Carregando personalização…</p>}>
          {creator ? <Editor look={draft} seed={seed} onChange={change} />
            : <Shop look={draft} baseLook={saved} seed={seed} onChange={change}
                onEditDesk={() => { if (!saving.current) onEditDesk(); }} />}
        </Suspense>
      </div>
      <footer>
        <div className="global-office-avatar-status">
          {error && <p role="alert">{error}</p>}
          {status && <p role="status">{status}</p>}
        </div>
        <Button disabled={pending || (!creator && !changed)} onClick={creator ? close : discard}>{creator ? "Cancelar" : "Descartar"}</Button>
        <Button variant="primary" disabled={pending || !changed} onClick={() => void save()}>
          {pending ? "Salvando…" : creator ? "Salvar personagem" : "Salvar"}
        </Button>
      </footer>
    </div>
  </div>;
}
