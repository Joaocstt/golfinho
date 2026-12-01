import * as THREE from "three";
import type { GlobalOfficePeer } from "../../shared/globalOffice";
import { parseLook } from "./avatar";
import { makeChair } from "./chair";
import { ThirdPersonCamera } from "./globalCamera";
import { accentFor, buildDesk, MONITOR_Y, parseDesk, screenGeometry, type DeskModel } from "./desk3d";
import { CHAIR_Z, ROOM, deskPosition, nearbyOfficeDesk, seatPosition, type OfficePosition } from "./globalLayout";
import { buildGlobalRoom, disposeOfficeObject } from "./globalRoom";
import { seedOf } from "./officeLooks";
import { OFFICE_CAMERA, OfficeLabels } from "./officeView";
import { makePet, PetFollower } from "./pets";
import { CALL_THEME } from "./room";
import { StudyAvatar } from "./studyAvatar";

const ACTIVITY = {
  idle: { color: "#9cb1c6", label: "Disponível" },
  running: { color: "#4ee8c8", label: "IA em execução" },
  approval: { color: "#f9c775", label: "Aguardando aprovação" },
  error: { color: "#fb8f9b", label: "Erro na sessão" },
};

function hitBox(id: string, width: number, height: number, depth: number, z = 0) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  mesh.position.set(0, height / 2, z);
  mesh.userData.peerId = id;
  return mesh;
}

function avatarShadow() {
  const side = 32;
  const pixels = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const radius = Math.hypot((x + 0.5) / side * 2 - 1, (y + 0.5) / side * 2 - 1);
      pixels[(y * side + x) * 4 + 3] = Math.round(150 * Math.max(0, 1 - radius) ** 1.6);
    }
  }
  const texture = new THREE.DataTexture(pixels, side, side);
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.025;
  return shadow;
}

function monitor(model: DeskModel) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 288;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(screenGeometry(model.curved), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  mesh.position.set(model.mainX, MONITOR_Y, -0.07);
  return {
    mesh,
    draw(peer: GlobalOfficePeer) {
      const status = ACTIVITY[peer.activity.state];
      ctx.fillStyle = "#0e1b28";
      ctx.fillRect(0, 0, 512, 288);
      ctx.fillStyle = status.color;
      ctx.fillRect(0, 0, 512, 8);
      ctx.font = "600 28px system-ui, sans-serif";
      ctx.fillText("Monitor da IA", 30, 68);
      ctx.fillStyle = "#f3f7fa";
      ctx.font = "650 42px system-ui, sans-serif";
      ctx.fillText(peer.activity.project || peer.name, 30, 143, 452);
      ctx.fillStyle = status.color;
      ctx.font = "500 29px system-ui, sans-serif";
      ctx.fillText(status.label, 30, 211, 452);
      texture.needsUpdate = true;
    },
  };
}

class Workstation {
  readonly group = new THREE.Group();
  readonly model: DeskModel;
  readonly hit: THREE.Mesh;
  readonly seatTop: number;
  readonly screen: ReturnType<typeof monitor>;
  private activityKey = "";

  constructor(readonly key: string, readonly name: string, peer: GlobalOfficePeer, accent: number) {
    const position = deskPosition(peer.desk);
    this.group.position.set(position.x, 0, position.z);
    const style = parseDesk(peer.deskStyle);
    this.model = buildDesk(style, accent, peer.name);
    this.group.add(this.model.group);
    this.seatTop = this.model.chair ? 0.55 : 0.54;
    if (!this.model.chair) {
      const chair = makeChair(accent);
      chair.position.z = CHAIR_Z;
      this.group.add(chair);
    }
    this.screen = monitor(this.model);
    this.hit = hitBox(peer.id, Math.max(this.model.width, 1.9), 2.05, 2.1, 0.45);
    this.group.add(this.screen.mesh, this.hit);
  }

  sync(peer: GlobalOfficePeer) {
    const key = JSON.stringify([peer.activity.project, peer.activity.state]);
    if (key !== this.activityKey) {
      this.activityKey = key;
      this.screen.draw(peer);
    }
  }

  dispose() {
    this.group.removeFromParent();
    // buildDesk manages its cached textures and owned materials itself.
    this.group.remove(this.model.group);
    this.model.dispose();
    disposeOfficeObject(this.group);
  }
}

class Participant {
  readonly group = new THREE.Group();
  readonly avatar: StudyAvatar;
  readonly hit: THREE.Mesh;
  private lookKey: string;
  private seated = false;
  private position: OfficePosition;
  private chair: OfficePosition;
  private seatTop: number;
  private pet: PetFollower | null = null;
  private petKey = "";

  constructor(readonly name: string, peer: GlobalOfficePeer, seatTop: number, private readonly scene: THREE.Scene) {
    this.position = peer.position;
    this.chair = seatPosition(peer.desk);
    this.seatTop = seatTop;
    this.lookKey = JSON.stringify(peer.look);
    this.group.position.set(peer.position.x, 0, peer.position.z);
    this.group.rotation.y = peer.position.rotation;
    this.avatar = new StudyAvatar(peer.look, seedOf(peer.id), false);
    this.avatar.root.rotation.y = Math.PI;
    this.hit = hitBox(peer.id, 0.95, 1.85, 0.95);
    this.group.add(this.avatar.root, this.hit, avatarShadow());
    this.syncPet(peer);
  }

  sync(peer: GlobalOfficePeer, seatTop: number) {
    this.position = peer.position;
    this.chair = seatPosition(peer.desk);
    if (seatTop !== this.seatTop) {
      this.seatTop = seatTop;
      if (this.seated) this.avatar.setSeated(true, seatTop);
    }
    const lookKey = JSON.stringify(peer.look);
    if (lookKey !== this.lookKey) {
      this.lookKey = lookKey;
      this.avatar.setLook(peer.look);
      this.syncPet(peer);
    }
  }

  private syncPet(peer: GlobalOfficePeer) {
    const look = parseLook(peer.look, seedOf(peer.id));
    const key = look.pet === "none" ? "" : look.pet + ":" + look.petColor;
    if (key !== this.petKey) {
      this.removePet();
      this.petKey = key;
      const model = makePet(look.pet, look.petColor, look.led);
      if (model) {
        model.group.traverse((part) => { part.castShadow = false; });
        this.scene.add(model.group);
        this.pet = new PetFollower(model);
      }
    }
    this.pet?.setLed(look.led, look.ledMode);
  }

  private removePet() {
    if (!this.pet) return;
    this.pet.pet.group.removeFromParent();
    this.pet.pet.dispose();
    this.pet = null;
  }

  move(position: OfficePosition) {
    this.position = position;
  }

  update(dt: number, time: number, local: boolean) {
    const { x, z, rotation } = this.position;
    const dx = x - this.group.position.x;
    const dz = z - this.group.position.z;
    const distance = Math.hypot(dx, dz);
    const angle = rotation - this.group.rotation.y;
    this.group.rotation.y += Math.atan2(Math.sin(angle), Math.cos(angle)) * Math.min(1, dt * 15);
    // A small step interpolates frequent presence packets. Larger jumps catch up more quickly.
    const step = local ? distance : Math.min(distance, dt * Math.max(3.6, distance * 3));
    if (distance > 0) {
      this.group.position.x += dx * step / distance;
      this.group.position.z += dz * step / distance;
    }
    const seated = distance < 0.06 && Math.hypot(x - this.chair.x, z - this.chair.z) < 0.07;
    if (this.seated !== seated) {
      this.seated = seated;
      this.avatar.setSeated(seated, this.seatTop);
      this.hit.scale.y = seated ? 0.82 : 1;
    }
    this.avatar.update(dt, dt > 0 && !seated ? Math.min(4, step / dt) : 0, false);
    this.pet?.update(dt, time, { x: this.group.position.x, z: this.group.position.z, ry: this.group.rotation.y, seated });
  }

  dispose() {
    this.removePet();
    this.group.removeFromParent();
    this.avatar.dispose();
    this.group.remove(this.avatar.root);
    disposeOfficeObject(this.group);
  }
}

type Pick = { id: string } | { x: number; z: number };

export class GlobalOfficeWorld {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(OFFICE_CAMERA.fieldOfView, 1, 0.12, 150);
  private readonly follow = new ThirdPersonCamera();
  private readonly look = new THREE.Vector3();
  private readonly desiredCamera = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private cameraReady = false;
  private selfId: string | null = null;
  private selectedId = "";
  private blocked = false;
  private peers: GlobalOfficePeer[] = [];
  private readonly labels: OfficeLabels;
  private readonly light: THREE.DirectionalLight;
  private readonly room: ReturnType<typeof buildGlobalRoom>;
  private readonly desks = new Map<string, Workstation>();
  private readonly participants = new Map<string, Participant>();
  private readonly ray = new THREE.Raycaster();
  private readonly floor = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private readonly hits: THREE.Object3D[] = [];
  private readonly resizeObserver: ResizeObserver;
  private lastFrame = 0;
  private shadowsDirty = true;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    context: WebGL2RenderingContext,
    overlay: HTMLDivElement,
    private readonly updateInput: (dt: number, ms: number) => void,
  ) {
    this.labels = new OfficeLabels(overlay);
    this.renderer = new THREE.WebGLRenderer({ canvas, context });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = CALL_THEME.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene.background = new THREE.Color(CALL_THEME.bg);
    this.scene.fog = new THREE.Fog(...CALL_THEME.fog);

    const cx = (ROOM.minX + ROOM.maxX) / 2;
    const cz = (ROOM.minZ + ROOM.maxZ) / 2;
    this.scene.add(new THREE.HemisphereLight(...CALL_THEME.hemi));
    this.light = new THREE.DirectionalLight(...CALL_THEME.key);
    this.light.position.set(cx + 8, 25, cz + 9);
    this.light.target.position.set(cx, 0, cz);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    Object.assign(this.light.shadow.camera, { left: -25, right: 25, top: 24, bottom: -24, near: 1, far: 65 });
    this.light.shadow.bias = -0.0003;
    this.light.shadow.normalBias = 0.025;
    this.scene.add(this.light, this.light.target);
    const rim = new THREE.DirectionalLight(...CALL_THEME.rim);
    rim.position.set(cx - 10, 9, cz - 14);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xe7efff, 0.42);
    fill.position.set(cx - 6, 20, cz + 5);
    fill.target.position.set(cx, 0, cz);
    this.scene.add(fill, fill.target);

    this.room = buildGlobalRoom(() => { this.shadowsDirty = true; });
    this.scene.add(this.room.group);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(canvas);
    canvas.addEventListener("wheel", this.zoom, { passive: false });
    this.resize();
    this.renderer.setAnimationLoop(this.frame);
  }

  sync(peers: GlobalOfficePeer[], selfId: string, selectedId: string, blocked: boolean) {
    this.peers = peers;
    this.selectedId = selectedId;
    this.blocked = blocked;
    if (this.selfId !== selfId) {
      this.selfId = selfId;
      this.cameraReady = false;
      this.follow.face(peers.find((peer) => peer.id === selfId)?.position.rotation ?? Math.PI);
    }
    const active = new Set(peers.map((peer) => peer.id));
    for (const [id, participant] of this.participants) {
      if (active.has(id)) continue;
      participant.dispose();
      this.desks.get(id)?.dispose();
      this.participants.delete(id);
      this.desks.delete(id);
      this.shadowsDirty = true;
    }

    this.hits.length = 0;
    for (const peer of peers) {
      const key = JSON.stringify([peer.name, peer.desk, peer.deskStyle]);
      let desk = this.desks.get(peer.id);
      if (desk?.key !== key) {
        desk?.dispose();
        desk = new Workstation(key, peer.name, peer, accentFor(seedOf(peer.id)));
        this.desks.set(peer.id, desk);
        this.scene.add(desk.group);
        this.shadowsDirty = true;
      }
      desk.sync(peer);

      const name = peer.name;
      let participant = this.participants.get(peer.id);
      if (!participant || participant.name !== name) {
        participant?.dispose();
        participant = new Participant(name, peer, desk.seatTop, this.scene);
        this.participants.set(peer.id, participant);
        this.scene.add(participant.group);
      }
      participant.sync(peer, desk.seatTop);
      this.hits.push(participant.hit, desk.hit);
    }
  }

  move(id: string, position: OfficePosition) {
    this.participants.get(id)?.move(position);
  }

  orbit(dx: number, dy: number) {
    this.follow.orbit(dx, dy);
  }

  movement(side: number, forward: number) {
    return this.follow.movement(side, forward);
  }

  private updateRay(clientX: number, clientY: number) {
    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    if (!this.cameraReady || !width || !height) return false;
    const ndc = new THREE.Vector2(((clientX - left) / width) * 2 - 1, 1 - ((clientY - top) / height) * 2);
    this.ray.setFromCamera(ndc, this.camera);
    return true;
  }

  pick(clientX: number, clientY: number): Pick | null {
    if (!this.updateRay(clientX, clientY)) return null;
    const hit = this.ray.intersectObjects(this.hits, false)[0];
    if (hit) return { id: hit.object.userData.peerId as string };

    const point = this.ray.ray.intersectPlane(this.floor, new THREE.Vector3());
    if (!point || point.x < ROOM.minX || point.x > ROOM.maxX || point.z < ROOM.minZ || point.z > ROOM.maxZ) return null;
    return { x: point.x, z: point.z };
  }

  private zoom = (event: WheelEvent) => {
    event.preventDefault();
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
    this.follow.zoom(delta);
  };

  private resize = () => {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1_200_000 / (width * height))));
    this.renderer.setSize(width, height, false);
  };

  private followAvatar(dt: number) {
    const player = this.selfId ? this.participants.get(this.selfId) : undefined;
    if (!player) return;
    const { target, position } = this.follow.placement(player.group.position.x, player.group.position.z);
    const alpha = this.cameraReady ? 1 - Math.exp(-18 * dt) : 1;
    this.desiredCamera.set(position.x, position.y, position.z);
    this.desiredLook.set(target.x, target.y, target.z);
    this.camera.position.lerp(this.desiredCamera, alpha);
    this.look.lerp(this.desiredLook, alpha);
    this.camera.lookAt(this.look);
    this.cameraReady = true;
  }

  private frame = (ms: number) => {
    const dt = this.lastFrame ? Math.min(0.1, (ms - this.lastFrame) / 1000) : 0;
    this.lastFrame = ms;
    if (this.shadowsDirty) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowsDirty = false;
    }
    this.updateInput(dt, ms);
    const time = ms / 1000;
    for (const [id, participant] of this.participants) participant.update(dt, time, id === this.selfId);
    for (const desk of this.desks.values()) desk.model.update(time);
    this.followAvatar(dt);
    this.renderer.render(this.scene, this.camera);
    this.drawLabels();
  };

  private drawLabels() {
    if (!this.cameraReady) return;
    this.labels.draw(this.camera, (place) => {
      for (const [id, desk] of this.desks) {
        if (id === this.selfId) continue;
        const { x, z } = desk.group.position;
        place(`desk:${id}`, id === this.selectedId ? "office3d-name global-office-name-selected" : "office3d-name",
          desk.name, new THREE.Vector3(x, 0.1, z + 1.75), false);
        const participant = this.participants.get(id);
        if (participant && Math.hypot(participant.group.position.x - x, participant.group.position.z - z - 1.65) > 2) {
          place(`person:${id}`, "office3d-name", participant.name,
            participant.group.position.clone().add(new THREE.Vector3(0, 1.85, 0)), false);
        }
      }
      const player = this.selfId ? this.participants.get(this.selfId) : undefined;
      const near = !this.blocked && player && nearbyOfficeDesk(player.group.position, this.peers);
      if (near && player) place("prompt", "office3d-prompt", near.id === this.selfId ? "[E] Seu monitor · [C] Sentar" : `[E] Ver monitor de ${near.name}`,
        player.group.position.clone().add(new THREE.Vector3(0, 1.7, 0)));
    });
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("wheel", this.zoom);
    for (const participant of this.participants.values()) participant.dispose();
    for (const desk of this.desks.values()) desk.dispose();
    this.room.dispose();
    this.labels.clear();
    this.light.shadow.dispose();
    this.renderer.dispose();
  }
}
