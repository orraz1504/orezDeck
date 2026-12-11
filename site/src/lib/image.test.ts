import { describe, expect, it } from 'vitest'
import { dataUrlBytes, fitWidth } from './image'

describe('image helpers', () => {
  it('never upscales and caps width at 1400 keeping the aspect ratio', () => {
    expect(fitWidth(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitWidth(2800, 2100)).toEqual({ width: 1400, height: 1050 })
  })
  it('measures the bytes inside a base64 data URL', () => {
    expect(dataUrlBytes('data:image/webp;base64,' + 'A'.repeat(400))).toBe(300)
  })
})

import { checkImageFile } from './image'
describe('image file checks', () => {
  it('accepts raster formats only', () => {
    expect(checkImageFile({ type: 'image/png', size: 1000 })).toBeNull()
    expect(checkImageFile({ type: 'image/svg+xml', size: 1000 })).toMatch(/PNG/)
    expect(checkImageFile({ type: 'image/heic', size: 1000 })).toMatch(/PNG/)
  })
  it('refuses files over 20MB', () => {
    expect(checkImageFile({ type: 'image/jpeg', size: 21 * 1024 * 1024 })).toMatch(/20MB/)
  })
})

import { CHUNK_CHARS, joinChunks, MAX_HIRES_CHUNKS, splitChunks } from './image'
describe('zoom copy chunks', () => {
  const url = 'data:image/webp;base64,' + 'A'.repeat(2500)
  it('splits a data URL into chunk strings and joins them back', () => {
    const parts = splitChunks(url, 1000)!
    expect(parts).toHaveLength(3)
    expect(parts.every((p) => p.length <= 1000)).toBe(true)
    expect(joinChunks(parts, 3)).toBe(url)
  })
  it('refuses more chunks than the rules allow', () => {
    expect(splitChunks('x'.repeat(CHUNK_CHARS * MAX_HIRES_CHUNKS + 1))).toBeNull()
    expect(splitChunks('x'.repeat(CHUNK_CHARS * MAX_HIRES_CHUNKS))).toHaveLength(MAX_HIRES_CHUNKS)
  })
  it('a missing or tampered chunk gives null (the study copy is used instead)', () => {
    const parts = splitChunks(url, 1000)!
    expect(joinChunks([parts[0], undefined, parts[2]], 3)).toBeNull()
    expect(joinChunks(parts.slice(0, 2), 3)).toBeNull()
    expect(joinChunks(['javascript:', 'alert(1)'], 2)).toBeNull()
  })
})
