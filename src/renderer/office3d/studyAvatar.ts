import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { AVATAR_OPTIONS, Character, type Body, type EmoteKind } from "./avatar";
import { GTA_REGION_MESHES, type GtaRegion, type GtaSlot } from "./studyAvatarCatalog";
import { STUDY_AVATAR_URL, parseStudyAvatarLook, studyAvatarParts, studyAvatarSkinPaths, type StudyAvatarLook } from "./studyAvatarLook";

const NO_STUDY_ASSETS = { male: false, female: false };
let availability: Promise<Record<Body, boolean>> | undefined;

export function studyAvatarAvailability(): Promise<Record<Body, boolean>> {
  availability ??= fetch(`${STUDY_AVATAR_URL}availability.json`)
    .then(async (response) => {
      if (!response.ok) return NO_STUDY_ASSETS;
      const result: unknown = await response.json();
      if (!result || typeof result !== "object") return NO_STUDY_ASSETS;
      const data = result as Record<string, unknown>;
      return { male: data.male === true, female: data.female === true };
    })
    .catch(() => NO_STUDY_ASSETS);
  return availability;
}

const manager = new THREE.LoadingManager().setURLModifier((url) => {
  if (url.startsWith("blob:") || url.startsWith("data:")) return url;
  const filename = url.slice(STUDY_AVATAR_URL.length);
  if (url.startsWith(STUDY_AVATAR_URL) && /^gta_(male|female)\.glb$/.test(filename)) return url;
  throw new Error("O avatar de estudo precisa usar arquivos locais.");
});
const loader = new GLTFLoader(manager);
const models = new Map<Body, Promise<GLTF>>();
const images = new Map<string, Promise<HTMLImageElement | null>>();

function loadModel(body: Body): Promise<GLTF> {
  const cached = models.get(body);
  if (cached) return cached;
  const model = loader.loadAsync(`${STUDY_AVATAR_URL}gta_${body}.glb`);
  models.set(body, model);
  return model;
}

function loadImage(path: string): Promise<HTMLImageElement | null> {
  const cached = images.get(path);
  if (cached) return cached;
  const requested = (quality: "gta_tex" | "gta_tex_hd") => new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = `${STUDY_AVATAR_URL}${quality}/${path}.webp`;
  });
  const image = requested("gta_tex").then((result) => result ?? requested("gta_tex_hd"));
  images.set(path, image);
  return image;
}

function studyTexture(source: HTMLImageElement | HTMLCanvasElement): THREE.Texture {
  const texture = new THREE.Texture(source);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

async function loadSkin(look: StudyAvatarLook, region: GtaRegion): Promise<THREE.Texture | null> {
  const paths = studyAvatarSkinPaths(look, region);
  if (!paths.length) return null;
  const [base, ...overlays] = await Promise.all(paths.map(loadImage));
  if (!base) return null;
  if (!overlays.some(Boolean)) return studyTexture(base);
  const surface = document.createElement("canvas");
  surface.width = base.naturalWidth;
  surface.height = base.naturalHeight;
  const canvas = surface.getContext("2d");
  if (!canvas) return studyTexture(base);
  canvas.drawImage(base, 0, 0);
  for (const image of overlays) {
    if (image) canvas.drawImage(image, 0, 0, surface.width, surface.height);
  }
  return studyTexture(surface);
}

const CLIPS = {
  idle: "Idle_Loop", talk: "Idle_Talking_Loop", walk: "Walk_Loop", jog: "Jog_Fwd_Loop", sprint: "Sprint_Loop",
  sit: "Sitting_Idle_Loop", sitTalk: "Sitting_Talking_Loop",
  dance: "Dance_Loop", wave: "Interact", jump: "Jump_Loop", clap: "Clap_Loop", laugh: "Laugh_Loop", sitfloor: "SitFloor_Loop",
} as const;
type Clip = keyof typeof CLIPS;
const EMOTE_DURATION: Record<EmoteKind, number> = {
  dance: 6, wave: 2.2, jump: 2 * 3.6 / 11, clap: 3.2, laugh: 5.3, sitfloor: Infinity,
};
const NATURAL_SPEED: Partial<Record<Clip, number>> = { walk: 1.5, jog: 4.3, sprint: 6 };

class StudyModel {
  readonly root: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private readonly owned = new Set<{ dispose(): void }>();
  private readonly bones = new Map<string, THREE.Bone>();
  private readonly pelvis: THREE.Object3D | undefined;
  private readonly position = new THREE.Vector3();
  private readonly seatOffset = new THREE.Vector3();
  private current?: Clip;
  private seated = false;
  private seatTop?: number;
  private emote?: { kind: EmoteKind; elapsed: number };

  private constructor(gltf: GLTF, private readonly castShadow?: boolean) {
    // As malhas e o esqueleto desses arquivos já olham para -Z.
    this.root = cloneSkinned(gltf.scene);
    this.root.traverse((object) => { if ((object as THREE.Bone).isBone) this.bones.set(object.name, object as THREE.Bone); });
    this.pelvis = this.bones.get("Pelvis");
    this.mixer = new THREE.AnimationMixer(this.root);
    for (const key of Object.keys(CLIPS) as Clip[]) {
      const clip = gltf.animations.find((item) => item.name === CLIPS[key]);
      if (clip) this.actions.set(key, this.mixer.clipAction(clip));
    }
  }

  static async create(look: StudyAvatarLook, castShadow?: boolean): Promise<StudyModel> {
    const gltf = await loadModel(look.body);
    const model = new StudyModel(gltf, castShadow);
    try {
      if (!model.actions.has("idle") || !model.pelvis) throw new Error("Modelo de estudo incompatível.");
      await model.applyLook(look);
      model.update(0, 0, false);
      return model;
    } catch (error) {
      model.dispose();
      throw error;
    }
  }

  private async applyLook(look: StudyAvatarLook) {
    const parts = studyAvatarParts(look);
    const accessory = look.hatColor;
    const colors: Record<GtaSlot, string> = {
      top: look.shirt, legs: look.pants, feet: look.shoes, hair: look.hairColor,
      head: accessory, glasses: accessory, neck: accessory, wrist: accessory, vest: accessory, back: accessory,
    };
    const visible = new Map<string, THREE.MeshStandardMaterial[]>();
    this.root.traverse((object) => {
      const mesh = object as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      if (mesh.isSkinnedMesh) this.owned.add(mesh.skeleton);
      mesh.visible = parts.has(mesh.name);
      if (!mesh.visible) return;
      const part = parts.get(mesh.name);
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const local = materials.map((source) => {
        const material = (source as THREE.MeshStandardMaterial).clone();
        this.owned.add(material);
        if (!part) material.color.set(look.skin);
        else if (part.gray) material.color.set(colors[part.slot]);
        if (part?.alpha) {
          material.transparent = false;
          material.alphaTest = 0.5;
          material.depthWrite = true;
        }
        return material;
      });
      mesh.material = Array.isArray(mesh.material) ? local : local[0];
      mesh.castShadow = this.castShadow ?? AVATAR_OPTIONS.castShadow;
      mesh.frustumCulled = false;
      visible.set(mesh.name, local);
    });
    if (!visible.has("body_head_1")) throw new Error("Cabeça do modelo de estudo ausente.");

    const applyTexture = (names: string[], texture: THREE.Texture, resetTint: boolean) => {
      this.owned.add(texture);
      for (const name of names) {
        for (const material of visible.get(name) ?? []) {
          material.map = texture;
          if (resetTint) material.color.set(0xffffff);
          material.needsUpdate = true;
        }
      }
    };
    const jobs: Promise<void>[] = [];
    for (const [node, part] of parts) {
      const pattern = part && look.gx.tex[part.slot];
      if (!pattern || !visible.has(node)) continue;
      jobs.push(loadImage(`est/${pattern}`).then((image) => {
        if (image) applyTexture([node], studyTexture(image), true);
      }));
    }
    for (const region of Object.keys(GTA_REGION_MESHES) as GtaRegion[]) {
      const names = GTA_REGION_MESHES[region];
      if (!names.some((name) => visible.has(name))) continue;
      jobs.push(loadSkin(look, region).then((texture) => {
        if (texture) applyTexture(names, texture, !!look.gx.skin);
      }));
    }
    // A textura embutida continua visível se uma imagem opcional estiver ausente ou inválida.
    await Promise.allSettled(jobs);
  }

  setSeated(on: boolean, seatTop?: number) {
    this.seated = on;
    this.seatTop = on ? seatTop : undefined;
    this.emote = undefined;
  }

  playEmote(kind: EmoteKind) {
    if (!this.seated && this.actions.has(kind)) {
      this.emote = { kind, elapsed: 0 };
      if (this.current === kind) this.actions.get(kind)?.reset().play();
    }
  }

  bonePosition(name: string, target: THREE.Vector3) {
    return this.bones.get(name)?.getWorldPosition(target);
  }

  update(dt: number, speed: number, speaking: boolean) {
    let key: Clip = speaking ? "talk" : "idle";
    const emote = this.emote;
    if (emote) {
      emote.elapsed += dt;
      if (emote.elapsed >= EMOTE_DURATION[emote.kind] || (speed > 0.25 && emote.kind !== "jump")) this.emote = undefined;
    }
    if (this.seated) key = speaking ? "sitTalk" : "sit";
    else if (this.emote) key = this.emote.kind;
    else if (speed > 0.25) key = speed < 2.4 ? "walk" : speed < 4.6 ? "jog" : "sprint";
    if (!this.actions.has(key)) key = this.seated && this.actions.has("sit") ? "sit" : "idle";
    const action = this.actions.get(key);
    if (action && key !== this.current) {
      const last = this.current && this.actions.get(this.current);
      this.current = key;
      action.reset().setEffectiveWeight(1).play();
      if (last) action.crossFadeFrom(last, this.seated ? 0.35 : 0.2, false);
      if (key === "jump") {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
    }
    if (action) {
      const native = NATURAL_SPEED[key];
      action.timeScale = native
        ? THREE.MathUtils.clamp(speed / native, 0.6, 1.8)
        : key === "jump" ? action.getClip().duration / EMOTE_DURATION.jump : 1;
    }
    this.mixer.update(dt);

    this.position.set(0, 0, 0);
    if (this.seatTop !== undefined && this.pelvis) {
      this.root.worldToLocal(this.pelvis.getWorldPosition(this.position));
      this.position.set(-this.position.x, this.seatTop + 0.09 - this.position.y, 0.08 - this.position.z);
    }
    this.seatOffset.lerp(this.position, 1 - Math.exp(-10 * dt));
    this.root.position.copy(this.seatOffset);
    if (this.emote?.kind === "jump") {
      const t = this.emote.elapsed;
      this.root.position.y += 3.6 * t - 5.5 * t * t;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    for (const resource of this.owned) resource.dispose();
    this.owned.clear();
  }
}

/** Personagem da sala online, com o modelo clássico quando os arquivos locais de estudo não carregam. */
export class StudyAvatar {
  readonly root = new THREE.Group();
  ready = Promise.resolve();
  private avatar?: StudyModel | Character;
  private lookKey = "";
  private token = 0;
  private seated = false;
  private seatTop?: number;
  private disposed = false;

  constructor(look: unknown, private readonly seed: number, private readonly castShadow?: boolean) {
    this.setLook(look);
  }

  setLook(rawLook: unknown) {
    if (this.disposed) return;
    const look = parseStudyAvatarLook(rawLook, this.seed);
    const key = JSON.stringify(look);
    if (key === this.lookKey) return;
    this.lookKey = key;
    this.ready = this.loadLook(look, ++this.token);
  }

  private async loadLook(look: StudyAvatarLook, token: number) {
    const available = await studyAvatarAvailability();
    if (token !== this.token) return;
    if (available[look.body]) {
      const study = await StudyModel.create(look, this.castShadow).catch(() => null);
      if (token !== this.token) {
        study?.dispose();
        return;
      }
      if (study) {
        this.replace(study);
        return;
      }
    }
    const { gta: _pieces, gx: _textures, ...classic } = look;
    classic.beard = classic.body === "male" && classic.beard;
    const character = this.avatar instanceof Character ? this.avatar : new Character(classic, this.castShadow);
    if (this.avatar === character) character.setLook(classic);
    else this.replace(character);
    await character.ready;
  }

  private replace(avatar: StudyModel | Character) {
    this.avatar?.dispose();
    this.root.clear();
    this.avatar = avatar;
    this.root.add(avatar.root);
    avatar.setSeated(this.seated, this.seatTop);
  }

  setSeated(on: boolean, seatTop?: number) {
    const top = on ? seatTop : undefined;
    if (on === this.seated && top === this.seatTop) return;
    this.seated = on;
    this.seatTop = top;
    this.avatar?.setSeated(on, top);
  }

  update(dt: number, speed: number, speaking: boolean) {
    this.avatar?.update(dt, speed, speaking);
  }

  playEmote(kind: EmoteKind) {
    this.avatar?.playEmote(kind);
  }

  bonePosition(name: string, target: THREE.Vector3) {
    return this.avatar?.bonePosition(name, target);
  }

  dispose() {
    this.disposed = true;
    this.token++;
    this.avatar?.dispose();
    this.avatar = undefined;
    this.root.clear();
  }
}
