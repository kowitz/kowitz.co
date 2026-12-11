import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { inkWebPlugin } from "ink-web/vite";

// public/flower-shop/ is a standalone static page. Netlify serves its index.html for
// /flower-shop/ in production, but the Vite dev server would fall back to the main SPA,
// so rewrite the directory URL to its index.html during development only.
const flowerShopDevIndex: Plugin = {
  name: "flower-shop-dev-index",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/flower-shop\/?(\?.*)?$/.test(req.url)) req.url = "/flower-shop/index.html";
      next();
    });
  },
};

export default defineConfig({
  plugins: [react(), inkWebPlugin(), flowerShopDevIndex],
});
