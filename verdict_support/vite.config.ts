import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Malformed percent-encoding (%E0%A4%A, %ZZ) makes Vite's HTML fallback throw
// an unhandled URIError and answer 500. A real deployment must degrade to a
// neutral 404, so guard the dev and preview servers before that middleware.
// The app itself is regex-gated and never decodes untrusted room paths.
const malformedUrlGuard = (): Plugin => {
  const guard = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    try {
      decodeURIComponent(request.url ?? '/');
      next();
    } catch {
      response.statusCode = 404;
      response.setHeader('content-type', 'text/plain; charset=utf-8');
      response.setHeader('cache-control', 'no-store');
      response.setHeader('referrer-policy', 'no-referrer');
      response.end('Not found');
    }
  };
  return {
    name: 'verdict-malformed-url-guard',
    configureServer(server) { server.middlewares.use(guard); },
    configurePreviewServer(server) { server.middlewares.use(guard); },
  };
};

export default defineConfig({
  plugins: [react(), malformedUrlGuard()],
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
