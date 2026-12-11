/**
 * YouTube & YouTube Music support for Guilty Tracker (zero API key required).
 * - Parses standard YouTube, youtu.be, YouTube Music, and Shorts links into an 11-char video ID.
 * - Fetches real title, channel, and thumbnail via CORS-friendly oEmbed (noembed.com + YouTube oEmbed + local proxy).
 * - Cleans "Artist - Song Title (Official Video)" into crisp title & artist fields.
 * - Generates privacy-enhanced YouTube embed URLs with autoplay support.
 */

export function parseYouTubeVideoId(raw) {
  const str = String(raw || "").trim();
  if (!str) return null;

  // Match youtube.com/watch?v=..., music.youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/..., youtube.com/embed/...
  const patterns = [
    /(?:youtube\.com|music\.youtube\.com)\/watch\?[^#\s]*v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
    /(?:youtube\.com|music\.youtube\.com)\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/,
  ];

  for (const re of patterns) {
    const m = str.match(re);
    if (m) return m[1];
  }
  return null;
}

export function buildYouTubeWatchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

export function buildYouTubeEmbedUrl(videoId, { autoplay = true } = {}) {
  if (!videoId) return "";
  const params = new URLSearchParams({
    autoplay: autoplay ? "1" : "0",
    rel: "0",
    modestbranding: "1",
    playsinline: "1",
  });
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

export function buildYouTubeSearchUrl(slip) {
  const q = encodeURIComponent(`${slip.title || ""} ${slip.artist || ""}`.trim());
  return `https://www.youtube.com/results?search_query=${q}`;
}

function cleanVideoTitle(raw) {
  return String(raw || "")
    .replace(/\s*[\(\[]\s*(official\s*(music\s*)?video|official\s*audio|official\s*lyric\s*video|lyric\s*video|lyrics|hd|4k|hq|visualizer|audio|remastered(\s*\d{4})?)\s*[\)\]]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitYouTubeTitleArtist(rawTitle, channelName) {
  const cleaned = cleanVideoTitle(rawTitle);
  const cleanChannel = String(channelName || "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/VEVO$/i, "")
    .trim();

  // Common music video pattern: "Artist - Song Title"
  const sepMatch = cleaned.match(/^(.+?)\s[-–—|]\s(.+)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    if (left.length > 0 && right.length > 0 && left.length <= 60) {
      return { artist: left, title: right };
    }
  }

  return {
    title: cleaned || "YouTube Track",
    artist: cleanChannel || "YouTube",
  };
}

export async function lookupYouTubeTrack(videoId) {
  const watchUrl = buildYouTubeWatchUrl(videoId);
  const fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let meta = null;

  // 1) Try noembed.com (direct browser CORS, works on Vercel / GitHub Pages with zero backend!)
  try {
    const resp = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(watchUrl)}`);
    if (resp.ok) {
      const json = await resp.json();
      if (json && json.title && !json.error) {
        meta = {
          title: json.title,
          author: json.author_name || "",
          thumbnail: json.thumbnail_url || fallbackThumb,
        };
      }
    }
  } catch {
    // Try next fallback
  }

  // 2) Try local server.py proxy if running locally
  if (!meta) {
    try {
      const resp = await fetch(`./api/youtube-oembed?url=${encodeURIComponent(watchUrl)}`);
      if (resp.ok) {
        const json = await resp.json();
        if (json && json.ok && json.title) {
          meta = {
            title: json.title,
            author: json.author || "",
            thumbnail: json.thumbnail || fallbackThumb,
          };
        }
      }
    } catch {
      // Fallback below
    }
  }

  const parsed = meta
    ? splitYouTubeTitleArtist(meta.title, meta.author)
    : { title: "YouTube Track", artist: "Linked from YouTube" };

  return {
    title: parsed.title,
    artist: parsed.artist,
    artwork: meta?.thumbnail || fallbackThumb,
    youtubeId: videoId,
    youtubeUrl: watchUrl,
    releaseYear: null,
    previewUrl: "",
    source: "youtube",
  };
}
