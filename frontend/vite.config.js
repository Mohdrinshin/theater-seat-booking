import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const apiProxy = { '/api': 'http://localhost:8000' };

export default {
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, 'index.html'),
        booking: resolve(root, 'booking.html'),
        login: resolve(root, 'login.html'),
        signup: resolve(root, 'signup.html'),
        cinemaPreview: resolve(root, 'cinema-preview.html'),
      },
    },
  },
};
