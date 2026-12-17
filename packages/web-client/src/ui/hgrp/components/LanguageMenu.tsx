import { DropdownMenu } from '@radix-ui/themes';
import { setLocale } from '../../i18n/locale';
import { LOCALES, type Locale } from '../../i18n/text';
import { useLocale } from './hooks';

/** The languages to choose from, the current one marked: the content of a `DropdownMenu.Root`. */
export function LanguageMenuContent() {
  const locale = useLocale();
  return (
    <DropdownMenu.Content
      size="1"
      align="end"
      // Focus handed back to the trigger opens its tooltip, which then stays until the focus moves
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <DropdownMenu.RadioGroup value={locale} onValueChange={(value) => setLocale(value as Locale)}>
        {LOCALES.map(({ id, label }) => (
          <DropdownMenu.RadioItem key={id} value={id}>
            {label}
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Content>
  );
}
