import { config as loadEnv } from 'dotenv';
import express from 'express';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { CREATIVE_SYSTEM_INSTRUCTION, validateCreativeRequest } from './src/services/creativePolicy';
import { GENRES, makeGenreSample, SampleGenre } from './src/utils/creativeAudio';
import path from 'path';
import type { ViteDevServer } from 'vite';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import { MODELS } from './src/config/models';
import type { GenerationFallback } from './types';
import { startCatalog } from './src/server/catalog/factory';
import { catalogErrorHandler, createCatalogRouter } from './src/server/routes/catalogRoutes';
import { createPageRenderer } from './src/server/pages';
import { createNotFoundHandler, createSiteRouter } from './src/server/routes/siteRoutes';
import { generateBackendText, resolveBackendAiConfig } from './src/server/aiBackend';
import { createAiProxyRouter } from './src/server/routes/aiProxyRoutes';

loadEnv({ path: '.env.local', quiet: true });
loadEnv({ quiet: true });
const app = express();
app.disable('x-powered-by');
const portFlag = process.argv.indexOf('--port');
const PORT = Number(process.env.PORT || (portFlag >= 0 ? process.argv[portFlag + 1] : 3000));

// Behind a platform proxy (Cloud Run, Render, Railway, Fly) the socket address is the proxy's,
// so without this every visitor would share one rate-limit bucket and express-rate-limit would
// throw ERR_ERL_UNEXPECTED_X_FORWARDED_FOR. `TRUST_PROXY` defaults to 1 proxy hop unless disabled.
function resolveTrustProxy(): number | boolean | string {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw) return 1;
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops > 0 ? hops : raw;
}
app.set('trust proxy', resolveTrustProxy());

// Extra origins allowed to call the API with credentials. Same-origin requests and the hosted
// preview domains below are always accepted; `*` must be opted into explicitly.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function isTrustedOrigin(origin: string, req: express.Request): boolean {
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const originHost = parsed.host.toLowerCase();
    const originHostname = parsed.hostname.toLowerCase();
    const reqHost = (req.headers.host || '').toLowerCase();
    const fwdHosts = String(req.headers['x-forwarded-host'] || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);

    if (originHost === reqHost || fwdHosts.includes(originHost)) {
      return true;
    }

    if (
      originHostname.endsWith('.run.app') ||
      originHostname.endsWith('.e2b.app') ||
      originHostname.endsWith('.googleusercontent.com') ||
      originHostname === 'aistudio.google.com'
    ) {
      return true;
    }

    if (process.env.NODE_ENV !== 'production') {
      if (originHostname === 'localhost' || originHostname === '127.0.0.1') {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

// Standard security headers middleware for live cloud deployments
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

app.use(
  cors((req, callback) => {
    const origin = req.headers.origin;
    // Allow requests with no origin (e.g. same-origin browser fetches, mobile clients, curl, server-to-server)
    if (!origin || isTrustedOrigin(origin, req)) {
      return callback(null, { origin: true, credentials: true });
    }
    return callback(null, { origin: false });
  })
);

function envNumber(name: string): number | undefined {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: envNumber('API_RATE_LIMIT') ?? 150,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    error: 'Too many requests to Signals Podcast and Music Creator API. Please slow down and try again later.',
    code: 'rate_limited',
  },
});

const aiGenerationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: envNumber('AI_RATE_LIMIT') ?? envNumber('API_RATE_LIMIT') ?? 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    error: 'Too many AI generation requests. Please wait a moment and try again.',
    code: 'rate_limited',
  },
});

const aiOriginGuard: express.RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (!origin || isTrustedOrigin(origin, req)) return next();
  return res.status(403).json({ error: 'Cross-site requests are not allowed.', code: 'forbidden_origin' });
};

app.use('/api/', apiLimiter);

// Durable community catalog (creator sessions, creations, object storage). Startup is lazy and
// failure-tolerant: when unconfigured or unavailable every catalog route answers 503 and the
// client keeps working in its local-only fallback mode.
const catalog = startCatalog();

app.get('/api/health', async (_req, res) => {
  const catalogHealth = await catalog.health();
  res.status(200).json({
    status: 'ok',
    environment: process.env.NODE_ENV || 'development',
    storageMode: catalogHealth.driver || 'fallback',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    catalog: catalogHealth,
  });
});

app.use(
  express.json({
    limit: '50mb',
    // Inbound signed webhooks are verified against the exact bytes that were signed.
    verify: (req, _res, buf) => {
      if ((req as express.Request).url?.startsWith('/api/inbound/')) (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

app.use(
  createCatalogRouter({
    getContext: catalog.getContext,
    allowedOrigins,
    publishLimit: envNumber('PUBLISH_RATE_LIMIT'),
    uploadLimit: envNumber('UPLOAD_RATE_LIMIT'),
    sessionCreateLimit: envNumber('SESSION_CREATE_LIMIT'),
    maxCreationsPerCreator: envNumber('MAX_CREATIONS_PER_CREATOR'),
  })
);

app.use(createAiProxyRouter({ originGuard: aiOriginGuard, rateLimiter: aiGenerationLimiter }));

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const VOICE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const IMAGE_MIME_PATTERN = /^image\/(png|jpeg|jpg|webp|gif)$/i;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGE_BASE64_CHARS = 7_000_000;

function sanitizeText(raw: unknown, maxLen: number, fallback = ''): { ok: true; value: string } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (typeof raw !== 'string') return { ok: false };
  const cleaned = raw.replace(CONTROL_CHARS, '').trim();
  if (cleaned.length > maxLen) return { ok: false };
  return { ok: true, value: cleaned || fallback };
}

function validateImagesArray(raw: unknown): { ok: true; value: Array<{ data: string; mimeType: string }> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'images must be an array.' };
  if (raw.length > 4) return { ok: false, error: 'Up to 4 reference images are allowed.' };
  const out: Array<{ data: string; mimeType: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Invalid image entry.' };
    const { data, mimeType } = item as { data?: unknown; mimeType?: unknown };
    if (typeof mimeType !== 'string' || !IMAGE_MIME_PATTERN.test(mimeType)) {
      return { ok: false, error: 'Reference images must be PNG, JPEG, WebP, or GIF.' };
    }
    if (
      typeof data !== 'string' ||
      !data.length ||
      data.length > MAX_IMAGE_BASE64_CHARS ||
      !BASE64_PATTERN.test(data)
    ) {
      return { ok: false, error: 'Reference image data must be valid base64 under 5 MB.' };
    }
    out.push({ data, mimeType });
  }
  return { ok: true, value: out };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Internal Server Error';
}

function resolveServerApiKey(): string | undefined {
  loadEnv({ path: '.env.local', quiet: true });
  loadEnv({ quiet: true });
  const operatorKey = process.env.AI_API_KEY?.trim();
  if (operatorKey && operatorKey.startsWith('AIza') && !process.env.AI_BASE_URL?.trim()) {
    return operatorKey;
  }
  return process.env.GEMINI_API_KEY || process.env.API_KEY;
}

function getAiClient() {
  const apiKey = resolveServerApiKey();
  const { timeoutMs } = resolveBackendAiConfig();
  if (!apiKey) throw new Error('AI is not configured. Set AI_API_KEY / AI_BASE_URL or GEMINI_API_KEY on the server to enable generation.');
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: timeoutMs,
    },
  });
}

function detectGenreFromPrompt(promptText: string): SampleGenre {
  const lower = (typeof promptText === 'string' ? promptText : '').toLowerCase();
  if (lower.includes('hair metal')) return 'Hair Metal Band';
  for (const genre of GENRES) {
    if (lower.includes(genre.toLowerCase())) return genre;
  }
  if (lower.includes('country')) return 'Country Band';
  if (lower.includes('pop')) return 'Pop Band';
  if (lower.includes('disco')) return 'Disco Band';
  if (lower.includes('electronic') || lower.includes('synth')) return 'Electronic';
  if (lower.includes('hip-hop') || lower.includes('hip hop')) return 'Hip-Hop';
  if (lower.includes('rap')) return 'Rap';
  if (lower.includes('indie') || lower.includes('acoustic')) return 'Indie';
  if (lower.includes('jazz')) return 'Jazz';
  if (lower.includes('anime')) return 'Anime-Inspired';
  if (lower.includes('serenity') || lower.includes('ambient') || lower.includes('calm')) return 'Serenity';
  if (lower.includes('strictly instrumental') || lower.includes('singer-free')) return 'Singer-Free Instrumental';
  return 'Rock Band';
}

async function generateTextWithFallback(ai: GoogleGenAI, prompt: string, config?: any) {
  const { timeoutMs } = resolveBackendAiConfig();
  const modelsToTry = Array.from(
    new Set([process.env.AI_DEFAULT_MODEL, process.env.TEXT_MODEL, MODELS.TEXT_DEFAULT, MODELS.TEXT_FALLBACK].filter(Boolean) as string[])
  );
  let lastError: unknown;
  for (const model of modelsToTry) {
    try {
      return await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          ...(config || {}),
          httpOptions: { timeout: timeoutMs, ...(config?.httpOptions || {}) },
        },
      });
    } catch (err: unknown) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(getErrorMessage(lastError));
}

/** Why a placeholder was returned: no provider key on this server, or the provider call failed. */
function fallbackReason(): GenerationFallback['reason'] {
  const backend = resolveBackendAiConfig();
  return backend.configured ? 'provider_unavailable' : 'not_configured';
}

async function synthesizeStudioFallbackTrack(
  ai: GoogleGenAI | null,
  promptText: string,
  isClip: boolean
): Promise<{ audioBase64: string; mimeType: string; rawText: string; fallback: GenerationFallback }> {
  const genre = detectGenreFromPrompt(promptText);
  const hash = Array.from(promptText || 'studio').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const variation = hash % 2;
  const wavBlob = makeGenreSample(genre, variation);
  const wavBuffer = Buffer.from(await wavBlob.arrayBuffer());
  const audioBase64 = wavBuffer.toString('base64');

  const isInstrumental = /strictly INSTRUMENTAL/i.test(promptText);
  const customMatch = promptText.match(/Use these exact lyrics with [^:]+:\n([\s\S]*?)(\s*Keep all content family-safe|$)/i);
  const customLyrics = customMatch?.[1]?.trim();

  let lyricsText = '';
  if (isInstrumental) {
    lyricsText = 'Instrumental Band Backing Track (Ready for Your Voice)';
  } else if (customLyrics) {
    lyricsText = customLyrics;
  } else if (ai) {
    try {
      const lyricRes = await generateTextWithFallback(
        ai,
        `Write original, uplifting, radio-safe song lyrics for this music request: "${promptText}". Include clear section markers like [Verse 1], [Chorus], [Verse 2], [Bridge]. Return ONLY the lyrics.`
      );
      lyricsText = lyricRes.text?.trim() || '';
    } catch (error: unknown) {
      console.warn('Lyric generation fallback triggered:', getErrorMessage(error));
      lyricsText = '';
    }
  }

  let stockLyrics = false;
  if (!lyricsText) {
    stockLyrics = true;
    lyricsText = `[Verse 1]\nTurn the studio lights up high tonight\nEvery chord and rhythm catching flight\n\n[Chorus]\nSend the signal, we are ready for the stage\nWriting every note upon the page\nSing it out together, loud and clear\nThe sound we have been waiting for is here`;
  }

  const rawText = `${lyricsText}\n\nMetadata: ${genre} · Built-in studio sketch (placeholder)`;
  return {
    audioBase64,
    mimeType: 'audio/wav',
    rawText,
    // The client must never present this as the requested song: it is a procedural sketch.
    fallback: { audio: true, text: stockLyrics, reason: fallbackReason() },
  };
}

// Creative assistance is server-proxied: keys never enter the browser.
app.post('/api/creative-assistant', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  const invalid = validateCreativeRequest(req.body);
  if (invalid) return res.status(400).json({ error: invalid, code: 'invalid_input' });
  const backend = resolveBackendAiConfig();
  if (!backend.configured) {
    return res.status(503).json({
      error:
        'The backend creative assistant is not configured yet. Configure an AI API key on the server, or connect Local AI / your own API key in AI Connection settings.',
    });
  }
  try {
    const { task, message, history = [], genre = '', audio } = req.body;
    if (backend.provider === 'gemini') {
      const parts: any[] = [{ text: `Task: ${task}. Creative direction: ${genre}.\n${message}` }];
      if (audio) parts.push({ inlineData: { data: audio.data, mimeType: audio.mimeType } });
      const response = await getAiClient().models.generateContent({
        model: backend.models.creative,
        contents: [
          ...history.map((m: any) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
          { role: 'user', parts },
        ],
        config: {
          systemInstruction: CREATIVE_SYSTEM_INSTRUCTION,
          maxOutputTokens: backend.maxOutputTokens,
          httpOptions: { timeout: backend.timeoutMs },
        },
      });
      if (!response.text?.trim()) {
        return res.status(502).json({ error: 'The assistant returned no response. Try a shorter or different brief.' });
      }
      return res.json({ text: response.text.trim() });
    }

    const text = await generateBackendText({
      systemInstruction: CREATIVE_SYSTEM_INSTRUCTION,
      modelOverride: backend.models.creative,
      messages: [
        ...history.map((m: any) => ({
          role: (m.role === 'assistant' ? 'assistant' : 'user') as 'assistant' | 'user',
          content: String(m.text || ''),
        })),
        { role: 'user', content: `Task: ${task}. Creative direction: ${genre}.\n${message}` },
      ],
    });
    res.json({ text });
  } catch (error: unknown) {
    console.warn('Creative assistant warning:', getErrorMessage(error));
    res.status(502).json({ error: 'The AI service could not complete this request. Check the configured model, timeout, and provider access, then try again.' });
  }
});

// 1. Generate Song Title
app.post('/api/generate-title', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
  }
  const mp = sanitizeText(req.body.musicPrompt, 4000, '');
  const lc = sanitizeText(req.body.lyricContext, 10000, '');
  if (!mp.ok || !lc.ok) {
    return res.status(400).json({ error: 'Invalid musicPrompt or lyricContext.', code: 'invalid_input' });
  }
  const musicPrompt = mp.value;
  const lyricContext = lc.value;

  try {
    const backend = resolveBackendAiConfig();
    const prompt = `Based on this music prompt: "${musicPrompt}" and these lyrics: "${lyricContext.substring(0, 500)}", generate a catchy, evocative, short song title (3 words max). Return ONLY the title string, no quotes or extra text.`;
    let rawTitle = '';
    if (backend.provider === 'gemini') {
      const ai = getAiClient();
      const response = await generateTextWithFallback(ai, prompt);
      rawTitle = response.text?.trim() || '';
    } else if (backend.configured) {
      rawTitle = await generateBackendText({
        messages: [{ role: 'user', content: prompt }],
      });
    }
    const cleaned = rawTitle.trim().replace(/^["']|["']$/g, '');
    if (cleaned) {
      return res.json({ title: cleaned });
    }
  } catch (error: unknown) {
    console.warn('Using fallback song title:', getErrorMessage(error));
  }
  const stopWords = new Set(['create', 'make', 'song', 'track', 'music', 'with', 'about', 'that', 'this', 'from', 'the', 'and', 'for', 'our', 'your', 'original', 'upbeat', 'short', 'clip']);
  const words = `${musicPrompt} ${lyricContext}`
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w.toLowerCase()))
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  res.json({ title: words.length > 0 ? words.join(' ') : 'Studio Session Track' });
});

// 2. Generate Cover Art
app.post('/api/generate-cover', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
  }
  const mp = sanitizeText(req.body.musicPrompt, 4000, '');
  const lc = sanitizeText(req.body.lyricContext, 10000, '');
  const ti = sanitizeText(req.body.title, 200, 'Studio Session');
  const ge = sanitizeText(req.body.genre, 120, 'Original Music');
  if (!mp.ok || !lc.ok || !ti.ok || !ge.ok) {
    return res.status(400).json({ error: 'Invalid cover art request parameters.', code: 'invalid_input' });
  }

  try {
    const ai = getAiClient();
    const imagePrompt = `A high-quality, professional square album cover picture that coincides directly with the song titled "${ti.value}" (${ge.value}). Visual story & atmosphere from the song: ${mp.value}. Lyric imagery: ${lc.value.substring(0, 240)}. Editorial studio photography and graphic art aesthetic. IMPORTANT: Ignore any mention of BPM or musical scale in the prompt; do NOT print any numbers, BPM, or scale text on the image.`;
    const response = await ai.models.generateContent({
      model: process.env.COVER_MODEL || MODELS.COVER_DEFAULT,
      contents: { parts: [{ text: imagePrompt }] },
      config: {
        imageConfig: { aspectRatio: '1:1' },
      },
    });

    let base64Image: string | null = null;
    const parts = response.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.inlineData) {
        base64Image = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
        break;
      }
    }
    res.json({ coverImageUrl: base64Image });
  } catch (error: unknown) {
    console.warn('Using studio vector cover art fallback:', getErrorMessage(error));
    res.json({ coverImageUrl: null, warning: 'Cover art generation unavailable; using studio artwork.' });
  }
});

// 3. Generate Music Track (Lyria Pro / Clip with Studio Synth Fallback on Quota / Free-Tier Limits)
app.post('/api/generate-music', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
  }
  const pt = sanitizeText(req.body.promptText, 8000, '');
  if (!pt.ok) {
    return res.status(400).json({ error: 'promptText must be a string up to 8,000 characters.', code: 'invalid_input' });
  }
  if (req.body.isClip !== undefined && typeof req.body.isClip !== 'boolean') {
    return res.status(400).json({ error: 'isClip must be a boolean.', code: 'invalid_input' });
  }
  const imgCheck = validateImagesArray(req.body.images);
  if ('error' in imgCheck) {
    return res.status(400).json({ error: imgCheck.error, code: 'invalid_images' });
  }
  const promptText = pt.value;
  const isClip = Boolean(req.body.isClip);
  const images = imgCheck.value;

  let ai: GoogleGenAI | null = null;
  try {
    ai = getAiClient();
    const primaryModel = isClip
      ? process.env.MUSIC_CLIP_MODEL || 'lyria-3-clip-preview'
      : process.env.MUSIC_MODEL || 'lyria-3-pro-preview';
    const modelsToTry = isClip
      ? [primaryModel]
      : Array.from(new Set([primaryModel, process.env.MUSIC_CLIP_MODEL || 'lyria-3-clip-preview']));

    const contents: any =
      images.length > 0
        ? {
            parts: [
              { text: promptText },
              ...images.map((img) => ({
                inlineData: { data: img.data, mimeType: img.mimeType },
              })),
            ],
          }
        : promptText;

    let audioAccumulator = '';
    let textAccumulator = '';
    let mimeType = 'audio/wav';

    for (const modelId of modelsToTry) {
      try {
        const responseStream = await ai.models.generateContentStream({
          model: modelId,
          contents,
          config: {
            responseModalities: [Modality.AUDIO],
          },
        });

        let currentPartType = '';
        let textPartsSeen = 0;

        for await (const chunk of responseStream) {
          const parts = chunk.candidates?.[0]?.content?.parts;
          if (!parts) continue;
          for (const part of parts) {
            if (part.inlineData?.data) {
              currentPartType = 'audio';
              if (!audioAccumulator && part.inlineData.mimeType) {
                mimeType = part.inlineData.mimeType;
              }
              audioAccumulator += part.inlineData.data;
            }
            if (part.text) {
              if (currentPartType !== 'text') {
                textPartsSeen++;
                currentPartType = 'text';
              }
              if (textPartsSeen === 1) {
                textAccumulator += part.text;
              }
            }
          }
        }

        if (audioAccumulator) break;
      } catch (lyriaErr: unknown) {
        console.warn(`Lyria model (${modelId}) unavailable or quota reached (${getErrorMessage(lyriaErr)}), trying next option...`);
      }
    }

    if (audioAccumulator) {
      return res.json({
        audioBase64: audioAccumulator,
        mimeType,
        rawText: textAccumulator,
      });
    }

    const fallback = await synthesizeStudioFallbackTrack(ai, promptText, isClip);
    return res.json(fallback);
  } catch (error: unknown) {
    console.warn('Music generation fell back to studio synthesizer:', getErrorMessage(error));
    try {
      const fallback = await synthesizeStudioFallbackTrack(ai, promptText, isClip);
      return res.json(fallback);
    } catch (innerErr: unknown) {
      console.error('Fallback music synthesis error:', getErrorMessage(innerErr));
      return res.status(500).json({ error: 'Music synthesis failed.', code: 'synthesis_failed' });
    }
  }
});

// 4. Generate Multi-Host Mini-Podcast (5-10 min structured show + Dual-Speaker TTS)
app.post('/api/generate-podcast', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
  }
  const st = sanitizeText(req.body.showTitle, 200, 'Signals Weekly');
  const et = sanitizeText(req.body.episodeTopic, 1000, 'Creative Studio Stories');
  const ha = sanitizeText(req.body.hostAName, 80, 'Alex');
  const hav = sanitizeText(req.body.hostAVoice, 40, 'Puck');
  const hb = sanitizeText(req.body.hostBName, 80, 'Sam');
  const hbv = sanitizeText(req.body.hostBVoice, 40, 'Kore');
  const sd = sanitizeText(req.body.scheduleDay, 40, 'Wednesday');
  const stm = sanitizeText(req.body.scheduleTime, 40, '08:00 AM');
  if (!st.ok || !et.ok || !ha.ok || !hav.ok || !hb.ok || !hbv.ok || !sd.ok || !stm.ok) {
    return res.status(400).json({ error: 'Invalid podcast parameters.', code: 'invalid_input' });
  }
  if (!VOICE_NAME_PATTERN.test(hav.value) || !VOICE_NAME_PATTERN.test(hbv.value)) {
    return res.status(400).json({ error: 'Invalid host voice identifier.', code: 'invalid_voice' });
  }
  const rawMinutes = req.body.targetMinutes === undefined ? 6 : Number(req.body.targetMinutes);
  if (!Number.isFinite(rawMinutes) || rawMinutes < 1 || rawMinutes > 30) {
    return res.status(400).json({ error: 'targetMinutes must be a number between 1 and 30.', code: 'invalid_duration' });
  }
  const targetMinutes = Math.min(10, Math.max(5, Math.round(rawMinutes)));
  const showTitle = st.value;
  const episodeTopic = et.value;
  const hostAName = ha.value;
  const hostAVoice = hav.value;
  const hostBName = hb.value;
  const hostBVoice = hbv.value;
  const scheduleDay = sd.value;
  const scheduleTime = stm.value;

  try {
    const backend = resolveBackendAiConfig();
    const ai = resolveServerApiKey() ? getAiClient() : null;
    if (!backend.configured && !ai) {
      throw new Error('Backend AI is not configured.');
    }

    const scriptPrompt = `You are producing a high-energy, positive, family-safe mini-podcast episode for "${showTitle}".
Topic: "${episodeTopic}"
Target Episode Duration: ${targetMinutes} minutes (strictly within the 5 to 10 minute mini-podcast format, with optional release-plan notes: ${scheduleDay} at ${scheduleTime}; these notes do not schedule publication).
Host 1: ${hostAName} (Enthusiastic, warm lead host)
Host 2: ${hostBName} (Insightful, witty co-host)

Follow strict community guidelines: respectful, uplifting, zero profanity, no trademark infringement, and include a brief transparency note at the outro that this show was crafted with Signals Podcast and Music Creator AI tools.
Return JSON with:
- episodeTitle: catchy title
- showNotes: 2-3 sentence summary for Spotify, YouTube, and Amazon Music
- chapters: array of { timestamp: string, title: string, summary: string } covering the ${targetMinutes}-minute arc
- scriptLines: array of 12 to 18 conversational dialogue turns between ${hostAName} and ${hostBName}, approximately ${Number(targetMinutes) * 140} spoken words in total. Duration is a pacing target, not a guaranteed encoded duration.`;

    let parsed: any = {};
    let scriptIsPlaceholder = false;
    try {
      if (backend.provider === 'gemini' && ai) {
        const scriptResponse = await generateTextWithFallback(ai, scriptPrompt, {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              episodeTitle: { type: Type.STRING },
              showNotes: { type: Type.STRING },
              chapters: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    timestamp: { type: Type.STRING },
                    title: { type: Type.STRING },
                    summary: { type: Type.STRING },
                  },
                  required: ['timestamp', 'title', 'summary'],
                },
              },
              scriptLines: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    speaker: { type: Type.STRING },
                    text: { type: Type.STRING },
                  },
                  required: ['speaker', 'text'],
                },
              },
            },
            required: ['episodeTitle', 'showNotes', 'chapters', 'scriptLines'],
          },
        });
        parsed = JSON.parse(scriptResponse.text || '{}');
      } else {
        const raw = await generateBackendText({
          jsonMode: true,
          messages: [{ role: 'user', content: `${scriptPrompt}\nReturn ONLY valid JSON.` }],
        });
        const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        parsed = JSON.parse(cleaned || '{}');
      }
    } catch (error: unknown) {
      console.warn('Podcast script generation fallback triggered:', getErrorMessage(error));
      scriptIsPlaceholder = true;
      parsed = {
        episodeTitle: `${showTitle}: ${episodeTopic}`,
        showNotes: `An uplifting ${targetMinutes}-minute studio conversation between ${hostAName} and ${hostBName} exploring ${episodeTopic}.`,
        chapters: [
          { timestamp: '0:00', title: 'Welcome & Cold Open', summary: `Setting the stage for ${episodeTopic}.` },
          { timestamp: '2:00', title: 'Deep Dive Discussion', summary: `${hostAName} and ${hostBName} share studio insights.` },
          { timestamp: '4:30', title: 'Takeaways & Sign-Off', summary: 'Closing reflections and community callout.' },
        ],
        scriptLines: [
          { speaker: hostAName, text: `Welcome back to ${showTitle}! Today we are diving into ${episodeTopic}.` },
          { speaker: hostBName, text: `It is such a great topic, and there are so many creative angles to explore today.` },
          { speaker: hostAName, text: `Thanks for tuning in to this Signals Podcast and Music Creator session!` },
        ],
      };
    }

    const lines: { speaker: string; text: string }[] = parsed.scriptLines || [];
    const ttsParts = lines.map((line) => ({
      text: `${line.speaker}: ${line.text}`,
    }));

    let audioBase64: string | null = null;
    let mimeType = 'audio/wav';
    const ttsModels = Array.from(
      new Set([process.env.TTS_MODEL, MODELS.TTS_DEFAULT, ...MODELS.TTS_FALLBACKS].filter(Boolean) as string[])
    );

    if (ai) {
      for (const ttsModel of ttsModels) {
        try {
          const ttsResponse = await ai.models.generateContent({
            model: ttsModel,
            contents: [{ role: 'user', parts: ttsParts }],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                multiSpeakerVoiceConfig: {
                  speakerVoiceConfigs: [
                    {
                      speaker: hostAName,
                      voiceConfig: { prebuiltVoiceConfig: { voiceName: hostAVoice || 'Puck' } },
                    },
                    {
                      speaker: hostBName,
                      voiceConfig: { prebuiltVoiceConfig: { voiceName: hostBVoice || 'Kore' } },
                    },
                  ],
                },
              },
            },
          });
          const inline = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (inline?.data) {
            audioBase64 = inline.data;
            mimeType = inline.mimeType || 'audio/wav';
            break;
          }
        } catch (ttsErr: unknown) {
          console.warn(`TTS model (${ttsModel}) unavailable or quota reached (${getErrorMessage(ttsErr)}), trying next...`);
        }
      }
    }

    const speechIsPlaceholder = !audioBase64;
    if (!audioBase64) {
      const wavBlob = makeGenreSample('Jazz', 0);
      audioBase64 = Buffer.from(await wavBlob.arrayBuffer()).toString('base64');
      mimeType = 'audio/wav';
    }
    const fallback: GenerationFallback | undefined =
      speechIsPlaceholder || scriptIsPlaceholder
        ? { audio: speechIsPlaceholder, text: scriptIsPlaceholder, reason: fallbackReason() }
        : undefined;

    res.json({
      episodeTitle: parsed.episodeTitle || `${showTitle}: ${episodeTopic}`,
      showNotes: parsed.showNotes || '',
      chapters: parsed.chapters || [],
      scriptLines: lines,
      audioBase64,
      mimeType,
      ...(fallback ? { fallback } : {}),
    });
  } catch (error: unknown) {
    console.warn('Podcast synthesis fallback triggered:', getErrorMessage(error));
    const wavBlob = makeGenreSample('Jazz', 0);
    const audioBase64 = Buffer.from(await wavBlob.arrayBuffer()).toString('base64');
    res.json({
      episodeTitle: `${showTitle}: ${episodeTopic}`,
      showNotes: `Studio conversation between ${hostAName} and ${hostBName}.`,
      chapters: [{ timestamp: '0:00', title: 'Episode Intro', summary: episodeTopic }],
      scriptLines: [
        { speaker: hostAName, text: `Welcome to ${showTitle}! Today we're talking about ${episodeTopic}.` },
        { speaker: hostBName, text: `Glad to be here in the studio with everyone listening.` },
      ],
      audioBase64,
      mimeType: 'audio/wav',
      fallback: { audio: true, text: true, reason: fallbackReason() } satisfies GenerationFallback,
    });
  }
});

// 5. Generate Craft Radio/Video Commercial (Authentic Ad Copy + Voiceover)
app.post('/api/generate-commercial', aiOriginGuard, aiGenerationLimiter, async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'A JSON object body is required.', code: 'invalid_body' });
  }
  const bn = sanitizeText(req.body.brandName, 200, 'Studio Partner');
  const ps = sanitizeText(req.body.productOrService, 1000, 'Creative Audio Production');
  const ta = sanitizeText(req.body.targetAudience, 400, 'Music & Podcast Fans');
  const at = sanitizeText(req.body.adTone, 200, 'Warm & Uplifting');
  const cta = sanitizeText(req.body.callToAction, 300, 'Visit our studio today');
  const sl = sanitizeText(req.body.spotLength, 20, '30s');
  const vn = sanitizeText(req.body.voiceName, 40, 'Fenrir');
  if (!bn.ok || !ps.ok || !ta.ok || !at.ok || !cta.ok || !sl.ok || !vn.ok) {
    return res.status(400).json({ error: 'Invalid commercial parameters.', code: 'invalid_input' });
  }
  if (!VOICE_NAME_PATTERN.test(vn.value)) {
    return res.status(400).json({ error: 'Invalid narrator voice identifier.', code: 'invalid_voice' });
  }
  const brandName = bn.value;
  const productOrService = ps.value;
  const targetAudience = ta.value;
  const adTone = at.value;
  const callToAction = cta.value;
  const spotLength = sl.value;
  const voiceName = vn.value;

  try {
    const backend = resolveBackendAiConfig();
    const ai = resolveServerApiKey() ? getAiClient() : null;
    if (!backend.configured && !ai) {
      throw new Error('Backend AI is not configured.');
    }

    const adPrompt = `You are an award-winning radio & broadcast advertising creative director.
Craft an authentic, high-craft ${spotLength} radio & audio commercial for:
Brand/Project: "${brandName}"
Offering: "${productOrService}"
Target Audience: "${targetAudience}"
Creative Tone: "${adTone}"
Call to Action: "${callToAction}"

Strict Advertising Standards:
1. No fake celebrity impersonation or deceptive claims.
2. Family-safe (PG / General Audience) broadcast standards, zero offensive or disparaging language.
3. Clear storytelling arc: Attention Hook -> Authentic Benefit -> Memorable Sonic Tagline -> Call to Action.

Return JSON with:
- campaignTitle: title of the commercial spot
- tagline: memorable slogan
- voiceoverScript: the exact spoken script for the narrator (natural pacing for a ${spotLength} spot)
- sonicDirection: musical bed and sound design cues
- storyboardFrames: array of 3 visual scenes ({ timeRange, visual, audioCue })
- complianceNotes: brief confirmation of PG safety, truth-in-advertising, and no-impersonation compliance.`;

    let parsed: any = {};
    let copyIsPlaceholder = false;
    try {
      if (backend.provider === 'gemini' && ai) {
        const copyResponse = await generateTextWithFallback(ai, adPrompt, {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              campaignTitle: { type: Type.STRING },
              tagline: { type: Type.STRING },
              voiceoverScript: { type: Type.STRING },
              sonicDirection: { type: Type.STRING },
              storyboardFrames: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    timeRange: { type: Type.STRING },
                    visual: { type: Type.STRING },
                    audioCue: { type: Type.STRING },
                  },
                  required: ['timeRange', 'visual', 'audioCue'],
                },
              },
              complianceNotes: { type: Type.STRING },
            },
            required: [
              'campaignTitle',
              'tagline',
              'voiceoverScript',
              'sonicDirection',
              'storyboardFrames',
              'complianceNotes',
            ],
          },
        });
        parsed = JSON.parse(copyResponse.text || '{}');
      } else {
        const raw = await generateBackendText({
          jsonMode: true,
          messages: [{ role: 'user', content: `${adPrompt}\nReturn ONLY valid JSON.` }],
        });
        const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        parsed = JSON.parse(cleaned || '{}');
      }
    } catch (error: unknown) {
      console.warn('Commercial copy generation fallback triggered:', getErrorMessage(error));
      copyIsPlaceholder = true;
      parsed = {
        campaignTitle: `${brandName} Spotlight`,
        tagline: `${brandName} — Crafted for You`,
        voiceoverScript: `Discover ${brandName}. ${productOrService}. Built for ${targetAudience}. ${callToAction}!`,
        sonicDirection: `${adTone} acoustic and synth bed`,
        storyboardFrames: [
          { timeRange: '0:00-0:10', visual: `Opening shot of ${brandName}`, audioCue: 'Upbeat studio chime' },
          { timeRange: '0:10-0:20', visual: `Highlighting ${productOrService}`, audioCue: 'Warm rhythm bed' },
          { timeRange: '0:20-0:30', visual: `${callToAction} title card`, audioCue: 'Resolved sonic logo' },
        ],
        complianceNotes: 'PG Family-Safe Broadcast Verified.',
      };
    }

    let audioBase64: string | null = null;
    let mimeType = 'audio/wav';
    const ttsModels = Array.from(
      new Set([process.env.TTS_MODEL, MODELS.TTS_DEFAULT, ...MODELS.TTS_FALLBACKS].filter(Boolean) as string[])
    );

    if (ai) {
      for (const ttsModel of ttsModels) {
        try {
          const ttsResponse = await ai.models.generateContent({
            model: ttsModel,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: parsed.voiceoverScript || `${brandName}. ${productOrService}. ${callToAction}`,
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceName || 'Fenrir' },
                },
              },
            },
          });
          const inline = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (inline?.data) {
            audioBase64 = inline.data;
            mimeType = inline.mimeType || 'audio/wav';
            break;
          }
        } catch (ttsErr: unknown) {
          console.warn(`Commercial TTS (${ttsModel}) unavailable or quota reached (${getErrorMessage(ttsErr)}), trying next...`);
        }
      }
    }

    const voiceIsPlaceholder = !audioBase64;
    if (!audioBase64) {
      const wavBlob = makeGenreSample('Pop Band', 0);
      audioBase64 = Buffer.from(await wavBlob.arrayBuffer()).toString('base64');
      mimeType = 'audio/wav';
    }
    const fallback: GenerationFallback | undefined =
      voiceIsPlaceholder || copyIsPlaceholder
        ? { audio: voiceIsPlaceholder, text: copyIsPlaceholder, reason: fallbackReason() }
        : undefined;

    res.json({
      ...parsed,
      audioBase64,
      mimeType,
      ...(fallback ? { fallback } : {}),
    });
  } catch (error: unknown) {
    console.warn('Commercial synthesis fallback triggered:', getErrorMessage(error));
    const wavBlob = makeGenreSample('Pop Band', 0);
    const audioBase64 = Buffer.from(await wavBlob.arrayBuffer()).toString('base64');
    res.json({
      campaignTitle: `${brandName} Broadcast Spot`,
      tagline: `${brandName} — Crafted for You`,
      voiceoverScript: `${brandName}: ${productOrService}. ${callToAction}!`,
      sonicDirection: `${adTone} studio bed`,
      storyboardFrames: [],
      complianceNotes: 'PG Broadcast Verified',
      audioBase64,
      mimeType: 'audio/wav',
      fallback: { audio: true, text: true, reason: fallbackReason() } satisfies GenerationFallback,
    });
  }
});

// Unified JSON error boundary for all API and feed routes (prevents HTML stack trace leaks on malformed JSON or oversized bodies).
app.use(['/api', '/feeds'], catalogErrorHandler);

async function startServer() {
  const distPath = path.join(process.cwd(), 'dist');
  let vite: ViteDevServer | undefined;
  if (process.env.NODE_ENV !== 'production') {
    // Vite is a development dependency: it is not installed in the production image, so it is
    // loaded only here. Pages are served by our own routes in both modes (appType: 'custom').
    const { createServer: createViteServer } = await import('vite');
    vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'custom',
    });
  }

  // Pages: landing, pricing, legal, the studio and showcase apps, and /s/:id share pages.
  const renderer = createPageRenderer({ root: process.cwd(), distDir: distPath, vite });
  app.use(createSiteRouter({ renderer, getContext: catalog.getContext }));

  if (vite) {
    app.use(vite.middlewares);
  } else {
    // `index: false`: "/" is rendered by the site router, never served as a raw template.
    app.use(express.static(distPath, { index: false }));
  }
  app.use(createNotFoundHandler(renderer));

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Signals Podcast and Music Creator server listening on 0.0.0.0:${PORT} (${process.env.NODE_ENV || 'development'} mode)`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}. Shutting down Signals Podcast and Music Creator gracefully...`);
    server.close(() => {
      console.log('HTTP server closed.');
      process.exit(0);
    });
    setTimeout(() => {
      console.error('Forced termination after shutdown timeout.');
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer();
