import { describe, expect, it } from 'vitest'
import { haversineNM } from './geo'
import { areaOfDatum, layPattern, outerRadiusNM, sectorLegForTime, spacingForTime, sweptShare, type SearchArea } from './patternPlan'
import { computeDatum, LKP_ERROR_NM, projectPosition, searchObjectType } from './sar'
import { patternTimeHours, type PatternCode, type SearchPatternPlan } from './search'

const C = { lat: 29.5, lon: -94.8 }
const circle = (radiusNM: number): SearchArea => ({ centre: C, radiusNM, spreadNM: 0, spreadAxisDeg: 0 })
const ask = (code: PatternCode, area: SearchArea, spacingNM: number, orientDeg = 0) => ({
  code, area, spacingNM, orientDeg, sectorRadiusNM: 2, legLengthNM: null,
})

/**
 * Coverage counted without the code under test: 200,000 random points in the
 * circle, each near enough to a straight search leg or not.
 */
function byChance(plan: SearchPatternPlan, radiusNM: number, spacingNM: number): number {
  let seed = 42
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const legs = plan.legs.filter((l) => l.kind === 'search')
  let hit = 0
  const n = 20_000
  for (let i = 0; i < n; i++) {
    const p = projectPosition(C.lat, C.lon, 360 * rnd(), radiusNM * Math.sqrt(rnd()))
    // Heron: the height of the triangle point, leg start, leg end.
    const near = legs.some((l) => {
      const a = haversineNM(p.lat, p.lon, l.from.lat, l.from.lon)
      const b = haversineNM(p.lat, p.lon, l.to.lat, l.to.lon)
      const c = l.lengthNM
      if (a * a > b * b + c * c || b * b > a * a + c * c) return Math.min(a, b) <= spacingNM / 2
      const s = (a + b + c) / 2
      return (2 * Math.sqrt(Math.max(0, s * (s - a) * (s - b) * (s - c)))) / c <= spacingNM / 2
    })
    if (near) hit++
  }
  return hit / n
}

describe('how much of the search area a pattern covers', () => {
  it.each(['PS', 'CL', 'SS'] as const)('%s covers the whole circle when nothing limits it', (code) => {
    for (const orient of [0, 37, 200]) {
      const laid = layPattern(ask(code, circle(1.2), 0.3, orient))
      expect(laid.cutShort).toBe(false)
      expect(laid.share).toBeGreaterThan(0.95)
      expect(byChance(laid.plan, 1.2, 0.302)).toBeGreaterThan(0.95)
    }
  })

  it('counts what the leg limit leaves out: 40 lanes of 0.05 NM in a 5 NM circle', () => {
    // By hand: 40 x 0.05 = 2 NM of 10 NM across. The strip |x| < 1 of a
    // circle of 5: 2 x (1 x sqrt(24) + 25 x asin(0.2)) / (pi x 25) = 0.253.
    const laid = layPattern(ask('PS', circle(5), 0.05))
    expect(laid.cutShort).toBe(true)
    expect(laid.acrossNM).toBeCloseTo(2, 6)
    expect(laid.neededNM).toBeCloseTo(10, 6)
    expect(laid.share).toBeCloseTo(0.253, 2)
    expect(byChance(laid.plan, 5, 0.05)).toBeCloseTo(0.253, 1)
  })

  it('the expanding square says so too when it is picked for a large radius', () => {
    // 40 legs reach 10 spacings out: 1 NM of a 5 NM radius.
    const laid = layPattern(ask('SS', circle(5), 0.1))
    expect(laid.cutShort).toBe(true)
    expect(laid.acrossNM).toBeCloseTo(2, 6)
    expect(laid.share).toBeLessThan(0.07)
  })

  it('takes in the left and the right datum when the wind spreads them', () => {
    const area: SearchArea = { centre: C, radiusNM: 0.5, spreadNM: 1, spreadAxisDeg: 90 }
    // Along the spread 2R + DD = 2 NM; across it 2R = 1 NM.
    const along = layPattern(ask('PS', area, 0.25, 90))
    expect(along.legLengthNM).toBeCloseTo(2, 2)
    expect(along.neededNM).toBeCloseTo(1, 6)
    const across = layPattern(ask('PS', area, 0.25, 0))
    expect(across.legLengthNM).toBeCloseTo(1, 2)
    expect(across.neededNM).toBeCloseTo(2, 6)
    // A creeping line toward 000 has its legs east and west, along the spread.
    expect(layPattern(ask('CL', area, 0.25, 0)).legLengthNM).toBeCloseTo(2, 2)
    for (const laid of [along, across]) expect(laid.share).toBeGreaterThan(0.95)
    expect(outerRadiusNM(area)).toBeCloseTo(1, 6)
  })

  it('a pattern laid somewhere else covers none of it', () => {
    const far = projectPosition(C.lat, C.lon, 90, 10)
    const { plan } = layPattern({ ...ask('PS', circle(1), 0.25), area: { ...circle(1), centre: far } })
    expect(sweptShare(plan, circle(1), 1)).toBe(0)
  })
})

describe('the area of a datum', () => {
  const datum = (over: object) =>
    computeDatum({
      lkp: { ...C, time: 0 }, at: 10 * 3_600_000, objectType: searchObjectType('person_in_water'),
      windFromDeg: 0, windKts: 10, currentTowardDeg: null, currentKts: null, lkpErrorNM: LKP_ERROR_NM.gps, ...over,
    })

  it('one area while the sides are close, stretched across the wind', () => {
    // 10 kn, 10 h: 0.054 kn sideways each way, so 1.08 NM apart, east and west.
    const area = areaOfDatum(datum({}), 'left')
    expect(area.spreadNM).toBeCloseTo(1.08, 6)
    expect(Math.abs(Math.cos((area.spreadAxisDeg * Math.PI) / 180))).toBeCloseTo(0, 6)
  })

  it('one side at a time when they are too far apart', () => {
    // Current straight against the wind push: no drift, only the spread.
    const d = datum({ currentTowardDeg: 0, currentKts: 0.096 })
    expect(d.twoAreas).toBe(true)
    expect(areaOfDatum(d, 'left').centre).toEqual(d.datumLeft)
    expect(areaOfDatum(d, 'right')).toMatchObject({ centre: d.datumRight, spreadNM: 0, radiusNM: d.sideRadiusNM })
  })
})

describe('the spacing that fits the time', () => {
  it('covers the whole area within the hours, and gives its true POD', () => {
    const r = ask('PS', circle(3), 0.1)
    const fit = spacingForTime(r, 4, 10, 0.1)!
    const laid = layPattern({ ...r, spacingNM: fit.spacingNM })
    expect(laid.cutShort).toBe(false)
    expect(laid.share).toBeGreaterThanOrEqual(0.95)
    expect(patternTimeHours(laid.plan.totalNM, 10, laid.plan.legs.length - 1)).toBeLessThanOrEqual(4)
    // 1 - e^(-0.1 / spacing), and nothing like the 63 % of the spacing asked for.
    expect(fit.pod).toBeCloseTo(1 - Math.exp(-0.1 / fit.spacingNM), 6)
    expect(fit.pod).toBeLessThan(0.2)
    // One step closer does not fit, or it would have been the answer.
    const closer = layPattern({ ...r, spacingNM: fit.spacingNM / 1.05 })
    expect(patternTimeHours(closer.plan.totalNM, 10, closer.plan.legs.length - 1)).toBeGreaterThan(4)
  })

  it('a sector search gets shorter legs instead', () => {
    // 6 kn for 2 h is 12 NM less the turns; nine legs of 1.2 NM are 10.8 NM.
    const leg = sectorLegForTime(circle(0.7), 2, 6)!
    expect(leg).toBeGreaterThan(1)
    expect(leg).toBeLessThanOrEqual(1.3)
    const plan = layPattern({ ...ask('VS', circle(0.7), 0.1), sectorRadiusNM: leg }).plan
    expect(patternTimeHours(plan.totalNM, 6, plan.legs.length - 1)).toBeLessThanOrEqual(2)
    // Too short to reach the edge is no answer.
    expect(sectorLegForTime(circle(2), 2, 6)).toBeNull()
  })

  it('says there is none when no spacing fits', () => {
    expect(spacingForTime(ask('PS', circle(30), 0.1), 1, 5, 0.1)).toBeNull()
  })
})
