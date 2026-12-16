import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CastCenter,
  type CastEffect,
  type CastEnergy,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  realMotionGain,
} from '../../../components/combat/MotionSourceComponent';
import { StrikingLimbsComponent } from '../../../components/combat/StrikingLimbsComponent';
import { WeaponBladeComponent } from '../../../components/combat/WeaponBladeComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { WaveComponent } from '../../../components/physics/WaveComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { System } from '../../../core/ecs/System';
import { World } from '../../../core/ecs/World';
import { CollisionWorldSystem } from '../../physics/CollisionWorldSystem';
import { BurstSystem } from '../../physics/BurstSystem';
import { CastEffectSystem } from '../CastEffectSystem';
import { MotionEffectSystem } from '../MotionEffectSystem';

describe('MotionEffectSystem', () => {
  let world: World;
  let out: WorldActionsComponent;
  let casts: CastEffectsComponent;
  let source: MotionSourceComponent;
  let body: Transform3DComponent;
  let weapon: Transform3DComponent;
  const dt = 1 / 60;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new CastEffectSystem());
    world.addSystem(new MotionEffectSystem());
    world.addSystem(new BurstSystem());
    const scene = world.createEntity('object');
    out = new WorldActionsComponent();
    scene.addComponent(out);
    world.addEntity(scene);
    const host = world.createEntity('object');
    casts = new CastEffectsComponent();
    source = new MotionSourceComponent({
      mass: 60,
      volume: 0.065,
      height: 1.65,
      weaponMass: 6,
      jumpHeight: 2.1,
      gain: realMotionGain(),
    });
    body = new Transform3DComponent({ position: [0, 0, 0] });
    host.addComponent(casts);
    host.addComponent(source);
    host.addComponent(body);
    world.addEntity(host);
    const held = world.createEntity('object');
    weapon = new Transform3DComponent({ position: [0, 1, 0] });
    held.addComponent(weapon);
    held.addComponent(
      new WeaponBladeComponent({
        host: host.id,
        from: [0, 0, 0],
        to: [0, 0, 1.2],
        radius: 0.075,
        normal: [1, 0, 0],
        thickness: 0.01,
      }),
    );
    world.addEntity(held);
  });

  const cast = (effect: CastEffect) => {
    const move = { effect, seconds: Infinity, dealt: false };
    casts.active.push(move);
    return move;
  };
  const blast = (energy: number | CastEnergy, center: CastCenter = 'caster'): CastEffect => ({
    kind: 'lay',
    center,
    ground: 50,
    effect: { kind: 'blast', energy },
  });
  const sweep = (tier: 'attack' | 'skill', share: number): CastEffect => ({
    kind: 'sweep',
    tier,
    share,
  });
  const total = () =>
    out.dealt.reduce(
      (sum, action) => sum + (action.kind === 'push' ? Math.hypot(...action.impulse) : 0),
      0,
    );
  const of = <K extends (typeof out.dealt)[number]['kind']>(kind: K) =>
    out.dealt.filter((action) => action.kind === kind) as Extract<
      (typeof out.dealt)[number],
      { kind: K }
    >[];

  // One drag: that of a body of 0.065 m³ and 1.65 m walking at 3 m/s through still air over a
  // step, ½·ρ·C_d·A·v²·dt of momentum less what the air loses of it as it picks up speed
  const expectWalk = () => {
    expect(of('push')).toHaveLength(0);
    expect(of('drag')).toHaveLength(1);
    const [{ shape, toward, taken }] = of('drag');
    expect(toward[0]).toBeCloseTo(3, 5);
    const given = taken * 3 * Physics.const.AIR_DENSITY * Physics.Volume.measure(shape);
    const width = Math.sqrt(0.065 / 1.65);
    const first = Physics.const.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5;
    expect(given).toBeCloseTo(first * (1 - taken), 6);
  };

  it('deals nothing while no move is on and nothing moves', async () => {
    await world.updateRender(dt);
    weapon.setPosition([0.25, 1, 0]);
    await world.updateRender(dt);
    expect(out.dealt).toHaveLength(0);
  });

  it('deals what a sweeping blade went through, frame by frame, up to the weapon’s momentum', async () => {
    await world.updateRender(dt);
    const move = cast(sweep('attack', 0.6));
    weapon.setPosition([0.25, 1, 0]);
    await world.updateRender(dt);
    // What it hits, and the air it pushes
    expect(of('sweep')).toHaveLength(1);
    expect(of('sweep')[0]).toMatchObject({ tier: 'attack', dt });
    expect(of('push')).toHaveLength(1);
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    expect(out.sweeping).toEqual([of('sweep')[0].strike]);
    // A share far above a real blade's: the weapon's 6 kg at 15 m/s bounds what it gives
    out.dealt.length = 0;
    move.effect = sweep('attack', 1e4);
    casts.active[0] = { effect: sweep('attack', 1e4), seconds: Infinity, dealt: false };
    for (let i = 2; i < 10; i++) {
      weapon.setPosition([0.25 * i, 1, 0]);
      await world.updateRender(dt);
    }
    expect(total()).toBeCloseTo(90, 3);
  });

  it('sweeps nothing with a blade carried slower than a swing, however long its sweep is on', async () => {
    await world.updateRender(dt);
    cast(sweep('attack', 0.6));
    // 2 m/s, a weapon carried at a walk
    for (let i = 1; i < 10; i++) {
      weapon.setPosition([(2 / 60) * i, 1, 0]);
      await world.updateRender(dt);
    }
    expect(of('sweep')).toHaveLength(0);
    expect(of('push')).toHaveLength(0);
  });

  it('sweeps as thin a sheet as the blade is where it cuts edge first, as wide as it is flat first', async () => {
    await world.updateRender(dt);
    cast(sweep('attack', 0.6));
    // Along y: its 1 cm edge goes first
    weapon.setPosition([0, 1.25, 0]);
    await world.updateRender(dt);
    expect(of('sweep')[0].radius).toBeCloseTo(0.005, 9);
    // Along x: its 15 cm flat side does
    weapon.setPosition([0.25, 1.25, 0]);
    await world.updateRender(dt);
    expect(of('sweep')[1].radius).toBeCloseTo(0.075, 9);
  });

  it('meets the air with the blade’s thickness when it cuts edge first', async () => {
    await world.updateRender(dt);
    cast(sweep('attack', 0.6));
    // Along y: across the blade in its flat side, so its 1 cm edge goes first
    weapon.setPosition([0, 1.25, 0]);
    await world.updateRender(dt);
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * 1.2 * 0.01 * 0.25 * 15 * 0.6, 6);
  });

  it('gives the air a walking body’s drag, none to air keeping pace, none where it was put', async () => {
    await world.updateRender(dt);
    body.setPosition([0.05, 0, 0]);
    await world.updateRender(dt);
    expectWalk();
    out.dealt.length = 0;
    body.setPosition([20, 0, 0]);
    await world.updateRender(dt);
    expect(out.dealt).toHaveLength(0);
    const scene = world.createEntity('object');
    const flow = new AirFlowComponent();
    // One cell of air moving along x at the walk's speed
    flow.field = {
      unit: 1,
      origin: [-10, -10, -10],
      cellSize: 40,
      nx: 1,
      ny: 1,
      nz: 1,
      u: [3, 3],
      v: [0, 0],
      w: [0, 0],
      density: [Physics.const.AIR_DENSITY],
      wind: [3, 0, 0],
      ambientDensity: Physics.const.AIR_DENSITY,
    };
    scene.addComponent(flow);
    world.addEntity(scene);
    body.setPosition([20.05, 0, 0]);
    await world.updateRender(dt);
    expect(total()).toBe(0);
    for (const { taken } of of('drag')) expect(taken).toBeCloseTo(0, 5);
  });

  it('scales a sweep by the character’s strike gain and its tier’s gain, never the walk', async () => {
    source.gain = { ...realMotionGain(), strike: 2, tier: { attack: 1, skill: 3, ultimate: 5 } };
    await world.updateRender(dt);
    cast(sweep('skill', 0.6));
    weapon.setPosition([0.25, 1, 0]);
    await world.updateRender(dt);
    expect(total()).toBeCloseTo(6 * Physics.const.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    out.dealt.length = 0;
    casts.active.length = 0;
    body.setPosition([0.05, 0, 0]);
    await world.updateRender(dt);
    expectWalk();
  });

  it('sets off an impact around the caster once, as heavy as its fall and the impact gain', async () => {
    source.gain = {
      ...realMotionGain(),
      impact: 2,
      tier: { attack: 1, skill: 1, ultimate: 4 },
      ground: 0,
    };
    // Up to 1.5 m, then a dive far faster than a fall (held a frame on the way down)
    body.setPosition([0, 1, 0]);
    await world.updateRender(dt);
    body.setPosition([0, 1.5, 0]);
    await world.updateRender(dt);
    body.setPosition([0, 1.4, 0]);
    await world.updateRender(dt);
    await world.updateRender(dt);
    body.setPosition([0, 0, 0]);
    await world.updateRender(dt);
    await world.updateRender(dt);
    cast(blast({ of: 'fall' }));
    await world.updateRender(dt);
    await world.updateRender(dt);
    const blasts = of('blast');
    expect(blasts).toHaveLength(1);
    const { base, radius, height } = blasts[0].shape;
    expect(base).toEqual([0, 0, 0]);
    // The energy of its fall from 1.5 m with its weapon, twice over
    const energy = 66 * Physics.const.GRAVITY * 1.5 * 2;
    const air = Physics.const.AIR_DENSITY * Math.PI * radius * radius * height;
    expect(0.5 * air * blasts[0].speed ** 2).toBeCloseTo(energy, 2);
    expect(blasts[0].impulse).toBeCloseTo(air * blasts[0].speed, 6);
  });

  it('slams where its move puts it in the caster’s frame, by the gain of the move’s tier', async () => {
    const slam = async (tier?: 'attack' | 'ultimate') => {
      out.dealt.length = 0;
      cast(blast({ of: 'plunge', times: 1, tier }, { onCaster: [0, 0, 2.5] }));
      await world.updateRender(dt);
      const [{ shape, speed }] = of('blast');
      expect(shape.base[2]).toBeCloseTo(2.5, 6);
      return 0.5 * Physics.const.AIR_DENSITY * Physics.Volume.measure(shape) * speed ** 2;
    };
    const { attack, ultimate } = source.gain.tier;
    const plain = await slam();
    expect((await slam('attack')) / plain).toBeCloseTo(attack, 6);
    expect((await slam('ultimate')) / plain).toBeCloseTo(ultimate, 6);
  });

  it('blows up with the energy it is given, however strong its caster is', async () => {
    cast(blast(5000));
    await world.updateRender(dt);
    const [{ shape, speed }] = of('blast');
    const air = Physics.const.AIR_DENSITY * Physics.Volume.measure(shape);
    // Half into the air
    expect(0.5 * air * speed ** 2).toBeCloseTo(2500, 4);
  });

  it('sets off a slam on the ground under its center, its coefficient times a plunge from the top of a jump', async () => {
    class Ground extends System {
      constructor() {
        super(CollisionWorldSystem.systemName, 0, 'render');
      }
      update(): void {}
      castGround(origin: [number, number, number], _: unknown, maxDistance: number) {
        return origin[1] >= 0 && origin[1] <= maxDistance
          ? { point: [origin[0], 0, origin[2]], normal: [0, 1, 0], distance: origin[1] }
          : undefined;
      }
    }
    world.addSystem(new Ground());
    // In the air, 2 m over the ground: the slam still hits the ground under it
    body.setPosition([1, 2, 0]);
    await world.updateRender(dt);
    cast(blast({ of: 'plunge', times: 3 }));
    await world.updateRender(dt);
    await world.updateRender(dt);
    const blasts = of('blast');
    expect(blasts).toHaveLength(1);
    const { base, radius, height } = blasts[0].shape;
    expect(base).toEqual([1, 0, 0]);
    const energy = 3 * 66 * Physics.const.GRAVITY * 2.1;
    // Half into the air, half into the ground (the real gain's share)
    const air = Physics.const.AIR_DENSITY * Math.PI * radius * radius * height;
    expect(0.5 * air * blasts[0].speed ** 2).toBeCloseTo(energy / 2, 2);
    // The ground's half sets a wave running over it from there, an entity of its own
    expect(of('kick')).toHaveLength(0);
    // and the air's a wave through the air, as wide as the blast
    const waves = world.getEntitiesWithComponents([WaveComponent]);
    const ofMedium = (medium: string) =>
      waves
        .map((entity) => ({
          wave: entity.getComponent<WaveComponent>(WaveComponent.componentName),
          at: entity
            .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
            .getPosition(),
        }))
        .filter(({ wave }) => wave.medium === medium);
    expect(waves).toHaveLength(2);
    expect(ofMedium('ground')[0].wave.energy).toBeCloseTo(energy / 2, 6);
    expect(ofMedium('ground')[0].at).toEqual([1, 0, 0]);
    expect(ofMedium('air')[0].wave.energy).toBeCloseTo(energy / 2, 6);
    expect(ofMedium('air')[0].wave.law.width).toBeCloseTo(radius, 9);
    expect(ofMedium('air')[0].at).toEqual([1, 0, 0]);
  });

  it('sets off no impact where a blade comes down onto the ground: only a cast’s impact does', async () => {
    // Flat ground at y = 0
    class Ground extends System {
      constructor() {
        super(CollisionWorldSystem.systemName, 0, 'render');
      }
      update(): void {}
      castGround(origin: [number, number, number], _: unknown, maxDistance: number) {
        return origin[1] >= 0 && origin[1] <= maxDistance
          ? { point: [origin[0], 0, origin[2]], normal: [0, 1, 0], distance: origin[1] }
          : undefined;
      }
    }
    world.addSystem(new Ground());
    // The blade held flat 0.3 m over the ground, brought down at 9 m/s
    weapon.setPosition([0, 0.3, 0]);
    await world.updateRender(dt);
    weapon.setPosition([0, 0.15, 0]);
    await world.updateRender(dt);
    expect(out.dealt.filter((action) => action.kind === 'blast')).toHaveLength(0);
    // Onto the ground
    weapon.setPosition([0, 0, 0]);
    await world.updateRender(dt);
    expect(out.dealt.filter((action) => action.kind === 'blast')).toHaveLength(0);
  });

  describe('a body striking with its fists', () => {
    // Two nodes, elbow and wrist, 0.3 m apart along z at shoulder height; the wrist's fist on
    // past it by a third of that
    const fists = (armed: boolean) => {
      const skeleton = new SkeletonComponent();
      const pose = new Float32Array(32);
      const place = (node: number, x: number, z: number) => {
        pose.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1.4, z, 1], node * 16);
      };
      place(0, 0, 0);
      place(1, 0, 0.3);
      skeleton.worldMatrices = pose;
      const host = world.getEntitiesWithComponents([CastEffectsComponent])[0];
      host.addComponent(skeleton);
      const limbs = new StrikingLimbsComponent({
        limbs: [{ from: 'RightLowerArm', to: 'RightHand', reach: 1 / 3, radius: 0.05 }],
        share: 0.022,
      });
      limbs.nodes = Int32Array.from([0, 1]);
      host.addComponent(limbs);
      if (!armed) {
        const held = world.getEntitiesWithComponents([WeaponBladeComponent])[0];
        held.addComponent(new MeshRenderComponent({ visible: false, castShadow: false }));
      }
      return place;
    };

    it('sweeps the fist through what it swings past while no weapon of its is drawn', async () => {
      const place = fists(false);
      await world.updateRender(dt);
      cast(sweep('attack', 0.6));
      // The arm swung 0.25 m along x in a frame: 15 m/s
      place(0, 0.25, 0);
      place(1, 0.25, 0.3);
      await world.updateRender(dt);
      const [fist] = of('sweep');
      fist.from.forEach((x, k) => expect(x).toBeCloseTo([0.25, 1.4, 0][k], 6));
      expect(fist.to[2]).toBeCloseTo(0.4, 6);
      expect(fist.radius).toBeCloseTo(0.05, 9);
      expect(fist.mass).toBeCloseTo(60 * 0.022, 9);
    });

    it('sweeps nothing with its fists while it holds a drawn weapon: the weapon strikes', async () => {
      const place = fists(true);
      await world.updateRender(dt);
      cast(sweep('attack', 0.6));
      place(0, 0.25, 0);
      place(1, 0.25, 0.3);
      weapon.setPosition([0.25, 1, 0]);
      await world.updateRender(dt);
      expect(of('sweep')).toHaveLength(1);
      expect(of('sweep')[0].radius).not.toBeCloseTo(0.05, 3);
    });
  });

  it('takes a reused source for a body it has not seen, not the last one’s motion', async () => {
    body.setPosition([0, 2, 0]);
    await world.updateRender(dt);
    body.setPosition([0, 1.8, 0]);
    await world.updateRender(dt);
    expect(source.fallFrom).toBe(2);
    expect(of('drag')).toHaveLength(1);
    // Released and taken again for a character standing elsewhere
    source.recreate({
      mass: 60,
      volume: 0.065,
      height: 1.65,
      weaponMass: 6,
      jumpHeight: 2.1,
      gain: realMotionGain(),
    });
    out.dealt.length = 0;
    body.setPosition([20, 0, 0]);
    await world.updateRender(dt);
    expect(of('push')).toHaveLength(0);
    expect(of('drag')).toHaveLength(0);
    expect(source.fallFrom).toBe(0);
  });
});
