import { defineConfig } from 'vitest/config';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  define: {
    __NEXUS_SDK_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    environment: 'jsdom',
    include: ['src/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // src/core and src/bridge are generated from the sdk/internal repository
      // and are covered by that repository's own suite; measuring them again
      // here would report one gap in five places.
      include: ['src/provider.ts', 'src/client.ts'],
      reporter: ['text', 'lcov'],
    },
  },
});
