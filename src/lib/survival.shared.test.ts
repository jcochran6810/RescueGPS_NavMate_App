import { describe, expect, it } from 'vitest'
import shared from './survival.shared.json'
import { fToC, survivalEstimate, type JacketCode } from './survival'

/*
 * One person must not have two survival times. These cases were worked out by
 * the command system's own code, not by this app's, and NavMate has to give
 * the same figures. When command changes its table or its life jacket
 * figures, the file is made again and this test says what is different here.
 */
type Case = [number, JacketCode, number, number | null, number | null, number | null, number | null, string]
const limit = (n: number) => (Number.isFinite(n) ? n : null)

describe('the same figures as the command system', () => {
  it.each(shared.cases as Case[])('%d °F, life jacket %s, %d min in the water', (...c) => {
    const [waterF, jacket, elapsedMinutes, ...expected] = c
    const e = survivalEstimate({ waterTempC: fToC(waterF), elapsedMinutes, jacket })
    expect([limit(e.survivalMin), limit(e.survivalMax), limit(e.functionalMin), limit(e.functionalMax), e.window]).toEqual(expected)
  })
})
