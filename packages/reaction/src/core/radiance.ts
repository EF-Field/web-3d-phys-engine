// Thermal light: what a body at a temperature looks like to the eye.

const PLANCK = 6.62607015e-34;
const LIGHT_SPEED = 299792458;
const BOLTZMANN = 1.380649e-23;

// One lobe of the CIE 1931 color matching functions' fit: a Gaussian with a width on each side
function lobe(wavelength: number, center: number, below: number, above: number): number {
  const t = (wavelength - center) / (wavelength < center ? below : above);
  return Math.exp(-0.5 * t * t);
}

/**
 * The visible light of a black body at `temperature` (K) as linear sRGB, in W/(sr·m²) weighted
 * by the eye's response: Planck's law integrated against the CIE 1931 observer (the piecewise
 * Gaussian fit of Wyman, Sloan and Shirley, 2013; wavelengths in nm). The hue is the color
 * temperature; the magnitude grows by orders of magnitude from a dull red heat to white heat,
 * and whoever shows it has to compress that. A real surface emits its emissivity's share.
 */
export function blackbodyRadiance(temperature: number): [number, number, number] {
  if (!(temperature > 0)) return [0, 0, 0];
  let x = 0;
  let y = 0;
  let z = 0;
  const step = 5;
  for (let nm = 380; nm <= 780; nm += step) {
    const wavelength = nm * 1e-9;
    const radiance =
      (2 * PLANCK * LIGHT_SPEED ** 2) /
      wavelength ** 5 /
      Math.expm1((PLANCK * LIGHT_SPEED) / (wavelength * BOLTZMANN * temperature));
    // Per meter of wavelength, over a step in nm
    const weight = radiance * step * 1e-9;
    x +=
      weight *
      (1.056 * lobe(nm, 599.8, 37.9, 31.0) +
        0.362 * lobe(nm, 442.0, 16.0, 26.7) -
        0.065 * lobe(nm, 501.1, 20.4, 26.2));
    y += weight * (0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1));
    z += weight * (1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8));
  }
  // XYZ to linear sRGB; a red heat lies outside the sRGB gamut on the blue side
  return [
    Math.max(0, 3.2406 * x - 1.5372 * y - 0.4986 * z),
    Math.max(0, -0.9689 * x + 1.8758 * y + 0.0415 * z),
    Math.max(0, 0.0557 * x - 0.204 * y + 1.057 * z),
  ];
}
