import type { ImageState, MovieNode, NfoState, ShowNode } from '../../core/library/libraryTypes.ts'
import { MATROSKA_EXTENSIONS, MP4_EXTENSIONS } from '../../core/metadata/containers.ts'
import type { NfoStatus } from './components/StatusBadge.tsx'
import { parentIds, searchable } from './planView.ts'
import { episodeSubtitle, fileName, outOfLabel, seasonCountLabel, videoCountLabel } from './runText.ts'
import { moviesTree, seasonId, seasonLabel, showsTree, SPECIALS_SEASON, visibleRows, type TreeNode } from './tree.ts'

export type LibraryFilter = 'all' | 'missing'

/** `version` is one video of a movie that has more of them. */
export type LibraryKind = 'movie' | 'version' | 'show' | 'season' | 'episode'

export interface LibraryNfo {
  status: NfoStatus
  /** What the status means for this file; null for a missing one. */
  note: string | null
  /** Where the nfo is, or belongs. */
  path: string
}

export interface LibraryImage {
  /** The caption of its card. */
  label: string
  /** How a sentence calls it. */
  noun: string
  image: ImageState
}

/** A file the library expects and does not have. */
export interface LibraryMissing {
  kind: 'nfo' | 'image'
  fileName: string
}

/** Everything a row and its detail panel show. */
export interface LibraryInfo {
  kind: LibraryKind
  title: string
  year: number | null
  /** The line under the title in the panel. */
  subtitle: string
  /** Null for a season. */
  nfo: LibraryNfo | null
  imagesPresent: number
  imagesExpected: number
  posterPath: string | null
  plot: string | null
  /** The video's file name; null for a row standing for more videos or a season. */
  file: string | null
  folder: string | null
  images: LibraryImage[]
  /** Everything missing at and under the row. */
  missing: LibraryMissing[]
  /** Whether filling in the missing files writes tags too, which it does for a video with no nfo. */
  writesTags: boolean
  /** Paths of the videos at and under the row, whatever the search shows. */
  videos: string[]
  /** Shows only. */
  seasons: Array<{ label: string; videosText: string }>
}

/** A scanned library; `infos` is keyed by tree node id. */
export interface LibraryView {
  tree: TreeNode[]
  infos: ReadonlyMap<string, LibraryInfo>
}

export interface LibraryTableRow {
  id: string
  kind: LibraryKind
  depth: number
  label: string
  title: string
  year: number | null
  /** Empty for a single video. */
  videosText: string
  /** A search or filter shows only some videos of the row, and a tick selects just those. */
  selectsPart: boolean
  nfo: LibraryNfo | null
  imagesText: string
  posterPath: string | null
  /** The videos a tick on the row selects. */
  leafKeys: string[]
  /** False while a search or filter holds every group open. */
  isExpandable: boolean
  opensPanel: boolean
}

export interface LibraryTableInput {
  query: string
  filter: LibraryFilter
  expanded: ReadonlySet<string>
}

/** An info before the counts that follow from its own files and its children. */
type InfoDraft = Pick<LibraryInfo, 'kind' | 'title'> &
  Partial<Pick<LibraryInfo, 'year' | 'subtitle' | 'posterPath' | 'file' | 'folder' | 'images' | 'seasons'>> & {
    nfo?: { state: NfoState; path: string }
    videos?: string[]
    children?: LibraryInfo[]
  }

const FOLDER_ART: Record<string, { label: string; noun: string }> = {
  'poster.jpg': { label: 'Plagát', noun: 'plagát' },
  'fanart.jpg': { label: 'Pozadie', noun: 'pozadie' },
  'folder.jpg': { label: 'Obrázok priečinka', noun: 'obrázok priečinka' },
}

export function moviesView(nodes: readonly MovieNode[]): LibraryView {
  const infos = new Map<string, LibraryInfo>()
  for (const movie of nodes) {
    const [main, ...more] = movie.videos
    const whole = {
      title: movie.name,
      year: movie.year,
      subtitle: String(movie.year ?? ''),
      folder: movie.directory,
    }
    const own = {
      ...whole,
      kind: 'movie' as const,
      posterPath: presentPoster(movie.images),
      // a folder with no main video gets nothing written, so it lacks nothing
      images: movie.images.filter((image) => main !== undefined || image.present).map(folderImage),
      nfo: main && { state: main.nfo, path: main.nfoPath },
    }
    if (main !== undefined && more.length === 0) {
      infos.set(main.path, info({ ...own, file: fileName(main.path), videos: [main.path] }))
      continue
    }
    const versions = movie.videos.map((video) => {
      const version = info({
        ...whole,
        kind: 'version',
        subtitle: fileName(video.path),
        nfo: { state: video.nfo, path: video.nfoPath },
        file: fileName(video.path),
        videos: [video.path],
      })
      infos.set(video.path, version)
      return version
    })
    infos.set(movie.id, info({ ...own, children: versions }))
  }
  return { tree: moviesTree(nodes), infos }
}

export function showsView(nodes: readonly ShowNode[]): LibraryView {
  const infos = new Map<string, LibraryInfo>()
  for (const show of nodes) {
    const seasonImages: LibraryImage[] = []
    const seasons = show.seasons.map((season) => {
      const episodes = season.episodes.map((episode) => {
        const file = fileName(episode.videoPath)
        const row = info({
          kind: 'episode',
          title: episode.label,
          subtitle: episodeSubtitle({ episode: { ...episode, show: show.name }, folder: '' }),
          nfo: { state: episode.nfo, path: episode.nfoPath },
          posterPath: episode.thumb.present ? episode.thumb.path : null,
          file,
          folder: episode.videoPath.slice(0, -file.length - 1),
          images: [{ label: 'Náhľad epizódy', noun: 'náhľad epizódy', image: episode.thumb }],
          videos: [episode.videoPath],
        })
        infos.set(episode.videoPath, row)
        return row
      })
      const label = seasonLabel(season.season)
      const noun = season.season === SPECIALS_SEASON ? 'plagát špeciálov' : `plagát série ${season.season}`
      const posters = season.plexPoster === null ? [season.poster] : [season.poster, season.plexPoster]
      const images = posters.map((image) => ({ label, noun, image }))
      seasonImages.push(...images)
      const row = info({ kind: 'season', title: label, images, children: episodes })
      infos.set(seasonId(show.id, season.season), row)
      return row
    })
    const showImages = show.images.map((image) =>
      isPoster(image) ? { label: 'Plagát seriálu', noun: 'plagát', image } : folderImage(image),
    )
    const own = info({
      kind: 'show',
      title: show.name,
      year: show.year,
      subtitle: [show.year, seasonCountLabel(show.seasons.length)].filter((part) => part !== null).join(', '),
      nfo: { state: show.nfo, path: show.nfoPath },
      posterPath: presentPoster(show.images),
      folder: show.directory,
      images: showImages,
      seasons: seasons.map((season) => ({ label: season.title, videosText: videoCountLabel(season.videos.length) })),
      children: seasons,
    })
    // the season posters show with the show's images but count on the season rows
    infos.set(show.id, { ...own, images: [...own.images, ...seasonImages] })
  }
  return { tree: showsTree(nodes), infos }
}

export function libraryTable(view: LibraryView, { query, filter, expanded }: LibraryTableInput): LibraryTableRow[] {
  const needle = searchable(query.trim())
  const narrow = (nodes: readonly TreeNode[], above: readonly string[]): TreeNode[] =>
    nodes.flatMap((node) => {
      const row = view.infos.get(node.id)!
      if (filter === 'missing' && row.missing.length === 0) return []
      const texts = [...above, node.label, row.file ?? '']
      const children = narrow(node.children, texts)
      if (children.length > 0) return [{ ...node, children, leafKeys: children.flatMap((child) => child.leafKeys) }]
      // a row kept for its own sake still selects all of its videos
      return texts.some((text) => searchable(text).includes(needle)) ? [{ ...node, children }] : []
    })
  const shown = narrow(view.tree, [])
  const isNarrowed = filter !== 'all' || needle !== ''
  return visibleRows(shown, isNarrowed ? parentIds(shown) : expanded).map(({ node, depth }) => {
    const row = view.infos.get(node.id)!
    const isGroup = row.kind === 'season' || row.kind === 'show' || node.children.length > 0
    const selectsPart = node.leafKeys.length < row.videos.length
    const videosText = selectsPart ? outOfLabel(node.leafKeys.length, row.videos.length, 'video') : videoCountLabel(row.videos.length)
    return {
      id: node.id,
      kind: row.kind,
      depth,
      label: node.label,
      title: row.title,
      year: row.year,
      videosText: depth === 0 || isGroup ? videosText : '',
      selectsPart,
      nfo: row.nfo,
      imagesText: row.kind === 'version' || row.imagesExpected === 0 ? '' : `${row.imagesPresent}/${row.imagesExpected}`,
      posterPath: depth === 0 ? row.posterPath : null,
      leafKeys: node.leafKeys,
      isExpandable: !isNarrowed && node.children.length > 0,
      opensPanel: row.kind !== 'season',
    }
  })
}

/** The filters over the table, each with its number of titles. */
export function libraryFilters(view: LibraryView): Array<{ id: LibraryFilter; label: string; count: number }> {
  const missing = view.tree.filter((node) => view.infos.get(node.id)!.missing.length > 0).length
  return [
    { id: 'all', label: 'Všetky', count: view.tree.length },
    { id: 'missing', label: 'Niečo chýba', count: missing },
  ]
}

/** The selection after a new scan: videos that are gone drop out. */
export function keepSelection(view: LibraryView, selected: ReadonlySet<string>): Set<string> {
  return new Set(view.tree.flatMap((node) => node.leafKeys).filter((key) => selected.has(key)))
}

function info({ nfo, children = [], images = [], videos, ...draft }: InfoDraft): LibraryInfo {
  // the nfo of a movie with more videos is its first video's, which that video's row counts
  const hasOwnNfo = draft.kind !== 'movie' || children.length === 0
  const missing: LibraryMissing[] = [
    ...(hasOwnNfo && nfo?.state.kind === 'missing' ? [{ kind: 'nfo' as const, fileName: fileName(nfo.path) }] : []),
    ...images.filter(({ image }) => !image.present).map(({ image }) => ({ kind: 'image' as const, fileName: image.fileName })),
  ]
  return {
    year: null,
    subtitle: '',
    posterPath: null,
    file: null,
    folder: null,
    seasons: [],
    ...draft,
    nfo: nfo === undefined ? null : libraryNfo(nfo.state, nfo.path),
    plot: nfo?.state.kind === 'read' ? nfo.state.plot : null,
    images,
    imagesPresent: images.filter(({ image }) => image.present).length,
    imagesExpected: images.length,
    missing: [...missing, ...children.flatMap((child) => child.missing)],
    writesTags: (hasWritableTags(draft.file ?? '') && nfo?.state.kind === 'missing') || children.some((child) => child.writesTags),
    videos: videos ?? children.flatMap((child) => child.videos),
  }
}

function libraryNfo(state: NfoState, path: string): LibraryNfo {
  switch (state.kind) {
    case 'missing':
      return { status: 'nfoMissing', note: null, path }
    case 'unreadable':
      return { status: 'nfoUnreadable', note: state.reason, path }
    case 'read':
      return state.own
        ? { status: 'nfoOwn', note: 'Vytvoril ho plexmo.', path }
        : { status: 'nfoForeign', note: 'NFO nevytvoril tento program, Pregenerovať ho prepíše so zálohou.', path }
  }
}

function folderImage(image: ImageState): LibraryImage {
  const known = FOLDER_ART[image.fileName.toLowerCase()]
  return { ...(known ?? { label: image.fileName, noun: 'obrázok' }), image }
}

function presentPoster(images: readonly ImageState[]): string | null {
  return images.find((image) => image.present && isPoster(image))?.path ?? null
}

function hasWritableTags(file: string): boolean {
  const extension = file.slice(file.lastIndexOf('.')).toLowerCase()
  return MATROSKA_EXTENSIONS.has(extension) || MP4_EXTENSIONS.has(extension)
}

function isPoster({ fileName }: ImageState): boolean {
  return /^poster\./i.test(fileName)
}
