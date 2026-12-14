import { sampleAir } from '@reaction/air/coupling';
import { phaseMassOf, type Body, type Flows } from '@reaction/core/body';
import { bodyBox } from '@reaction/core/geometry';
import type { Medium } from '@reaction/core/medium';
import type { Rules } from '@reaction/core/rules';
import type { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import type { ReactionSurfaceComponent } from '@reaction/ecs/ReactionSurfaceComponent';
import type { ReactiveBodyComponent } from '@reaction/ecs/ReactiveBodyComponent';
import type { Carrier } from '@reaction/world/types';
import { totalMass } from '@reaction/surface/surface';

const ROOT_ID = 'reaction-status-root';
// Seconds of wall time between redraws: the text has to be readable while it changes
const REFRESH = 0.5;
// Rows of activity a body shows in the compact view
const COMPACT_ACTIVITIES = 2;
// Below these a flow is not worth a line
const FAINT_WATTS = 0.005;
const FAINT_RATE = 1e-9;

const STYLE = `
#${ROOT_ID} {
  position: fixed; left: 12px; bottom: 12px; z-index: 20;
  width: 320px; max-height: 32vh; overflow: auto;
  font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #d6d6d6; background: rgba(18, 19, 22, 0.9);
  border: 1px solid #33363c; border-radius: 6px; padding: 8px 10px;
}
#${ROOT_ID}.detailed { width: auto; max-width: min(60vw, calc(100vw - 370px)); max-height: 40vh; }
#${ROOT_ID} .toggle { all: unset; cursor: pointer; color: #8b919b; display: block; margin-bottom: 4px; }
#${ROOT_ID} .toggle:hover { color: #fff; }
#${ROOT_ID} .line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 3px; }
#${ROOT_ID} .line b { color: #fff; }
#${ROOT_ID} .cards { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-start; }
#${ROOT_ID} .card { min-width: 175px; flex: 1; border-left: 2px solid #3b3f46; padding-left: 8px; }
#${ROOT_ID} .card.empty { opacity: 0.45; }
#${ROOT_ID} h4 { margin: 0 0 2px; font: inherit; font-weight: 700; color: #fff; }
#${ROOT_ID} h5 { margin: 6px 0 1px; font: inherit; color: #8b919b; text-transform: uppercase; letter-spacing: 0.06em; font-size: 10px; }
#${ROOT_ID} .row { display: flex; justify-content: space-between; gap: 12px; white-space: nowrap; }
#${ROOT_ID} .row span:last-child { color: #fff; }
#${ROOT_ID} .chip { display: inline-block; padding: 0 5px; margin: 0 3px 2px 0; border-radius: 8px; background: #2f4a3a; color: #b9f0cf; }
#${ROOT_ID} .none { color: #6f757e; }
#${ROOT_ID} .links { margin-top: 8px; border-top: 1px solid #33363c; padding-top: 4px; }
#${ROOT_ID} .link { white-space: nowrap; }
#${ROOT_ID} .link b { color: #fff; font-weight: 700; }
#${ROOT_ID} .link i { color: #8fd0ff; font-style: normal; }
#${ROOT_ID} .hot { color: #ffb37a !important; }
#${ROOT_ID} .cold { color: #8fd0ff !important; }
`;

export interface StatusBody {
  name: string;
  reactive: ReactiveBodyComponent;
}

interface Link {
  from: string;
  to: string;
  what: string;
}

/**
 * What every body of the bench is and does, and what passes between them, as text over the
 * picture: a card per body (what it holds, its states, the processes running in it, its heat
 * budget) and one line per flow between two of them or between one and the air.
 */
export class ReactionStatusPanel {
  private readonly root: HTMLElement;
  private readonly style: HTMLStyleElement;
  private readonly body: HTMLElement;
  // Cards, flows and the account, or one line per body
  private detailed = false;
  private sinceRefresh = REFRESH;
  private lastTime = 0;
  // Solid mass by body and substance at the last redraw, to read melting and freezing off
  private readonly solids = new Map<Body, Float64Array>();
  private readonly melting = new Map<Body, Float64Array>();
  // Each body's flows summed over its layers, refilled at every redraw
  private readonly flows = new Map<ReactiveBodyComponent, Flows>();
  private bodies: readonly StatusBody[] = [];
  private around: Medium | undefined;

  constructor(
    private readonly rules: Rules,
    private readonly scene: ReactionMediumComponent,
    private readonly ground: ReactionSurfaceComponent,
    // The body whose surroundings the air line reports, where the air has a place
    private readonly subject: ReactiveBodyComponent,
  ) {
    this.style = document.createElement('style');
    this.style.textContent = STYLE;
    document.head.appendChild(this.style);
    this.root = document.createElement('div');
    this.root.id = ROOT_ID;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'toggle';
    this.body = document.createElement('div');
    const relabel = () => {
      toggle.textContent = this.detailed ? '▾ 状态（收起详情）' : '▸ 状态（展开详情）';
      this.root.classList.toggle('detailed', this.detailed);
    };
    toggle.addEventListener('click', () => {
      this.detailed = !this.detailed;
      relabel();
      this.sinceRefresh = REFRESH;
    });
    relabel();
    this.root.append(toggle, this.body);
    document.body.appendChild(this.root);
  }

  /** The bodies to report on, in the order of their cards. */
  show(bodies: readonly StatusBody[]): void {
    this.bodies = bodies;
  }

  dispose(): void {
    this.root.remove();
    this.style.remove();
  }

  /** `wallDelta` seconds of real time passed; `time` is the simulated clock. */
  update(wallDelta: number, time: number): void {
    this.sinceRefresh += wallDelta;
    if (this.sinceRefresh < REFRESH) return;
    this.sinceRefresh = 0;
    this.measureMelting(time - this.lastTime);
    this.lastTime = time;
    for (const { reactive } of this.bodies) this.sumFlows(reactive);
    if (!this.detailed) {
      const medium = this.airAround();
      this.body.innerHTML = `${this.bodies.map((entry) => this.summary(entry)).join('')}<div class="line"><b>${this.scene.air ? 'air at the specimen' : 'air'}</b> ${celsius(medium.temperature)} · O₂ ${(medium.oxygen * 100).toFixed(1)} % · wind ${medium.speed.toFixed(2)} m/s</div>`;
      return;
    }
    const cards = this.bodies.map((entry) => this.card(entry)).join('');
    const links = this.links();
    const lines = links.length
      ? links
          .map((l) => `<div class="link"><b>${l.from}</b> → <b>${l.to}</b>  <i>${l.what}</i></div>`)
          .join('')
      : '<div class="none">nothing is passing between them</div>';
    this.body.innerHTML = `<div class="cards">${cards}${this.groundCard()}${this.airCard()}</div><div class="links"><h5>what passes (rates in simulated time)</h5>${lines}<h5>account</h5><div class="link">${this.account('water')}</div></div>`;
  }

  // kg/s of each substance going from solid to liquid since the last redraw (negative: freezing)
  private measureMelting(elapsed: number): void {
    const count = this.rules.substances.length;
    for (const { reactive } of this.bodies) {
      const { body } = reactive;
      const now = new Float64Array(count);
      for (const substance of this.rules.substances) {
        if (substance.liquid < 0) continue;
        for (const layer of reactive.layers) {
          now[substance.index] += phaseMassOf(layer, substance.index, 0);
        }
      }
      const before = this.solids.get(body);
      const rates = new Float64Array(count);
      if (before && elapsed > 0) {
        for (let i = 0; i < count; i++) rates[i] = (before[i] - now[i]) / elapsed;
      }
      this.solids.set(body, now);
      this.melting.set(body, rates);
    }
  }

  // A body's flows over all its layers: what passes between two of its layers cancels, what
  // reaches it from outside or happens inside any of them adds up. Gas leaves the body only
  // through its surface, so only the outermost layer's emission leaves the body
  private sumFlows(reactive: ReactiveBodyComponent): void {
    const { body, layers } = reactive;
    let whole = this.flows.get(reactive);
    if (!whole) {
      whole = {
        ...body.flows,
        reactionRate: new Float64Array(body.flows.reactionRate.length),
        reactionPower: new Float64Array(body.flows.reactionPower.length),
        emission: new Float64Array(body.flows.emission.length),
      };
      this.flows.set(reactive, whole);
    }
    const { reactionRate, reactionPower, emission } = whole;
    Object.assign(whole, body.flows, { reactionRate, reactionPower, emission });
    reactionRate.set(body.flows.reactionRate);
    reactionPower.set(body.flows.reactionPower);
    emission.set(body.flows.emission);
    for (let k = 1; k < layers.length; k++) {
      const { flows } = layers[k];
      whole.conduction += flows.conduction;
      whole.reaction += flows.reaction;
      for (let i = 0; i < reactionRate.length; i++) {
        reactionRate[i] += flows.reactionRate[i];
        reactionPower[i] += flows.reactionPower[i];
      }
    }
  }

  // What is going on in a body, one row each, most telling first
  private activities(reactive: ReactiveBodyComponent): string[] {
    const { rules } = this;
    const { body } = reactive;
    const flows = this.flows.get(reactive) ?? body.flows;
    const { flame, plume } = body;
    const doing: string[] = [];
    const melting = this.melting.get(body);
    for (const substance of rules.substances) {
      const rate = melting?.[substance.index] ?? 0;
      if (rate > FAINT_RATE) doing.push(row(`${substance.id} melting`, perSecond(rate)));
      if (rate < -FAINT_RATE) doing.push(row(`${substance.id} freezing`, perSecond(-rate)));
    }
    for (const substance of rules.substances) {
      const rate = flows.emission[substance.index];
      if (!(rate > FAINT_RATE)) continue;
      const label =
        substance.liquid >= 0
          ? `${substance.id} ${this.vaporizing(body, substance.index)}`
          : `giving off ${substance.id}`;
      doing.push(row(label, perSecond(rate)));
    }
    if (flows.evaporation <= FAINT_RATE && flows.phaseExchange > FAINT_WATTS) {
      doing.push(row('vapour condensing on it', watts(flows.phaseExchange)));
    }
    for (const reaction of rules.reactions) {
      const rate = flows.reactionRate[reaction.index];
      if (!(rate > FAINT_RATE)) continue;
      const power = flows.reactionPower[reaction.index];
      doing.push(row(reaction.def.id, `${perSecond(rate)}  ${watts(power)}`));
    }
    if (flows.runoff > FAINT_RATE) doing.push(row('shedding liquid', perSecond(flows.runoff)));
    if (body.lit > 0) doing.push(row('alight', `${(body.lit * 100).toFixed(0)} % of it`));
    if (flame.power > 0) {
      doing.push(
        row(
          'flame',
          `${watts(flame.power)} · ${(flame.height * 100).toFixed(0)} cm · ${celsius(flame.temperature)}`,
        ),
      );
    }
    if (plume.haze + plume.fog > 0) {
      const across = (plume.haze + plume.fog) * plume.diameter;
      const kind = plume.fog > plume.haze ? 'steam (fog of droplets)' : 'smoke';
      doing.push(row(`plume: ${kind}`, `depth ${across.toFixed(2)}`));
    }
    return doing;
  }

  // One line per body and one for the air: enough to follow an experiment over the picture
  private summary({ name, reactive }: StatusBody): string {
    const { body } = reactive;
    if (!(reactive.mass > 0)) return `<div class="line none"><b>${name}</b> holds nothing</div>`;
    const states = this.rules.states
      .filter((state) => (body.states & state.bit) !== 0)
      .map((state) => `<span class="chip">${state.def.id}</span>`)
      .join('');
    const doing = this.activities(reactive).slice(0, COMPACT_ACTIVITIES).join('');
    return `<div class="line"><b>${name}</b> ${layerTemperatures(reactive)} · ${grams(reactive.mass)} ${states}</div>${doing}`;
  }

  private card({ name, reactive }: StatusBody): string {
    const { rules } = this;
    const { body } = reactive;
    if (!(reactive.mass > 0)) {
      return `<div class="card empty"><h4>${name}</h4><div class="none">holds nothing</div></div>`;
    }
    const holds: string[] = [];
    for (const substance of rules.substances) {
      const parts: string[] = [];
      for (let phase = 0; phase < substance.phases.length; phase++) {
        let mass = 0;
        for (const layer of reactive.layers) mass += phaseMassOf(layer, substance.index, phase);
        if (mass > 0) parts.push(`${substance.phases[phase]} ${grams(mass)}`);
      }
      if (parts.length) holds.push(row(substance.id, parts.join(' · ')));
    }
    const states = rules.states
      .filter((state) => (body.states & state.bit) !== 0)
      .map((state) => `<span class="chip">${state.def.id}</span>`)
      .join('');

    const flows = this.flows.get(reactive) ?? body.flows;
    const doing = this.activities(reactive);

    const heat: string[] = [];
    const budget: [string, number][] = [
      ['heat source', flows.source],
      ['air (convection)', flows.convection],
      ['radiation', flows.radiation],
      ['contact', flows.conduction],
      ["another's flame", flows.flame],
      ['current', flows.electric],
      ['evaporation / condensation', flows.phaseExchange],
      ['reactions', flows.reaction],
    ];
    let net = 0;
    for (const [label, value] of budget) {
      net += value;
      if (Math.abs(value) > FAINT_WATTS) heat.push(row(label, signedWatts(value)));
    }
    if (heat.length) heat.push(row('net', signedWatts(net)));

    return `<div class="card"><h4>${name}</h4><div>${layerTemperatures(reactive)} · ${grams(reactive.mass)}</div>${layerRows(reactive)}
      <h5>holds</h5>${holds.join('')}
      <h5>states</h5>${states || '<span class="none">none</span>'}
      <h5>happening</h5>${doing.join('') || '<div class="none">nothing</div>'}
      <h5>heat into it</h5>${heat.join('') || '<div class="none">in balance</div>'}</div>`;
  }

  // A liquid leaves as vapour in two ways: boiling, at the boiling point, as fast as heat
  // arrives; or evaporating off a wet surface below it, as fast as the air carries vapour away
  private vaporizing(body: Body, substance: number): string {
    const boil = this.rules.substances[substance].def.thermo.boil;
    return boil && body.temperature >= boil.temperature - 1 ? 'boiling off' : 'evaporating';
  }

  // Where one substance is, over every body and what they gave the air: it has to add up
  private account(id: string): string {
    const { index } = this.rules.substance(id);
    const parts: string[] = [];
    let total = 0;
    let given = 0;
    for (const { name, reactive } of this.bodies) {
      let held = 0;
      for (const layer of reactive.layers) held += layer.masses[index];
      total += held;
      given += reactive.body.effluent.gas[index];
      if (held > 0) parts.push(`${name} ${grams(held)}`);
    }
    const { surface } = this.ground;
    if (surface.substance.index === index) {
      const onFloor = totalMass(surface);
      total += onFloor;
      given += this.ground.vapor;
      if (onFloor > 0) parts.push(`floor ${grams(onFloor)}`);
    }
    const { gas } = this.scene;
    const inAir = gas ? gas.masses[index] : given;
    parts.push(`${gas ? 'in the box air' : 'gone into the air'} ${grams(inAir)}`);
    return `${id}: ${parts.join(' + ')} = ${grams(total + inAir)}`;
  }

  // The floor's layer as one card: how much lies on it, how warm, and what it passes the bodies
  private groundCard(): string {
    const { surface, heat, soaked, shed } = this.ground;
    let liquid = 0;
    let solid = 0;
    let wet = 0;
    let coldest = Infinity;
    let warmest = -Infinity;
    for (let i = 0; i < surface.mass.length; i++) {
      if (!(surface.mass[i] > 0)) continue;
      liquid += surface.liquid[i];
      solid += surface.solid[i];
      wet++;
      coldest = Math.min(coldest, surface.temperature[i]);
      warmest = Math.max(warmest, surface.temperature[i]);
    }
    if (wet === 0) return '';
    const cell = surface.grid.cellSize ** 2;
    const lines = [
      row('water', `liquid ${grams(liquid)} · ice ${grams(solid)}`),
      row(
        'lies on',
        `${(wet * cell * 1e4).toFixed(0)} cm² of ${(surface.mass.length * cell * 1e4).toFixed(0)}`,
      ),
      row('its T', `${celsius(coldest)} … ${celsius(warmest)}`),
    ];
    if (shed > 0) lines.push(row('bodies shed onto it', `${perSecond(shed)}`));
    if (soaked > 0) lines.push(row('bodies soak up', `${perSecond(soaked)}`));
    if (Math.abs(heat) > 0.01) lines.push(row('heat to the bodies', `${signedWatts(heat)}`));
    return `<div class="card"><h4>floor</h4>${lines.join('')}</div>`;
  }

  // The air the subject sits in: its cells' mix where the air has a place, the scene's medium
  // otherwise
  private airAround(): Medium {
    const { air, gas, medium, rules } = this.scene;
    if (!air || gas) return medium;
    this.around ??= { ...medium, vapor: new Float64Array(medium.vapor.length) };
    const { body, base } = this.subject;
    return sampleAir(rules, air, bodyBox(body, base), this.around);
  }

  private airCard(): string {
    const { gas, air } = this.scene;
    const medium = this.airAround();
    const water = this.rules.substance('water');
    const lines = [
      row('oxygen', `${(medium.oxygen * 100).toFixed(1)} %`),
      row('water vapour', `${(medium.vapor[water.index] / 1000).toFixed(2)} kPa`),
      row('wind', `${medium.speed.toFixed(1)} m/s`),
    ];
    const kind = gas
      ? `closed box, ${gas.volume.toFixed(2)} m³`
      : air
        ? 'cells, around the specimen'
        : 'open, boundless';
    return `<div class="card"><h4>air · ${celsius(medium.temperature)}</h4><div class="none">${kind}</div>${lines.join('')}</div>`;
  }

  private links(): Link[] {
    const { rules, scene } = this;
    const nameOf = new Map<Carrier, string>(
      this.bodies.map((entry) => [entry.reactive, entry.name]),
    );
    const links: Link[] = [];
    for (const { name, reactive } of this.bodies) {
      for (const source of reactive.sources) {
        if (source.kind === 'bath' && reactive.body.mass > 0) {
          links.push({
            from: `heat source (${celsius(source.temperature)})`,
            to: name,
            what: `heat ${watts(reactive.body.flows.source)}`,
          });
        } else if (source.kind === 'pour') {
          links.push({
            from: 'pour',
            to: name,
            what: `${source.substance} ${perSecond(source.rate)} at ${celsius(source.temperature)}`,
          });
        }
      }
    }
    for (const contact of scene.contacts) {
      const a = nameOf.get(contact.a);
      const b = nameOf.get(contact.b);
      if (!a || !b) continue;
      const heat = contact.heat ?? 0;
      if (Math.abs(heat) > FAINT_WATTS) {
        links.push({
          from: heat > 0 ? b : a,
          to: heat > 0 ? a : b,
          what: `heat ${watts(Math.abs(heat))} by contact`,
        });
      }
      const liquid = contact.liquid ?? 0;
      if (Math.abs(liquid) > FAINT_RATE) {
        links.push({
          from: liquid > 0 ? b : a,
          to: liquid > 0 ? a : b,
          what: `liquid ${perSecond(Math.abs(liquid))} soaking across`,
        });
      }
    }
    for (const exposure of scene.exposures) {
      const source = nameOf.get(exposure.sources[0]);
      const target = nameOf.get(exposure.target);
      const heat = exposure.heat ?? 0;
      if (source && target && heat > FAINT_WATTS) {
        links.push({ from: `${source}'s flame`, to: target, what: `heat ${signedWatts(heat)}` });
      }
    }
    for (const sight of scene.sights) {
      const a = nameOf.get(sight.a);
      const b = nameOf.get(sight.b);
      if (!a || !b || !(Math.abs(sight.heat) > FAINT_WATTS)) continue;
      links.push({
        from: sight.heat > 0 ? b : a,
        to: sight.heat > 0 ? a : b,
        what: `heat ${watts(Math.abs(sight.heat))} by radiation`,
      });
    }
    for (const { name, reactive } of this.bodies) {
      const { body } = reactive;
      const flows = this.flows.get(reactive) ?? body.flows;
      const drain = reactive.drain && nameOf.get(reactive.drain);
      if (drain && flows.runoff > FAINT_RATE) {
        links.push({
          from: name,
          to: drain,
          what: `liquid ${perSecond(flows.runoff)} running off`,
        });
      }
      for (const substance of rules.substances) {
        const rate = flows.emission[substance.index];
        if (!(rate > FAINT_RATE)) continue;
        const label =
          substance.liquid >= 0
            ? `${substance.id} vapour (${this.vaporizing(body, substance.index)})`
            : substance.id;
        links.push({ from: name, to: 'air', what: `${label} ${perSecond(rate)}` });
      }
      // Radiation to the surroundings: what it exchanged with the bodies it sees is not the air's
      let seen = 0;
      for (const sight of scene.sights) {
        if (sight.a === reactive) seen += sight.heat;
        else if (sight.b === reactive) seen -= sight.heat;
      }
      const toAir = -(flows.convection + flows.radiation - seen) + flows.released;
      if (Math.abs(toAir) > FAINT_WATTS && body.mass > 0) {
        links.push({
          from: toAir > 0 ? name : 'air',
          to: toAir > 0 ? 'air' : name,
          what: `heat ${watts(Math.abs(toAir))}`,
        });
      }
    }
    return links;
  }
}

function row(label: string, value: string): string {
  return `<div class="row"><span>${label}</span><span>${value}</span></div>`;
}

function celsius(kelvin: number): string {
  return Number.isFinite(kelvin) ? `${(kelvin - 273.15).toFixed(1)} °C` : 'no temperature';
}

function grams(kilograms: number): string {
  const g = kilograms * 1000;
  if (g >= 0.1) return `${g.toFixed(2)} g`;
  return `${(g * 1000).toFixed(2)} mg`;
}

function perSecond(kilograms: number): string {
  return `${grams(kilograms)}/s`;
}

function watts(value: number): string {
  const size = Math.abs(value);
  if (size >= 1000) return `${(value / 1000).toFixed(2)} kW`;
  return `${value.toFixed(size >= 10 ? 0 : 2)} W`;
}

function signedWatts(value: number): string {
  const text = `${value > 0 ? '+' : ''}${watts(value)}`;
  return `<span class="${value > 0 ? 'hot' : 'cold'}">${text}</span>`;
}

// A thick body's temperatures from its surface to its middle; a thin one's one temperature
function layerTemperatures(reactive: ReactiveBodyComponent): string {
  const held = reactive.layers.filter((layer) => layer.mass > 0);
  if (held.length < 2) return celsius((held[0] ?? reactive.body).temperature);
  return `${celsius(held[0].temperature)} surface → ${celsius(held[held.length - 1].temperature)} middle`;
}

// A thick body's layers from its surface in: each one's temperature and thickness
function layerRows(reactive: ReactiveBodyComponent): string {
  const { layers } = reactive;
  if (layers.length < 2) return '';
  const cells = layers.map((layer) =>
    layer.mass > 0
      ? `${celsius(layer.temperature)} · ${((layer.thickness ?? 0) * 1000).toFixed(1)} mm`
      : 'empty',
  );
  return `<h5>layers, surface first</h5>${cells.map((cell, i) => row(`${i + 1}`, cell)).join('')}`;
}
