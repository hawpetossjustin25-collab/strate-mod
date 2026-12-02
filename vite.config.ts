import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

const cesium = "node_modules/cesium/Build/Cesium";

export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  plugins: [
    viteStaticCopy({
      targets: ["Workers", "ThirdParty", "Assets", "Widgets"].map((d) => ({ src: `${cesium}/${d}`, dest: "cesium" })),
    }),
  ],
});
