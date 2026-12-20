import { Button, Dialog, Flex, Heading, Link, Separator, Text } from '@radix-ui/themes';
import type { ReactNode } from 'react';
import { type Messages, useMessages } from './messages';

interface AboutDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The notice's wording when the stage is not the HGRP one
  text?: Messages['about'];
}

const ORIGINAL_AUTHOR_NAME = 'yorshka20';
const ORIGINAL_REPO = 'https://github.com/yorshka20/web-3d-phys-engine';
const MAINTAINER_NAME = 'KawakazeNotFound';
const MAINTAINER_REPO =
  import.meta.env.VITE_REPO_URL || 'https://github.com/EF-Field/web-3d-phys-engine';

// The build's date (vite.config define), in UTC so every visitor reads the same day
const BUILD_DATE = import.meta.env.VITE_BUILD_TIME.slice(0, 10);

// What the published page ships, with each package's declared license (its package.json)
const OPEN_SOURCE: readonly { name: string; url: string; license: string }[] = [
  { name: 'React', url: 'https://react.dev/', license: 'MIT' },
  { name: 'Radix Themes', url: 'https://www.radix-ui.com/themes', license: 'MIT' },
  { name: 'cmdk', url: 'https://github.com/pacocoursey/cmdk', license: 'MIT' },
  { name: 'Lucide', url: 'https://lucide.dev/', license: 'ISC' },
  { name: 'glTF Transform', url: 'https://gltf-transform.dev/', license: 'MIT' },
  { name: 'gl-matrix', url: 'https://glmatrix.net/', license: 'MIT' },
  {
    name: 'primitive-geometry',
    url: 'https://github.com/dmnsgn/primitive-geometry',
    license: 'MIT',
  },
  {
    name: 'chroma.js',
    url: 'https://github.com/gka/chroma.js',
    license: 'BSD-3-Clause, Apache-2.0',
  },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Flex direction="column" gap="2" mt="4">
      <Heading size="2" as="h3">
        {title}
      </Heading>
      {children}
    </Flex>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noreferrer">
      {children}
    </Link>
  );
}

// The site's notice: what the project is, who owns what it shows and how to ask for removal,
// what viewing costs, and the software it is built on. Opens by itself on a first visit
// (store: aboutOpen).
export function AboutDialog({ open, onOpenChange, text }: AboutDialogProps) {
  const own = useMessages().about;
  const t = text ?? own;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{t.title}</Dialog.Title>
        <Dialog.Description size="2">{t.intro}</Dialog.Description>

        <Text as="p" size="2" mt="3" color="gray">
          {t.wip}
        </Text>

        <Section title={t.ownership}>
          <Text as="p" size="2">
            {t.ownershipText}
          </Text>
          <Text as="p" size="2">
            {t.assetFormatText}
          </Text>
          <Text as="p" size="2">
            {t.removalBefore}
            <ExternalLink href={MAINTAINER_REPO}>{MAINTAINER_NAME} (GitHub)</ExternalLink>
            {t.removalAfter}
          </Text>
        </Section>

        <Section title={t.beforeYouStart}>
          <Text as="p" size="2">
            {t.requirements}
          </Text>
        </Section>

        <Section title={t.credits}>
          <Text as="p" size="2">
            {t.originalAuthorBefore}
            <ExternalLink href={ORIGINAL_REPO}>{ORIGINAL_AUTHOR_NAME}</ExternalLink>
            {t.modifiedByBefore}
            <ExternalLink href={MAINTAINER_REPO}>{MAINTAINER_NAME}</ExternalLink>
            {t.attributionAfter}
          </Text>
          <Text as="p" size="2">
            {t.builtWith}
            {OPEN_SOURCE.map((entry, index) => (
              <span key={entry.name}>
                {index > 0 &&
                  (index === OPEN_SOURCE.length - 1 ? t.listLastSeparator : t.listSeparator)}
                <ExternalLink href={entry.url}>{entry.name}</ExternalLink>{' '}
                <Text color="gray">({entry.license})</Text>
              </span>
            ))}
            {t.hdriBefore}
            <ExternalLink href="https://polyhaven.com/">Poly Haven</ExternalLink>
            {t.hdriAfter}
          </Text>
        </Section>

        <Separator size="4" my="4" />
        <Flex justify="between" align="center">
          <Text size="1" color="gray">
            {t.lastUpdated(BUILD_DATE)}
          </Text>
          <Dialog.Close>
            <Button size="2" variant="soft">
              {t.gotIt}
            </Button>
          </Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}
