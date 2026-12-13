import type { ComponentConstructor, IComponent } from '@ecs/core/ecs/types';
import { ElectricSourceComponent } from './ElectricSourceComponent';
import { FlameViewComponent } from './FlameViewComponent';
import { ReactionElectricComponent } from './ReactionElectricComponent';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactionSurfaceComponent } from './ReactionSurfaceComponent';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';
import { ReactivePropsComponent } from './ReactivePropsComponent';

/** Every component class of the package, as its system bundle hands them to the world to pool. */
export const REACTION_COMPONENTS: readonly ComponentConstructor<IComponent>[] = [
  ElectricSourceComponent,
  FlameViewComponent,
  ReactionElectricComponent,
  ReactionMediumComponent,
  ReactionSurfaceComponent,
  ReactiveBodyComponent,
  ReactivePropsComponent,
];
