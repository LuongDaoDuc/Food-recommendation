import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Dev server on 5173 (the Backend's default WEB_ORIGINS). /api is proxied to
// the Backend, so the browser sees one origin and the HttpOnly refresh
// cookie (Path=/api/v1/auth, SameSite=Strict) is sent without CORS.
const backend = process.env.VITE_API_PROXY ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test-setup.ts'],
  },
});
