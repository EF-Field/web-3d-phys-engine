import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { electrify } from '../core/contact';
import { bodyBox, type Box } from '../core/geometry';
import { settle } from '../core/step';
import { bodyCapacitance, bodyConductivity, electricContact } from '../electric/conductors';
import {
  createNetwork,
  hold,
  potential,
  stepNetwork,
  type ElectricEdge,
  type ElectricGap,
} from '../electric/network';
import { ElectricSourceComponent } from './ElectricSourceComponent';
import { ReactionElectricComponent } from './ReactionElectricComponent';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';

/** m between two boxes at their nearest points, 0 when they meet. */
function boxDistance(a: Box, b: Box): number {
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const gap = Math.abs(a.center[k] - b.center[k]) - (a.size[k] + b.size[k]) / 2;
    if (gap > 0) sum += gap * gap;
  }
  return Math.sqrt(sum);
}

/**
 * Moves charge among the reactive bodies once the reaction system has stepped them: through the
 * contacts it found, down into the earth from the bodies that stand on it, in from the sources,
 * and across the air where the field breaks it down. One implicit step covers the whole update,
 * whatever its length (see `stepNetwork`).
 */
export class ElectricSystem extends System {
  constructor() {
    super('ElectricSystem', SystemPriorities.REACTION_ELECTRIC, 'logic');
  }

  update(deltaTime: number): void {
    const sceneEntity = this.world.getEntitiesWithComponents([
      ReactionMediumComponent,
      ReactionElectricComponent,
    ])[0];
    const scene = sceneEntity?.tryGetComponent(ReactionMediumComponent);
    const electric = sceneEntity?.tryGetComponent(ReactionElectricComponent);
    if (!scene || !electric || scene.paused) return;
    const span = deltaTime * scene.timeScale;
    if (!(span > 0)) return;
    const { rules } = scene;
    const { content } = electric;

    const bodies: ReactiveBodyComponent[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ReactiveBodyComponent])) {
      const reactive = entity.tryGetComponent(ReactiveBodyComponent);
      if (reactive && reactive.body.volume > 0) bodies.push(reactive);
    }
    const sources: ElectricSourceComponent[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ElectricSourceComponent])) {
      const source = entity.tryGetComponent(ElectricSourceComponent);
      if (source?.on) sources.push(source);
    }

    // Nodes: the bodies, then the earth, then the sources
    const node = new Map<ReactiveBodyComponent, number>();
    bodies.forEach((reactive, i) => node.set(reactive, i));
    const earth = bodies.length;
    const network = createNetwork(bodies.length + 1 + sources.length);
    const conductivity = new Float64Array(bodies.length);
    const boxes: Box[] = [];
    bodies.forEach((reactive, i) => {
      network.capacitance[i] = bodyCapacitance(reactive.body);
      network.charge[i] = reactive.body.charge;
      conductivity[i] = bodyConductivity(rules, content, reactive.body);
      boxes.push(bodyBox(reactive.body, reactive.base));
    });
    hold(network, earth, 0);

    const edges: ElectricEdge[] = [];
    const touching = new Set<string>();
    for (const contact of scene.contacts) {
      const a = node.get(contact.a);
      const b = node.get(contact.b);
      if (a === undefined || b === undefined) continue;
      touching.add(`${Math.min(a, b)}:${Math.max(a, b)}`);
      const link = electricContact(
        content,
        contact.a.body,
        conductivity[a],
        contact.b.body,
        conductivity[b],
        contact,
      );
      if (link.conductance > 0) edges.push({ a, b, ...link });
    }
    const standing = new Set<number>();
    bodies.forEach((reactive, i) => {
      if (reactive.base[1] - electric.ground > electric.reach) return;
      standing.add(i);
      const box = boxes[i];
      const footprint = box.size[0] * box.size[2];
      if (!(footprint > 0) || !(conductivity[i] > 0) || !(electric.earthConductivity > 0)) return;
      const { body } = reactive;
      const bulk = body.volume / body.area / conductivity[i] / footprint;
      const spreading = 1 / (4 * electric.earthConductivity * Math.sqrt(footprint / Math.PI));
      const resistance = bulk + spreading;
      edges.push({ a: i, b: earth, conductance: 1 / resistance, shareA: bulk / resistance });
    });
    sources.forEach((source, k) => {
      const target = node.get(source.target);
      const held = earth + 1 + k;
      hold(network, held, source.volts);
      // The lead's heat is the source's own
      if (target !== undefined) {
        edges.push({ a: held, b: target, conductance: source.conductance, shareA: 1 });
      }
    });

    // Gaps worth stepping: arcs still burning, and pairs whose field now breaks the air down
    const gaps: ElectricGap[] = [];
    const pairs: [ReactiveBodyComponent, ReactiveBodyComponent | undefined][] = [];
    const consider = (a: number, b: number | undefined, distance: number) => {
      const from = bodies[a];
      const to = b === undefined ? undefined : bodies[b];
      const known = electric.gaps.get(from)?.get(to);
      const drop = Math.abs(potential(network, a) - potential(network, b ?? earth));
      if (!known?.burning && !(drop >= content.breakdownField * distance)) return;
      const gap = known ?? { a, b: b ?? earth, distance, burning: false };
      gap.a = a;
      gap.b = b ?? earth;
      gap.distance = distance;
      gaps.push(gap);
      pairs.push([from, to]);
    };
    for (let a = 0; a < bodies.length; a++) {
      for (let b = a + 1; b < bodies.length; b++) {
        if (touching.has(`${a}:${b}`)) continue;
        consider(a, b, boxDistance(boxes[a], boxes[b]));
      }
      if (!standing.has(a)) {
        consider(a, undefined, boxes[a].center[1] - boxes[a].size[1] / 2 - electric.ground);
      }
    }

    const step = stepNetwork(network, content, edges, gaps, span);

    const { books } = electric;
    for (let i = 0; i < bodies.length; i++) {
      const { body } = bodies[i];
      electrify(body, network.heat[i], network.charge[i], potential(network, i), span);
      books.bodies += network.heat[i];
      settle(rules, body);
    }
    books.earth += network.heat[earth];
    for (let k = 0; k < sources.length; k++) books.sources += network.heat[earth + 1 + k];
    books.sourceCharge += network.ledger.sourceCharge;
    books.sourceWork += network.ledger.sourceWork;
    books.air += step.arcToMedium;
    if (scene.gas) scene.gas.enthalpy += step.arcToMedium;

    electric.gaps.clear();
    electric.arcs = [];
    gaps.forEach((gap, g) => {
      const [a, b] = pairs[g];
      // A discharge strikes and goes out within one update; it still showed
      if (step.gapCurrent[g] !== 0) electric.arcs.push({ a, b, current: step.gapCurrent[g] });
      if (!gap.burning) return;
      let row = electric.gaps.get(a);
      if (!row) electric.gaps.set(a, (row = new Map()));
      row.set(b, gap);
    });
  }
}
