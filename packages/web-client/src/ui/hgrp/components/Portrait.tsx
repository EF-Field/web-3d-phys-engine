import { type CSSProperties, useEffect, useState } from 'react';
import type { ByteSource } from '@renderer/assets/download';
import type { Portrait as PortraitImage } from '../../workbench/types';

// A head card's object URL, by its source: the roster's cards are read once and stay for the
// page's life, since every list that shows a character draws its card again
const cardUrls = new Map<string, Promise<string>>();

function cardUrl(image: ByteSource): Promise<string> {
  let url = cardUrls.get(image.id);
  if (!url) {
    url = image.read().then((bytes) => URL.createObjectURL(new Blob([bytes])));
    url.catch(() => cardUrls.delete(image.id));
    cardUrls.set(image.id, url);
  }
  return url;
}

function useCardUrl(image: ByteSource | undefined): string | undefined {
  const [url, setUrl] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!image) return;
    let live = true;
    cardUrl(image).then(
      (next) => live && setUrl({ id: image.id, url: next }),
      (error: unknown) => console.warn(`[hgrp] head card ${image.id} failed to load`, error),
    );
    return () => {
      live = false;
    };
  }, [image]);
  return image && url?.id === image.id ? url.url : undefined;
}

interface PortraitProps {
  portrait: PortraitImage | undefined;
  // The box's class: it sets the box's side (`--portrait-size`) and its frame
  className: string;
  // Drawn where there is no card
  fallback?: string;
}

/**
 * A head card in a square box: the middle of the sprite's crop, scaled to the box's height,
 * drawn from the whole texture (workbench.css `.hgrp-portrait`).
 */
export function Portrait({ portrait, className, fallback }: PortraitProps) {
  const url = useCardUrl(portrait?.image);
  if (!portrait || !url) {
    return (
      <span className={`hgrp-portrait ${className}`} aria-hidden="true">
        {fallback}
      </span>
    );
  }
  const { texture, crop } = portrait;
  const style = {
    backgroundImage: `url("${url}")`,
    '--tex-w': texture.width,
    '--tex-h': texture.height,
    '--crop-x': crop.x,
    '--crop-y': crop.y,
    '--crop-w': crop.width,
    '--crop-h': crop.height,
  } as CSSProperties;
  return <span className={`hgrp-portrait ${className}`} style={style} aria-hidden="true" />;
}
