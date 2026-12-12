/**
 * GenAI Client Service
 *
 * Routes generation either through the server-side proxy (/api/*) using the operator's
 * backend API key, model, and timeout settings, OR directly through a user's browser-connected
 * Local AI (LM Studio / Ollama) or Bring-Your-Own API Key (BYOK) when active.
 */
import { logFunctionCall } from '../utils/logger';
import { createUniqueSongArtworkSvg } from '../../constants';
import { makeGenreSample } from '../utils/creativeAudio';
import {
  generateWithClientConnection,
  getAiConnectionConfig,
  hasActiveClientAi,
} from '../utils/aiProvider';
import type { GenerationFallback } from '../../types';

function parseJsonObjectLoose<T>(raw: string): T | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

async function blobToBase64String(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const parseModelOutput = (text: string): { lyrics: string; metadata: string } => {
  logFunctionCall('parseModelOutput', { textLength: text.length });
  const metaMarkers = /Caption:|Instruments:|Metadata:|Structure:|Description:|Mood:|mosic:|bpm:/i;
  const match = text.search(metaMarkers);
  if (match !== -1) {
    return {
      lyrics: text.substring(0, match).trim(),
      metadata: text.substring(match).trim(),
    };
  }
  return { lyrics: text, metadata: '' };
};

export const generateSongTitle = async (
  musicPrompt: string,
  lyricContext: string
): Promise<string> => {
  logFunctionCall('generateSongTitle', { musicPrompt, lyricContextLength: lyricContext.length });

  if (hasActiveClientAi()) {
    try {
      const prompt = `Based on this music prompt: "${musicPrompt}" and these lyrics: "${lyricContext.substring(0, 500)}", generate a catchy, evocative, short song title (3 words max). Return ONLY the title string, no quotes or extra text.`;
      const title = await generateWithClientConnection({
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 64,
      });
      const cleaned = title.split('\n')[0].trim().replace(/^["']|["']$/g, '');
      if (cleaned) return cleaned;
    } catch (err) {
      console.warn('Client AI title generation failed, falling back to server:', err);
    }
  }

  try {
    const res = await fetch('/api/generate-title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ musicPrompt, lyricContext }),
    });
    if (!res.ok) throw new Error('Title API failed');
    const data = await res.json();
    return data.title || 'Untitled Band Track';
  } catch (err) {
    console.error('Failed to generate title:', err);
    return 'Studio Band Track';
  }
};

export const generateCoverArt = async (
  musicPrompt: string,
  lyricContext: string,
  title?: string,
  motif: 'band' | 'podcast' | 'commercial' | 'halloween' | 'christmas' | 'radio' = 'band',
  genre?: string,
  creatorHandle?: string,
  seed?: string | number
): Promise<string> => {
  logFunctionCall('generateCoverArt', { musicPrompt, lyricContextLength: lyricContext.length, title });
  try {
    const res = await fetch('/api/generate-cover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ musicPrompt, lyricContext, title, genre }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.coverImageUrl) return data.coverImageUrl;
    }
  } catch (imgErr) {
    console.warn('Falling back to unique song vector artwork:', imgErr);
  }
  // Unique song-coinciding vector artwork tailored to title, genre, prompt, and lyrics
  return createUniqueSongArtworkSvg({
    title: title || 'Original Studio Track',
    genre: genre || (motif === 'podcast' ? 'Podcast' : motif === 'commercial' ? 'Broadcast Spot' : 'Studio Band'),
    prompt: musicPrompt,
    lyrics: lyricContext,
    creatorHandle: creatorHandle || '@studio_voyager',
    seed: seed ?? `${title || ''}-${musicPrompt}`,
    motif,
  });
};

export const requestMusicGeneration = async (params: {
  promptText: string;
  isClip: boolean;
  images: { data: string; mimeType: string }[];
}): Promise<{ audioBase64: string; mimeType: string; rawText: string; fallback?: GenerationFallback }> => {
  const clientAiActive = hasActiveClientAi();
  const res = await fetch('/api/generate-music', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Music generation failed');
  }

  // If the server fell back to stock placeholder lyrics and the user connected a Local AI or BYOK model,
  // write real custom lyrics using the user's selected model!
  const isInstrumental = /strictly INSTRUMENTAL/i.test(params.promptText);
  if (clientAiActive && !isInstrumental && data.fallback?.text) {
    try {
      const cfg = getAiConnectionConfig();
      const modelLabel = cfg.selectedModel;
      const lyrics = await generateWithClientConnection({
        messages: [
          {
            role: 'user',
            content: `Write original, uplifting, radio-safe song lyrics for this music brief: "${params.promptText}". Include clear section markers like [Verse 1], [Chorus], [Verse 2], [Bridge]. Return ONLY the lyrics.`,
          },
        ],
      });
      if (lyrics) {
        return {
          ...data,
          rawText: `${lyrics}\n\nMetadata: Lyrics crafted with ${modelLabel}`,
          fallback: data.fallback ? { ...data.fallback, text: false } : undefined,
        };
      }
    } catch (err) {
      console.warn('Client AI lyric generation failed, keeping server output:', err);
    }
  }

  return data;
};

export const requestPodcastGeneration = async (params: {
  showTitle: string;
  episodeTopic: string;
  targetMinutes: number;
  hostAName: string;
  hostAVoice: string;
  hostBName: string;
  hostBVoice: string;
  scheduleDay: string;
  scheduleTime: string;
}) => {
  if (hasActiveClientAi()) {
    try {
      const scriptPrompt = `You are producing a high-energy, positive, family-safe mini-podcast episode for "${params.showTitle}".
Topic: "${params.episodeTopic}"
Target Episode Duration: ${params.targetMinutes} minutes (optional release plan note: ${params.scheduleDay} at ${params.scheduleTime}).
Host 1: ${params.hostAName}
Host 2: ${params.hostBName}
Include a brief transparency note at the outro that this show was crafted with Signals Podcast and Music Creator AI tools.
Return ONLY valid JSON with:
- episodeTitle (string)
- showNotes (string, 2-3 sentences)
- chapters (array of { timestamp, title, summary })
- scriptLines (array of 10-16 { speaker, text } dialogue turns between ${params.hostAName} and ${params.hostBName})`;

      const raw = await generateWithClientConnection({
        jsonMode: true,
        messages: [{ role: 'user', content: scriptPrompt }],
      });
      const parsed = parseJsonObjectLoose<{
        episodeTitle?: string;
        showNotes?: string;
        chapters?: Array<{ timestamp: string; title: string; summary: string }>;
        scriptLines?: Array<{ speaker: string; text: string }>;
      }>(raw);

      if (parsed && Array.isArray(parsed.scriptLines) && parsed.scriptLines.length > 0) {
        const audioBase64 = await blobToBase64String(makeGenreSample('Jazz', 0));
        return {
          episodeTitle: parsed.episodeTitle || `${params.showTitle}: ${params.episodeTopic}`,
          showNotes: parsed.showNotes || `Conversation between ${params.hostAName} and ${params.hostBName}.`,
          chapters: Array.isArray(parsed.chapters) ? parsed.chapters : [],
          scriptLines: parsed.scriptLines,
          audioBase64,
          mimeType: 'audio/wav',
          fallback: { audio: true, text: false, reason: 'not_configured' as const },
        };
      }
    } catch (err) {
      console.warn('Client AI podcast script failed, falling back to server:', err);
    }
  }

  const res = await fetch('/api/generate-podcast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Podcast generation failed');
  }
  return data;
};

export const requestCommercialGeneration = async (params: {
  brandName: string;
  productOrService: string;
  targetAudience: string;
  adTone: string;
  callToAction: string;
  spotLength: '30s' | '60s';
  voiceName: string;
}) => {
  if (hasActiveClientAi()) {
    try {
      const adPrompt = `You are a radio & broadcast advertising creative director.
Craft an authentic, family-safe (PG) ${params.spotLength} radio & audio commercial for:
Brand/Project: "${params.brandName}"
Offering: "${params.productOrService}"
Target Audience: "${params.targetAudience}"
Creative Tone: "${params.adTone}"
Call to Action: "${params.callToAction}"
Return ONLY valid JSON with:
- campaignTitle (string)
- tagline (string)
- voiceoverScript (string)
- sonicDirection (string)
- storyboardFrames (array of 3 objects with { timeRange, visual, audioCue })
- complianceNotes (string)`;

      const raw = await generateWithClientConnection({
        jsonMode: true,
        messages: [{ role: 'user', content: adPrompt }],
      });
      const parsed = parseJsonObjectLoose<{
        campaignTitle?: string;
        tagline?: string;
        voiceoverScript?: string;
        sonicDirection?: string;
        storyboardFrames?: Array<{ timeRange: string; visual: string; audioCue: string }>;
        complianceNotes?: string;
      }>(raw);

      if (parsed && parsed.voiceoverScript) {
        const audioBase64 = await blobToBase64String(makeGenreSample('Pop Band', 0));
        return {
          campaignTitle: parsed.campaignTitle || `${params.brandName} Spotlight`,
          tagline: parsed.tagline || `${params.brandName} — Crafted for You`,
          voiceoverScript: parsed.voiceoverScript,
          sonicDirection: parsed.sonicDirection || `${params.adTone} studio bed`,
          storyboardFrames: Array.isArray(parsed.storyboardFrames) ? parsed.storyboardFrames : [],
          complianceNotes: parsed.complianceNotes || 'PG Family-Safe Broadcast Verified.',
          audioBase64,
          mimeType: 'audio/wav',
          fallback: { audio: true, text: false, reason: 'not_configured' as const },
        };
      }
    } catch (err) {
      console.warn('Client AI commercial copy failed, falling back to server:', err);
    }
  }

  const res = await fetch('/api/generate-commercial', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Commercial generation failed');
  }
  return data;
};
