import type { Song } from '../shared/song.ts'

/** The whole song at a glance, coloured by who sings. */
export function Timeline({ song, playhead }: { song: Song; playhead: React.Ref<HTMLDivElement> }) {
  const pct = (ms: number) => `${(ms / song.durationMs) * 100}%`
  return (
    <div className="timeline" aria-hidden="true">
      {song.sections.map((s) => (
        <span key={s.id} data-part={s.part} style={{ left: pct(s.startMs), width: pct(s.endMs - s.startMs) }} />
      ))}
      <div className="playhead" ref={playhead} />
    </div>
  )
}
