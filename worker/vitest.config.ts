import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const wranglerConfigPath = fileURLToPath(new URL('./wrangler.jsonc', import.meta.url));
const testInclude = fileURLToPath(new URL('./test/**/*.test.ts', import.meta.url));

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: wranglerConfigPath },
      miniflare: {
        bindings: {
          COLYMPUS_ENABLED_SLUGS: 'assistwen,legallas',
          COLYMPUS_HUB_AUTH_MODE: 'bearer',
          HERO_TOKEN_ASSISTWEN: 'fixture-assistwen-bearer-value-0001',
          HERO_TOKEN_LEGALLAS: 'fixture-legallas-bearer-value-0002',
          HERO_TOKEN_LINKEN: 'fixture-linken-disabled-value-0003',
        },
      },
    }),
  ],
  test: {
    include: [testInclude],
    testTimeout: 15_000,
  },
});
