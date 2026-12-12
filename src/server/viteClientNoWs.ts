import type { Plugin } from 'vite';

/**
 * Neutralizes the HMR WebSocket transport inside Vite's `/@vite/client` module when
 * HMR / WebSockets are disabled (`server.hmr === false` or `server.ws === false`).
 *
 * Vite still injects `/@vite/client` in dev middleware mode because CSS modules import
 * `updateStyle` and `removeStyle` from it. Without this patch, the client script
 * unconditionally tries to connect to `wss://<host>:24678`, throwing
 * `Error: WebSocket closed without opened.` behind reverse proxies where HMR is off.
 */
export function stripViteClientWebSocket(code: string): string {
  // Replace only the WebSocket transport factory with a safe no-op transport.
  // Keeping `transport.connect(...)` lets Vite's normalized transport enter its
  // connected state without opening any WebSocket, so plugins calling
  // `import.meta.hot.send(...)` (such as vite-plugin-pwa) never throw.
  return code.replace(
    /const transport = normalizeModuleRunnerTransport\([\s\S]*?\n\);\r?\n/,
    'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, async send() {} });\n'
  );
}

export function isViteClientModule(id: string): boolean {
  const clean = id.split('?')[0].replace(/\\/g, '/');
  return clean === '/@vite/client' || clean.endsWith('/vite/dist/client/client.mjs');
}

export function disableViteClientWsPlugin(): Plugin {
  let wsDisabled = false;
  return {
    name: 'signals-disable-vite-client-ws',
    apply: 'serve',
    enforce: 'post',
    configResolved(config) {
      wsDisabled = config.server.hmr === false || config.server.ws === false;
    },
    transform(code, id) {
      if (!wsDisabled || !isViteClientModule(id)) return null;
      const next = stripViteClientWebSocket(code);
      if (next === code) return null;
      return { code: next, map: null };
    },
  };
}
