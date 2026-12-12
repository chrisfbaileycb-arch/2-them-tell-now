import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectProviderInput,
  normalizeCustomBaseUrl,
  normalizeLocalServerUrl,
} from './providerDetector';

test('detectProviderInput resolves all supported cloud API key prefixes accurately', () => {
  const cases: Array<[string, string, string, string]> = [
    ['sk-ant-api03-abcdef', 'anthropic', 'Anthropic Claude', 'https://api.anthropic.com/v1'],
    ['sk-or-v1-abcdef1234', 'openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1'],
    ['sk-proj-abcdef1234', 'openai', 'OpenAI', 'https://api.openai.com/v1'],
    ['sk-svcacct-abcdef1234', 'openai', 'OpenAI', 'https://api.openai.com/v1'],
    ['sk-legacy12345678', 'openai', 'OpenAI', 'https://api.openai.com/v1'],
    ['AIzaSyDummyKeyValue12345', 'gemini', 'Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
    ['gsk_1234567890abcdef', 'groq', 'Groq', 'https://api.groq.com/openai/v1'],
    ['hf_1234567890abcdef', 'huggingface', 'Hugging Face', 'https://router.huggingface.co/v1'],
    ['nvapi-1234567890abcdef', 'nvidia', 'NVIDIA NIM', 'https://integrate.api.nvidia.com/v1'],
    ['xai-1234567890abcdef', 'xai', 'xAI Grok', 'https://api.x.ai/v1'],
  ];

  for (const [key, expectedId, expectedName, expectedUrl] of cases) {
    const detected = detectProviderInput(key);
    assert.equal(detected.kind, 'cloud', `expected cloud for ${key}`);
    assert.equal(detected.providerId, expectedId);
    assert.equal(detected.providerName, expectedName);
    assert.equal(detected.baseUrl, expectedUrl);
    assert.equal(detected.apiKey, key);
    assert.equal(detected.needsCustomBaseUrl, false);
  }
});

test('detectProviderInput detects localhost and 127.0.0.1 URLs and appends /v1 when omitted', () => {
  const ollama = detectProviderInput('http://localhost:11434');
  assert.equal(ollama.kind, 'local');
  assert.equal(ollama.providerId, 'local');
  assert.equal(ollama.providerName, 'Local Server (Ollama / LM Studio)');
  assert.equal(ollama.baseUrl, 'http://localhost:11434/v1');
  assert.equal(ollama.apiKey, '');

  const lmStudio = detectProviderInput('http://127.0.0.1:1234/v1/');
  assert.equal(lmStudio.kind, 'local');
  assert.equal(lmStudio.baseUrl, 'http://127.0.0.1:1234/v1');

  const noDoubleV1 = normalizeLocalServerUrl('http://localhost:1234/v1');
  assert.equal(noDoubleV1.ok, true);
  if (noDoubleV1.ok) assert.equal(noDoubleV1.url, 'http://localhost:1234/v1');
});

test('detectProviderInput reveals Custom Base URL fallback for prefixless keys', () => {
  const mistral = detectProviderInput('mistral_99aabbccddeeff112233');
  assert.equal(mistral.kind, 'unknown');
  assert.equal(mistral.providerId, 'custom');
  assert.equal(mistral.needsCustomBaseUrl, true);
  assert.equal(mistral.apiKey, 'mistral_99aabbccddeeff112233');
  assert.equal(mistral.baseUrl, '');

  const customUrl = normalizeCustomBaseUrl('https://api.mistral.ai/v1/');
  assert.equal(customUrl.ok, true);
  if (customUrl.ok) {
    assert.equal(customUrl.url, 'https://api.mistral.ai/v1');
    assert.equal(customUrl.isLocal, false);
  }

  const badRemoteHttp = normalizeCustomBaseUrl('http://api.mistral.ai/v1');
  assert.equal(badRemoteHttp.ok, false);
});
