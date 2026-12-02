// The God's Eye View map: a tilted 3D view that follows the car, with everything within 2 miles drawn on it.
import {
  ArcGisMapServerImageryProvider,
  Cartesian3,
  Color,
  Credit,
  Entity,
  HeightReference,
  ImageryLayer,
  Math as CMath,
  UrlTemplateImageryProvider,
  Viewer,
} from "cesium";
import type { LatLon } from "../core/geo";
import type { HoeCakesReport } from "../core/reports";
import { VIEW_RADIUS_M, type Surroundings } from "../core/surroundings";
import type { Route } from "../core/tomtom";

export class GodsEyeMap {
  private readonly viewer: Viewer;
  private car: Entity;
  private ring: Entity;
  private route: Entity | null = null;
  private dynamic: Entity[] = [];
  private followed = false;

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
    this.viewer.scene.renderError.addEventListener((_scene, err) => {
      const e = err as { name?: string; message?: string; stack?: string };
      console.error(`map render error: ${e?.name ?? ""} ${e?.message ?? String(err)} ${e?.stack ?? ""}`);
      onRenderError?.(e?.message ?? String(err));
    });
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

  follow(at: LatLon, headingDeg: number | null): void {
    const p = Cartesian3.fromDegrees(at.lon, at.lat);
    this.car.position = p as never;
    this.ring.position = p as never;
    const heading = CMath.toRadians(headingDeg ?? 0);
    const view = { destination: Cartesian3.fromDegrees(at.lon, at.lat, 2600), orientation: { heading, pitch: CMath.toRadians(-55), roll: 0 } };
    // Tilted chase view: move the camera back from the car along the heading.
    this.viewer.camera.setView(view);
    this.viewer.camera.moveBackward(1800);
    if (!this.followed) this.followed = true;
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
