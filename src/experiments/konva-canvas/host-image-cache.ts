import { generateHostIconDataUri } from '../../icons/host-identicon';

const MAX_DECODED_HOST_IMAGES = 256;

/** Per-renderer decoded images, separate from the shared generated SVG cache. */
export function createHostImageCache(): { load(host: string): Promise<HTMLImageElement>; clear(): void } {
  const entries = new Map<string, Promise<HTMLImageElement>>();
  let generation = 0;

  function load(host: string): Promise<HTMLImageElement> {
    const cached = entries.get(host);
    if (cached) {
      entries.delete(host);
      entries.set(host, cached);
      return cached;
    }

    const ownGeneration = generation;
    const imagePromise = new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => ownGeneration === generation
        ? resolve(image) : reject(new Error('Host icon image load was cleared'));
      image.onerror = () => reject(new Error(ownGeneration === generation
        ? 'Host icon image could not be decoded' : 'Host icon image load was cleared'));
      try {
        image.src = generateHostIconDataUri(host);
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Host icon image could not be created'));
      }
    });
    entries.set(host, imagePromise);
    if (entries.size > MAX_DECODED_HOST_IMAGES) entries.delete(entries.keys().next().value!);

    // Rejected decodes are retryable. A clear invalidates pending completions,
    // so late callbacks cannot repopulate a disposed renderer's cache.
    void imagePromise.catch(() => {
      if (generation === ownGeneration && entries.get(host) === imagePromise) entries.delete(host);
    });
    return imagePromise;
  }

  function clear(): void {
    generation += 1;
    entries.clear();
  }

  return { load, clear };
}
