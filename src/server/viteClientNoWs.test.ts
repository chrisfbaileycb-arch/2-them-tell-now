import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isViteClientModule, stripViteClientWebSocket } from './viteClientNoWs';

test('isViteClientModule matches Vite client entry paths across platforms', () => {
  assert.equal(isViteClientModule('/@vite/client'), true);
  assert.equal(isViteClientModule('/app/node_modules/vite/dist/client/client.mjs'), true);
  assert.equal(isViteClientModule('C:\\app\\node_modules\\vite\\dist\\client\\client.mjs?v=123'), true);
  assert.equal(isViteClientModule('/src/App.tsx'), false);
});

test('stripViteClientWebSocket disables WebSocket transport in actual Vite client bundle while preserving exports', () => {
  const clientPath = path.resolve(process.cwd(), 'node_modules/vite/dist/client/client.mjs');
  const original = readFileSync(clientPath, 'utf8');
  const patched = stripViteClientWebSocket(original);

  assert.notEqual(patched, original);
  assert.doesNotMatch(patched, /new WebSocket\(\s*`\$\{socketProtocol\}/);
  assert.match(patched, /transport\.connect\(createHMRHandler\(handleMessage\)\);/);
  assert.match(patched, /normalizeModuleRunnerTransport\(\{ async connect\(\) \{\}, async disconnect\(\) \{\}, async send\(\) \{\} \}\)/);
  assert.match(patched, /export \{ ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle \}/);
});
