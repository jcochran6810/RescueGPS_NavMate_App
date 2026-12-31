import { describe, expect, it, vi } from 'vitest'
import { landAt } from './landCheck'

const square = (w: number, s: number, e: number, n: number) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] })
const LAYERS = { layers: [{ id: 1, name: 'Land_Area', geometryType: 'esriGeometryPolygon' }, { id: 2, name: 'Depth_Area', geometryType: 'esriGeometryPolygon' }] }

/** A chart that has these shapes at the finest scale, and nothing at the others. */
const chart = (land: object[], water: object[]) =>
  vi.fn(async (url: string) => {
    if (/layers\?f=json/.test(url)) return LAYERS
    const shapes = /\/1\/query/.test(url) ? land : /\/2\/query/.test(url) ? water : []
    return { type: 'FeatureCollection', features: shapes.map((geometry) => ({ type: 'Feature', properties: {}, geometry })) }
  }) as never

const here = { lat: 29.3, lon: -94.8 }
const round = square(-94.81, 29.29, -94.79, 29.31)

describe('is the place on land?', () => {
  it('land where the chart draws land, water where it draws water', async () => {
    expect(await landAt(here, chart([round], []))).toBe(true)
    expect(await landAt(here, chart([], [round]))).toBe(false)
  })
  it('a pond in the land is not land', async () => {
    const pond = { type: 'Polygon', coordinates: [round.coordinates[0], square(-94.801, 29.299, -94.799, 29.301).coordinates[0]] }
    expect(await landAt(here, chart([pond], [round]))).toBe(false)
  })
  it('nothing drawn, both drawn, no signal or too slow: not known, and nothing is asked', async () => {
    expect(await landAt(here, chart([], []))).toBeNull()
    expect(await landAt(here, chart([round], [round]))).toBeNull()
    expect(await landAt(here, (async () => { throw new Error('offline') }) as never)).toBeNull()
    expect(await landAt(here, (() => new Promise(() => {})) as never, 20)).toBeNull()
  })
})
