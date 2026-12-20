import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SpawnedHostComponent } from '../../../components/combat/SpawnedHostComponent';
import { ParticleRenderComponent } from '../../../components/rendering/ParticleRenderComponent';
import { SkillVisibilityComponent } from '../../../components/rendering/SkillVisibilityComponent';
import { VisibilityParentComponent } from '../../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { isDrawn } from '../visibility';

describe('isDrawn', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
  });

  function add(visible: boolean, kind: 'mesh' | 'particles', parent?: Entity): Entity {
    const entity = world.createEntity(kind === 'particles' ? 'effect' : 'object');
    if (kind === 'mesh') {
      entity.addComponent(world.createComponent(MeshRenderComponent, { visible }));
    } else {
      const render = world.createComponent(ParticleRenderComponent, {}) as ParticleRenderComponent;
      render.visible = visible;
      entity.addComponent(render);
    }
    if (parent) {
      entity.addComponent(world.createComponent(VisibilityParentComponent, { parent: parent.id }));
    }
    world.addEntity(entity);
    return entity;
  }

  it('ANDs the switches up the chain', () => {
    const host = add(true, 'mesh');
    const effect = add(true, 'particles', host);
    const mesh = add(true, 'mesh', effect);
    expect(isDrawn(world, mesh)).toBe(true);

    host.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible = false;
    expect(isDrawn(world, effect)).toBe(false);
    expect(isDrawn(world, mesh)).toBe(false);
  });

  it('keeps an entity hidden by its own switch whatever its parent', () => {
    const host = add(true, 'mesh');
    expect(isDrawn(world, add(false, 'particles', host))).toBe(false);
  });

  it('hides an entity whose parent is not in the world', () => {
    const host = world.createEntity('object');
    const effect = add(true, 'particles', host);
    expect(isDrawn(world, effect)).toBe(false);
  });

  it('takes the entities drawn with a removed parent off the world with it', () => {
    const host = add(true, 'mesh');
    const effect = add(true, 'particles', host);
    world.removeEntity(host);
    expect(world.getEntityById(effect.id)).toBeUndefined();
  });

  describe('a skill that hides its caster', () => {
    function caster(scope: 'all' | 'model' | 'effects') {
      const host = add(true, 'mesh');
      host.addComponent(
        world.createComponent(SkillVisibilityComponent, {
          bySkill: new Map([['ult', [{ start: 1, end: 2, scope, show: false }]]]),
        }),
      );
      const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
      host.addComponent(cast);
      const weapon = add(true, 'mesh', host);
      const effect = add(true, 'particles', host);
      const effectMesh = add(true, 'mesh', effect);
      return { host, cast, weapon, effect, effectMesh };
    }

    it('hides the model and the models carried with it inside the window only', () => {
      const { host, cast, weapon, effect, effectMesh } = caster('model');
      cast.begin('ult', 0.5);
      expect(isDrawn(world, host)).toBe(true);
      cast.elapsed = 1.5;
      expect([host, weapon].map((e) => isDrawn(world, e))).toEqual([false, false]);
      expect([effect, effectMesh].map((e) => isDrawn(world, e))).toEqual([true, true]);
      cast.elapsed = 2;
      expect(isDrawn(world, host)).toBe(true);
    });

    it('leaves an entity the skill spawned in view, with what hangs on it', () => {
      const { host, cast, weapon } = caster('all');
      const double = add(true, 'mesh', host);
      double.addComponent(
        world.createComponent(SpawnedHostComponent, {
          source: host.id,
          owner: host.id,
          tags: [],
          lifetime: 1,
          unit: 1,
        }),
      );
      const glow = add(true, 'particles', double);
      cast.begin('ult', 1.5);
      expect([host, weapon, double, glow].map((e) => isDrawn(world, e))).toEqual([
        false,
        false,
        true,
        true,
      ]);
    });

    it('hides only the effects', () => {
      const { host, cast, weapon, effect, effectMesh } = caster('effects');
      cast.begin('ult', 1.5);
      expect([host, weapon, effect, effectMesh].map((e) => isDrawn(world, e))).toEqual([
        true,
        true,
        false,
        false,
      ]);
    });

    it('hides nothing between casts', () => {
      const { host, cast } = caster('all');
      cast.begin('ult', 1.5);
      expect(isDrawn(world, host)).toBe(false);
      cast.end('completed');
      expect(isDrawn(world, host)).toBe(true);
    });
  });
});
