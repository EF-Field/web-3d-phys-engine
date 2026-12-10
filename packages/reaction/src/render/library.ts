import type { ShaderLibrary } from '@renderer/webGPU/core/materialFamily';
import type { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';
import {
  CLEAR_MEDIUM_PARAMS,
  FLAME_VOLUME_PARAMS,
  PLUME_VOLUME_PARAMS,
  STATE_COLOR_PARAMS,
} from './params';

// The package's .wgsl files, keyed `reaction/<file>` in the key space the renderer's own
// fragments share. Vite expands the glob statically; its options must stay an inline object
// literal.
const files = import.meta.glob<string>('./shaders/*.wgsl', { eager: true, import: 'default' });

const SHADER_FILES: ReadonlyMap<string, string> = new Map(
  Object.entries(files).map(([path, source]) => [
    path.replace(/^\.\/shaders\//, 'reaction/'),
    source,
  ]),
);

function fragment(path: string): string {
  const source = SHADER_FILES.get(path);
  if (source === undefined) throw new Error(`Reaction shader file not found: ${path}`);
  return source;
}

export const STATE_COLOR_SHADER_ID = 'state_color_shader';

function createStateColorShaderModule(): ShaderModule {
  return {
    id: STATE_COLOR_SHADER_ID,
    name: 'State Color Shader',
    description: 'Lit solid whose color and glow are runtime parameters',
    type: 'render',
    fileName: 'reaction/StateColor.wgsl',
    sourceCode: fragment('reaction/StateColor.wgsl'),
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: STATE_COLOR_PARAMS,
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
    },
    version: '1.0.0',
    tags: ['state', 'solid'],
  };
}

export const FLAME_VOLUME_SHADER_ID = 'flame_volume_shader';

function createFlameVolumeShaderModule(): ShaderModule {
  return {
    id: FLAME_VOLUME_SHADER_ID,
    name: 'Flame Volume Shader',
    description: 'Flame marched as an emitting volume through an upright box',
    type: 'render',
    fileName: 'reaction/FlameVolume.wgsl',
    sourceCode: fragment('reaction/FlameVolume.wgsl'),
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: FLAME_VOLUME_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'back',
    },
    version: '1.0.0',
    tags: ['flame', 'volume'],
  };
}

export const PLUME_VOLUME_SHADER_ID = 'plume_volume_shader';

function createPlumeVolumeShaderModule(): ShaderModule {
  return {
    id: PLUME_VOLUME_SHADER_ID,
    name: 'Plume Volume Shader',
    description: 'Smoke and steam rising off a body, marched through a box',
    type: 'render',
    fileName: 'reaction/PlumeVolume.wgsl',
    sourceCode: fragment('reaction/PlumeVolume.wgsl'),
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: PLUME_VOLUME_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'back',
    },
    version: '1.0.0',
    tags: ['smoke', 'steam', 'volume'],
  };
}

export const CLEAR_MEDIUM_SHADER_ID = 'clear_medium_shader';

function createClearMediumShaderModule(): ShaderModule {
  return {
    id: CLEAR_MEDIUM_SHADER_ID,
    name: 'Clear Medium Shader',
    description: 'Water or ice in an upright box: reflection, absorption and scattering',
    type: 'render',
    fileName: 'reaction/ClearMedium.wgsl',
    sourceCode: fragment('reaction/ClearMedium.wgsl'),
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: CLEAR_MEDIUM_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'back',
    },
    version: '1.0.0',
    tags: ['water', 'ice', 'translucent'],
  };
}

/**
 * The shaders reacting matter is drawn with: materials of the renderer's standard kind, whose
 * every parameter is a physical quantity of a body (see each module's runtimeParams).
 */
export function createReactionShaderLibrary(): ShaderLibrary {
  return {
    shaderModules: () => [
      createStateColorShaderModule(),
      createFlameVolumeShaderModule(),
      createPlumeVolumeShaderModule(),
      createClearMediumShaderModule(),
    ],
    shaderFragment: (path) => SHADER_FILES.get(path),
  };
}
