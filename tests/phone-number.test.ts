import { expect, test } from 'vitest-runner'
import { internationalPhone, normalizeSignInPhone, phoneNumber } from '../src/phoneFormat'

test('formats and dials staff phone values conservatively', () => {
  expect(phoneNumber('0912345678')).toEqual({ display: '0912 345 678', href: 'tel:0912345678' })
  expect(phoneNumber('09 12-345-678')).toEqual({ display: '0912 345 678', href: 'tel:0912345678' })
  expect(phoneNumber('0912 345 678')).toEqual({ display: '0912 345 678', href: 'tel:0912345678' })
  expect(phoneNumber('963912345678')).toEqual({
    display: '+963 912 345 678',
    href: 'tel:+963912345678',
  })
  expect(phoneNumber('+963912345678')).toEqual({
    display: '+963 912 345 678',
    href: 'tel:+963912345678',
  })
  expect(phoneNumber('00963 912 345 678')).toEqual({
    display: '+963 912 345 678',
    href: 'tel:+963912345678',
  })
  expect(phoneNumber('(00) 963 912 345 678')).toEqual({
    display: '+963 912 345 678',
    href: 'tel:+963912345678',
  })
  expect(phoneNumber('00901234567890123')).toEqual({
    display: '+901234567890123',
    href: 'tel:+901234567890123',
  })
  expect(phoneNumber('90 555 010 1234')).toEqual({
    display: '+90 555 010 1234',
    href: 'tel:+905550101234',
  })
  expect(phoneNumber('+012345')).toEqual({ display: '+012345', href: null })
  expect(phoneNumber('000123456789')).toEqual({ display: '000123456789', href: null })
  expect(phoneNumber('0111234567')).toEqual({ display: '0111234567', href: 'tel:0111234567' })
  expect(phoneNumber('1234567890')).toEqual({ display: '1234567890', href: 'tel:1234567890' })
  expect(phoneNumber('1234567890123456')).toEqual({ display: '1234567890123456', href: null })
  expect(phoneNumber('1234567')).toEqual({ display: '1234567', href: 'tel:1234567' })
  expect(phoneNumber('')).toEqual({ display: '', href: null })
  expect(phoneNumber('invalid 123')).toEqual({ display: 'invalid 123', href: null })
})

test('preserves written spacing for North American and Turkish numbers', () => {
  expect(phoneNumber('+12025550123')).toEqual({ display: '+12025550123', href: 'tel:+12025550123' })
  expect(phoneNumber('202 555 0123')).toEqual({ display: '202 555 0123', href: 'tel:2025550123' })
  expect(phoneNumber('0090 555 010 1234')).toEqual({
    display: '+905550101234',
    href: 'tel:+905550101234',
  })
})

test('same Syrian normalization as the sign-in API with separate contact import', () => {
  expect(normalizeSignInPhone('٠٩١٢ ٣٤٥ ٦٧٨')).toBe('+963912345678')
  expect(normalizeSignInPhone('۰۰۹۶۳ (۹۱۲) ۳۴۵-۶۷۸')).toBe('+963912345678')
  expect(normalizeSignInPhone(' ( +963 912)345-678 ')).toBe('+963912345678')
  expect(normalizeSignInPhone('963912345678')).toBeNull()
  expect(internationalPhone('۹۶۳۹۱۲۳۴۵۶۷۸')).toBe('+963912345678')
  expect(internationalPhone('12 34 56 78')).toBeNull()
  expect(internationalPhone('+963 912 ext. 345')).toBeNull()
})

test('only outer whitespace is trimmed before the phone separators are removed', () => {
  for (const normalize of [normalizeSignInPhone, internationalPhone]) {
    expect(normalize('\t(0912) 345 678\n')).toBe('+963912345678')
    expect(normalize('(\t0912) 345 678')).toBeNull()
    expect(normalize('0912 345 678(\n)')).toBeNull()
    expect(normalize('+963 912 345 678(\u00a0)')).toBeNull()
  }
})
