import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
const phone = vi.hoisted(() => ({
  native: true,
  plugin: true,
  choose: vi.fn(),
  write: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => phone.native, isPluginAvailable: () => phone.plugin },
  registerPlugin: () => phone,
}))

import { useToast } from '@/store/useToast'
import { saveFile } from './saveFile'

const said = () => useToast.getState()
const save = () => saveFile('track.gpx', '<gpx>29° 10\'</gpx>', 'application/gpx+xml; charset=utf-8', 'Track exported')

beforeEach(() => {
  phone.native = true
  phone.plugin = true
  phone.choose.mockReset().mockResolvedValue({ chosen: true })
  phone.write.mockReset().mockResolvedValue(undefined)
})

describe('a file inside the Android app', () => {
  it('"exported" is said only once the phone has written it', async () => {
    let written = () => {}
    phone.write.mockReturnValue(new Promise<void>((r) => (written = r)))
    const before = said().message
    const done = save()
    await vi.waitFor(() => expect(phone.write).toHaveBeenCalledWith({ text: '<gpx>29° 10\'</gpx>' }))
    expect(phone.choose).toHaveBeenCalledWith({ name: 'track.gpx', mime: 'application/gpx+xml' })
    expect(said().message).toBe(before)
    written()
    expect(await done).toBe(true)
    expect(said()).toMatchObject({ message: 'Track exported', tone: 'success' })
  })

  it('a picture goes as the bytes it is', async () => {
    expect(await saveFile('photo.jpg', { base64: '/9j/4A==' }, 'image/jpeg', 'Photo saved')).toBe(true)
    expect(phone.choose).toHaveBeenCalledWith({ name: 'photo.jpg', mime: 'image/jpeg' })
    expect(phone.write).toHaveBeenCalledWith({ base64: '/9j/4A==' })
  })

  it('turned away from, or failed: says it was not saved', async () => {
    phone.choose.mockResolvedValue({ chosen: false })
    expect(await save()).toBe(false)
    expect(phone.write).not.toHaveBeenCalled()
    expect(said().message).toBe('Not saved')
    phone.choose.mockResolvedValue({ chosen: true })
    phone.write.mockRejectedValue(new Error('The file could not be written: no space'))
    expect(await save()).toBe(false)
    expect(said()).toMatchObject({ message: 'Not saved. The file could not be written: no space', tone: 'error' })
  })

  it('an app without the save screen says so', async () => {
    phone.plugin = false
    expect(await save()).toBe(false)
    expect(phone.choose).not.toHaveBeenCalled()
    expect(said()).toMatchObject({ tone: 'error', message: expect.stringContaining('cannot save files') })
  })
})

it('in a browser it is a download, as before', async () => {
  phone.native = false
  const a = { click: vi.fn(), remove: vi.fn(), href: '', download: '' }
  vi.stubGlobal('document', { createElement: () => a, body: { appendChild: vi.fn() } })
  expect(await save()).toBe(true)
  expect(a).toMatchObject({ download: 'track.gpx', href: expect.stringMatching(/^blob:/) })
  expect(a.click).toHaveBeenCalledOnce()
  vi.unstubAllGlobals()
})
