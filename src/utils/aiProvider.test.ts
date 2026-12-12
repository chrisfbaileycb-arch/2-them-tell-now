import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferProviderFromApiKey,
  normalizeDiscoveredModels,
  validateLocalhostUrl,
} from './aiProvider';

test('inferProviderFromApiKey detects major provider prefixes and falls back to custom', () => {
  assert.equal(inferProviderFromApiKey('AIzaSyExampleKey123456'), 'gemini');
  assert.equal(inferProviderFromApiKey('sk-ant-api03-example'), 'anthropic');
  assert.equal(inferProviderFromApiKey('sk-or-v1-example'), 'openrouter');
  assert.equal(inferProviderFromApiKey('gsk_example123'), 'groq');
  assert.equal(inferProviderFromApiKey('xai-example123'), 'xai');
  assert.equal(inferProviderFromApiKey('sk-proj-example123'), 'openai');
  assert.equal(inferProviderFromApiKey('custom-token-abc'), 'custom');
});

test('validateLocalhostUrl accepts localhost and loopback addresses and rejects external hosts', () => {
  assert.deepEqual(validateLocalhostUrl('http://localhost:1234/v1/'), {
    ok: true,
    url: 'http://localhost:1234/v1',
  });
  assert.deepEqual(validateLocalhostUrl('http://127.0.0.1:11434'), {
    ok: true,
    url: 'http://127.0.0.1:11434',
  });
  assert.deepEqual(validateLocalhostUrl('http://[::1]:1234/v1'), {
    ok: true,
    url: 'http://[::1]:1234/v1',
  });
  assert.equal(validateLocalhostUrl('https://api.openai.com/v1').ok, false);
  assert.equal(validateLocalhostUrl('javascript:alert(1)').ok, false);
  assert.equal(validateLocalhostUrl('').ok, false);
});

test('normalizeDiscoveredModels parses LM Studio / OpenAI, Ollama, Gemini, and Anthropic model lists', () => {
  const lmStudio = normalizeDiscoveredModels('openai-compatible', {
    data: [
      { id: 'lmstudio-community/Meta-Llama-3.1-8B-Instruct-GGUF', owned_by: 'organization_owner' },
      { id: 'qwen2.5-7b-instruct' },
    ],
  });
  assert.equal(lmStudio.length, 2);
  assert.equal(lmStudio[0].id, 'lmstudio-community/Meta-Llama-3.1-8B-Instruct-GGUF');

  const ollama = normalizeDiscoveredModels('ollama', {
    models: [
      { name: 'llama3.2:latest', model: 'llama3.2:latest' },
      { name: 'mistral:7b', model: 'mistral:7b' },
    ],
  });
  assert.deepEqual(
    ollama.map((m) => m.id),
    ['llama3.2:latest', 'mistral:7b']
  );

  const gemini = normalizeDiscoveredModels('gemini', {
    models: [
      { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
    ],
  });
  assert.deepEqual(gemini, [{ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', ownedBy: 'Google Gemini' }]);

  const anthropic = normalizeDiscoveredModels('anthropic', {
    data: [{ id: 'claude-3-7-sonnet-20250219', display_name: 'Claude 3.7 Sonnet' }],
  });
  assert.deepEqual(anthropic, [{ id: 'claude-3-7-sonnet-20250219', name: 'Claude 3.7 Sonnet' }]);
});

test('setActiveAiConnection keeps only one active connection and cleanly replaces the previous one', async () => {
  const { setActiveAiConnection, getAiConnectionConfig, resetAiConnectionConfig } = await import('./aiProvider');

  setActiveAiConnection({
    mode: 'byok',
    rawInput: 'gsk_firstkey1234',
    providerId: 'groq',
    providerName: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    customBaseUrl: '',
    apiKey: 'gsk_firstkey1234',
    protocol: 'openai-compatible',
    requiresProxy: false,
    selectedModel: 'llama-3.3-70b-versatile',
    models: [{ id: 'llama-3.3-70b-versatile', name: 'llama-3.3-70b-versatile' }],
  });
  assert.equal(getAiConnectionConfig().providerName, 'Groq');
  assert.equal(getAiConnectionConfig().apiKey, 'gsk_firstkey1234');

  // Replace with local Ollama connection — prior Groq key & model must be completely wiped
  setActiveAiConnection({
    mode: 'local',
    rawInput: 'http://localhost:11434',
    providerId: 'local',
    providerName: 'Local Server (Ollama / LM Studio)',
    baseUrl: 'http://localhost:11434/v1',
    customBaseUrl: '',
    apiKey: '',
    protocol: 'openai-compatible',
    requiresProxy: false,
    selectedModel: 'llama3.2:latest',
    models: [{ id: 'llama3.2:latest', name: 'llama3.2:latest' }],
  });
  assert.equal(getAiConnectionConfig().mode, 'local');
  assert.equal(getAiConnectionConfig().apiKey, '');
  assert.equal(getAiConnectionConfig().selectedModel, 'llama3.2:latest');

  resetAiConnectionConfig();
  assert.equal(getAiConnectionConfig().mode, 'server');
});

