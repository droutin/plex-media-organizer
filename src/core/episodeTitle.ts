const EPISODE_TITLE_PATTERN = /S\d{1,2}E\d{1,3}(?:-?E\d{1,3})?\s+-\s+(.+)$/i

// Plex names an episode `<Show> - S01E02 - <Title>`; without an nfo the title after the code is the best label.
export function episodeTitleFromName(baseName: string): string {
  return EPISODE_TITLE_PATTERN.exec(baseName)?.[1]?.trim() || baseName
}
