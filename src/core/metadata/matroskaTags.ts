import type { ExplorerFields } from './explorerFields.ts'
import type { CastMember, MediaMetadata } from './mediaMetadata.ts'
import { renderXmlElement, XML_DECLARATION, type XmlElement } from './xml.ts'

type MatroskaTargetLevel = 70 | 60 | 50

interface SimpleTag {
  name: string
  value: string
  nested: SimpleTag[]
}

interface TagGroup {
  level: MatroskaTargetLevel
  tags: SimpleTag[]
}

// Icaros shows only the last of repeated tags, so Explorer-visible lists go into one value.
const EXPLORER_LIST_SEPARATOR = '; '

function tag(name: string, value: string | number | null): SimpleTag[] {
  if (value === null) return []
  const text = String(value).trim()
  return text === '' ? [] : [{ name, value: text, nested: [] }]
}

function listTag(name: string, values: string[]): SimpleTag[] {
  return tag(name, values.join(EXPLORER_LIST_SEPARATOR))
}

function eachTag(name: string, values: string[]): SimpleTag[] {
  return values.flatMap((value) => tag(name, value))
}

function originalTitleTag(title: string, originalTitle: string): SimpleTag[] {
  return originalTitle === title ? [] : tag('ORIGINAL_TITLE', originalTitle)
}

function actorTags(cast: CastMember[]): SimpleTag[] {
  return cast.flatMap((member) =>
    tag('ACTOR', member.name).map((actor) => ({ ...actor, nested: tag('CHARACTER', member.character) })),
  )
}

function explorerTags(fields: ExplorerFields): SimpleTag[] {
  return [
    ...tag('TITLE', fields.title),
    ...tag('SUBTITLE', fields.subtitle),
    ...tag('COMMENT', fields.comment),
    ...tag('DATE_RELEASED', fields.releaseDate ?? fields.year),
    ...tag('GENRE', fields.genre),
    ...listTag('DIRECTOR', fields.directors),
    ...listTag('WRITTEN_BY', fields.writers),
    ...listTag('PRODUCER', fields.producers),
    ...tag('PUBLISHER', fields.publisher),
    ...listTag('ARTIST', fields.artists),
    ...listTag('COMPOSER', fields.composers),
    ...tag('LAW_RATING', fields.parentalRating),
    ...tag('RATING', fields.ratingStars),
    ...listTag('KEYWORDS', fields.keywords),
    ...tag('URL', fields.authorUrl),
  ]
}

function tagGroups(metadata: MediaMetadata, fields: ExplorerFields): TagGroup[] {
  if (metadata.kind === 'movie') {
    return [
      {
        level: 50,
        tags: [
          ...explorerTags(fields),
          ...originalTitleTag(metadata.title, metadata.originalTitle),
          ...tag('SUMMARY', metadata.overview),
          ...actorTags(metadata.cast),
          ...eachTag('PRODUCTION_STUDIO', metadata.studios),
          ...eachTag('COUNTRY', metadata.countries),
          ...tag('IMDB', metadata.imdbId),
          ...tag('TMDB', `movie/${metadata.tmdbId}`),
        ],
      },
    ]
  }

  const { show } = metadata
  return [
    {
      level: 70,
      tags: [
        ...tag('TITLE', show.title),
        ...originalTitleTag(show.title, show.originalTitle),
        ...tag('DATE_RELEASED', fields.year),
        ...tag('GENRE', fields.genre),
        ...tag('SUMMARY', show.overview),
        ...actorTags(show.cast),
        ...tag('IMDB', show.imdbId),
        ...tag('TMDB', `tv/${show.tmdbId}`),
        ...tag('TVDB2', show.tvdbId === null ? null : `series/${show.tvdbId}`),
        ...tag('LAW_RATING', fields.parentalRating),
        ...tag('PUBLISHER', fields.publisher),
      ],
    },
    { level: 60, tags: tag('PART_NUMBER', metadata.season) },
    {
      level: 50,
      tags: [
        ...explorerTags(fields),
        ...tag('PART_NUMBER', fields.episode),
        ...tag('SUMMARY', fields.comment),
        ...actorTags(metadata.episodes.flatMap((episode) => episode.guestStars)),
      ],
    },
  ]
}

function simpleElement(simple: SimpleTag): XmlElement {
  return {
    name: 'Simple',
    children: [
      { name: 'Name', text: simple.name },
      { name: 'String', text: simple.value },
      ...simple.nested.map(simpleElement),
    ],
  }
}

export function buildMatroskaTagsXml(metadata: MediaMetadata, fields: ExplorerFields): string {
  const tags: XmlElement = {
    name: 'Tags',
    children: tagGroups(metadata, fields).map((group) => ({
      name: 'Tag',
      children: [
        { name: 'Targets', children: [{ name: 'TargetTypeValue', text: String(group.level) }] },
        ...group.tags.map(simpleElement),
      ],
    })),
  }
  return `${XML_DECLARATION}\n${renderXmlElement(tags)}\n`
}
