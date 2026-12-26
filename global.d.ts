/// <reference types="vite/client" />
/// <reference types="@webgpu/types" />

interface ImportMetaEnv {
  readonly VITE_REPO_URL: string;
  readonly VITE_GLTF_SAMPLES_BASE: string;
  readonly VITE_HGRP_HDRI_BASE: string;
  readonly VITE_HGRP_MANIFEST: string;
  // The pack key of the built-in reader (@renderer/assets/set/pack.ts); unset where the set is served loose
  readonly VITE_HGRP_KEY?: string;
  readonly VITE_WUWA_MANIFEST: string;
  // The pack key of the built-in reader (@renderer/assets/set/pack.ts); unset where the set is served loose
  readonly VITE_WUWA_KEY?: string;
  readonly VITE_BUILD_TIME: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// @ts-ignore
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

declare module '*.wgsl' {
  const content: string;
  export default content;
}

declare module '*.jpg' {
  const content: string;
  export default content;
}

declare module '*.png' {
  const content: string;
  export default content;
}

declare module '*.tga' {
  const content: string;
  export default content;
}

declare module '*.bmp' {
  const content: string;
  export default content;
}
