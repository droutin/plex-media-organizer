import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function fixturePath(name: string): string {
  return join(import.meta.dir, name)
}

export function loadJsonFixture(name: string): unknown {
  return JSON.parse(readFileSync(fixturePath(name), 'utf8'))
}
