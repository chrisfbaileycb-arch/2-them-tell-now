/**
 * Pure, zero-dependency Smart Auto-Detect engine for API keys and local AI servers.
 * Users paste any API key or localhost server URL into a single input and this module
 * resolves the provider name, OpenAI-compatible base URL, and protocol automatically.
 */

export type DetectedProviderId =
  | 'anthropic'
  | 'openrouter'
  | 'openai'
  | 'gemini'
  | 'groq'
  | 'huggingface'
  | 'nvidia'
  | 'xai'
  | 'local'
  | 'custom';

export type DetectedWireProtocol = 'openai-compatible' | 'anthropic';

export interface DetectedConnection {
  kind: 'empty' | 'local' | 'cloud' | 'unknown' | 'invalid';
  providerId: DetectedProviderId | null;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  protocol: DetectedWireProtocol;
  needsCustomBaseUrl: boolean;
  requiresProxy: boolean;
  isSecretInput: boolean;
  error?: string;
}

interface PrefixRule {
  providerId: Exclude<DetectedProviderId, 'local' | 'custom'>;
  providerName: string;
  baseUrl: string;
  protocol: DetectedWireProtocol;
  requiresProxy: boolean;
  match: (value: string) => boolean;
}

/**
 * Ordered from most specific prefix to broadest prefix so `sk-ant-` and `sk-or-`
 * always match before generic `sk-` (OpenAI).
 */
const PREFIX_RULES: PrefixRule[] = [
  {
    providerId: 'anthropic',
    providerName: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    requiresProxy: true,
    match: (v) => v.startsWith('sk-ant-'),
  },
  {
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('sk-or-'),
  },
  {
    providerId: 'openai',
    providerName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('sk-proj-') || v.startsWith('sk-svcacct-') || v.startsWith('sk-'),
  },
  {
    providerId: 'gemini',
    providerName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('AIza'),
  },
  {
    providerId: 'groq',
    providerName: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('gsk_'),
  },
  {
    providerId: 'huggingface',
    providerName: 'Hugging Face',
    baseUrl: 'https://router.huggingface.co/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('hf_'),
  },
  {
    providerId: 'nvidia',
    providerName: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('nvapi-'),
  },
  {
    providerId: 'xai',
    providerName: 'xAI Grok',
    baseUrl: 'https://api.x.ai/v1',
    protocol: 'openai-compatible',
    requiresProxy: false,
    match: (v) => v.startsWith('xai-'),
  },
];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Normalizes a localhost server URL (Ollama / LM Studio / custom local server)
 * and automatically appends `/v1` when omitted.
 */
export function normalizeLocalServerUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Enter a localhost URL such as http://localhost:11434 or http://localhost:1234/v1.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid localhost URL (e.g. http://localhost:11434 or http://localhost:1234/v1).' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Local server URLs must start with http:// or https://.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host)) {
    return { ok: false, error: 'Local server URLs must point to localhost or 127.0.0.1.' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const withV1 = cleanPath.endsWith('/v1') ? cleanPath : `${cleanPath}/v1`;
  return { ok: true, url: `${parsed.origin}${withV1}` };
}

/**
 * Validates and normalizes an editable Custom Base URL for prefixless OpenAI-compatible
 * providers (Mistral, DeepSeek, Together, Fireworks, vLLM, etc.).
 */
export function normalizeCustomBaseUrl(raw: string): { ok: true; url: string; isLocal: boolean } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Enter an OpenAI-compatible Base URL (e.g. https://api.mistral.ai/v1).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid URL starting with https:// (or http://localhost).' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Base URL must not include embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = LOCAL_HOSTS.has(host);

  if (isLocal) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Local URLs must use http:// or https://.' };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const withV1 = cleanPath.endsWith('/v1') ? cleanPath : `${cleanPath}/v1`;
    return { ok: true, url: `${parsed.origin}${withV1}`, isLocal: true };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Remote provider Base URLs must use https://.' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.origin}${cleanPath}`, isLocal: false };
}

/**
 * Inspects a single user input (API key OR local server URL) and resolves provider metadata,
 * OpenAI-compatible Base URL, and whether the Custom Base URL catch-all field should be revealed.
 */
export function detectProviderInput(rawInput: string): DetectedConnection {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      kind: 'empty',
      providerId: null,
      providerName: '',
      baseUrl: '',
      apiKey: '',
      protocol: 'openai-compatible',
      needsCustomBaseUrl: false,
      requiresProxy: false,
      isSecretInput: false,
    };
  }

  // 1. Local server URL detection (http://localhost... or http://127.0.0.1...)
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('http://localhost') ||
    lower.startsWith('https://localhost') ||
    lower.startsWith('http://127.0.0.1') ||
    lower.startsWith('https://127.0.0.1') ||
    lower.startsWith('http://[::1]') ||
    lower.startsWith('https://[::1]') ||
    lower.startsWith('localhost:') ||
    lower.startsWith('127.0.0.1:')
  ) {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const check = normalizeLocalServerUrl(withScheme);
    if (!check.ok) {
      return {
        kind: 'invalid',
        providerId: 'local',
        providerName: 'Local Server (Ollama / LM Studio)',
        baseUrl: '',
        apiKey: '',
        protocol: 'openai-compatible',
        needsCustomBaseUrl: false,
        requiresProxy: false,
        isSecretInput: false,
        error: 'error' in check ? check.error : 'Invalid localhost URL.',
      };
    }
    return {
      kind: 'local',
      providerId: 'local',
      providerName: 'Local Server (Ollama / LM Studio)',
      baseUrl: check.url,
      apiKey: '',
      protocol: 'openai-compatible',
      needsCustomBaseUrl: false,
      requiresProxy: false,
      isSecretInput: false,
    };
  }

  // Reject non-localhost URLs pasted into the key box with a clear guidance message
  if (/^https?:\/\//i.test(trimmed)) {
    return {
      kind: 'invalid',
      providerId: 'custom',
      providerName: 'Remote URL',
      baseUrl: '',
      apiKey: '',
      protocol: 'openai-compatible',
      needsCustomBaseUrl: false,
      requiresProxy: false,
      isSecretInput: false,
      error: 'Paste your API key here (or use http://localhost / http://127.0.0.1 for a local server). For custom cloud endpoints, paste your API key first to reveal the Custom Base URL field.',
    };
  }

  // 2. Known API key prefix auto-detection
  for (const rule of PREFIX_RULES) {
    if (rule.match(trimmed)) {
      return {
        kind: 'cloud',
        providerId: rule.providerId,
        providerName: rule.providerName,
        baseUrl: rule.baseUrl,
        apiKey: trimmed,
        protocol: rule.protocol,
        needsCustomBaseUrl: false,
        requiresProxy: rule.requiresProxy,
        isSecretInput: true,
      };
    }
  }

  // 3. Universal Catch-All Fallback for prefixless providers (Mistral, DeepSeek, Together, Fireworks, vLLM, etc.)
  return {
    kind: 'unknown',
    providerId: 'custom',
    providerName: 'Custom Provider',
    baseUrl: '',
    apiKey: trimmed,
    protocol: 'openai-compatible',
    needsCustomBaseUrl: true,
    requiresProxy: false,
    isSecretInput: true,
  };
}
