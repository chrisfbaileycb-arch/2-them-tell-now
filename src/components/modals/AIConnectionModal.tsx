import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  fetchModelsForConnection,
  resetAiConnectionConfig,
  setActiveAiConnection,
  useAiConnection,
  type DiscoveredAiModel,
} from '../../utils/aiProvider';
import {
  detectProviderInput,
  normalizeCustomBaseUrl,
} from '../../utils/providerDetector';

interface BackendAiStatus {
  provider: string;
  configured: boolean;
  timeoutMs: number;
  maxOutputTokens: number;
  elevenLabsConfigured?: boolean;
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

interface AIConnectionModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AIConnectionModal: React.FC<AIConnectionModalProps> = ({ isOpen, onClose }) => {
  const saved = useAiConnection();

  const [rawInput, setRawInput] = useState(saved.rawInput);
  const [customBaseUrl, setCustomBaseUrl] = useState(saved.customBaseUrl);
  const [showSecret, setShowSecret] = useState(false);
  const [models, setModels] = useState<DiscoveredAiModel[]>(saved.models);
  const [selectedModel, setSelectedModel] = useState(saved.selectedModel);
  const [modelFilter, setModelFilter] = useState('');
  const [timeoutSeconds, setTimeoutSeconds] = useState(saved.timeoutSeconds);

  const [fetchState, setFetchState] = useState<'idle' | 'fetching' | 'ready' | 'error'>('idle');
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showServerDetails, setShowServerDetails] = useState(false);
  const [backendStatus, setBackendStatus] = useState<BackendAiStatus | null>(null);
  const [backendLoading, setBackendLoading] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const lastFetchedSignatureRef = useRef<string>('');

  const detected = useMemo(() => detectProviderInput(rawInput), [rawInput]);

  // Resolve effective Base URL (auto-detected OR custom fallback for prefixless keys)
  const effectiveTarget = useMemo(() => {
    if (detected.kind === 'local') {
      return {
        readyToFetch: true,
        isLocal: true,
        baseUrl: detected.baseUrl,
        apiKey: '',
        protocol: detected.protocol,
        requiresProxy: false,
        providerName: detected.providerName,
      };
    }
    if (detected.kind === 'cloud') {
      return {
        readyToFetch: detected.apiKey.length >= 8,
        isLocal: false,
        baseUrl: detected.baseUrl,
        apiKey: detected.apiKey,
        protocol: detected.protocol,
        requiresProxy: detected.requiresProxy,
        providerName: detected.providerName,
      };
    }
    if (detected.kind === 'unknown') {
      const urlCheck = normalizeCustomBaseUrl(customBaseUrl);
      return {
        readyToFetch: urlCheck.ok && detected.apiKey.length >= 4,
        isLocal: urlCheck.ok ? urlCheck.isLocal : false,
        baseUrl: urlCheck.ok ? urlCheck.url : '',
        apiKey: detected.apiKey,
        protocol: 'openai-compatible' as const,
        requiresProxy: false,
        providerName: 'Custom Provider',
      };
    }
    return {
      readyToFetch: false,
      isLocal: false,
      baseUrl: '',
      apiKey: '',
      protocol: 'openai-compatible' as const,
      requiresProxy: false,
      providerName: '',
    };
  }, [detected, customBaseUrl]);

  // Sync modal state when opened
  useEffect(() => {
    if (!isOpen) return;
    setRawInput(saved.rawInput);
    setCustomBaseUrl(saved.customBaseUrl);
    setModels(saved.models);
    setSelectedModel(saved.selectedModel);
    setTimeoutSeconds(saved.timeoutSeconds);
    setModelFilter('');
    setFetchError(null);
    setFetchState(saved.models.length > 0 ? 'ready' : 'idle');
    lastFetchedSignatureRef.current =
      saved.models.length > 0 ? `${saved.baseUrl}::${saved.apiKey}` : '';

    let cancelled = false;
    setBackendLoading(true);
    fetch('/api/ai-config', { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BackendAiStatus | null) => {
        if (!cancelled && data) setBackendStatus(data);
      })
      .catch(() => {
        /* ignore */
      })
      .finally(() => {
        if (!cancelled) setBackendLoading(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
      abortRef.current?.abort();
    };
  }, [isOpen, onClose, saved]);

  const runModelDiscovery = useCallback(
    async (force = false) => {
      if (!effectiveTarget.readyToFetch || !effectiveTarget.baseUrl) return;
      const signature = `${effectiveTarget.baseUrl}::${effectiveTarget.apiKey}`;
      if (!force && signature === lastFetchedSignatureRef.current) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setFetchState('fetching');
      setFetchError(null);

      try {
        const result = await fetchModelsForConnection({
          baseUrl: effectiveTarget.baseUrl,
          apiKey: effectiveTarget.apiKey,
          protocol: effectiveTarget.protocol,
          isLocal: effectiveTarget.isLocal,
          requiresProxy: effectiveTarget.requiresProxy,
          timeoutMs: 15_000,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;
        lastFetchedSignatureRef.current = signature;
        setModels(result.models);
        const nextModel =
          result.models.some((m) => m.id === selectedModel)
            ? selectedModel
            : result.models[0]?.id || '';
        setSelectedModel(nextModel);
        setFetchState('ready');

        // Cleanly replace the single active browser-session connection whenever a new key/URL resolves models
        if (nextModel) {
          setActiveAiConnection({
            mode: effectiveTarget.isLocal ? 'local' : 'byok',
            rawInput: rawInput.trim(),
            providerId: detected.providerId,
            providerName: effectiveTarget.providerName,
            baseUrl: result.resolvedBaseUrl,
            customBaseUrl: detected.needsCustomBaseUrl ? customBaseUrl.trim() : '',
            apiKey: effectiveTarget.apiKey,
            protocol: effectiveTarget.protocol,
            requiresProxy: effectiveTarget.requiresProxy || result.usedProxy,
            selectedModel: nextModel,
            models: result.models,
            timeoutSeconds,
          });
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setModels([]);
        setSelectedModel('');
        setFetchState('error');
        setFetchError(err instanceof Error ? err.message : 'Could not fetch models.');
      }
    },
    [
      effectiveTarget,
      selectedModel,
      rawInput,
      detected.providerId,
      detected.needsCustomBaseUrl,
      customBaseUrl,
      timeoutSeconds,
    ]
  );

  // Immediately auto-fetch GET {baseUrl}/models as soon as a valid key or local URL is pasted/entered
  useEffect(() => {
    if (!isOpen) return;
    if (!effectiveTarget.readyToFetch || !effectiveTarget.baseUrl) {
      abortRef.current?.abort();
      if (detected.kind === 'empty' || detected.kind === 'invalid') {
        setModels([]);
        setSelectedModel('');
        setFetchState('idle');
        setFetchError(null);
        lastFetchedSignatureRef.current = '';
      }
      return;
    }

    const signature = `${effectiveTarget.baseUrl}::${effectiveTarget.apiKey}`;
    if (signature === lastFetchedSignatureRef.current) return;

    const timer = window.setTimeout(() => {
      void runModelDiscovery(false);
    }, 320);

    return () => window.clearTimeout(timer);
  }, [isOpen, effectiveTarget, detected.kind, runModelDiscovery]);

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    );
  }, [models, modelFilter]);

  if (!isOpen) return null;

  const handleInputChange = (value: string) => {
    setRawInput(value);
    setFetchError(null);
    // Clear previous model list cleanly when replacing input
    if (value.trim() !== rawInput.trim()) {
      setModels([]);
      setSelectedModel('');
      setModelFilter('');
      setFetchState('idle');
      lastFetchedSignatureRef.current = '';
    }
  };

  const handleActivateConnection = () => {
    if (!effectiveTarget.baseUrl) {
      setFetchError(
        detected.needsCustomBaseUrl
          ? 'Enter an OpenAI-compatible Custom Base URL (https://.../v1) first.'
          : 'Paste an API key or localhost server URL first.'
      );
      return;
    }
    if (!selectedModel.trim()) {
      setFetchError('Select a detected model (or enter a model ID) before connecting.');
      return;
    }
    setActiveAiConnection({
      mode: effectiveTarget.isLocal ? 'local' : 'byok',
      rawInput: rawInput.trim(),
      providerId: detected.providerId,
      providerName: effectiveTarget.providerName,
      baseUrl: effectiveTarget.baseUrl,
      customBaseUrl: detected.needsCustomBaseUrl ? customBaseUrl.trim() : '',
      apiKey: effectiveTarget.apiKey,
      protocol: effectiveTarget.protocol,
      requiresProxy: effectiveTarget.requiresProxy,
      selectedModel: selectedModel.trim(),
      models,
      timeoutSeconds,
    });
    onClose();
  };

  const handleUseServerCredits = () => {
    abortRef.current?.abort();
    resetAiConnectionConfig();
    setRawInput('');
    setCustomBaseUrl('');
    setModels([]);
    setSelectedModel('');
    setFetchError(null);
    setFetchState('idle');
    lastFetchedSignatureRef.current = '';
    onClose();
  };

  const handleModelChange = (nextModel: string) => {
    setSelectedModel(nextModel);
    if (effectiveTarget.baseUrl && nextModel.trim()) {
      setActiveAiConnection({
        mode: effectiveTarget.isLocal ? 'local' : 'byok',
        rawInput: rawInput.trim(),
        providerId: detected.providerId,
        providerName: effectiveTarget.providerName,
        baseUrl: effectiveTarget.baseUrl,
        customBaseUrl: detected.needsCustomBaseUrl ? customBaseUrl.trim() : '',
        apiKey: effectiveTarget.apiKey,
        protocol: effectiveTarget.protocol,
        requiresProxy: effectiveTarget.requiresProxy,
        selectedModel: nextModel.trim(),
        models,
        timeoutSeconds,
      });
    }
  };

  // Build live detected badge copy right under the single input
  const renderDetectedBadge = () => {
    if (detected.kind === 'empty') return null;

    if (detected.kind === 'invalid') {
      return (
        <div
          role="alert"
          data-testid="smart-detected-badge"
          className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3.5 py-2 text-xs text-rose-200"
        >
          {detected.error}
        </div>
      );
    }

    if (detected.kind === 'unknown') {
      if (fetchState === 'fetching') {
        return (
          <div
            role="status"
            data-testid="smart-detected-badge"
            className="flex items-center gap-2 rounded-xl border border-[#ac6aff]/50 bg-[#231b3a] px-3.5 py-2 text-xs text-[#e5d2ff]"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>
              Detected: <strong>Custom Provider</strong> — Fetching your models from{' '}
              <code className="font-mono">{effectiveTarget.baseUrl}</code>...
            </span>
          </div>
        );
      }
      if (fetchState === 'ready') {
        return (
          <div
            role="status"
            data-testid="smart-detected-badge"
            className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2 text-xs text-emerald-200"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              Detected: <strong>Custom Provider</strong> — {models.length} model
              {models.length === 1 ? '' : 's'} loaded from{' '}
              <code className="font-mono">{effectiveTarget.baseUrl}</code>
            </span>
          </div>
        );
      }
      return (
        <div
          role="status"
          data-testid="smart-detected-badge"
          className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-3.5 py-2 text-xs text-amber-200"
        >
          <Globe className="w-3.5 h-3.5 shrink-0 text-amber-300" />
          <span>
            Unrecognized key prefix (Mistral, DeepSeek, Together, Fireworks, or vLLM) — enter its{' '}
            <strong>Custom Base URL</strong> below to fetch models.
          </span>
        </div>
      );
    }

    // Recognized cloud provider or localhost server
    if (fetchState === 'fetching') {
      return (
        <div
          role="status"
          data-testid="smart-detected-badge"
          className="flex items-center gap-2 rounded-xl border border-[#ac6aff]/50 bg-[#231b3a] px-3.5 py-2 text-xs text-[#e5d2ff]"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>
            Detected: <strong>{detected.providerName}</strong> — Fetching your models...
          </span>
        </div>
      );
    }

    if (fetchState === 'ready') {
      return (
        <div
          role="status"
          data-testid="smart-detected-badge"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2 text-xs text-emerald-200"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              Detected: <strong>{detected.providerName}</strong> — {models.length} model
              {models.length === 1 ? '' : 's'} ready{' '}
              <span className="text-emerald-300/80 font-mono">({detected.baseUrl})</span>
            </span>
          </span>
        </div>
      );
    }

    return (
      <div
        role="status"
        data-testid="smart-detected-badge"
        className="flex items-center gap-2 rounded-xl border border-[#43516c] bg-[#1a2236] px-3.5 py-2 text-xs text-[#d6ddf0]"
      >
        <Sparkles className="w-3.5 h-3.5 text-[#c29aff] shrink-0" />
        <span>
          Detected: <strong>{detected.providerName}</strong>{' '}
          <span className="font-mono text-[#9eb0d1]">({detected.baseUrl})</span>
        </span>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-connection-title"
        className="rounded-3xl max-w-2xl w-full border border-[#303d55] bg-[#121a2a] text-[#f6f1ed] shadow-2xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-4 border-b border-[#303d55]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#c29aff]">
              Smart Auto-Detect AI Connection
            </p>
            <h2 id="ai-connection-title" className="text-xl font-bold text-[#f6f1ed] mt-1">
              Connect Any API Key or Local AI Server
            </h2>
            <p className="text-xs text-[#b6bfd5] mt-1">
              Paste any key (OpenAI, Anthropic, Gemini, OpenRouter, Groq, Hugging Face, NVIDIA, xAI, or custom) or a localhost URL — provider and live models load automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI connection settings"
            className="p-2 rounded-xl border border-[#303d55] bg-[#151e2e] text-[#b6bfd5] hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          {/* Primary Single-Input Catch-All */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="smart-ai-input"
                className="text-xs font-semibold text-[#f0f3fb] flex items-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#c29aff]" />
                <span>Paste API Key or Local Server URL (Ollama / LM Studio)</span>
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleInputChange('http://localhost:11434')}
                  className="text-[11px] px-2 py-0.5 rounded-lg border border-[#303d55] bg-[#151e2e] text-[#b6bfd5] hover:text-white hover:border-[#7c6aa6] font-mono"
                >
                  Ollama :11434
                </button>
                <button
                  type="button"
                  onClick={() => handleInputChange('http://localhost:1234')}
                  className="text-[11px] px-2 py-0.5 rounded-lg border border-[#303d55] bg-[#151e2e] text-[#b6bfd5] hover:text-white hover:border-[#7c6aa6] font-mono"
                >
                  LM Studio :1234
                </button>
              </div>
            </div>

            <div className="relative">
              <input
                id="smart-ai-input"
                data-testid="smart-ai-input"
                type={detected.isSecretInput && !showSecret ? 'password' : 'text'}
                value={rawInput}
                onChange={(e) => handleInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runModelDiscovery(true);
                  }
                }}
                placeholder="sk-ant-..., sk-or-..., sk-..., AIza..., gsk_..., hf_..., nvapi-..., xai-..., or http://localhost:11434"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl bg-[#0d1422] border border-[#43516c] focus:border-[#ac6aff] pl-3.5 pr-16 py-3 text-xs text-[#f6f1ed] font-mono"
              />
              <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {detected.isSecretInput && (
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    aria-label={showSecret ? 'Hide API key' : 'Show API key'}
                    className="p-1 text-[#94a3c2] hover:text-white"
                  >
                    {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                )}
                {rawInput && (
                  <button
                    type="button"
                    onClick={() => handleInputChange('')}
                    aria-label="Clear input"
                    className="p-1 text-[#94a3c2] hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Live Detected Badge right under input */}
            {renderDetectedBadge()}

            {/* Universal Catch-All Fallback: Custom Base URL for prefixless providers */}
            {detected.needsCustomBaseUrl && (
              <div
                data-testid="custom-base-url-box"
                className="rounded-2xl border border-[#ac6aff]/40 bg-[#181f33] p-3.5 space-y-2"
              >
                <label
                  htmlFor="custom-base-url-input"
                  className="block text-xs font-semibold text-[#e6dbff]"
                >
                  Custom Base URL (OpenAI-compatible endpoint)
                </label>
                <div className="flex gap-2">
                  <input
                    id="custom-base-url-input"
                    data-testid="custom-base-url-input"
                    type="url"
                    value={customBaseUrl}
                    onChange={(e) => {
                      setCustomBaseUrl(e.target.value);
                      setFetchError(null);
                      lastFetchedSignatureRef.current = '';
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void runModelDiscovery(true);
                      }
                    }}
                    placeholder="https://api.mistral.ai/v1 (or DeepSeek, Together, Fireworks, vLLM)"
                    autoComplete="off"
                    className="flex-1 rounded-xl bg-[#0d1422] border border-[#43516c] px-3 py-2 text-xs text-[#f6f1ed] font-mono"
                  />
                  <button
                    type="button"
                    disabled={fetchState === 'fetching' || !effectiveTarget.readyToFetch}
                    onClick={() => void runModelDiscovery(true)}
                    data-testid="fetch-custom-models"
                    className="px-3.5 py-2 rounded-xl bg-[#2a2146] hover:bg-[#3a2c60] border border-[#ac6aff] text-xs font-semibold text-white shrink-0 inline-flex items-center gap-1.5"
                  >
                    {fetchState === 'fetching' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Fetch Models</span>
                  </button>
                </div>
              </div>
            )}

            {fetchError && (
              <div
                role="alert"
                data-testid="ai-connection-error"
                className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-2"
              >
                <span>{fetchError}</span>
                {effectiveTarget.readyToFetch && (
                  <button
                    type="button"
                    onClick={() => void runModelDiscovery(true)}
                    className="shrink-0 px-2.5 py-1 rounded-lg bg-rose-900/60 hover:bg-rose-800/80 text-rose-100 font-semibold"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Live Model Selector */}
          <div className="rounded-2xl border border-[#303d55] bg-[#151e2e] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="smart-model-select" className="text-xs font-semibold text-[#e0e4f0] flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5 text-[#c29aff]" />
                <span>
                  Model Selector{models.length > 0 ? ` (${models.length} available)` : ''}
                </span>
              </label>

              <div className="flex items-center gap-2">
                {models.length > 6 && (
                  <input
                    type="search"
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                    placeholder="Filter models..."
                    aria-label="Filter detected models"
                    className="rounded-lg bg-[#0d1422] border border-[#43516c] px-2.5 py-1 text-xs text-[#f6f1ed]"
                  />
                )}
                {effectiveTarget.readyToFetch && (
                  <button
                    type="button"
                    disabled={fetchState === 'fetching'}
                    onClick={() => void runModelDiscovery(true)}
                    data-testid="refresh-models-btn"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#43516c] bg-[#0d1422] text-[11px] font-semibold text-[#c9d3e8] hover:text-white"
                  >
                    <RefreshCw className={`w-3 h-3 ${fetchState === 'fetching' ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                )}
              </div>
            </div>

            {models.length > 0 ? (
              <select
                id="smart-model-select"
                data-testid="smart-model-select"
                value={selectedModel}
                onChange={(e) => handleModelChange(e.target.value)}
                className="w-full rounded-xl bg-[#0d1422] border border-[#43516c] px-3 py-2.5 text-xs text-[#f6f1ed] font-mono"
              >
                {filteredModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name !== m.id ? `${m.name} (${m.id})` : m.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="smart-model-select"
                data-testid="smart-model-select"
                type="text"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                placeholder={
                  fetchState === 'fetching'
                    ? 'Fetching available models...'
                    : 'Paste a key or local URL above to auto-load models (or type a model ID)'
                }
                className="w-full rounded-xl bg-[#0d1422] border border-[#43516c] px-3 py-2.5 text-xs text-[#f6f1ed] font-mono"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94a3c2]">
              <span>
                Only one active connection is kept in browser session memory; pasting a new key or URL replaces the previous one.
              </span>
              <label className="inline-flex items-center gap-1.5 text-[#c7d0e6]">
                Timeout (sec):
                <input
                  type="number"
                  min={5}
                  max={300}
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
                  className="w-16 rounded-lg bg-[#0d1422] border border-[#43516c] px-2 py-0.5 text-xs text-[#f6f1ed] font-mono"
                />
              </label>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleUseServerCredits}
              data-testid="use-server-credits"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#3a4763] bg-[#151e2e] hover:bg-[#1e2940] text-xs font-semibold text-[#d9e0f2]"
            >
              {saved.mode !== 'server' ? <Trash2 className="w-3.5 h-3.5 text-rose-300" /> : <Server className="w-3.5 h-3.5 text-[#c29aff]" />}
              <span>{saved.mode !== 'server' ? 'Disconnect & Use Server Credits' : 'Use Included Server Credits'}</span>
            </button>

            <button
              type="button"
              onClick={handleActivateConnection}
              disabled={!effectiveTarget.baseUrl || !selectedModel.trim()}
              data-testid="activate-smart-connection"
              className="px-5 py-2.5 rounded-xl bg-[#7c3aed] hover:bg-[#6d28d9] disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold"
            >
              Use Selected Model
            </button>
          </div>

          {/* Independent Backend Signal Forge OS Credit Pool Status */}
          <div className="rounded-2xl border border-[#303d55] bg-[#0f1726] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowServerDetails((v) => !v)}
              aria-expanded={showServerDetails}
              data-testid="toggle-server-pool"
              className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-[#151e2e] transition-colors"
            >
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#c29aff] shrink-0" />
                <span className="text-xs font-semibold text-[#e6eaf5]">
                  Included Server Credit Pool (Operator-Managed Backend)
                </span>
              </div>
              <span
                className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                  backendStatus?.configured
                    ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                    : 'border-amber-500/40 bg-amber-950/50 text-amber-200'
                }`}
              >
                {backendLoading
                  ? 'Checking…'
                  : backendStatus?.configured
                    ? `Active (${backendStatus.provider})`
                    : 'Env key not set'}
              </span>
            </button>

            {showServerDetails && (
              <div className="px-4 pb-4 pt-1 border-t border-[#243047] space-y-3" data-testid="server-pool-details">
                <p className="text-xs text-[#b6bfd5] leading-relaxed">
                  The platform operator routes default member credits independently on the server using environment variables so server keys never touch the browser.
                </p>

                {backendStatus && (
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl bg-[#0d1422] border border-[#303d55] p-3">
                      <dt className="text-[#94a3c2]">Backend Provider / Base URL</dt>
                      <dd className="font-mono text-[#f6f1ed] mt-0.5 break-words">
                        <span className="block font-semibold">{backendStatus.provider}</span>
                        {backendStatus.baseUrl && (
                          <span className="block text-[11px] text-[#9eb0d1]">{backendStatus.baseUrl}</span>
                        )}
                      </dd>
                    </div>
                    <div className="rounded-xl bg-[#0d1422] border border-[#303d55] p-3">
                      <dt className="text-[#94a3c2]">Default Model &amp; Timeout</dt>
                      <dd className="font-mono text-[#f6f1ed] mt-0.5 space-y-0.5 break-words">
                        <span className="block">{backendStatus.models.text}</span>
                        <span className="block text-[11px] text-[#9eb0d1]">
                          {Math.round(backendStatus.timeoutMs / 1000)}s limit · ElevenLabs:{' '}
                          {backendStatus.elevenLabsConfigured ? 'Configured' : 'Not set'}
                        </span>
                      </dd>
                    </div>
                  </dl>
                )}

                <div className="rounded-xl bg-[#0d1422] border border-[#303d55] p-3 text-[11px] text-[#b6bfd5] space-y-1">
                  <p className="font-semibold text-[#e2d6ff]">Operator server env variables:</p>
                  <p className="font-mono text-[11px] leading-relaxed text-[#c3d0e8]">
                    AI_BASE_URL · AI_API_KEY · AI_DEFAULT_MODEL · ELEVENLABS_API_KEY · AI_TIMEOUT_MS
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
