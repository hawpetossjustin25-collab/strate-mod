// The God's Eye View map: a tilted 3D view that follows the car, with everything within 2 miles drawn on it.
import {
  ArcGisMapServerImageryProvider,
  Cartesian3,
  Color,
  Credit,
  Entity,
  HeadingPitchRange,
  HeightReference,
  ImageryLayer,
  Math as CMath,
  Matrix4,
  UrlTemplateImageryProvider,
  Viewer,
} from "cesium";
import { Follow } from "../core/follow";
import type { LatLon } from "../core/geo";
import type { HoeCakesReport } from "../core/reports";
import { VIEW_RADIUS_M, type Surroundings } from "../core/surroundings";
import type { Route } from "../core/tomtom";

const CHASE_RANGE_M = 1400; // camera distance from the point it looks at

export class GodsEyeMap {
  private readonly viewer: Viewer;
  private car: Entity;
  private ring: Entity;
  private route: Entity | null = null;
  private dynamic: Entity[] = [];
  private readonly chase = new Follow();
  private frameAt = Date.now();
  private error: string | null = null;
  private detail: "normal" | "low" = "normal";

  constructor(container: HTMLElement, tomtomKey: string, onRenderError?: (msg: string) => void) {
    const base = tomtomKey
      ? new ImageryLayer(
          new UrlTemplateImageryProvider({
            url: `https://api.tomtom.com/map/1/tile/basic/night/{z}/{x}/{y}.png?key=${encodeURIComponent(tomtomKey)}&tileSize=256`,
            maximumLevel: 20,
            credit: new Credit("© TomTom, © OpenStreetMap contributors"),
          }),
        )
      : ImageryLayer.fromProviderAsync(
          ArcGisMapServerImageryProvider.fromUrl("https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer"),
        );
    this.viewer = new Viewer(container, {
      baseLayer: base,
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      baseLayerPicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      // Multisampling leaves the globe black on some phone GPUs (and the emulator), and costs battery.
      msaaSamples: 1,
    });
    this.viewer.scene.globe.enableLighting = false;
    const touched = () => this.chase.touched(Date.now());
    for (const ev of ["pointerdown", "wheel", "touchstart"]) this.viewer.canvas.addEventListener(ev, touched, { passive: true });
    this.viewer.scene.renderError.addEventListener((_scene, err) => {
      const e = err as { name?: string; message?: string; stack?: string };
      console.error(`map render error: ${e?.name ?? ""} ${e?.message ?? String(err)} ${e?.stack ?? ""}`);
      this.error = e?.message ?? String(err);
      onRenderError?.(this.error);
    });
    this.viewer.scene.postRender.addEventListener(() => (this.frameAt = Date.now()));
    this.car = this.viewer.entities.add({
      position: Cartesian3.fromDegrees(0, 0),
      point: { pixelSize: 18, color: Color.fromCssColorString("#1f6feb"), outlineColor: Color.WHITE, outlineWidth: 3, heightReference: HeightReference.CLAMP_TO_GROUND },
    });
    this.ring = this.viewer.entities.add({
      position: Cartesian3.fromDegrees(0, 0),
      ellipse: {
        semiMajorAxis: VIEW_RADIUS_M,
        semiMinorAxis: VIEW_RADIUS_M,
        material: Color.fromCssColorString("#1f6feb").withAlpha(0.06),
        outline: true,
        outlineColor: Color.fromCssColorString("#1f6feb").withAlpha(0.6),
        heightReference: HeightReference.CLAMP_TO_GROUND,
      },
    });
  }

  /** When the map last drew a frame. */
  get lastFrameAt(): number {
    return this.frameAt;
  }
  get lastError(): string | null {
    return this.error;
  }
  get detailLevel(): "normal" | "low" {
    return this.detail;
  }

  /** Starts drawing again after an error stopped Cesium's render loop. */
  restart(): void {
    this.error = null;
    this.frameAt = Date.now();
    this.viewer.resize();
    this.viewer.useDefaultRenderLoop = true;
    this.viewer.scene.requestRender();
  }

  /** Low detail draws coarser tiles at a lower resolution, for phones that struggle. */
  setDetail(level: "normal" | "low"): void {
    this.detail = level;
    this.viewer.scene.globe.maximumScreenSpaceError = level === "low" ? 4 : 2;
    this.viewer.resolutionScale = level === "low" ? 0.75 : 1;
  }

  follow(at: LatLon, headingDeg: number | null): void {
    const p = Cartesian3.fromDegrees(at.lon, at.lat);
    this.car.position = p as never;
    this.ring.position = p as never;
    const view = this.chase.view(at, headingDeg, Date.now());
    if (!view) return;
    // Tilted chase view centered just ahead of the car, turned to the way it's driving.
    const target = Cartesian3.fromDegrees(view.target.lon, view.target.lat);
    this.viewer.camera.lookAt(target, new HeadingPitchRange(CMath.toRadians(view.headingDeg), CMath.toRadians(-50), CHASE_RANGE_M));
    this.viewer.camera.lookAtTransform(Matrix4.IDENTITY); // hand the camera back so the driver can still drag it
  }

  showRoute(route: Route | null): void {
    if (this.route) this.viewer.entities.remove(this.route);
    this.route = null;
    if (!route || route.path.length < 2) return;
    this.route = this.viewer.entities.add({
      polyline: {
        positions: Cartesian3.fromDegreesArray(route.path.flatMap((p) => [p.lon, p.lat])),
        width: 7,
        material: Color.fromCssColorString("#3fb950"),
        clampToGround: true,
      },
    });
  }

  showAround(reports: readonly HoeCakesReport[], s: Surroundings | null): void {
    for (const e of this.dynamic) this.viewer.entities.remove(e);
    this.dynamic = [];
    const dot = (at: LatLon, color: string, size: number, label?: string) =>
      this.dynamic.push(
        this.viewer.entities.add({
          position: Cartesian3.fromDegrees(at.lon, at.lat),
          point: { pixelSize: size, color: Color.fromCssColorString(color), outlineColor: Color.BLACK, outlineWidth: 1, heightReference: HeightReference.CLAMP_TO_GROUND },
          label: label
            ? { text: label, font: "14px sans-serif", fillColor: Color.WHITE, showBackground: true, pixelOffset: { x: 0, y: -22 } as never, heightReference: HeightReference.CLAMP_TO_GROUND }
            : undefined,
        }),
      );
    for (const r of reports) dot(r.at, "#e5484d", 20, "the hoe cakes");
    for (const c of s?.cameras ?? []) dot(c.at, "#d29922", 9);
    for (const i of s?.incidents ?? []) dot(i.at, "#f0883e", 11);
    for (const a of s?.aircraft ?? []) dot(a.at, "#a5d6ff", 8, a.callsign ?? undefined);
  }
}
