import { Component } from '../../core/ecs/Component';

export interface ModeModel {
  // The combat mode (CombatModeDef.id) that draws the character with this model
  mode: string;
  // Id of the entity carrying the model, posed from the character (PoseSourceComponent)
  entity: string;
}

/** Where a skill's timeline opens a mode, in seconds. */
export interface ModeOpening {
  mode: string;
  at: number;
}

export interface ModeModelsComponentProps {
  models: readonly ModeModel[];
  // The character's mesh instances a mode model stands in for: its body, not the props mounted
  // on it
  body: readonly number[];
  // The modes each skill opens, by skill: what a clip played by hand is drawn with
  openings?: ReadonlyMap<string, readonly ModeOpening[]>;
}

/**
 * The models a character's combat modes draw it with: while such a mode is on, its model shows
 * and the character's body hides (CombatStatesComponent: entering the mode does it). A clip
 * played by hand enters no mode, but is drawn as if its skill had (stepShownMode).
 */
export class ModeModelsComponent extends Component {
  static componentName = 'ModeModels';

  models: readonly ModeModel[];
  body: readonly number[];
  openings: ReadonlyMap<string, readonly ModeOpening[]>;
  // The modes drawing the character now, one entry for each that asked
  drawing: string[] = [];
  // The mode among them that a clip played by hand has opened
  shown: string | undefined = undefined;

  constructor(props: ModeModelsComponentProps) {
    super(ModeModelsComponent.componentName);
    this.models = props.models;
    this.body = props.body;
    this.openings = props.openings ?? new Map();
  }

  recreate(props: ModeModelsComponentProps): void {
    this.reset();
    this.models = props.models;
    this.body = props.body;
    this.openings = props.openings ?? new Map();
  }

  reset(): void {
    super.reset();
    this.models = [];
    this.body = [];
    this.openings = new Map();
    this.drawing = [];
    this.shown = undefined;
  }
}
