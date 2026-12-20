import type { ReactNode } from 'react';

/**
 * A workbench's top line: scene tools on the left beside the roster, the characters on stage
 * (a `CharacterStrip`) in the middle, camera tools and the page's own controls on the right.
 */
export function TopLine({
  left,
  characters,
  right,
}: {
  left: ReactNode;
  characters: ReactNode;
  right: ReactNode;
}) {
  return (
    <header className="hgrp-topline">
      <div className="hgrp-topline-left">{left}</div>
      {characters}
      <div className="hgrp-topline-right">{right}</div>
    </header>
  );
}
