import {
  internationalPhone as sanadInternationalPhone,
  normalizePhone,
  phoneNumber as sanadPhoneNumber,
} from '@nasooholabi/sanad-core/credentials'

const syrianMobile = { countryCode: '+963', localPrefix: '09', localLength: 10 }

function compactPhone(value: string) {
  return value.trim().replace(/[ ()-]/g, '')
}

export function normalizeSignInPhone(value: string) {
  if (value.trim().length > 40) return null
  const compact = compactPhone(value)
  // The API trims before removing punctuation. Do not let a second trim accept embedded whitespace.
  return compact === compact.trim() ? normalizePhone(compact, syrianMobile) : null
}

export function internationalPhone(value: string) {
  const compact = compactPhone(value)
  // Bare international contact digits were accepted even in long formatted input.
  if (/^[1-9١-٩۱-۹][0-9٠-٩۰-۹]{10,14}$/u.test(compact)) {
    return sanadInternationalPhone(compact, syrianMobile)
  }
  return normalizeSignInPhone(value)
}

export function phoneNumber(value: string) {
  const result = sanadPhoneNumber(value)
  // Keep the user's spacing for these international numbers, as before.
  if (!result.href || !/^tel:\+(?:1|90)\d{10}$/.test(result.href)) return result
  const text = value.trim()
  const display = text.startsWith('+')
    ? text
    : compactPhone(text).startsWith('00')
      ? result.href.slice(4)
      : `+${text}`
  return { ...result, display }
}
