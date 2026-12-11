import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { SkillWeaponComponent } from '../../../components/combat/SkillWeaponComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { carriedWeaponFrame } from '../carriedWeapon';

describe('carriedWeaponFrame', () => {
  let world: World;
  let host: Entity;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    host = world.createEntity('object');
    host.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    world.addEntity(host);
    const weapon = world.createEntity('object');
    const transform = world.createComponent(Transform3DComponent, {
      position: [0, 1, 0],
    }) as Transform3DComponent;
    // Where SocketSystem put it the frame before
    transform.parentMatrix = new Float32Array(mat4.fromTranslation(mat4.create(), [-100, 0, 0]));
    weapon.addComponent(transform);
    weapon.addComponent(
      world.createComponent(SocketComponent, {
        host: host.id,
        node: undefined,
        local: mat4.fromTranslation(mat4.create(), [0, 0, 2]),
      }),
    );
    weapon.addComponent(
      world.createComponent(SkillWeaponComponent, {
        host: host.id,
        index: 10,
        points: new Map([
          [
            'Muzzle',
            { node: 0, local: new Float32Array(mat4.fromTranslation(mat4.create(), [3, 0, 0])) },
          ],
        ]),
        mounts: {},
        bySkill: new Map(),
        shown: { idle: true, fight: true },
        fightTags: [],
      }),
    );
    world.addEntity(weapon);
  });

  it('places a socketed weapon on its host as it stands now, not where the sockets last put it', () => {
    host
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .setPosition([5, 0, 0]);
    const frame = carriedWeaponFrame(world, host, 10, 'Muzzle', mat4.create());
    expect(frame && [...mat4.getTranslation(new Float32Array(3), frame)]).toEqual([8, 1, 2]);
    expect(carriedWeaponFrame(world, host, 11, 'Muzzle', mat4.create())).toBeUndefined();
  });
});
