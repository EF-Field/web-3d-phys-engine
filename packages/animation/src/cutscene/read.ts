import { CUTSCENE_FORMAT, type Cutscene } from './types';

/**
 * Checks parsed JSON is a cutscene whose references within itself hold; throws naming what is
 * wrong. What it names outside itself (clips, sounds) is checked by whoever loads those.
 */
export function readCutscene(data: unknown): Cutscene {
  const cutscene = data as Cutscene;
  if (cutscene?.format !== CUTSCENE_FORMAT) throw new Error('not a cutscene of this format');
  const fail = (what: string): never => {
    throw new Error(`cutscene ${cutscene.id}: ${what}`);
  };
  if (!(cutscene.duration > 0)) fail('no duration');
  const { loop } = cutscene;
  if (
    loop &&
    !(
      loop.start >= 0 &&
      loop.duration > 0 &&
      loop.start + loop.duration <= cutscene.duration + 1e-6
    )
  ) {
    fail('a loop outside its duration');
  }
  for (const track of ['actors', 'shots', 'sounds', 'lines', 'screen'] as const) {
    if (!Array.isArray(cutscene[track])) fail(`no ${track}`);
  }
  const actors = new Map(cutscene.actors.map((actor) => [actor.id, actor]));
  if (actors.size !== cutscene.actors.length) fail('two actors of one id');
  for (const actor of cutscene.actors) {
    const carriers = new Set([actor.id]);
    let carrier = actor.carriedBy?.actor;
    while (carrier !== undefined) {
      if (!actors.has(carrier)) fail(`${actor.id} is carried by no actor: ${carrier}`);
      if (carriers.has(carrier)) fail(`${actor.id} is carried in a circle`);
      carriers.add(carrier);
      carrier = actors.get(carrier)!.carriedBy?.actor;
    }
  }
  for (const { actor } of cutscene.sounds) {
    if (actor !== undefined && !actors.has(actor)) fail(`a voice of no actor: ${actor}`);
  }
  const lights = cutscene.lights ?? [];
  if (new Set(lights.map(({ source }) => source)).size !== lights.length) {
    fail('one light listed twice');
  }
  for (const { source, dimmer, path } of lights) {
    if (dimmer && !(dimmer.sampleRate > 0 && dimmer.values.length > 0)) {
      fail(`a dimmer of ${source} that says nothing`);
    }
    if (
      path &&
      !(path.sampleRate > 0 && path.positions.length > 0 && path.positions.length % 3 === 0)
    ) {
      fail(`a path of ${source} that says nothing`);
    }
  }
  const items = [
    ...cutscene.shots,
    ...cutscene.sounds,
    ...cutscene.actors.flatMap(({ body, face, lip }) => [...body, ...face, ...lip]),
  ];
  for (const { source, in: from, out: to, speed = 1 } of items) {
    if (!(to >= from) || !(speed > 0)) fail(`a cut of ${source} that plays nothing`);
  }
  return cutscene;
}
