/** The containers whose tags are written and read; the page imports this too, so it stays free of server code. */
export const MATROSKA_EXTENSIONS: ReadonlySet<string> = new Set(['.mkv'])
export const MP4_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v'])
