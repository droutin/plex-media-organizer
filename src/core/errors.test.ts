import { describe, expect, test } from 'bun:test'
import { errorMessage, errorMessages } from './errors.ts'

describe('errorMessage', () => {
  test('reads the message of an Error', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
  })

  test('stringifies a thrown non-Error', () => {
    expect(errorMessage('plain')).toBe('plain')
    expect(errorMessage(null)).toBe('null')
  })
})

describe('errorMessages', () => {
  test('lists the outer message and then the inner errors of an AggregateError', () => {
    expect(errorMessages(new AggregateError([new Error('a'), 'b'], 'outer'))).toEqual(['outer', 'a', 'b'])
  })

  test('wraps a plain error in a one-item list', () => {
    expect(errorMessages(new Error('solo'))).toEqual(['solo'])
  })
})
