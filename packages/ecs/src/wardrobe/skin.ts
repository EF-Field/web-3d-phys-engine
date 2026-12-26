/**
 * What a worn model's skin colour is multiplied by to show its skin, of tone `own`, in the
 * wearer's tone: skin is drawn as a texture whose colour is the tone times a material colour, so
 * the two products are equal when the material colour takes the ratio of the tones. The tones
 * are linear RGB, and so is the ratio: a family whose material colour is display-encoded encodes
 * it.
 */
export function skinToneRatio(
  wearer: ArrayLike<number>,
  own: ArrayLike<number>,
): [number, number, number] {
  return [wearer[0] / own[0], wearer[1] / own[1], wearer[2] / own[2]];
}
