/** LRCLIB: a free, open lyrics library with timed lyrics. https://lrclib.net/docs */
export interface FoundLyrics {
  id: number
  trackName: string
  artistName: string
  albumName: string | null
  /** Seconds, of the original recording. */
  duration: number | null
  syncedLyrics: string | null
  plainLyrics: string | null
}

export async function searchLyrics(title: string, artist: string, durationMs: number, signal?: AbortSignal): Promise<FoundLyrics[]> {
  const query = new URLSearchParams({ track_name: title, ...(artist && { artist_name: artist }) })
  const res = await fetch(`https://lrclib.net/api/search?${query}`, { signal })
  if (!res.ok) throw new Error(`Lyrics search answered ${res.status}`)
  return rank(await res.json(), durationMs)
}

/** Timed lyrics first, then whichever recording is closest in length to the user's file. */
export function rank(found: FoundLyrics[], durationMs: number): FoundLyrics[] {
  const away = (f: FoundLyrics) => (f.duration ? Math.abs(f.duration * 1000 - durationMs) : 1e9)
  return found
    .filter((f) => f.syncedLyrics || f.plainLyrics)
    .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || away(a) - away(b))
    .slice(0, 8)
}

/** "Olivia Rodrigo - drivers license (Karaoke Version).mp3" */
export function guessFromFileName(name: string): { title: string; artist: string } {
  const clean = name
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/[([][^)\]]*(karaoke|instrumental|backing|version|official|audio|lyrics?|made famous)[^)\]]*[)\]]/gi, '')
    .replace(/\b(karaoke|instrumental|backing track)( version)?\b/gi, '')
    .replace(/^\d{1,2}[ .-]+(?=\D)/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s-]+$/, '')
    .trim()
  const parts = clean.split(/ [-–—] /)
  return parts.length > 1 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { artist: '', title: clean }
}
