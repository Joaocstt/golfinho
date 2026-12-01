import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { makeChair } from "./chair";
import { MEETING, QUIET, ROOM } from "./globalLayout";
import { CALL_THEME, cityCanvas, makePlant, makeSofa, woodCanvas } from "./room";

const DECOR = "golfinho-asset://office/decor/";

const mat = (color: number, roughness = 0.75) => new THREE.MeshStandardMaterial({ color, roughness });

function box(parent: THREE.Object3D, material: THREE.Material, size: [number, number, number], at: [number, number, number]) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...at);
  mesh.receiveShadow = mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function rug(parent: THREE.Object3D, x: number, y: number, z: number, w: number, d: number, color: number) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat(color, 1));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  parent.add(mesh);
}

export function disposeOfficeObject(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) geometries.add(child.geometry);
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.Sprite) {
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of list) materials.add(material);
    }
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  for (const geometry of geometries) geometry.dispose();
}

export function officeTag(name: string, width = 3.4, selected = false) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "650 38px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const textWidth = Math.min(canvas.width - 36, Math.ceil(ctx.measureText(name).width));
  ctx.fillStyle = selected ? "#16534d" : "#141d2b";
  ctx.beginPath();
  ctx.roundRect((canvas.width - textWidth - 32) / 2, 15, textWidth + 32, 66, 16);
  ctx.fill();
  ctx.fillStyle = "#f0f9ff";
  ctx.fillText(name, 256, 49, textWidth);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  sprite.scale.set(width, width * 96 / 512, 1);
  return sprite;
}

type DecorFile = "cadeira-gamer.glb" | "estatua-pensador.glb" | "planta.glb";
type Decor = (file: DecorFile, height: number, fallback?: THREE.Object3D) => THREE.Group;

export function buildGlobalRoom(onGeometryChange: () => void) {
  const group = new THREE.Group();
  const loader = new GLTFLoader();
  const models = new Map<DecorFile, Promise<THREE.Group | undefined>>();
  let disposed = false;
  const decor: Decor = (file, height, fallback) => {
    const holder = new THREE.Group();
    if (fallback) holder.add(fallback);
    let pending = models.get(file);
    if (!pending) {
      pending = loader.loadAsync(DECOR + file).then(({ scene }) => {
        if (disposed) {
          disposeOfficeObject(scene);
          return;
        }
        return scene;
      }).catch(() => undefined);
      models.set(file, pending);
    }
    void pending.then((source) => {
      if (disposed || !source) return;
      const model = source.clone(true);
      const bounds = new THREE.Box3().setFromObject(model);
      if (bounds.isEmpty()) return;
      const scale = height / Math.max(0.001, bounds.max.y - bounds.min.y);
      model.scale.setScalar(scale);
      model.position.y = -bounds.min.y * scale;
      model.traverse((child) => {
        if (child instanceof THREE.Mesh) child.castShadow = child.receiveShadow = true;
      });
      if (fallback) fallback.visible = false;
      holder.add(model);
      onGeometryChange();
    });
    return holder;
  };
  buildShell(group);
  buildMeeting(group, decor);
  buildQuietZone(group);
  buildLounge(group, decor);
  return {
    group,
    dispose() {
      disposed = true;
      disposeOfficeObject(group);
      models.clear();
    },
  };
}

function buildShell(group: THREE.Group) {
  const { minX, maxX, minZ, maxZ, height } = ROOM;
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const floorMap = new THREE.CanvasTexture(woodCanvas());
  floorMap.colorSpace = THREE.SRGBColorSpace;
  floorMap.wrapS = floorMap.wrapT = THREE.RepeatWrapping;
  floorMap.repeat.set(7, 7);
  floorMap.anisotropy = 4;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshStandardMaterial({ map: floorMap, roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0, cz);
  floor.receiveShadow = true;
  group.add(floor);

  const wallMaterial = mat(CALL_THEME.wall);
  const trim = mat(CALL_THEME.frame);
  const city = cityCanvas();
  const wall = (x: number, z: number, length: number, angle: number) => {
    const wallGroup = new THREE.Group();
    wallGroup.position.set(x, 0, z);
    wallGroup.rotation.y = angle;
    box(wallGroup, wallMaterial, [length, height, 0.25], [0, height / 2, 0]).castShadow = false;
    box(wallGroup, trim, [length, 0.14, 0.08], [0, 0.07, 0.14]);
    const view = new THREE.CanvasTexture(city);
    view.colorSpace = THREE.SRGBColorSpace;
    view.wrapS = THREE.RepeatWrapping;
    view.repeat.set(length / 8, 1);
    const windowPane = new THREE.Mesh(new THREE.PlaneGeometry(length - 1, 2.4), new THREE.MeshBasicMaterial({ map: view, toneMapped: false }));
    windowPane.position.set(0, 2.3, 0.13);
    wallGroup.add(windowPane);
    for (const y of [1.08, 3.52]) box(wallGroup, trim, [length - 0.9, 0.1, 0.22], [0, y, 0.19]);
    for (let i = -length / 2 + 2; i < length / 2 - 1; i += 2.5) box(wallGroup, trim, [0.08, 2.4, 0.06], [i, 2.3, 0.16]);
    group.add(wallGroup);
  };
  wall(cx, minZ, width, 0);
  wall(minX, cz, depth, Math.PI / 2);
  wall(maxX, cz, depth, -Math.PI / 2);
  // Batente na entrada, junto ao limite da sala.
  box(group, trim, [width, 0.18, 0.25], [cx, 0.09, maxZ]);
}

function buildMeeting(group: THREE.Group, decor: Decor) {
  const { minX, maxX, minZ, maxZ, doorMinZ, doorMaxZ } = MEETING;
  const height = 3.8;
  const glass = new THREE.MeshStandardMaterial({ color: 0x9fe7dd, transparent: true, opacity: 0.14, roughness: 0.1, depthWrite: false });
  const frame = mat(0x0d1016, 0.45);
  const wall = (width: number, depth: number, x: number, z: number) => {
    const pane = box(group, glass, [width, height, depth], [x, height / 2, z]);
    pane.castShadow = false;
    box(group, frame, [Math.max(width, 0.12), 0.08, Math.max(depth, 0.12)], [x, height, z]);
  };
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  for (const z of [minZ, maxZ]) wall(maxX - minX, 0.06, centerX, z);
  for (const [from, to] of [[minZ, doorMinZ], [doorMaxZ, maxZ]]) wall(0.06, to - from, minX, (from + to) / 2);
  for (const z of [minZ, doorMinZ, doorMaxZ, maxZ]) box(group, frame, [0.12, height, 0.12], [minX, height / 2, z]);
  rug(group, centerX, 0.006, centerZ, maxX - minX - 0.4, maxZ - minZ - 0.4, 0x1b2433);

  const x = centerX + 0.3;
  const z = centerZ + 0.6;
  box(group, mat(0x3a3f4b, 0.4), [4.2, 0.08, 1.7], [x, 0.76, z]);
  for (const dx of [-1.6, 1.6]) box(group, frame, [0.1, 0.74, 1.2], [x + dx, 0.37, z]);
  for (const dx of [-1.3, 0, 1.3]) {
    for (const side of [-1, 1]) {
      const fallback = makeChair(0x60718b);
      fallback.rotation.y = Math.PI;
      const chair = decor("cadeira-gamer.glb", 1.45, fallback);
      chair.position.set(x + dx, 0, z + side * 1.3);
      chair.rotation.y = side === 1 ? Math.PI : 0;
      group.add(chair);
    }
  }
  box(group, frame, [5.2, 2.6, 0.08], [x, 1.75, minZ + 0.1]);
  box(group, mat(0xe1e9ee, 0.85), [5, 2.4, 0.02], [x, 1.75, minZ + 0.15]);
  const sign = officeTag("Sala de reunião", 4.3);
  sign.position.set(centerX, height + 0.15, maxZ - 0.3);
  group.add(sign);
}

function buildQuietZone(group: THREE.Group) {
  const { minX, maxX, minZ, maxZ } = QUIET;
  const x = (minX + maxX) / 2;
  const z = (minZ + maxZ) / 2;
  rug(group, x, 0.01, z, maxX - minX, maxZ - minZ, 0x28223c);
  const points = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ], [minX, minZ]];
  const path = new THREE.BufferGeometry().setFromPoints(points.map(([px, pz]) => new THREE.Vector3(px, 0.02, pz)));
  const border = new THREE.Line(path, new THREE.LineDashedMaterial({ color: 0xa78bfa, dashSize: 0.23, gapSize: 0.16 }));
  border.computeLineDistances();
  group.add(border);
  const sign = officeTag("Zona silenciosa", 4.3);
  sign.position.set(x, 1.72, maxZ - 0.2);
  group.add(sign);
}

function buildLounge(group: THREE.Group, decor: Decor) {
  rug(group, 0, 0.006, -9, 3.2, 26, CALL_THEME.rugs[1]);
  rug(group, 0, 0.009, 5.2, 10, 4.6, CALL_THEME.rugs[0]);
  for (const x of [-2.5, 2.5]) {
    const sofa = makeSofa(CALL_THEME.sofa);
    sofa.position.set(x, 0, 6.6);
    group.add(sofa);
  }
  const table = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.42, 32), mat(0x2a303c, 0.4));
  table.position.set(0, 0.21, 4.5);
  table.castShadow = table.receiveShadow = true;
  group.add(table);
  const statue = decor("estatua-pensador.glb", 0.55);
  statue.position.set(0, 0.42, 4.5);
  group.add(statue);

  for (const [x, z, scale] of [
    [-13.6, 7.5, 1.2], [13.6, 7.5, 1.1], [-13.6, -22.6, 1.3], [13.6, -22.6, 1.2],
    [-5.5, 7.6, 0.8], [5.5, 7.6, 0.8], [-3.7, 12.4, 1.1], [3.7, 12.4, 1.1],
  ]) {
    const plant = decor("planta.glb", 1.3 * scale, makePlant(scale));
    plant.position.set(x, 0, z);
    group.add(plant);
  }

  const coffeeBar = new THREE.Group();
  coffeeBar.position.set(-12, 0, ROOM.maxZ - 0.75);
  box(coffeeBar, mat(0x2a1f19), [4, 1, 0.8], [0, 0.5, 0]);
  box(coffeeBar, mat(0xe9e5dc), [4.1, 0.06, 0.9], [0, 1.03, -0.03]);
  box(coffeeBar, mat(0x1b1f26, 0.4), [0.55, 0.6, 0.45], [-1.1, 1.36, 0.1]);
  box(coffeeBar, mat(0x9aa3ae), [0.4, 0.06, 0.2], [-1.1, 1.2, -0.12]);
  const seatMaterial = mat(0x24505c);
  const stemMaterial = mat(0x9aa3ae);
  for (const x of [-1.2, 0, 1.2]) {
    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.07, 16), seatMaterial);
    seat.position.set(x, 0.75, -0.75);
    coffeeBar.add(seat);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.72, 8), stemMaterial);
    stem.position.set(x, 0.36, -0.75);
    coffeeBar.add(stem);
  }
  group.add(coffeeBar);

  const picture = new THREE.TextureLoader().load(DECOR + "quadro-oceano.webp");
  picture.colorSpace = THREE.SRGBColorSpace;
  const image = new THREE.MeshStandardMaterial({ map: picture, color: 0xf0ece7, roughness: 0.9 });
  const pictureFrame = mat(0x534849);
  // Os quadros da entrada ficam na parede lateral junto ao balcão.
  for (const z of [8.7, 10.8]) {
    box(group, pictureFrame, [0.06, 1.4, 1.4], [ROOM.minX + 0.16, 2.2, z]);
    const art = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), image);
    art.position.set(ROOM.minX + 0.192, 2.2, z);
    art.rotation.y = Math.PI / 2;
    group.add(art);
  }
}
