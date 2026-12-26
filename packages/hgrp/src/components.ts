import type { ComponentConstructor, IComponent } from '@ecs/core/ecs/types';
import { AuthoredLightComponent } from './prefabs/AuthoredLightComponent';

/** Every component class of the package, for the stage that loads the set to have the world pool. */
export const HGRP_COMPONENTS: readonly ComponentConstructor<IComponent>[] = [
  AuthoredLightComponent,
];
