import type { ImageState, MovieNode, NfoState, ShowNode } from '../../core/library/libraryTypes.ts'
import { moviesTree, seasonId, showsTree, type TreeNode } from './tree.ts'

/** What a library row shows besides its label: the local nfo and images, and the plot read from the nfo. */
export interface LibraryRowInfo {
  title: string
  /** Null for a row that has no nfo of its own (a season). */
  nfo: NfoState | null
  imagesText: string
  posterPath: string | null
  plot: string | null
}

/** A scanned library as the tree table shows it; `infos` is keyed by tree node id. */
export interface LibraryView {
  tree: TreeNode[]
  infos: ReadonlyMap<string, LibraryRowInfo>
}

export interface NfoChip {
  text: 'vlastné' | 'cudzie' | 'chýba' | 'nečitateľné'
  tone: 'green' | 'amber' | 'gray' | 'red'
  reason: string | null
}

const THUMB_PRESENT = '✓'
const THUMB_MISSING = '✗'

export function nfoChip(nfo: NfoState): NfoChip {
  switch (nfo.kind) {
    case 'missing':
      return { text: 'chýba', tone: 'gray', reason: null }
    case 'unreadable':
      return { text: 'nečitateľné', tone: 'red', reason: nfo.reason }
    case 'read':
      return nfo.own
        ? { text: 'vlastné', tone: 'green', reason: null }
        : { text: 'cudzie', tone: 'amber', reason: 'NFO nevytvoril tento program, Pregenerovať ho prepíše so zálohou.' }
  }
}

/** Present over expected folder images, like `2/3`. */
export function imagesCountText(images: readonly ImageState[]): string {
  return `${images.filter((image) => image.present).length}/${images.length}`
}

export function showsView(nodes: readonly ShowNode[]): LibraryView {
  const infos = new Map<string, LibraryRowInfo>()
  for (const show of nodes) {
    infos.set(show.id, {
      title: nameWithYear(show),
      nfo: show.nfo,
      imagesText: imagesCountText(show.images),
      posterPath: presentPoster(show.images),
      plot: plotOf(show.nfo),
    })
    for (const season of show.seasons) {
      infos.set(seasonId(show.id, season.season), {
        title: `${nameWithYear(show)}, séria ${season.season}`,
        nfo: null,
        imagesText: imagesCountText(season.plexPoster === null ? [season.poster] : [season.poster, season.plexPoster]),
        posterPath: null,
        plot: null,
      })
      for (const episode of season.episodes) {
        infos.set(episode.videoPath, {
          title: episode.label,
          nfo: episode.nfo,
          imagesText: episode.thumb.present ? THUMB_PRESENT : THUMB_MISSING,
          posterPath: null,
          plot: plotOf(episode.nfo),
        })
      }
    }
  }
  return { tree: showsTree(nodes), infos }
}

export function moviesView(nodes: readonly MovieNode[]): LibraryView {
  const infos = new Map<string, LibraryRowInfo>()
  for (const movie of nodes) {
    const [main, ...more] = movie.videos
    const mainNfo: NfoState = main?.nfo ?? { kind: 'missing' }
    const whole: LibraryRowInfo = {
      title: nameWithYear(movie),
      nfo: mainNfo,
      imagesText: imagesCountText(movie.images),
      posterPath: presentPoster(movie.images),
      plot: plotOf(mainNfo),
    }
    if (main !== undefined && more.length === 0) {
      infos.set(main.path, whole)
      continue
    }
    infos.set(movie.id, whole)
    for (const video of movie.videos) {
      infos.set(video.path, { title: nameWithYear(movie), nfo: video.nfo, imagesText: '', posterPath: null, plot: plotOf(video.nfo) })
    }
  }
  return { tree: moviesTree(nodes), infos }
}

function nameWithYear(node: { name: string; year: number | null }): string {
  return node.year === null ? node.name : `${node.name} (${node.year})`
}

function plotOf(nfo: NfoState): string | null {
  return nfo.kind === 'read' ? nfo.plot : null
}

function presentPoster(images: readonly ImageState[]): string | null {
  return images.find((image) => image.present && /^poster\./i.test(image.fileName))?.path ?? null
}
