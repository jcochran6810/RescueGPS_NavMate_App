import { describe, expect, it } from 'vitest'
import { formatPosition } from './coords'
import { positionWords } from './sos'

describe('where an SOS is', () => {
  const p = { lat: 29.305, lon: -94.75, accuracyM: 8, at: '2026-12-28T12:00:00Z' }
  it('is sent in decimal degrees and metres, and shown the way the crew reads positions', () => {
    expect(positionWords(p, p.at)).toBe('29.30500, -94.75000 (within 8 m)')
    // By hand: 0.305 degrees is 18.3 minutes, 0.75 is 45.
    expect(positionWords(p, p.at, { position: (x) => formatPosition(x.lat, x.lon, 'ddm'), accuracy: () => '±26 ft' })).toBe(
      "29° 18.300' N  94° 45.000' W (±26 ft)",
    )
  })
})
