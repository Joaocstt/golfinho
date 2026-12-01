import * as THREE from "three";
import { animatePetLeds, makePet, type Pet } from "./pets";
import { StudyAvatar } from "./studyAvatar";
import { avatarCameraDistance, avatarFraming, type AvatarFrame } from "./studyAvatarFraming";
import { parseStudyAvatarLook, type StudyAvatarLook } from "./studyAvatarLook";

export type AvatarThumbnail = (look: Record<string, unknown>, frame: AvatarFrame) => Promise<string | undefined>;

function lightStage(scene: THREE.Scene, showcase: boolean) {
  scene.add(new THREE.HemisphereLight(0xdfefff, 0x1a2030, 1.4));
  const key = new THREE.DirectionalLight(0xfff1dd, 2.6);
  key.position.set(1.5, 3, 4);
  const fill = new THREE.DirectionalLight(showcase ? 0xfff1dd : 0xbfd8ff, showcase ? 1.6 : 0.8);
  fill.position.set(-1.5, 3, showcase ? -4 : 3);
  const rim = new THREE.DirectionalLight(showcase ? 0xa855f7 : 0x2dd4bf, 1.4);
  rim.position.set(-3, 2, -3);
  scene.add(key, fill, rim);
}

class StageSubject {
  readonly root = new THREE.Group();
  avatar?: StudyAvatar;
  pet: Pet | null = null;
  private look?: StudyAvatarLook;
  private readonly led = new THREE.Color();
  private readonly petLed = new THREE.Color();
  private readonly petBounds = new THREE.Box3();
  private readonly petSize = new THREE.Vector3();
  private readonly findBone = (name: string, position: THREE.Vector3) => this.avatar?.bonePosition(name, position);

  constructor(scene: THREE.Scene, private readonly seed: number, private readonly showcase: boolean) {
    scene.add(this.root);
  }

  setLook(look: StudyAvatarLook, frame: AvatarFrame) {
    if (this.look?.pet !== look.pet || this.look.petColor !== look.petColor) {
      this.pet?.group.removeFromParent();
      this.pet?.dispose();
      this.pet = makePet(look.pet, look.petColor, look.led);
      if (this.pet) {
        this.pet.group.rotation.y = -0.35;
        this.root.add(this.pet.group);
      }
    }
    this.look = look;
    this.led.set(look.led);
    this.setFrame(frame);
    if (!this.avatar && (frame !== "pet" || !this.pet)) {
      this.avatar = new StudyAvatar(look, this.seed, false);
      this.root.add(this.avatar.root);
    } else if (this.avatar && (frame !== "pet" || !this.pet)) {
      this.avatar.setLook(look);
    }
    return frame === "pet" && this.pet ? Promise.resolve() : this.avatar?.ready ?? Promise.resolve();
  }

  setFrame(frame: AvatarFrame) {
    if (this.avatar) this.avatar.root.visible = frame !== "pet" || !this.pet;
    if (this.pet) {
      this.pet.group.visible = frame === "full" || frame === "pet";
      this.pet.group.position.set(frame === "pet" ? 0 : 0.65, this.pet.flying ? 1.35 : 0, 0.12);
    }
  }

  update(delta: number, seconds: number) {
    this.avatar?.update(delta, 0, false);
    if (this.pet?.group.visible && this.look) {
      this.pet.update(delta, 0, seconds);
      animatePetLeds(this.pet, this.led, this.look.ledMode, seconds, this.petLed);
    }
    this.root.updateMatrixWorld(true);
  }

  frame(frame: AvatarFrame, center: THREE.Vector3) {
    if (frame === "pet" && this.pet) {
      this.petBounds.setFromObject(this.pet.group).getCenter(center);
      this.petBounds.getSize(this.petSize);
      const radius = Math.max(this.petSize.x, this.petSize.y, this.petSize.z, 0.34) * 0.74;
      return { yaw: Math.PI - 0.4, radius, width: 1.15 };
    }
    const shot = avatarFraming(frame, this.findBone, center, this.showcase);
    if (frame === "full" && this.pet) {
      center.x = this.pet.group.getWorldPosition(this.petSize).x * 0.37;
      shot.width = 0.89;
    }
    return shot;
  }

  dispose() {
    this.avatar?.dispose();
    this.pet?.dispose();
    this.root.removeFromParent();
    this.root.clear();
  }
}

const THUMBNAIL_SIZE = 160;
const THUMBNAIL_CACHE_LIMIT = 384;
const THUMBNAIL_QUEUE_LIMIT = 96;

interface ThumbnailJob {
  key: string;
  look: StudyAvatarLook;
  frame: AvatarFrame;
  promise: Promise<string | undefined>;
  resolve: (data: string | undefined) => void;
}

class StageThumbnails {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, 0.05, 20);
  private readonly subject: StageSubject;
  private readonly center = new THREE.Vector3();
  private readonly output = document.createElement("canvas");
  private readonly results = new Map<string, string>();
  private readonly pending = new Map<string, ThumbnailJob>();
  private active?: ThumbnailJob;
  private ready = false;
  private disposed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly seed: number, showcase: boolean) {
    this.subject = new StageSubject(this.scene, seed, showcase);
    lightStage(this.scene, showcase);
    this.output.width = this.output.height = THUMBNAIL_SIZE;
  }

  readonly request: AvatarThumbnail = (look, frame) => {
    if (this.disposed) return Promise.resolve(undefined);
    const normalized = parseStudyAvatarLook(look, this.seed);
    const key = frame === "pet" ? JSON.stringify([frame, normalized.pet, normalized.petColor, normalized.led, normalized.ledMode])
      : JSON.stringify([frame, normalized]);
    const result = this.results.get(key);
    if (result) {
      this.results.delete(key);
      this.results.set(key, result);
      return Promise.resolve(result);
    }
    if (this.active?.key === key) return this.active.promise;
    const queued = this.pending.get(key);
    if (queued) return queued.promise;
    if (this.pending.size >= THUMBNAIL_QUEUE_LIMIT) {
      const oldest = this.pending.values().next().value;
      if (oldest) {
        this.pending.delete(oldest.key);
        oldest.resolve(undefined);
      }
    }
    let resolve!: ThumbnailJob["resolve"];
    const promise = new Promise<string | undefined>((complete) => { resolve = complete; });
    this.pending.set(key, { key, look: normalized, frame, promise, resolve });
    return promise;
  };

  pump(width: number, height: number) {
    if (!this.active) {
      const next = this.pending.values().next().value;
      if (!next) return;
      this.pending.delete(next.key);
      this.active = next;
      this.ready = false;
      void this.subject.setLook(next.look, next.frame).then(() => {
        if (this.active === next) this.ready = true;
      }, () => {
        if (this.active === next) this.active = undefined;
        next.resolve(undefined);
      });
      return;
    }
    if (!this.ready) return;
    const job = this.active;
    this.active = undefined;
    let url: string | undefined;
    try { url = this.capture(job.frame, width, height); }
    finally { job.resolve(url); }
    if (url) {
      this.results.set(job.key, url);
      if (this.results.size > THUMBNAIL_CACHE_LIMIT) {
        const first = this.results.keys().next().value;
        if (first) this.results.delete(first);
      }
    }
  }

  private capture(frame: AvatarFrame, width: number, height: number) {
    if (frame === "pet" ? !this.subject.pet : !this.subject.avatar?.bonePosition("Head", this.center)) return undefined;
    const layer = this.output.getContext("2d");
    if (!layer) return undefined;
    const { renderer, subject, camera, center } = this;
    const canvas = renderer.domElement;
    const pixelRatio = renderer.getPixelRatio();
    const size = Math.min(THUMBNAIL_SIZE, canvas.width, canvas.height);
    const viewport = size / pixelRatio;
    const { yaw } = subject.frame(frame, center);
    subject.root.rotation.y = yaw;
    subject.update(1 / 60, 0);
    const { radius, width: subjectWidth } = subject.frame(frame, center);
    camera.position.set(center.x, center.y + radius * 0.17, center.z + avatarCameraDistance(radius, camera.fov, 1, subjectWidth));
    camera.lookAt(center);

    // Take the image before drawing the live stage back over the same canvas.
    renderer.setScissorTest(true);
    renderer.setScissor(0, 0, viewport, viewport);
    renderer.setViewport(0, 0, viewport, viewport);
    try {
      renderer.render(this.scene, camera);
      layer.clearRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
      layer.drawImage(canvas, 0, canvas.height - size, size, size, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
      return this.output.toDataURL("image/webp", 0.85);
    } catch {
      return undefined;
    } finally {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, width, height);
    }
  }

  dispose() {
    this.disposed = true;
    this.active?.resolve(undefined);
    this.active = undefined;
    for (const job of this.pending.values()) job.resolve(undefined);
    this.pending.clear();
    this.results.clear();
    this.subject.dispose();
  }
}

export class StudyAvatarStage {
  readonly thumbnail: AvatarThumbnail;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(28, 1, 0.05, 50);
  private readonly stand: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private readonly subject: StageSubject;
  private readonly thumbnails: StageThumbnails;
  private readonly center = new THREE.Vector3();
  private readonly target = new THREE.Vector3(0, 0.89, 0);
  private readonly position = new THREE.Vector3();
  private readonly wantsPosition = new THREE.Vector3();
  private width = 0;
  private height = 0;
  private yaw = Math.PI;
  private zoom = 1;
  private autoRotate = true;
  private selectedFrame: AvatarFrame = "full";
  private focusRevision = 0;
  private lastDance = 0;
  private animation = 0;
  private lastFrame?: number;
  private lastLook?: Record<string, unknown>;
  private loading = Promise.resolve();

  constructor(
    canvas: HTMLCanvasElement,
    context: WebGL2RenderingContext,
    private readonly seed: number,
    private readonly showcase: boolean,
    private readonly onError: () => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    lightStage(this.scene, showcase);
    this.stand = new THREE.Mesh(new THREE.CircleGeometry(0.9, 48), new THREE.MeshBasicMaterial({
      color: showcase ? 0xa855f7 : 0x2dd4bf, transparent: true, opacity: 0.13,
    }));
    this.stand.rotation.x = -Math.PI / 2;
    this.scene.add(this.stand);
    this.subject = new StageSubject(this.scene, seed, showcase);
    this.thumbnails = new StageThumbnails(this.renderer, seed, showcase);
    this.thumbnail = this.thumbnails.request;
    this.animation = requestAnimationFrame(this.render);
  }

  sync(look: Record<string, unknown>, frame: AvatarFrame, dance: number, revision: number) {
    const changeFrame = frame !== this.selectedFrame;
    if (changeFrame || revision !== this.focusRevision) {
      this.selectedFrame = frame;
      this.focusRevision = revision;
      this.resetFrame();
    }
    if (look !== this.lastLook || changeFrame) {
      this.lastLook = look;
      this.loading = this.subject.setLook(parseStudyAvatarLook(look, this.seed), frame);
    }
    if (dance !== this.lastDance) {
      this.lastDance = dance;
      if (dance) {
        const loading = this.loading;
        void loading.then(() => {
          if (this.lastDance === dance && this.loading === loading) this.subject.avatar?.playEmote("dance");
        });
      }
    }
  }

  rotate(radians: number) {
    this.autoRotate = false;
    this.yaw += radians;
  }

  magnify(delta: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(delta * 0.0012), 0.45, 1.8);
  }

  resetFrame() {
    this.autoRotate = true;
    this.zoom = 1;
    this.subject.setFrame(this.selectedFrame);
  }

  private readonly render = (time: number) => {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const delta = Math.min(0.075, (time - (this.lastFrame ?? time - 16)) / 1000);
    this.lastFrame = time;
    try {
      if (width > 0 && height > 0) this.draw(width, height, delta, time);
      this.animation = requestAnimationFrame(this.render);
    } catch {
      this.onError();
    }
  };

  private draw(width: number, height: number, delta: number, time: number) {
    const first = this.width === 0;
    if (this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }

    const ease = first ? 1 : 1 - Math.exp(-delta * 7);
    const { yaw, radius, width: subjectWidth } = this.subject.frame(this.selectedFrame, this.center);
    if (this.autoRotate) {
      const movingYaw = yaw + (this.showcase ? Math.sin(time / 1400) * 0.24 : 0);
      const turn = THREE.MathUtils.euclideanModulo(movingYaw - this.yaw + Math.PI, 2 * Math.PI) - Math.PI;
      this.yaw += turn * ease;
    }
    this.subject.root.rotation.y = this.yaw;
    this.subject.update(delta, time / 1000);
    const distance = avatarCameraDistance(radius * this.zoom, this.camera.fov, this.camera.aspect, subjectWidth);
    this.wantsPosition.set(this.center.x, this.center.y + radius * 0.15, this.center.z + distance);
    this.target.lerp(this.center, ease);
    this.position.lerp(this.wantsPosition, ease);
    this.camera.position.copy(this.position);
    this.camera.lookAt(this.target);
    this.stand.visible = ["full", "pet", "feet", "legs"].includes(this.selectedFrame);
    this.thumbnails.pump(width, height);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this.animation);
    this.lastDance = 0;
    this.thumbnails.dispose();
    this.subject.dispose();
    this.stand.geometry.dispose();
    this.stand.material.dispose();
    this.renderer.dispose();
  }
}
