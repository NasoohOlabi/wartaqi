import { chromium } from '@playwright/test'
import { readFile } from 'node:fs/promises'

// Rasterize the approved Arabic wordmark; no emblem or external font service.
const svg = await readFile('public/favicon.svg', 'utf8')
const font = (await readFile('public/brand/wartaq/plex-arabic-700.woff2')).toString('base64')
const browser = await chromium.launch()
try {
  for (const [size, file, fullBleed = false] of [
    [192, 'pwa-192.png'],
    [512, 'shortcut-512.png'],
    [512, 'pwa-512.png', true],
    [180, 'apple-touch-icon-180x180.png', true],
  ]) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    })
    await page.setContent(
      `<style>@font-face{font-family:Wartaq;src:url(data:font/woff2;base64,${font});font-weight:700}html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}text{font-family:Wartaq,sans-serif}</style>${fullBleed ? svg.replace('rx="36"', 'rx="0"') : svg}`,
    )
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ omitBackground: true, path: `public/${file}` })
    await page.close()
  }
} finally {
  await browser.close()
}
