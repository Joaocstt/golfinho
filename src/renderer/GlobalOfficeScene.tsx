import { Armchair } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import type { GlobalOfficePeer } from "../shared/globalOffice";
import { DESK_COUNT, MEETING, QUIET, ROOM, deskPosition, movePosition, nearbyOfficeDesk, seatPosition, type OfficePosition } from "./office3d/globalLayout";
import { GlobalOfficeWorld } from "./office3d/globalOfficeWorld";
import "./office3d/globalScene.css";

interface Props {
  peers: GlobalOfficePeer[];
  selfId: string;
  selectedId: string;
  onSelect(id: string): void;
  onMove(position: OfficePosition): void;
  onFullscreen?(): void;
  toolbar?: React.ReactNode;
  blocked?: boolean;
}

const MAP_STEP = 0.65;
const MOVE_SPEED = 3.6;
const PRESENCE_INTERVAL = 1000 / 15;
const DIRECTIONS = new Map<string, [number, number]>([
  ["arrowleft", [-1, 0]], ["a", [-1, 0]],
  ["arrowright", [1, 0]], ["d", [1, 0]],
  ["arrowup", [0, -1]], ["w", [0, -1]],
  ["arrowdown", [0, 1]], ["s", [0, 1]],
]);

function samePosition(a: OfficePosition | undefined, b: OfficePosition | undefined) {
  return a === b || (!!a && !!b && a.x === b.x && a.z === b.z && a.rotation === b.rotation);
}

export function GlobalOfficeScene({ peers, selfId, selectedId, onSelect, onMove, onFullscreen, toolbar, blocked = false }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const world = useRef<GlobalOfficeWorld>(null);
  const self = peers.find((peer) => peer.id === selfId);
  const current = useRef({ peers, selfId, selectedId, blocked, onMove });
  current.current = { peers, selfId, selectedId, blocked, onMove };
  const [fallback, setFallback] = useState(false);
  const [localPosition, setLocalPosition] = useState<OfficePosition | undefined>(self?.position);
  const position = useRef(self?.position);
  const confirmed = useRef({ selfId, position: self?.position });
  const pendingMoves = useRef<OfficePosition[]>([]);
  const sent = useRef({ position: self?.position, at: -Infinity });
  const frame = useRef<(dt: number, ms: number) => void>(() => {});
  const keys = useRef(new Set<string>());
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; orbitOnly: boolean } | null>(null);

  useEffect(() => {
    if (!canvas.current) return;
    const element = canvas.current;
    let context: WebGL2RenderingContext | null = null;
    try {
      context = element.getContext("webgl2", { alpha: false, antialias: true });
    } catch {
      // Some GPU configurations disable WebGL entirely.
    }
    if (!context) {
      setFallback(true);
      return;
    }
    function showMap() {
      world.current?.dispose();
      world.current = null;
      setLocalPosition(position.current);
      setFallback(true);
    }
    element.addEventListener("webglcontextlost", showMap);
    try {
      const { peers, selfId, selectedId, blocked } = current.current;
      if (!labels.current) throw new Error("As etiquetas do escritório não estão disponíveis.");
      const next = new GlobalOfficeWorld(element, context, labels.current, (dt, ms) => frame.current(dt, ms));
      world.current = next;
      next.sync(peers, selfId, selectedId, blocked);
      if (position.current) next.move(selfId, position.current);
    } catch {
      showMap();
    }
    return () => {
      element.removeEventListener("webglcontextlost", showMap);
      world.current?.dispose();
      world.current = null;
    };
  }, []);

  const confirmedPosition = self?.position;
  useEffect(() => {
    const samePeer = confirmed.current.selfId === selfId;
    if (samePeer && samePosition(confirmed.current.position, confirmedPosition)) return;
    confirmed.current = { selfId, position: confirmedPosition };
    // The ordered presence stream can acknowledge an earlier keypress while the user keeps moving.
    const acknowledgement = samePeer ? pendingMoves.current.findIndex((move) => samePosition(move, confirmedPosition)) : -1;
    if (acknowledgement >= 0) {
      pendingMoves.current.splice(0, acknowledgement + 1);
      // A posição desenhada já pode estar à frente do último pacote enviado.
      return;
    }
    pendingMoves.current = [];
    sent.current = { position: confirmedPosition, at: -Infinity };
    position.current = confirmedPosition;
    setLocalPosition(confirmedPosition);
  }, [confirmedPosition, selfId]);

  useEffect(() => {
    world.current?.sync(peers, selfId, selectedId, blocked);
    if (position.current) world.current?.move(selfId, position.current);
  }, [peers, selfId, selectedId, blocked]);

  const publish = (ms: number, force: boolean) => {
    const destination = position.current;
    if (!destination || samePosition(destination, sent.current.position) ||
        (!force && ms - sent.current.at < PRESENCE_INTERVAL)) return;
    sent.current = { position: destination, at: ms };
    pendingMoves.current.push(destination);
    if (pendingMoves.current.length > 128) pendingMoves.current.shift();
    current.current.onMove(destination);
  };

  const stopWalking = () => {
    keys.current.clear();
    publish(performance.now(), true);
  };

  useEffect(() => {
    stopWalking();
    drag.current = null;
    if (!blocked) surface.current?.focus({ preventScroll: true });
  }, [blocked]);

  useEffect(() => {
    if (fallback) return;
    window.addEventListener("blur", stopWalking);
    return () => window.removeEventListener("blur", stopWalking);
  }, [fallback]);

  const move = (destination: OfficePosition, immediate = true) => {
    if (samePosition(destination, position.current)) return;
    position.current = destination;
    if (fallback) setLocalPosition(destination);
    world.current?.move(current.current.selfId, destination);
    if (immediate) publish(performance.now(), true);
  };

  const moveTo = (x: number, z: number) => {
    if (position.current) move(movePosition(position.current, x, z));
  };

  frame.current = (dt, ms) => {
    const here = position.current;
    const scene = world.current;
    if (current.current.blocked || !dt || !keys.current.size || !here || !scene) return;
    const held = (a: string, b: string) => Number(keys.current.has(a) || keys.current.has(b));
    const side = held("d", "arrowright") - held("a", "arrowleft");
    const forward = held("w", "arrowup") - held("s", "arrowdown");
    if (!side && !forward) return;
    const direction = scene.movement(side, forward);
    const distance = MOVE_SPEED * dt;
    move(movePosition(here, here.x + direction.x * distance, here.z + direction.z * distance), false);
    publish(ms, false);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (blocked || event.metaKey || event.ctrlKey || event.altKey || !position.current) return;
    const key = event.key.toLowerCase();
    if (!event.repeat && (key === "e" || key === "f" || key === "c")) {
      event.preventDefault();
      event.stopPropagation();
      if (key === "f") onFullscreen?.();
      else if (key === "c" && self) move(seatPosition(self.desk));
      else if (key === "e") {
        const near = nearbyOfficeDesk(position.current, peers);
        if (near) onSelect(near.id);
      }
      return;
    }
    const direction = DIRECTIONS.get(key);
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    if (world.current) keys.current.add(key);
    else if (fallback) moveTo(position.current.x + direction[0] * MAP_STEP, position.current.z + direction[1] * MAP_STEP);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (blocked || (event.button !== 0 && event.button !== 2) || !world.current) return;
    surface.current?.focus({ preventScroll: true });
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, orbitOnly: event.button === 2 };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const currentDrag = drag.current;
    if (!currentDrag || currentDrag.id !== event.pointerId) return;
    const dx = event.clientX - currentDrag.x, dy = event.clientY - currentDrag.y;
    if (!currentDrag.moved && Math.hypot(dx, dy) < 4) return;
    world.current?.orbit(dx, dy);
    currentDrag.x = event.clientX;
    currentDrag.y = event.clientY;
    currentDrag.moved = true;
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const currentDrag = drag.current;
    if (!currentDrag || currentDrag.id !== event.pointerId) return;
    drag.current = null;
    if (currentDrag.moved || currentDrag.orbitOnly) return;
    const target = world.current?.pick(event.clientX, event.clientY);
    if (!target) return;
    if ("id" in target) onSelect(target.id);
    else moveTo(target.x, target.z);
  };

  return (
    <div ref={surface} className="global-office-scene" role="group" aria-label="Escritório Global" tabIndex={0}
      onKeyDown={onKeyDown} onKeyUp={(event) => {
        if (keys.current.delete(event.key.toLowerCase()) && !keys.current.size) publish(performance.now(), true);
      }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) stopWalking(); }}>
      <canvas ref={canvas} aria-label="Sala em 3D" className="global-office-scene__canvas" hidden={fallback}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onContextMenu={(event) => event.preventDefault()}
        onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }} />
      <div ref={labels} className="office-3d-labels" aria-hidden="true" />
      {fallback && <OfficeFloorMap peers={peers} selfId={selfId} selectedId={selectedId} onSelect={onSelect} selfPosition={localPosition}
        onMove={(x, z) => {
          surface.current?.focus({ preventScroll: true });
          moveTo(x, z);
        }} />}
      {toolbar ? <div className="office-toolbar">
        {self && <button type="button" aria-label="Sentar à minha mesa" title="Sentar à minha mesa (C)" onClick={() => {
          move(seatPosition(self.desk));
          surface.current?.focus({ preventScroll: true });
        }}><Armchair size={14} /></button>}
        {toolbar}
      </div> : <div className="global-office-scene__controls">
        <span>{fallback
          ? "Mapa do escritório · Clique no piso ou use as setas para andar"
          : "WASD ou setas para andar · Arraste com o botão direito · Role para aproximar"}</span>
        {self && <button type="button" onClick={() => move(seatPosition(self.desk))}>Sentar à minha mesa</button>}
      </div>}
    </div>
  );
}

const left = (x: number) => `${(x - ROOM.minX) / (ROOM.maxX - ROOM.minX) * 100}%`;
const top = (z: number) => `${(z - ROOM.minZ) / (ROOM.maxZ - ROOM.minZ) * 100}%`;

function OfficeFloorMap({ peers, selfId, selectedId, onSelect, selfPosition, onMove }: Omit<Props, "onMove"> & {
  selfPosition: OfficePosition | undefined;
  onMove(x: number, z: number): void;
}) {
  return (
    <div className="global-office-scene__map" onClick={(event) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      onMove(
        ROOM.minX + ((event.clientX - bounds.left) / bounds.width) * (ROOM.maxX - ROOM.minX),
        ROOM.minZ + ((event.clientY - bounds.top) / bounds.height) * (ROOM.maxZ - ROOM.minZ),
      );
    }}>
      <span className="global-office-scene__zone" style={{ left: left(QUIET.minX + 0.4), top: top(QUIET.minZ + 0.65) }}>Zona silenciosa</span>
      <span className="global-office-scene__zone" style={{ left: left(MEETING.minX + 0.5), top: top(MEETING.minZ + 0.6) }}>Sala de reunião</span>
      {Array.from({ length: DESK_COUNT }, (_, desk) => {
        const peer = peers.find((entry) => entry.desk === desk);
        const { x, z } = deskPosition(desk);
        return peer ? (
          <button key={desk} type="button" className="global-office-scene__desk" style={{ left: left(x), top: top(z) }}
            aria-label={`Mesa de ${peer.name}`} title={`Mesa de ${peer.name}`} aria-pressed={peer.id === selectedId}
            onClick={(event) => { event.stopPropagation(); onSelect(peer.id); }}>{peer.name}</button>
        ) : <span key={desk} className="global-office-scene__slot" style={{ left: left(x), top: top(z) }} />;
      })}
      {peers.map((peer) => {
        const own = peer.id === selfId;
        const { x, z } = own && selfPosition ? selfPosition : peer.position;
        return <button key={peer.id} type="button" className="global-office-scene__marker" style={{ left: left(x), top: top(z) }}
          aria-label={own ? `${peer.name} (você)` : peer.name} title={peer.name} aria-pressed={peer.id === selectedId}
          onClick={(event) => { event.stopPropagation(); onSelect(peer.id); }} />;
      })}
    </div>
  );
}
