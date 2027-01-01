import { nativeImage } from 'electron';
import type { Pixels } from './viewers.ts';

/** For a phone, when a larger screen shows the same page. */
export function smaller(picture: string, most: Pixels): string {
  const image = nativeImage.createFromDataURL(picture);
  const { width, height } = image.getSize();
  if (!width || !height) return picture; // Not one that the system can read, such as a played one.
  const scale = Math.min(1, most.width / width, most.height / height);
  return `data:image/jpeg;base64,${image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }).toJPEG(75).toString('base64')}`;
}
