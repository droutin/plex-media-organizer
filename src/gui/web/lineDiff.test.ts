import { describe, expect, test } from 'bun:test'
import { lineDiff } from './lineDiff.ts'

describe('lineDiff', () => {
  test('a changed plot line shows as removed + added', () => {
    const before = '<movie>\n<plot>Old plot</plot>\n<year>1999</year>\n</movie>'
    const after = '<movie>\n<plot>New plot</plot>\n<year>1999</year>\n</movie>'

    expect(lineDiff(before, after)).toEqual([
      { kind: 'same', text: '<movie>' },
      { kind: 'removed', text: '<plot>Old plot</plot>' },
      { kind: 'added', text: '<plot>New plot</plot>' },
      { kind: 'same', text: '<year>1999</year>' },
      { kind: 'same', text: '</movie>' },
    ])
  })

  test('identical text is all same', () => {
    expect(lineDiff('a\nb\nc', 'a\nb\nc').map((line) => line.kind)).toEqual(['same', 'same', 'same'])
  })

  test('CRLF and LF compare equal', () => {
    expect(lineDiff('a\r\nb', 'a\nb')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' },
    ])
  })

  test('removed lines of a change come before its added lines', () => {
    expect(lineDiff('p1\np2', 'q1\nq2')).toEqual([
      { kind: 'removed', text: 'p1' },
      { kind: 'removed', text: 'p2' },
      { kind: 'added', text: 'q1' },
      { kind: 'added', text: 'q2' },
    ])
  })
})
