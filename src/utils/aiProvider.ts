import { useSyncExternalStore } from 'react';
import {
  detectProviderInput,
  normalizeCustomBaseUrl,
  normalizeLocalServerUrl,
  type DetectedProviderId,
  type DetectedWireProtocol,
} from './providerDetector';

export type AiConnectionMode = 'server' | 'local' | 'byok';
export type WireProtocol = 'gemini' | 'anthropic' | 'openai-compatible';

export interface DiscoveredAiModel {
  id: string;
  name: string;
  ownedBy?: string;
}

/**
 * Holds at most ONE active frontend AI connection in browser session memory.
 * Pasting a new API key or local server URL cleanly replaces the previous connection.
 */
export interface AiConnectionConfig {
  mode: AiConnectionMode;
  rawInput: string;
  providerId: DetectedProviderId | null;
  providerName: string;
  baseUrl: string;
  customBaseUrl: string;
  apiKey: string;
  protocol: DetectedWireProtocol;
  requiresProxy: boolean;
  selectedModel: string;
  models: DiscoveredAiModel[];
  timeoutSeconds: number;
}

const SESSION_STORE_KEY = 'signals-active-ai-session-v2';

const DEFAULT_CONFIG: AiConnectionConfig = {
  mode: 'server',
  rawInput: '',
  providerId: null,
  providerName: 'Server Credits',
  baseUrl: '',
  customBaseUrl: '',
  apiKey: '',
  protocol: 'openai-compatible',
  requiresProxy: false,
  selectedModel: '',
  models: [],
  timeoutSeconds: 60,
};

function loadInitialConfig(): AiConnectionConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_CONFIG };
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<AiConnectionConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      models: Array.isArray(parsed.models) ? parsed.models : [],
      timeoutSeconds:
        typeof parsed.timeoutSeconds === 'number' && Number.isFinite(parsed.timeoutSeconds)
          ? Math.min(300, Math.max(5, Math.round(parsed.timeoutSeconds)))
          : 60,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

let currentConfig: AiConnectionConfig = loadInitialConfig();
const listeners = new Set<() => void>();

function persistSessionConfig(next: AiConnectionConfig): void {
  if (typeof window === 'undefined') return;
  try {
    if (next.mode === 'server') {
      window.sessionStorage.removeItem(SESSION_STORE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORE_KEY, JSON.stringify(next));
    }
  } catch {
    // Session storage may be unavailable in restricted contexts
  }
}

export function getAiConnectionConfig(): AiConnectionConfig {
  return currentConfig;
}

/**
 * Replaces the single active browser-session connection cleanly.
 * Any previous API key, URL, or model list is discarded immediately.
 */
export function setActiveAiConnection(next: Omit<AiConnectionConfig, 'timeoutSeconds'> & { timeoutSeconds?: number }): AiConnectionConfig {
  const safeTimeout =
    typeof next.timeoutSeconds === 'number' && Number.isFinite(next.timeoutSeconds)
      ? Math.min(300, Math.max(5, Math.round(next.timeoutSeconds)))
      : currentConfig.timeoutSeconds || 60;

  currentConfig = {
    ...DEFAULT_CONFIG,
    ...next,
    timeoutSeconds: safeTimeout,
  };
  persistSessionConfig(currentConfig);
  listeners.forEach((l) => l());
  return currentConfig;
}

export function resetAiConnectionConfig(): AiConnectionConfig {
  currentConfig = { ...DEFAULT_CONFIG };
  persistSessionConfig(currentConfig);
  listeners.forEach((l) => l());
  return currentConfig;
}

export function subscribeAiConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAiConnection(): AiConnectionConfig {
  return useSyncExternalStore(subscribeAiConnection, getAiConnectionConfig, getAiConnectionConfig);
}

/** Compatibility helper delegating to the unified Smart Auto-Detect engine. */
export function inferProviderFromApiKey(rawKey: string): Exclude<DetectedProviderId, 'local'> {
  const detected = detectProviderInput(rawKey);
  if (detected.kind === 'cloud' && detected.providerId && detected.providerId !== 'local') {
    return detected.providerId;
  }
  return 'custom';
}

/** Validates that a Local AI URL targets localhost / loopback only. */
export function validateLocalhostUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return { ok: false, error: 'Enter a localhost URL (e.g. http://localhost:1234/v1).' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid URL starting with http://localhost or http://127.0.0.1.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Local AI URL must use http:// or https://.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && !host.endsWith('.localhost')) {
    return {
      ok: false,
      error: 'Local AI mode only connects to localhost (localhost, 127.0.0.1, or ::1).',
    };
  }
  return { ok: true, url: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}

/** Normalizes model discovery payloads across OpenAI-compatible, LM Studio, Ollama, Gemini, and Anthropic. */
export function normalizeDiscoveredModels(
  protocol: WireProtocol | 'ollama',
  payload: unknown
): DiscoveredAiModel[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const seen = new Set<string>();
  const out: DiscoveredAiModel[] = [];

  const push = (id: string, name?: string, ownedBy?: string) => {
    const cleanId = id.trim();
    if (!cleanId || seen.has(cleanId)) return;
    seen.add(cleanId);
    out.push({
      id: cleanId,
      name: (name && name.trim()) || cleanId,
      ...(ownedBy ? { ownedBy } : {}),
    });
  };

  if (protocol === 'gemini' && Array.isArray(obj.models)) {
    for (const raw of obj.models as Array<Record<string, unknown>>) {
      const methods = Array.isArray(raw.supportedGenerationMethods)
        ? (raw.supportedGenerationMethods as unknown[]).map(String)
        : [];
      if (methods.length > 0 && !methods.includes('generateContent')) continue;
      const rawName = typeof raw.name === 'string' ? raw.name : '';
      const id = rawName.replace(/^models\//, '');
      const displayName = typeof raw.displayName === 'string' ? raw.displayName : id;
      push(id, displayName, 'Google Gemini');
    }
    return out;
  }

  if (Array.isArray(obj.models)) {
    for (const raw of obj.models as Array<Record<string, unknown>>) {
      const id =
        (typeof raw.model === 'string' && raw.model) ||
        (typeof raw.name === 'string' && raw.name) ||
        (typeof raw.id === 'string' && raw.id) ||
        '';
      const display = typeof raw.name === 'string' ? raw.name : id;
      push(id, display, protocol === 'ollama' ? 'Ollama' : undefined);
    }
  }

  if (Array.isArray(obj.data)) {
    for (const raw of obj.data as Array<Record<string, unknown>>) {
      const id = typeof raw.id === 'string' ? raw.id : '';
      const display =
        (typeof raw.display_name === 'string' && raw.display_name) ||
        (typeof raw.name === 'string' && raw.name) ||
        id;
      const ownedBy = typeof raw.owned_by === 'string' ? raw.owned_by : undefined;
      push(id, display, ownedBy);
    }
  }

  return out;
}

/** Returns true when an active frontend Local AI or BYOK connection is selected and ready. */
export function hasActiveClientAi(cfg: AiConnectionConfig = currentConfig): boolean {
  if (cfg.mode === 'local') {
    return Boolean(cfg.baseUrl.trim() && cfg.selectedModel.trim());
  }
  if (cfg.mode === 'byok') {
    return Boolean(cfg.apiKey.trim() && cfg.baseUrl.trim() && cfg.selectedModel.trim());
  }
  return false;
}

export function describeActiveAiConnection(cfg: AiConnectionConfig = currentConfig): {
  shortLabel: string;
  mode: AiConnectionMode;
  ready: boolean;
} {
  const shorten = (model: string): string => {
    const tail = model.split('/').pop() || model;
    return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
  };
  if (cfg.mode === 'local') {
    const ready = Boolean(cfg.baseUrl.trim() && cfg.selectedModel.trim());
    const modelShort = cfg.selectedModel ? shorten(cfg.selectedModel) : 'Pick model';
    return {
      mode: 'local',
      ready,
      shortLabel: ready ? `Local: ${modelShort}` : 'Local AI',
    };
  }
  if (cfg.mode === 'byok') {
    const ready = hasActiveClientAi(cfg);
    const modelShort = cfg.selectedModel ? shorten(cfg.selectedModel) : 'Pick model';
    const prefix = cfg.providerName && cfg.providerName !== 'Custom Provider'
      ? cfg.providerName.split(' ')[0]
      : 'Key';
    return {
      mode: 'byok',
      ready,
      shortLabel: ready ? `${prefix}: ${modelShort}` : 'Connect AI',
    };
  }
  return { mode: 'server', ready: true, shortLabel: 'Server AI' };
}

function makeAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    signals.push(AbortSignal.timeout(timeoutMs));
  }
  if (externalSignal) signals.push(externalSignal);
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any(signals);
  }
  return signals[0];
}

/**
 * Calls `GET {baseUrl}/models` to discover live models for either a localhost server
 * (direct browser fetch, no API key required, with Ollama `/api/tags` fallback) or
 * any cloud API key (direct fetch with transparent CORS fallback to `/api/byok/models`).
 */
export async function fetchModelsForConnection(opts: {
  baseUrl: string;
  apiKey?: string;
  protocol: DetectedWireProtocol;
  isLocal: boolean;
  requiresProxy?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ models: DiscoveredAiModel[]; resolvedBaseUrl: string; usedProxy: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const apiKey = (opts.apiKey || '').trim();

  if (opts.isLocal) {
    const check = normalizeLocalServerUrl(opts.baseUrl);
    if (!check.ok) throw new Error('error' in check ? check.error : 'Invalid localhost URL.');
    const cleanV1 = check.url;
    const root = cleanV1.replace(/\/v1$/, '');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const attempts: Array<{ url: string; protocol: 'openai-compatible' | 'ollama' }> = [
      { url: `${cleanV1}/models`, protocol: 'openai-compatible' },
      { url: `${root}/api/tags`, protocol: 'ollama' },
    ];

    let lastError = 'Could not connect to localhost.';
    for (const attempt of attempts) {
      try {
        const res = await fetch(attempt.url, {
          method: 'GET',
          headers,
          signal: makeAbortSignal(timeoutMs, opts.signal),
        });
        if (!res.ok) {
          lastError = `Local server returned HTTP ${res.status} at ${attempt.url}.`;
          continue;
        }
        const data = await res.json();
        const models = normalizeDiscoveredModels(attempt.protocol, data);
        return { models, resolvedBaseUrl: cleanV1, usedProxy: false };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        lastError =
          err instanceof TypeError
            ? `Could not reach ${cleanV1}. Make sure Ollama (with OLLAMA_ORIGINS="*") or LM Studio (with Local Server + CORS enabled) is running on this machine.`
            : err instanceof Error
              ? err.message
              : lastError;
      }
    }
    throw new Error(lastError);
  }

  // Cloud / Custom HTTPS provider
  const urlCheck = normalizeCustomBaseUrl(opts.baseUrl);
  if (!urlCheck.ok) throw new Error('error' in urlCheck ? urlCheck.error : 'Invalid Base URL.');
  if (!apiKey) throw new Error('Paste an API key to list models for this provider.');
  const cleanBase = urlCheck.url;

  const fetchViaProxy = async (): Promise<{ models: DiscoveredAiModel[]; resolvedBaseUrl: string; usedProxy: boolean }> => {
    const res = await fetch('/api/byok/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: opts.protocol,
        baseUrl: cleanBase,
        apiKey,
        timeoutMs,
      }),
      signal: makeAbortSignal(timeoutMs, opts.signal),
    });
    const data = (await res.json().catch(() => ({}))) as { models?: DiscoveredAiModel[]; error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Provider returned HTTP ${res.status} while fetching models.`);
    }
    return {
      models: Array.isArray(data.models) ? data.models : [],
      resolvedBaseUrl: cleanBase,
      usedProxy: true,
    };
  };

  if (opts.requiresProxy || opts.protocol === 'anthropic') {
    return fetchViaProxy();
  }

  try {
    const res = await fetch(`${cleanBase}/models`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: makeAbortSignal(timeoutMs, opts.signal),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errObj = (data as { error?: { message?: string } | string })?.error;
      const errMsg = typeof errObj === 'object' && errObj?.message
        ? errObj.message
        : typeof errObj === 'string'
          ? errObj
          : `Provider returned HTTP ${res.status}.`;
      throw new Error(errMsg);
    }
    const models = normalizeDiscoveredModels('openai-compatible', data);
    return { models, resolvedBaseUrl: cleanBase, usedProxy: false };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    // Direct browser CORS rejection falls back cleanly to the SSRF-guarded HTTPS proxy
    if (err instanceof TypeError) {
      return fetchViaProxy();
    }
    throw err instanceof Error ? err : new Error('Could not fetch models from provider.');
  }
}

export interface ClientChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Generates text using the user's single active browser connection (Localhost or BYOK).
 */
export async function generateWithClientConnection(opts: {
  messages: ClientChatMessage[];
  systemInstruction?: string;
  jsonMode?: boolean;
  maxTokens?: number;
  config?: AiConnectionConfig;
}): Promise<string> {
  const cfg = opts.config ?? getAiConnectionConfig();
  const timeoutMs = Math.min(300_000, Math.max(5_000, (cfg.timeoutSeconds || 60) * 1000));
  const maxTokens = opts.maxTokens ?? 2400;

  if (cfg.mode === 'local') {
    const check = normalizeLocalServerUrl(cfg.baseUrl);
    if (!check.ok) throw new Error('error' in check ? check.error : 'Invalid localhost URL.');
    if (!cfg.selectedModel.trim()) throw new Error('Select a local model in AI Connection settings first.');

    const chatUrl = `${check.url}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.apiKey.trim()) headers['Authorization'] = `Bearer ${cfg.apiKey.trim()}`;

    const payloadMessages: ClientChatMessage[] = [
      ...(opts.systemInstruction ? [{ role: 'system' as const, content: opts.systemInstruction }] : []),
      ...opts.messages,
    ];

    try {
      const res = await fetch(chatUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: cfg.selectedModel,
          messages: payloadMessages,
          max_tokens: maxTokens,
          stream: false,
        }),
        signal: makeAbortSignal(timeoutMs),
      });
      const data = (await res.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string } | string;
      };
      if (!res.ok) {
        const msg = typeof data.error === 'object' ? data.error?.message : data.error;
        throw new Error(msg || `Local AI server returned HTTP ${res.status}.`);
      }
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error('Local AI server returned an empty response.');
      return text;
    } catch (err: unknown) {
      if (err instanceof TypeError) {
        throw new Error(`Could not reach local AI at ${chatUrl}. Verify Ollama or LM Studio is running with CORS enabled.`);
      }
      throw err instanceof Error ? err : new Error('Local AI request failed.');
    }
  }

  if (cfg.mode === 'byok') {
    const apiKey = cfg.apiKey.trim();
    const baseUrl = cfg.baseUrl.trim().replace(/\/+$/, '');
    if (!apiKey || !baseUrl || !cfg.selectedModel.trim()) {
      throw new Error('Connect your API key and choose a model in AI Connection settings first.');
    }

    const runViaProxy = async (): Promise<string> => {
      const res = await fetch('/api/byok/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol: cfg.protocol,
          baseUrl,
          apiKey,
          model: cfg.selectedModel,
          systemInstruction: opts.systemInstruction,
          messages: opts.messages,
          jsonMode: opts.jsonMode,
          maxTokens,
          timeoutMs,
        }),
        signal: makeAbortSignal(timeoutMs),
      });
      const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok) throw new Error(data.error || `Provider returned HTTP ${res.status}.`);
      const text = data.text?.trim();
      if (!text) throw new Error('The selected model returned an empty response.');
      return text;
    };

    if (cfg.requiresProxy || cfg.protocol === 'anthropic') {
      return runViaProxy();
    }

    try {
      const payloadMessages: ClientChatMessage[] = [
        ...(opts.systemInstruction ? [{ role: 'system' as const, content: opts.systemInstruction }] : []),
        ...opts.messages,
      ];
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.selectedModel,
          messages: payloadMessages,
          max_tokens: maxTokens,
          ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: makeAbortSignal(timeoutMs),
      });
      const data = (await res.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      if (!res.ok) throw new Error(data.error?.message || `Provider returned HTTP ${res.status}.`);
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error('The selected model returned an empty response.');
      return text;
    } catch (err: unknown) {
      if (err instanceof TypeError) {
        return runViaProxy();
      }
      throw err instanceof Error ? err : new Error('Failed to generate with your connected API key.');
    }
  }

  throw new Error('Client AI mode is not active.');
}
