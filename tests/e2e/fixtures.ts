import { chromium, test as base, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockServer, type MockServer } from './mock-server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extPath = path.join(root, 'dist-e2e');

export const test = base.extend<{ context: BrowserContext; sw: Worker; extId: string; mock: MockServer }>({
  mock: async ({}, use) => {
    const server = await startMockServer();
    await use(server);
    await server.close();
  },
  context: async ({ mock }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
    });
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await sw.evaluate(async (cfg: { baseUrl: string; tavilyBaseUrl: string }) => {
      await chrome.storage.local.set({
        settings: {
          profiles: [
            { id: 'p1', label: 'test', protocol: 'anthropic', baseUrl: cfg.baseUrl, apiKey: 'test-key', model: 'MiniMax-M3.1-Flash', reasoningEffort: 'max' },
          ],
          activeProfileId: 'p1',
          displayMode: 'bilingual',
          alwaysTranslateHosts: [],
          disabledHosts: [],
          widgetPosition: 'right-middle',
          widgetCustom: null,
          concurrency: 8,
          tavilyKey: 'tvly-test',
          tavilyBaseUrl: cfg.tavilyBaseUrl,
        },
      });
    }, { baseUrl: mock.baseUrl, tavilyBaseUrl: mock.tavilyBaseUrl });
    await use(context);
    await context.close();
  },
  sw: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await use(sw);
  },
  extId: async ({ sw }, use) => {
    await use(new URL(sw.url()).host);
  },
});

export { expect } from '@playwright/test';
