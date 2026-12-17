import { Component } from '../../core/ecs/Component';

/** A move its animation graph plays once. */
export interface OnceMove {
  // The graph's trigger that begins it
  trigger: string;
  // How long it lasts
  seconds: number;
}

export interface FlinchProps {
  // From the lightest to the hardest blow it holds together under, moves to choose from for each
  levels: readonly (readonly OnceMove[])[];
}

/** A breakable body that flinches under the blows that do not break it (FlinchSystem). */
export class FlinchComponent extends Component {
  static componentName = 'Flinch';

  levels: FlinchProps['levels'] = [];
  // The level it flinches at, while `left` seconds of it are to come
  level = 0;
  left = 0;

  constructor(props: FlinchProps) {
    super(FlinchComponent.componentName);
    this.levels = props.levels;
  }

  recreate(props: FlinchProps): void {
    this.reset();
    this.levels = props.levels;
  }

  reset(): void {
    super.reset();
    this.levels = [];
    this.level = 0;
    this.left = 0;
  }
}
