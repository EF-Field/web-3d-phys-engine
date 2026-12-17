import type { Rules } from '../core/rules';
import { type PropStore, PropBodies, type PropMatter } from './props';
import { ReactionStep } from './step';
import type { Carrier, Ground, ReactionScene } from './types';

/** Where a scene's reactions are stepped, as the scene's systems see it. */
export interface Reactions {
  /**
   * The reacting props of the field of loose props `field`, made of `matter` by its kinds: the same
   * store every time, a new one once the rules are others.
   */
  props(field: string, rules: Rules, matter: readonly (PropMatter | undefined)[]): PropStore;
  /**
   * `deltaTime` seconds of the scene: `carriers` (those that are no loose props) and every field's
   * reacting props, over `ground` where there is one. The props' rows say afterwards what they hold, at
   * once or some frames later.
   */
  update(
    scene: ReactionScene,
    carriers: readonly Carrier[],
    ground: Ground | undefined,
    deltaTime: number,
  ): void;
  dispose(): void;
}

/** The reactions stepped where they are called, each update done when it returns. */
export class LocalReactions implements Reactions {
  private readonly step = new ReactionStep();
  private readonly fields = new Map<string, PropBodies>();
  private readonly carriers: Carrier[] = [];

  props(field: string, rules: Rules, matter: readonly (PropMatter | undefined)[]): PropBodies {
    let props = this.fields.get(field);
    if (props?.rules !== rules) {
      props = new PropBodies(rules, matter, this.fields.size);
      this.fields.set(field, props);
    }
    return props;
  }

  update(
    scene: ReactionScene,
    carriers: readonly Carrier[],
    ground: Ground | undefined,
    deltaTime: number,
  ): void {
    const all = this.carriers;
    all.length = 0;
    for (const carrier of carriers) all.push(carrier);
    const span = scene.paused ? 0 : deltaTime * scene.timeScale;
    for (const props of this.fields.values()) {
      props.prepare(span);
      for (const prop of props.carriers) all.push(prop);
    }
    this.step.update(scene, all, ground, deltaTime);
    for (const props of this.fields.values()) props.report();
    all.length = 0;
  }

  dispose(): void {
    this.fields.clear();
  }
}
