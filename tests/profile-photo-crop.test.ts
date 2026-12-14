import { expect, test } from 'vitest-runner'
import { constrainPhotoCrop, decodeProfilePhotoFile, photoCropSide } from '../src/profilePhotoCrop'

test('bounds square portrait and landscape crops at the source edges', () => {
  const portrait = { width: 240, height: 360 }
  const landscape = { width: 360, height: 240 }
  expect(photoCropSide(portrait, 100)).toBe(240)
  expect(photoCropSide(landscape, 400)).toBe(60)
  expect(constrainPhotoCrop(portrait, { x: 0, y: 360, zoom: 100 })).toEqual({
    x: 120,
    y: 240,
    zoom: 100,
  })
  expect(constrainPhotoCrop(landscape, { x: 360, y: 0, zoom: 400 })).toEqual({
    x: 330,
    y: 30,
    zoom: 400,
  })
})

test('retains the zoom center when it fits and constrains it when zooming out', () => {
  const photo = { width: 360, height: 240 }
  const centered = constrainPhotoCrop(photo, { x: 220, y: 160, zoom: 200 })
  expect(centered).toEqual({ x: 220, y: 160, zoom: 200 })
  expect(constrainPhotoCrop(photo, { ...centered, zoom: 100 })).toEqual({
    x: 220,
    y: 120,
    zoom: 100,
  })
})

test('rejects unsupported image types and files above the upload limit before decoding', async () => {
  await expect(
    decodeProfilePhotoFile(new File(['image'], 'photo.svg', { type: 'image/svg+xml' })),
  ).rejects.toThrow('Invalid photo file')
  const oversized = new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'photo.png', {
    type: 'image/png',
  })
  await expect(decodeProfilePhotoFile(oversized)).rejects.toThrow('Invalid photo file')
})
