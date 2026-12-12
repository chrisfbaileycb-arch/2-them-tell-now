import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampMaxTokens,
  clampTimeoutMs,
  resolveBackendAiConfig,
  validatePublicHttpsUrl,
} from './aiBackend';

test('clampTimeoutMs and clampMaxTokens enforce safe bounds', () => {
  assert.equal(clampTimeoutMs(undefined), 60_000);
  assert.equal(clampTimeoutMs('1000'), 5_000);
  assert.equal(clampTimeoutMs('9999999'), 300_000);
  assert.equal(clampTimeoutMs('45000'), 45_000);
  assert.equal(clampMaxTokens(undefined), 2_400);
  assert.equal(clampMaxTokens('10'), 128);
  assert.equal(clampMaxTokens('4096'), 4_096);
});

test('resolveBackendAiConfig respects explicit provider, model overrides, and timeout', () => {
  const cfg = resolveBackendAiConfig({
    AI_PROVIDER: 'openai',
    OPENAI_API_KEY: 'test-key-value',
    TEXT_MODEL: 'gpt-4.1-mini',
    CREATIVE_MODEL: 'gpt-4.1',
    AI_TIMEOUT_MS: '90000',
    AI_MAX_OUTPUT_TOKENS: '3000',
  });
  assert.equal(cfg.provider, 'openai');
  assert.equal(cfg.configured, true);
  assert.equal(cfg.models.text, 'gpt-4.1-mini');
  assert.equal(cfg.models.creative, 'gpt-4.1');
  assert.equal(cfg.timeoutMs, 90_000);
  assert.equal(cfg.maxOutputTokens, 3_000);
});

test('resolveBackendAiConfig supports independent operator credit-pool env vars', () => {
  const poolCfg = resolveBackendAiConfig({
    AI_BASE_URL: 'https://openrouter.ai/api/v1/',
    AI_API_KEY: 'sk-or-v1-operator-credit-pool',
    AI_DEFAULT_MODEL: 'anthropic/claude-3.5-sonnet',
    ELEVENLABS_API_KEY: 'el-test-voice-key',
    AI_TIMEOUT_MS: '45000',
  });
  assert.equal(poolCfg.provider, 'openai-compatible');
  assert.equal(poolCfg.configured, true);
  assert.equal(poolCfg.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(poolCfg.models.text, 'anthropic/claude-3.5-sonnet');
  assert.equal(poolCfg.models.creative, 'anthropic/claude-3.5-sonnet');
  assert.equal(poolCfg.elevenLabsConfigured, true);
  assert.equal(poolCfg.timeoutMs, 45_000);
});

test('resolveBackendAiConfig auto-detects available server key', () => {
  const anthropicCfg = resolveBackendAiConfig({ ANTHROPIC_API_KEY: 'test-ant-key' });
  assert.equal(anthropicCfg.provider, 'anthropic');
  assert.equal(anthropicCfg.configured, true);
  assert.equal(anthropicCfg.elevenLabsConfigured, false);

  const emptyCfg = resolveBackendAiConfig({});
  assert.equal(emptyCfg.provider, 'unconfigured');
  assert.equal(emptyCfg.configured, false);
  assert.equal(emptyCfg.elevenLabsConfigured, false);
});

test('validatePublicHttpsUrl accepts public HTTPS API endpoints and blocks private/loopback/non-HTTPS URLs', () => {
  assert.deepEqual(validatePublicHttpsUrl('https://api.openai.com/v1/'), {
    ok: true,
    url: 'https://api.openai.com/v1',
  });
  assert.deepEqual(validatePublicHttpsUrl('https://api.anthropic.com/v1'), {
    ok: true,
    url: 'https://api.anthropic.com/v1',
  });

  const blocked = [
    'http://api.openai.com/v1',
    'https://localhost:1234/v1',
    'https://127.0.0.1:11434/v1',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/v1',
    'https://172.16.0.5/v1',
    'https://192.168.1.50/v1',
    'https://[::1]:1234/v1',
    'https://user:pass@api.openai.com/v1',
    'https://internal.local/v1',
    'javascript:alert(1)',
  ];
  for (const url of blocked) {
    const res = validatePublicHttpsUrl(url);
    assert.equal(res.ok, false, `Expected ${url} to be rejected`);
  }
});
