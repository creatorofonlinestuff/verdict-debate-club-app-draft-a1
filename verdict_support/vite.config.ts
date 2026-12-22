import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    // `cap sync` copies the web build into the native shells; watching those
    // copies would reload the dev server on every mobile sync.
    watch: { ignored: ['**/android/**', '**/ios/**'] },
  },
  preview: {
    // The production smoke gate serves dist on its own pinned port and
    // proxies API calls to the local Node API server started alongside it.
    port: 4189,
    strictPort: true,
    proxy: { '/api': 'http://localhost:4190' },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@supabase/')) return 'supabase';
          if (id.includes('/node_modules/firebase/') || id.includes('/node_modules/@firebase/')) return 'firebase';
          if (id.includes('/node_modules/react') || id.includes('/node_modules/scheduler/')) return 'react-vendor';
          if (id.includes('/node_modules/@noble/') || id.includes('/node_modules/hash-wasm/')) return 'crypto-vendor';
          if (id.includes('/node_modules/@radix-ui/') || id.includes('/node_modules/cmdk/')) return 'ui-vendor';
          if (id.includes('/node_modules/lucide-react/')) return 'icons-vendor';
          if (id.includes('/node_modules/idb/') || id.includes('/node_modules/clsx/')) return 'data-vendor';
        },
      },
    },
  },
});
