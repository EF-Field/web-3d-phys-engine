import { AlertDialog, Button, Flex, IconButton, Text } from '@radix-ui/themes';
import type { GPUFailureReason } from '@renderer/webGPU/core/GPUFailure';
import { X } from 'lucide-react';
import { type Messages, useMessages } from '../hgrp/components/messages';

export function gpuFailureText(reason: GPUFailureReason, t: Messages['load']['gpu']) {
  switch (reason) {
    case 'unsupported':
      return t.unsupported;
    case 'noAdapter':
    case 'noDevice':
      return t.unavailable;
    case 'deviceLost':
      return t.lost;
  }
}

/** Tells the visitor why nothing is drawn and what to do about it, in the order to try. */
export function GPUFailureDialog({ reason, error }: { reason: GPUFailureReason; error: string }) {
  const m = useMessages();
  const t = m.load.gpu;
  const { title, about, steps } = gpuFailureText(reason, t);
  return (
    <AlertDialog.Root defaultOpen>
      <AlertDialog.Content maxWidth="480px">
        <Flex justify="between" align="start" gap="3">
          <AlertDialog.Title size="4">{title}</AlertDialog.Title>
          <AlertDialog.Cancel>
            <IconButton size="1" variant="ghost" color="gray" aria-label={m.common.close}>
              <X size={14} />
            </IconButton>
          </AlertDialog.Cancel>
        </Flex>
        <AlertDialog.Description size="2">{about}</AlertDialog.Description>
        <ol className="hgrp-gpu-failure-steps">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Text as="p" size="1" color="gray" className="hgrp-gpu-failure-error">
          {t.detail}: {error}
        </Text>
        <Flex justify="end" mt="4">
          <Button size="2" onClick={() => window.location.reload()}>
            {t.reload}
          </Button>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}
