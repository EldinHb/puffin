import type { Stills } from '../protocol/index.ts';

// Pictures from a video, made by this page: a browser can only draw what it can decode, so some videos give none.

const MOST = 12;
/** In pixels, along the longest side. */
const LARGEST = 1280;
/** For all of it, in milliseconds. */
const LONGEST = 20_000;
const NONE: Stills = { seconds: null, hasSound: null, pictures: [] };

/** From the first picture to the last, at most two in a second. The same as in the app. */
export function timesIn(seconds: number): number[] {
  const many = Math.min(MOST, Math.max(1, Math.ceil(seconds * 2)));
  const end = Math.max(0, seconds - 0.1);
  return Array.from({ length: many }, (_, index) => Math.round((many === 1 ? 0 : (end * index) / (many - 1)) * 10) / 10);
}

export async function stillsOf(address: string): Promise<Stills> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true; // Or a phone plays it over the whole screen.
  video.preload = 'auto';
  const pictures: Stills['pictures'] = [];
  let seconds: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('This took too long.')), LONGEST)));
  late.catch(() => {});
  const when = (type: string, start: () => void) =>
    Promise.race([
      late,
      new Promise<void>((resolve, reject) => {
        video.addEventListener(type, () => resolve(), { once: true });
        video.addEventListener('error', () => reject(new Error('This video cannot be read.')), { once: true });
        start();
      }),
    ]);
  try {
    await when('loadeddata', () => {
      video.src = address;
      video.load();
    });
    if (!video.videoWidth) return NONE;
    seconds = Number.isFinite(video.duration) ? video.duration : null;
    const scale = Math.min(1, LARGEST / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    for (const at of timesIn(seconds ?? 0)) {
      // A seek to where it is already says nothing.
      if (Math.abs(video.currentTime - at) > 0.001) await when('seeked', () => (video.currentTime = at));
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      const picture = [0.8, 0.5, 0.2].map((quality) => canvas.toDataURL('image/jpeg', quality)).find((one) => one.length < 1_500_000 && one.startsWith('data:image/jpeg'));
      if (!picture) break;
      pictures.push({ at, picture });
    }
  } catch {
    // It cannot be decoded here, or not in time. What was made before comes along.
  } finally {
    clearTimeout(timer);
    video.removeAttribute('src');
    video.load();
  }
  // A page cannot tell for sure whether there is sound.
  return { seconds, hasSound: null, pictures };
}
