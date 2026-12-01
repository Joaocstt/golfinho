import { UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AvatarFrame } from "./studyAvatarFraming";
import { StudyAvatarStage, type AvatarThumbnail } from "./studyAvatarStage";

export type { AvatarFrame, AvatarThumbnail };

interface StudyAvatarPreviewProps {
  look: Record<string, unknown>;
  seed?: number;
  frame?: AvatarFrame;
  showcase?: boolean;
  dance?: number;
  focusRevision?: number;
  onThumbnail?: (renderer: AvatarThumbnail | null) => void;
}

export function StudyAvatarPreview({
  look, seed = 0, frame = "full", showcase = false, dance = 0, focusRevision = 0, onThumbnail,
}: StudyAvatarPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<StudyAvatarStage | null>(null);
  const drag = useRef<{ id: number; x: number } | null>(null);
  const publishThumbnail = useRef(onThumbnail);
  publishThumbnail.current = onThumbnail;
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;

    function showFallback() {
      stage.current?.dispose();
      stage.current = null;
      publishThumbnail.current?.(null);
      setUnavailable(true);
    }

    try {
      const context = typeof WebGL2RenderingContext === "undefined" ? null : surface.getContext("webgl2", { antialias: true, alpha: true });
      if (!context) {
        showFallback();
        return;
      }
      stage.current = new StudyAvatarStage(surface, context, seed, showcase, showFallback);
      setUnavailable(false);
    } catch {
      showFallback();
      return;
    }
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? surface.clientHeight : 1;
      stage.current?.magnify(event.deltaY * scale);
    };
    surface.addEventListener("wheel", zoom, { passive: false });
    surface.addEventListener("webglcontextlost", showFallback);
    return () => {
      surface.removeEventListener("wheel", zoom);
      surface.removeEventListener("webglcontextlost", showFallback);
      stage.current?.dispose();
      stage.current = null;
      publishThumbnail.current?.(null);
      drag.current = null;
    };
  }, [seed, showcase]);

  useEffect(() => {
    stage.current?.sync(look, frame, dance, focusRevision);
  }, [look, frame, dance, focusRevision, seed, showcase]);

  useEffect(() => {
    onThumbnail?.(stage.current?.thumbnail ?? null);
  }, [onThumbnail, seed, showcase]);

  return <div className={`study-avatar-stage${showcase ? " study-avatar-stage-showcase" : ""}`}>
    <canvas
      ref={canvas}
      hidden={unavailable}
      style={{ display: unavailable ? "none" : "block", width: "100%", height: "100%", touchAction: "none" }}
      tabIndex={0}
      aria-label="Prévia 3D do avatar"
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
      title="Arraste para girar · use a roda do mouse para aproximar"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = { id: event.pointerId, x: event.clientX };
        stage.current?.rotate(0);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        stage.current?.rotate((event.clientX - drag.current.x) * 0.012);
        drag.current.x = event.clientX;
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const viewport = stage.current;
        if (!viewport) return;
        switch (event.key) {
          case "ArrowLeft": viewport.rotate(-0.16); break;
          case "ArrowRight": viewport.rotate(0.16); break;
          case "ArrowUp": viewport.magnify(-100); break;
          case "ArrowDown": viewport.magnify(100); break;
          case "Home": viewport.resetFrame(); break;
          default: return;
        }
        event.preventDefault();
      }}
    />
    {unavailable && <div className="study-avatar-stage-fallback" role="status">
      <UserRound size={44} aria-hidden="true" />
      <span>Prévia 3D indisponível.</span>
    </div>}
  </div>;
}
