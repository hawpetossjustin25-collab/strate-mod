declare module "*/gods-eye-view/src/layers/alpr/records.js" {
  export function buildOverpassQuery(south: number, west: number, north: number, east: number): string;
  export function normalizeAlprNode(el: unknown): {
    id: string;
    latitude: number;
    longitude: number;
    operator: string | null | undefined;
    directionDeg: number | null;
  } | null;
}
