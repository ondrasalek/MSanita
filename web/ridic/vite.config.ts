import { defineConfig, mergeConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { base } from '../vite.base.ts';

export default defineConfig(
  mergeConfig(base('ridic', 5301), {
    plugins: [
      VitePWA({
        // Novou verzi potvrzuje řidič, aplikace se nesmí sama obnovit uprostřed zápisu.
        registerType: 'prompt',
        manifest: {
          name: 'MSANITA řidič',
          short_name: 'MSANITA',
          description: 'Převozy a kniha jízd zdravotnické dopravní služby',
          lang: 'cs',
          display: 'standalone',
          background_color: '#0e1b2e',
          theme_color: '#0e1b2e',
          icons: [
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,wasm,pbf,png,json,svg,woff2}'],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          importScripts: ['push-sw.js'],
        },
      }),
    ],
  }),
);
