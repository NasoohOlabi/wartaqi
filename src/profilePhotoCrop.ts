export const minimumPhotoZoom = 100
export const maximumPhotoZoom = 400
export const maximumProfilePhotoSide = 256
export const maximumProfilePhotoLength = 120_000
export const profilePhotoTypes = 'image/png,image/jpeg,image/webp'

type PhotoSize = { width: number; height: number }
export type PhotoCrop = { x: number; y: number; zoom: number }

export async function decodeProfilePhotoFile(file: File) {
  if (!profilePhotoTypes.split(',').includes(file.type) || file.size > 8 * 1024 * 1024)
    throw new Error('Invalid photo file')
  return createImageBitmap(file)
}

export async function decodeCurrentProfilePhoto(url: string, signal: AbortSignal) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  const release = () => image.removeAttribute('src')
  signal.addEventListener('abort', release, { once: true })
  try {
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    return await createImageBitmap(image)
  } finally {
    signal.removeEventListener('abort', release)
    release()
  }
}

export function photoCropSide(photo: PhotoSize, zoom: number) {
  return (Math.min(photo.width, photo.height) * minimumPhotoZoom) / zoom
}

// Crop coordinates are centered in source pixels, so zoom preserves the point in view.
export function constrainPhotoCrop(photo: PhotoSize, crop: PhotoCrop): PhotoCrop {
  const half = photoCropSide(photo, crop.zoom) / 2
  return {
    zoom: crop.zoom,
    x: Math.max(half, Math.min(photo.width - half, crop.x)),
    y: Math.max(half, Math.min(photo.height - half, crop.y)),
  }
}
