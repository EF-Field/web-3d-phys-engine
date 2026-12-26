import { Component } from '../../core/ecs/Component';
import type { WardrobeStance } from '../../wardrobe/outfit';

export interface StanceComponentProps {
  stance: WardrobeStance;
  anklesShow?: boolean;
}

/**
 * How the entity's skeleton stands in what it wears on its feet (StanceSystem): its clips were
 * made for the heels of its own shoes, and bare feet or another heel take the feet turned and
 * the body lowered or raised by the difference.
 */
export class StanceComponent extends Component {
  static componentName = 'Stance';

  stance: WardrobeStance;
  // The clips were made for shoes that covered the ankles, bent farther than ankles go, and these do
  // not: they are kept to what an ankle does
  anklesShow: boolean;

  constructor(props: StanceComponentProps) {
    super(StanceComponent.componentName);
    this.stance = props.stance;
    this.anklesShow = props.anklesShow ?? false;
  }

  recreate(props: StanceComponentProps): void {
    this.reset();
    this.stance = props.stance;
    this.anklesShow = props.anklesShow ?? false;
  }

  reset(): void {
    super.reset();
    this.stance = { root: '', drop: 0, turns: {} };
    this.anklesShow = false;
  }
}
