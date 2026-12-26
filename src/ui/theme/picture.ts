import { hexFromArgb, sourceColorFromImage } from '@material/material-color-utilities';

/** The colour that stands out in a picture. Throws when the file is not a picture. */
export async function seedFromPicture(file: File): Promise<string> {
  const picture = new Image();
  picture.src = URL.createObjectURL(file);
  try {
    await picture.decode();
    return hexFromArgb(await sourceColorFromImage(picture));
  } finally {
    URL.revokeObjectURL(picture.src);
  }
}
