// Phone photos are often 3-12 MB. Shrink them in the browser before upload so they
// fit the 5 MB limit and load quickly on mobile data.
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export const MAX_PHOTOS = 6

export async function preparePhoto(file: File, maxSide = 1600): Promise<Blob> {
  if (PHOTO_TYPES.includes(file.type) && file.size <= 1_500_000) return file
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) {
    if (PHOTO_TYPES.includes(file.type) && file.size <= MAX_PHOTO_BYTES) return file
    throw new Error('This file is not a photo we can use. Please choose a JPG or PNG picture.')
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.82))
  if (!blob || blob.size > MAX_PHOTO_BYTES) throw new Error('This photo is too large even after shrinking it.')
  return blob
}

export function extensionFor(type: string): string {
  return type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'
}
