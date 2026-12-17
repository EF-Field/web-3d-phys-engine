import { Button, Dialog, Flex } from '@radix-ui/themes';
import { shortcutSections } from '../../shortcuts';
import { useMessages } from './messages';
import { useText } from './hooks';

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const m = useMessages();
  const tx = useText();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="760px">
        <Dialog.Title>{m.shortcuts.title}</Dialog.Title>
        <Dialog.Description size="2" mb="3">
          {m.shortcuts.description}
        </Dialog.Description>
        <div className="hgrp-shortcuts">
          {shortcutSections().map((section) => (
            <section key={section.group} className="hgrp-shortcuts-group">
              <h3 className="hgrp-settings-group-title">{tx(section.title)}</h3>
              <dl className="hgrp-shortcuts-list">
                {section.rows.map((row) => (
                  <div key={row.description.en} className="hgrp-shortcuts-row">
                    <dt>
                      {row.keys.map((key) => (
                        <kbd key={key} className="hgrp-kbd">
                          {key}
                        </kbd>
                      ))}
                    </dt>
                    <dd>{tx(row.description)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <Flex justify="end" mt="4">
          <Dialog.Close>
            <Button size="1" variant="soft" color="gray">
              {m.common.close}
            </Button>
          </Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}
