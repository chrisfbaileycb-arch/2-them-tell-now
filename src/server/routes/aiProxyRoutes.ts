import { Router, type RequestHandler } from 'express';
import { clampTimeoutMs, resolveBackendAiConfig, validatePublicHttpsUrl } from '../aiBackend';

export interface DiscoveredModel {
  id: string;
  name: string;
  ownedBy?: string;
}

export interface AiProxyRouteOptions {
  originGuard: RequestHandler;
  rateLimiter: RequestHandler;
}

type ProxyProtocol = 'gemini' | 'anthropic' | 'openai-compatible';

function normalizeProtocol(raw: unknown): ProxyProtocol | null {
  if (raw === 'gemini' || raw === 'anthropic' || raw === 'openai-compatible') return raw;
  return null;
}

function normalizeProxyModels(protocol: ProxyProtocol, payload: unknown): DiscoveredModel[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;

  if (protocol === 'gemini' && Array.isArray(obj.models)) {
    return (obj.models as Array<Record<string, unknown>>)
      .map<DiscoveredModel | null>((m) => {
        const rawName = typeof m.name === 'string' ? m.name : '';
        const id = rawName.replace(/^models\//, '').trim();
        const displayName = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
        return id ? { id, name: displayName, ownedBy: 'Google Gemini' } : null;
      })
      .filter((m): m is DiscoveredModel => m !== null);
  }

  if (Array.isArray(obj.data)) {
    return (obj.data as Array<Record<string, unknown>>)
      .map<DiscoveredModel | null>((m) => {
        const id = typeof m.id === 'string' ? m.id.trim() : '';
        const display = typeof m.display_name === 'string' && m.display_name.trim()
          ? m.display_name.trim()
          : typeof m.name === 'string' && m.name.trim()
            ? m.name.trim()
            : id;
        const ownedBy = typeof m.owned_by === 'string' ? m.owned_by : undefined;
        return id ? { id, name: display, ownedBy } : null;
      })
      .filter((m): m is DiscoveredModel => m !== null);
  }

  if (Array.isArray(obj.models)) {
    return (obj.models as Array<Record<string, unknown>>)
      .map<DiscoveredModel | null>((m) => {
        const id = typeof m.id === 'string' ? m.id.trim() : typeof m.name === 'string' ? m.name.trim() : '';
        return id ? { id, name: id } : null;
      })
      .filter((m): m is DiscoveredModel => m !== null);
  }

  return [];
}

/**
 * Exposes read-only backend AI status (never keys) and an SSRF-protected CORS proxy
 * for cloud BYOK providers that reject direct browser fetches (such as Anthropic).
 * Localhost / LAN connections always run directly from the user's browser and are blocked here.
 */
export function createAiProxyRouter(opts: AiProxyRouteOptions): Router {
  const router = Router();

  router.get('/api/ai-config', (_req, res) => {
    const cfg = resolveBackendAiConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json(cfg);
  });

  router.post('/api/byok/models', opts.originGuard, opts.rateLimiter, async (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
    }
    const protocol = normalizeProtocol(body.protocol);
    if (!protocol) {
      return res.status(400).json({ error: 'Unsupported protocol. Use gemini, anthropic, or openai-compatible.', code: 'invalid_protocol' });
    }
    const urlCheck = validatePublicHttpsUrl(body.baseUrl);
    if ('error' in urlCheck) {
      return res.status(400).json({ error: urlCheck.error, code: 'invalid_url' });
    }
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey || apiKey.length > 512) {
      return res.status(400).json({ error: 'A valid API key is required to list models.', code: 'invalid_key' });
    }

    const timeoutMs = clampTimeoutMs(typeof body.timeoutMs === 'number' ? body.timeoutMs : 20_000);

    try {
      let targetUrl = `${urlCheck.url}/models`;
      const headers: Record<string, string> = { Accept: 'application/json' };

      if (protocol === 'gemini') {
        targetUrl = `${urlCheck.url}/models?pageSize=100`;
        headers['x-goog-api-key'] = apiKey;
      } else if (protocol === 'anthropic') {
        targetUrl = `${urlCheck.url}/models?limit=100`;
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else {
        headers['Authorization'] = `Bearer ${apiKey}`;
      }

      const upstream = await fetch(targetUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const errMsg =
          (data as { error?: { message?: string } | string })?.error &&
          typeof (data as { error?: { message?: string } | string }).error === 'object'
            ? (data as { error: { message?: string } }).error.message
            : typeof (data as { error?: string }).error === 'string'
              ? (data as { error: string }).error
              : `Provider returned HTTP ${upstream.status}`;
        return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
          error: errMsg || `Provider returned HTTP ${upstream.status}`,
          code: 'upstream_error',
        });
      }

      const models = normalizeProxyModels(protocol, data);
      return res.json({ models });
    } catch (err: unknown) {
      const msg = err instanceof Error && err.name === 'TimeoutError'
        ? 'Timed out waiting for the provider to list models.'
        : 'Could not reach the provider endpoint to list models.';
      return res.status(502).json({ error: msg, code: 'upstream_unreachable' });
    }
  });

  router.post('/api/byok/chat', opts.originGuard, opts.rateLimiter, async (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
    }
    const protocol = normalizeProtocol(body.protocol);
    if (!protocol) {
      return res.status(400).json({ error: 'Unsupported protocol.', code: 'invalid_protocol' });
    }
    const urlCheck = validatePublicHttpsUrl(body.baseUrl);
    if ('error' in urlCheck) {
      return res.status(400).json({ error: urlCheck.error, code: 'invalid_url' });
    }
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!apiKey || apiKey.length > 512) {
      return res.status(400).json({ error: 'A valid API key is required.', code: 'invalid_key' });
    }
    if (!model || model.length > 200) {
      return res.status(400).json({ error: 'A model identifier is required.', code: 'invalid_model' });
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 40) {
      return res.status(400).json({ error: 'messages must be a non-empty array (max 40).', code: 'invalid_messages' });
    }

    const messages = body.messages
      .filter((m): m is { role: string; content: string } => Boolean(m && typeof m === 'object' && typeof (m as { content?: unknown }).content === 'string'))
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
        content: m.content.slice(0, 20_000),
      }));

    if (messages.length === 0) {
      return res.status(400).json({ error: 'No valid messages provided.', code: 'invalid_messages' });
    }

    const systemInstruction = typeof body.systemInstruction === 'string' ? body.systemInstruction.slice(0, 8_000) : undefined;
    const maxTokens = typeof body.maxTokens === 'number' && Number.isFinite(body.maxTokens)
      ? Math.min(8_192, Math.max(128, Math.round(body.maxTokens)))
      : 2_400;
    const timeoutMs = clampTimeoutMs(typeof body.timeoutMs === 'number' ? body.timeoutMs : 60_000);
    const jsonMode = Boolean(body.jsonMode);

    try {
      if (protocol === 'gemini') {
        const geminiContents = messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          }));
        const upstream = await fetch(`${urlCheck.url}/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
            contents: geminiContents,
            generationConfig: {
              maxOutputTokens: maxTokens,
              ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const data = (await upstream.json().catch(() => ({}))) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          error?: { message?: string };
        };
        if (!upstream.ok) {
          return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
            error: data.error?.message || `Gemini returned HTTP ${upstream.status}`,
            code: 'upstream_error',
          });
        }
        const text = (data.candidates?.[0]?.content?.parts || [])
          .map((p) => (typeof p.text === 'string' ? p.text : ''))
          .join('')
          .trim();
        return res.json({ text });
      }

      if (protocol === 'anthropic') {
        const upstream = await fetch(`${urlCheck.url}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            ...(systemInstruction ? { system: systemInstruction } : {}),
            messages: messages
              .filter((m) => m.role !== 'system')
              .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const data = (await upstream.json().catch(() => ({}))) as {
          content?: Array<{ type?: string; text?: string }>;
          error?: { message?: string };
        };
        if (!upstream.ok) {
          return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
            error: data.error?.message || `Anthropic returned HTTP ${upstream.status}`,
            code: 'upstream_error',
          });
        }
        const text = (data.content || [])
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('')
          .trim();
        return res.json({ text });
      }

      // OpenAI-compatible HTTPS endpoint
      const payloadMessages = [
        ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
        ...messages,
      ];
      const upstream = await fetch(`${urlCheck.url}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: payloadMessages,
          max_tokens: maxTokens,
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = (await upstream.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      if (!upstream.ok) {
        return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
          error: data.error?.message || `Provider returned HTTP ${upstream.status}`,
          code: 'upstream_error',
        });
      }
      const text = data.choices?.[0]?.message?.content?.trim() || '';
      return res.json({ text });
    } catch (err: unknown) {
      const msg = err instanceof Error && err.name === 'TimeoutError'
        ? 'The AI request timed out.'
        : 'Could not reach the configured AI provider.';
      return res.status(502).json({ error: msg, code: 'upstream_unreachable' });
    }
  });

  return router;
}
