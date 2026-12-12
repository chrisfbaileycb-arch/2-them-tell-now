import { config as loadEnv } from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { MODELS } from '../config/models';

export type BackendAiProvider =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'openai-compatible'
  | 'unconfigured';

export interface BackendAiConfig {
  provider: BackendAiProvider;
  configured: boolean;
  elevenLabsConfigured: boolean;
  timeoutMs: number;
  maxOutputTokens: number;
  models: {
    text: string;
    textFallback: string;
    creative: string;
    cover: string;
    musicFull: string;
    musicClip: string;
    tts: string;
  };
  baseUrl?: string;
}

interface BackendCredentials {
  provider: BackendAiProvider;
  apiKey?: string;
  baseUrl?: string;
}

const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TOKENS = 128;
const MAX_TOKENS = 16_384;
const DEFAULT_MAX_TOKENS = 2_400;

export function clampTimeoutMs(raw?: string | number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(n)));
}

export function clampMaxTokens(raw?: string | number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_TOKENS;
  return Math.min(MAX_TOKENS, Math.max(MIN_TOKENS, Math.round(n)));
}

function reloadEnv(): void {
  loadEnv({ path: '.env.local', quiet: true });
  loadEnv({ quiet: true });
}

function inferBackendFromOperatorKey(apiKey: string): BackendCredentials {
  if (apiKey.startsWith('sk-ant-')) {
    return { provider: 'anthropic', apiKey, baseUrl: 'https://api.anthropic.com/v1' };
  }
  if (apiKey.startsWith('sk-or-')) {
    return { provider: 'openrouter', apiKey, baseUrl: 'https://openrouter.ai/api/v1' };
  }
  if (apiKey.startsWith('AIza')) {
    return { provider: 'gemini', apiKey };
  }
  if (apiKey.startsWith('gsk_')) {
    return { provider: 'openai-compatible', apiKey, baseUrl: 'https://api.groq.com/openai/v1' };
  }
  if (apiKey.startsWith('hf_')) {
    return { provider: 'openai-compatible', apiKey, baseUrl: 'https://router.huggingface.co/v1' };
  }
  if (apiKey.startsWith('nvapi-')) {
    return { provider: 'openai-compatible', apiKey, baseUrl: 'https://integrate.api.nvidia.com/v1' };
  }
  if (apiKey.startsWith('xai-')) {
    return { provider: 'openai-compatible', apiKey, baseUrl: 'https://api.x.ai/v1' };
  }
  return { provider: 'openai', apiKey, baseUrl: 'https://api.openai.com/v1' };
}

export function resolveBackendCredentials(env: NodeJS.ProcessEnv = process.env): BackendCredentials {
  const requested = (env.AI_PROVIDER || 'auto').trim().toLowerCase();
  const operatorKey = env.AI_API_KEY?.trim();
  const operatorBase = env.AI_BASE_URL?.trim().replace(/\/+$/, '');
  const geminiKey = env.GEMINI_API_KEY || env.API_KEY;
  const openaiKey = env.OPENAI_API_KEY;
  const anthropicKey = env.ANTHROPIC_API_KEY;
  const openrouterKey = env.OPENROUTER_API_KEY;
  const customKey = env.CUSTOM_AI_API_KEY;
  const customBase = env.CUSTOM_AI_BASE_URL?.trim().replace(/\/+$/, '');

  // Operator Signal Forge OS credit-pool override (`AI_API_KEY` + optional `AI_BASE_URL`)
  if (operatorKey && (requested === 'auto' || !requested || requested === 'openai-compatible')) {
    if (operatorBase) {
      if (operatorBase.toLowerCase().includes('anthropic.com')) {
        return { provider: 'anthropic', apiKey: operatorKey, baseUrl: operatorBase };
      }
      return { provider: 'openai-compatible', apiKey: operatorKey, baseUrl: operatorBase };
    }
    return inferBackendFromOperatorKey(operatorKey);
  }

  if (requested === 'gemini' && geminiKey) {
    return { provider: 'gemini', apiKey: geminiKey };
  }
  if (requested === 'openai' && openaiKey) {
    return { provider: 'openai', apiKey: openaiKey, baseUrl: 'https://api.openai.com/v1' };
  }
  if (requested === 'anthropic' && anthropicKey) {
    return { provider: 'anthropic', apiKey: anthropicKey, baseUrl: 'https://api.anthropic.com/v1' };
  }
  if (requested === 'openrouter' && openrouterKey) {
    return { provider: 'openrouter', apiKey: openrouterKey, baseUrl: 'https://openrouter.ai/api/v1' };
  }
  if (requested === 'openai-compatible' && customKey && customBase) {
    return { provider: 'openai-compatible', apiKey: customKey, baseUrl: customBase };
  }

  // Auto-detect based on whichever server key is configured
  if (requested === 'auto' || !requested) {
    if (geminiKey) return { provider: 'gemini', apiKey: geminiKey };
    if (openaiKey) return { provider: 'openai', apiKey: openaiKey, baseUrl: 'https://api.openai.com/v1' };
    if (anthropicKey) return { provider: 'anthropic', apiKey: anthropicKey, baseUrl: 'https://api.anthropic.com/v1' };
    if (openrouterKey) return { provider: 'openrouter', apiKey: openrouterKey, baseUrl: 'https://openrouter.ai/api/v1' };
    if (customKey && customBase) {
      return { provider: 'openai-compatible', apiKey: customKey, baseUrl: customBase };
    }
  }

  return { provider: 'unconfigured' };
}

function defaultTextModelFor(provider: BackendAiProvider): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4o-mini';
    case 'anthropic':
      return 'claude-3-5-sonnet-latest';
    case 'openrouter':
      return 'openai/gpt-4o-mini';
    case 'openai-compatible':
      return 'default';
    default:
      return MODELS.TEXT_DEFAULT;
  }
}

export function resolveBackendAiConfig(env: NodeJS.ProcessEnv = process.env): BackendAiConfig {
  if (env === process.env) reloadEnv();
  const creds = resolveBackendCredentials(env);
  const defaultModel = env.AI_DEFAULT_MODEL?.trim();
  const textDefault = defaultModel || env.TEXT_MODEL?.trim() || defaultTextModelFor(creds.provider);
  const creativeDefault =
    env.CREATIVE_MODEL?.trim() || defaultModel || (creds.provider === 'gemini' ? MODELS.CREATIVE_DEFAULT : textDefault);

  return {
    provider: creds.provider,
    configured: Boolean(creds.apiKey),
    elevenLabsConfigured: Boolean(env.ELEVENLABS_API_KEY?.trim()),
    timeoutMs: clampTimeoutMs(env.AI_TIMEOUT_MS),
    maxOutputTokens: clampMaxTokens(env.AI_MAX_OUTPUT_TOKENS),
    models: {
      text: textDefault,
      textFallback: MODELS.TEXT_FALLBACK,
      creative: creativeDefault,
      cover: env.COVER_MODEL?.trim() || MODELS.COVER_DEFAULT,
      musicFull: env.MUSIC_MODEL?.trim() || MODELS.MUSIC_FULL,
      musicClip: env.MUSIC_CLIP_MODEL?.trim() || MODELS.MUSIC_CLIP,
      tts: env.TTS_MODEL?.trim() || MODELS.TTS_DEFAULT,
    },
    ...(creds.baseUrl ? { baseUrl: creds.baseUrl } : {}),
  };
}

/**
 * Validates that a user-supplied URL for the optional server-side BYOK CORS proxy
 * is a safe, public HTTPS endpoint (blocks localhost, loopback, private ranges,
 * link-local cloud metadata IPs, non-HTTPS protocols, and embedded credentials).
 */
export function validatePublicHttpsUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'A valid HTTPS base URL is required.' };
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length > 500) {
    return { ok: false, error: 'Base URL is too long.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Base URL is not a valid URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Cloud API base URLs must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Base URL must not contain embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80') ||
    host.startsWith('::ffff:')
  ) {
    return { ok: false, error: 'Local and private network hosts cannot be proxied through the server. Connect to localhost directly from your browser in Local AI mode.' };
  }

  // Block IPv4 loopback, private RFC1918, link-local (169.254.169.254 cloud metadata), CGNAT, and numeric-encoded IPs
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { ok: false, error: 'Private or loopback IP addresses cannot be proxied through the server.' };
    }
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return { ok: false, error: 'Numeric IP hostnames are not permitted.' };
  }

  return { ok: true, url: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Generates text using whichever backend provider the operator configured in environment variables,
 * enforcing the operator's `AI_TIMEOUT_MS` and `AI_MAX_OUTPUT_TOKENS`.
 */
export async function generateBackendText(opts: {
  messages: ChatMessage[];
  systemInstruction?: string;
  modelOverride?: string;
  jsonMode?: boolean;
  geminiClient?: GoogleGenAI;
}): Promise<string> {
  reloadEnv();
  const cfg = resolveBackendAiConfig(process.env);
  const creds = resolveBackendCredentials(process.env);
  if (!creds.apiKey || creds.provider === 'unconfigured') {
    throw new Error('Backend AI is not configured. Set an API key (e.g., GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY) on the server.');
  }

  const model = opts.modelOverride?.trim() || cfg.models.text;
  const timeoutMs = cfg.timeoutMs;
  const maxTokens = cfg.maxOutputTokens;

  if (creds.provider === 'gemini') {
    const ai =
      opts.geminiClient ??
      new GoogleGenAI({
        apiKey: creds.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' }, timeout: timeoutMs },
      });
    const contents = opts.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        ...(opts.systemInstruction ? { systemInstruction: opts.systemInstruction } : {}),
        maxOutputTokens: maxTokens,
        ...(opts.jsonMode ? { responseMimeType: 'application/json' } : {}),
        httpOptions: { timeout: timeoutMs },
      },
    });
    const text = response.text?.trim();
    if (!text) throw new Error('Backend Gemini model returned an empty response.');
    return text;
  }

  if (creds.provider === 'anthropic') {
    const res = await fetch(`${creds.baseUrl || 'https://api.anthropic.com/v1'}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': creds.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        ...(opts.systemInstruction ? { system: opts.systemInstruction } : {}),
        messages: opts.messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as {
      content?: Array<{ type?: string; text?: string }>;
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(data.error?.message || `Anthropic API returned ${res.status}`);
    const text = (data.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('')
      .trim();
    if (!text) throw new Error('Anthropic returned an empty response.');
    return text;
  }

  // OpenAI, OpenRouter, or custom OpenAI-compatible backend
  const baseUrl = creds.baseUrl || 'https://api.openai.com/v1';
  const payloadMessages: ChatMessage[] = [
    ...(opts.systemInstruction ? [{ role: 'system' as const, content: opts.systemInstruction }] : []),
    ...opts.messages,
  ];
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${creds.apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: payloadMessages,
      max_tokens: maxTokens,
      ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(data.error?.message || `AI provider returned ${res.status}`);
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('AI provider returned an empty response.');
  return text;
}
