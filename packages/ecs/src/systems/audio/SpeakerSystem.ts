import { speechSampler } from '@animation/facial/lipSync';
import { soundRandom } from '../../audio/random';
import { speechOf } from '../../audio/speech';
import { SpeakerComponent, type SpeechCue } from '../../components/audio/SpeakerComponent';
import { AnimEventsComponent } from '../../components/rendering/AnimEventsComponent';
import { FacialComponent } from '../../components/rendering/FacialComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { requestSound } from '../../entities/sound';
import { resolveGLTFModel } from '../animation/skeletonModel';

// The AnimationEvent a clip has its character say something at: its string names the trigger
const TRIGGER_VOICE = 'TriggerVoice';
// Seconds a line cut short by another fades over
const CUT_FADE = 0.05;
const WEIGHT = 50;

/**
 * Decides what each speaker says at the triggers it meets: a cue waits its rule's delay, comes by
 * its chance, not again within its cooldown, and picks one of its lines, not the same twice running;
 * the speaker says it unless it is saying something that may not be cut short. Its mouth follows
 * what is heard of it.
 */
export class SpeakerSystem extends System {
  // Seconds run, and when a rule's next line may come where all have one cooldown
  private elapsed = 0;
  private readonly cooling = new Map<string, number>();

  constructor() {
    super('SpeakerSystem', SystemPriorities.SPEECH, 'render');
  }

  update(deltaTime: number): void {
    this.elapsed += deltaTime;
    for (const entity of this.world.getEntitiesWithComponents([SpeakerComponent])) {
      const speaker = entity.getComponent<SpeakerComponent>(SpeakerComponent.componentName);
      speaker.clock += deltaTime;
      const { speaking, voices, waiting, cues, clock } = speaker;
      if (speaking?.sound.posted && (speaking.sound.posting?.done ?? true)) {
        this.cool(speaker, speaking.rule);
        speaker.speaking = undefined;
      }
      for (const event of entity.tryGetComponent(AnimEventsComponent)?.fired ?? []) {
        if (event.functionName !== TRIGGER_VOICE) continue;
        cues.push({ trigger: event.stringParameter, late: 0 });
      }
      for (const cue of cues) {
        const trigger = voices.triggers[cue.trigger];
        if (trigger) waiting.push({ cue, at: clock - cue.late + voices.rules[trigger.rule].delay });
      }
      cues.length = 0;
      this.moveLips(entity, speaker);
      const due = waiting.filter(({ at }) => at <= clock);
      if (due.length === 0) continue;
      speaker.waiting.splice(0, waiting.length, ...waiting.filter(({ at }) => at > clock));
      for (const { cue, at } of due) this.say(entity, speaker, { ...cue, late: clock - at });
    }
  }

  private say(entity: Entity, speaker: SpeakerComponent, cue: SpeechCue): void {
    const { voices, said, speaking, bank } = speaker;
    const { rule: name, voices: lines } = voices.triggers[cue.trigger];
    const rule = voices.rules[name];
    let event = cue.line;
    if (event === undefined) {
      if (soundRandom() >= rule.probability) return;
      if (this.isCooling(speaker, name)) return;
      let left = soundRandom() * lines.reduce((sum, { weight = WEIGHT }) => sum + weight, 0);
      let index = lines.findIndex(({ weight = WEIGHT }) => (left -= weight) < 0);
      if (index < 0) index = lines.length - 1;
      if (index === said.get(name)) index = (index + 1) % lines.length;
      said.set(name, index);
      event = lines[index].event;
    }
    this.cool(speaker, name);

    if (speaking) {
      const over = voices.rules[speaking.rule];
      const may =
        rule.interrupts === 'always' ||
        (rule.interrupts === 'abandoned' && over.interrupts === 'never');
      const outranks =
        rule.priority > over.priority || (rule.interruptsEqual && rule.priority === over.priority);
      if (!may || !outranks) return;
      speaking.sound.posting?.stop(CUT_FADE);
    }
    speaker.speaking = {
      rule: name,
      sound: requestSound(this.world, entity, {
        bank,
        event,
        kind: 'voice',
        late: cue.late,
        hold: cue.hold,
      }),
    };
  }

  private isCooling({ voices, cooling, clock }: SpeakerComponent, rule: string): boolean {
    return voices.rules[rule].shared
      ? this.elapsed < (this.cooling.get(rule) ?? 0)
      : clock < (cooling.get(rule) ?? 0);
  }

  private cool({ voices, cooling, clock }: SpeakerComponent, rule: string): void {
    const { shared, cooldown } = voices.rules[rule];
    if (shared) this.cooling.set(rule, this.elapsed + cooldown);
    else cooling.set(rule, clock + cooldown);
  }

  private moveLips(entity: Entity, speaker: SpeakerComponent): void {
    const face = entity.tryGetComponent(FacialComponent);
    if (!face) return;
    face.speech = undefined;
    const heard = speaker.speaking?.sound.posting?.heard();
    if (!heard || !speaker.mouth) {
      speaker.lips = undefined;
      return;
    }
    if (speaker.lips?.buffer !== heard.buffer) {
      const rig = resolveGLTFModel(entity)?.facial;
      if (!rig) return;
      const sampler = speechSampler(speechOf(heard.buffer), speaker.mouth(), rig);
      speaker.lips = { buffer: heard.buffer, sampler };
    }
    face.speech = { sampler: speaker.lips.sampler, time: heard.time };
  }
}
