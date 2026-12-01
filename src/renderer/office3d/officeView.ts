import type { Camera, Vector3 } from "three";

export const OFFICE_CAMERA = {
  fieldOfView: 50,
  pitch: 0.92,
  distance: 8.5,
  targetHeight: 0.9,
  lookAhead: 1.5,
  minimumPitch: 0.25,
  maximumPitch: 1.35,
  horizontalDrag: 0.005,
  verticalDrag: 0.006,
} as const;

type PlaceLabel = (key: string, className: string, text: string, at: Vector3, keepInView?: boolean) => void;

export class OfficeLabels {
  private readonly elements = new Map<string, HTMLDivElement>();

  constructor(private readonly overlay: HTMLDivElement) {}

  draw(camera: Camera, labels: (place: PlaceLabel) => void) {
    const used = new Set<string>();
    const { clientWidth: width, clientHeight: height } = this.overlay;
    labels((key, className, text, at, keepInView = true) => {
      const projected = at.clone().project(camera);
      if (projected.z > 1 || projected.z < -1) return;
      if (!keepInView && (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1)) return;

      let element = this.elements.get(key);
      if (!element) {
        element = document.createElement("div");
        this.overlay.appendChild(element);
        this.elements.set(key, element);
      }
      if (element.className !== className) element.className = className;
      if (element.textContent !== text) {
        element.textContent = text;
        element.dataset.w = String(element.offsetWidth);
        element.dataset.h = String(element.offsetHeight);
      }
      const half = Math.min(110, Number(element.dataset.w) / 2 || 40);
      const x = Math.round(Math.min(width - half - 4, Math.max(half + 4, ((projected.x + 1) / 2) * width)));
      const y = Math.round(Math.min(height - 4, Math.max((Number(element.dataset.h) || 20) + 4, ((1 - projected.y) / 2) * height)));
      const transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
      if (element.style.transform !== transform) element.style.transform = transform;
      used.add(key);
    });
    for (const [key, element] of this.elements) {
      if (used.has(key)) continue;
      element.remove();
      this.elements.delete(key);
    }
  }

  clear() {
    for (const element of this.elements.values()) element.remove();
    this.elements.clear();
  }
}
