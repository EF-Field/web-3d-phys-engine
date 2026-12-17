import { Component } from '../../core/ecs/Component';

export interface EyesProps {
  // The head joint, as an index into the model's nodes
  node: number;
  // The middle of the eyes in that joint's frame
  point: readonly [number, number, number];
  // The mesh instances of the head (GLTFModel.instances): what a camera at the eyes is inside of
  head: ReadonlySet<number>;
}

/** Where a skinned character sees from, for a camera in first person (systems/rendering/firstPerson.ts). */
export class EyesComponent extends Component {
  static componentName = 'Eyes';

  node = 0;
  point: readonly [number, number, number] = [0, 0, 0];
  head: ReadonlySet<number> = new Set();

  constructor(props: EyesProps) {
    super(EyesComponent.componentName);
    this.apply(props);
  }

  recreate(props: EyesProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.apply({ node: 0, point: [0, 0, 0], head: new Set() });
  }

  private apply({ node, point, head }: EyesProps): void {
    this.node = node;
    this.point = point;
    this.head = head;
  }
}
