import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { electrify } from '../core/contact';
import { bodyBox, type Box } from '../core/geometry';
import { settle } from '../core/step';
import {
  bodyCapacitance,
  bodyConduction,
  electricContact,
  layersConductivity,
} from '../electric/conductors';
import { cellCapacitance, layerEdges, standingEdges } from '../electric/layer';
import { footprint } from '../surface/coupling';
import { settleSurface } from '../surface/surface';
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
import type { Carrier } from '../world/types';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';
import { ReactionSurfaceComponent } from './ReactionSurfaceComponent';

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
      if (reactive && reactive.extent.volume > 0) bodies.push(reactive);
    }
    const sources: ElectricSourceComponent[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ElectricSourceComponent])) {
      const source = entity.tryGetComponent(ElectricSourceComponent);
      if (source?.on) sources.push(source);
    }

    const ground = this.world
      .getEntitiesWithComponents([ReactionSurfaceComponent])[0]
      ?.tryGetComponent(ReactionSurfaceComponent);
    const layer = ground?.surface;
    const cells = layer ? layer.mass.length : 0;
    if (electric.cellCharge.length !== cells) {
      electric.cellCharge = new Float64Array(cells);
      electric.cellPotential = new Float64Array(cells);
    }
    // With no source and no charge anywhere every potential is the earth's, and stays so
    if (
      sources.length === 0 &&
      bodies.every((reactive) => reactive.body.charge === 0) &&
      electric.cellCharge.every((charge) => charge === 0)
    ) {
      electric.gaps.clear();
      if (electric.arcs.length) electric.arcs = [];
      return;
    }

    // Nodes: the bodies, then the earth, then the sources, then the surface's cells
    const node = new Map<Carrier, number>();
    bodies.forEach((reactive, i) => node.set(reactive, i));
    const earth = bodies.length;
    const firstCell = earth + 1 + sources.length;
    const network = createNetwork(firstCell + cells);
    const conductivity = new Float64Array(bodies.length);
    const boxes: Box[] = [];
    // A body is one conductor however it is layered: its whole room and its layers in
    // parallel; its charge is the outermost layer's, where a conductor's charge sits
    const extents = bodies.map((reactive) => reactive.extent);
    bodies.forEach((reactive, i) => {
      network.capacitance[i] = bodyCapacitance(extents[i]);
      network.charge[i] = reactive.body.charge;
      conductivity[i] = layersConductivity(rules, content, reactive.layers);
      boxes.push(bodyBox(extents[i], reactive.base));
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
        extents[a],
        conductivity[a],
        extents[b],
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
      const extent = extents[i];
      const bulk = extent.volume / extent.area / conductivity[i] / footprint;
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

    let layerFrom = edges.length;
    let layerTo = edges.length;
    if (ground && layer) {
      const capacitance = cellCapacitance(layer, layer.ground.depth, electric.groundPermittivity);
      for (let c = 0; c < cells; c++) {
        network.capacitance[firstCell + c] = capacitance;
        network.charge[firstCell + c] = electric.cellCharge[c];
      }
      layerFrom = edges.length;
      edges.push(
        ...layerEdges(content, layer, firstCell, {
          node: earth,
          substance: layer.ground.substance.id,
          depth: layer.ground.depth,
        }),
      );
      layerTo = edges.length;
      bodies.forEach((reactive, i) => {
        if (reactive.base[1] - ground.origin[1] > electric.reach) return;
        const under = footprint(layer, ground.origin, boxes[i]);
        edges.push(
          ...standingEdges(content, extents[i], conductivity[i], i, layer, firstCell, under),
        );
      });
    }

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
      const { layers } = bodies[i];
      // The current runs through the layers in parallel: each takes the heat of its share of
      // the conduction (σ·V; with no conduction at all, the surface an arc struck takes it)
      const conduction = layers.map((layer) => bodyConduction(rules, content, layer));
      const total = conduction.reduce((sum, value) => sum + value, 0);
      layers.forEach((layer, k) => {
        const share = total > 0 ? conduction[k] / total : k === 0 ? 1 : 0;
        if (k === 0) {
          electrify(layer, network.heat[i] * share, network.charge[i], potential(network, i), span);
        } else if (share > 0) {
          electrify(layer, network.heat[i] * share, 0, potential(network, i), span);
        } else return;
        settle(rules, layer);
      });
      books.bodies += network.heat[i];
    }
    let earthHeat = network.heat[earth];
    if (layer) {
      // A cell's own heat warms its layer, or the slab when it holds none; the heat of its way
      // down through the slab warms the slab under it
      for (let c = 0; c < cells; c++) {
        const joules = network.heat[firstCell + c];
        if (layer.mass[c] > 0) layer.enthalpy[c] += joules;
        else layer.groundHeat[c] += joules;
        layer.ledger.electric += joules;
        books.cells += joules;
        electric.cellCharge[c] = network.charge[firstCell + c];
        electric.cellPotential[c] = potential(network, firstCell + c);
      }
      for (let e = layerFrom; e < layerTo; e++) {
        if (edges[e].b !== earth) continue;
        const joules = step.heat[e];
        layer.groundHeat[edges[e].a - firstCell] += joules;
        layer.ledger.electric += joules;
        books.cells += joules;
        earthHeat -= joules;
      }
      settleSurface(rules, layer);
    }
    books.earth += earthHeat;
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
