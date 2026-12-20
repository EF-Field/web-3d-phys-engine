import { createWuwaRenderSettings } from '@wuwa/render/settings';

// The knobs of the wuwa material family this page's renderer draws with: the family reads them
// every frame, the preferences write them
export const wuwaRenderSettings = createWuwaRenderSettings();
