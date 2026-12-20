import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SoundEmitterComponent } from '../../components/audio/SoundEmitterComponent';
import type { Entity } from '../ecs/Entity';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const scratch = new Float32Array(1);
const bits = new Uint32Array(scratch.buffer);

function mix(hash: number, value: number): number {
  scratch[0] = value;
  return Math.imul(hash ^ bits[0], FNV_PRIME) >>> 0;
}

/**
 * A fingerprint of where everything is: every placed entity's position and rotation, bit for bit
 * at float precision. Two runs whose fingerprints agree step for step took the same course. The
 * entities' own hashes are summed, so the order they were created in (which concurrent loads
 * decide) does not count, only where they are. An entity there for one sound only is left out: it
 * lives as long as the sound is heard, by the audio device's clock.
 */
export function worldDigest(entities: Iterable<Entity>): number {
  let sum = 0;
  for (const entity of entities) {
    const transform = entity.tryGetComponent(Transform3DComponent);
    if (!transform || entity.tryGetComponent(SoundEmitterComponent)?.once) continue;
    let hash = FNV_OFFSET;
    for (const value of transform.position) hash = mix(hash, value);
    for (const value of transform.rotation) hash = mix(hash, value);
    sum = (sum + hash) >>> 0;
  }
  return sum;
}
