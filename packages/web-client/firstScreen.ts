import fs from 'fs-extra';
import { resolve } from 'path';
import type { HtmlTagDescriptor, Plugin } from 'vite';

// What a page shows first, and what it asks for beside it. A stylesheet linked in the head holds
// back the whole picture until it is in, so the splash's few rules go into the page itself, and
// the workbench (a chunk the entry imports on demand, its styles with it) is preloaded, which
// holds back nothing: it downloads beside the engine and not after it.

const SPLASH_LINK = /<link rel="stylesheet" href="[^"]*src\/boot\.css" \/>/;
const WORKBENCH = /[\\/]web-client[\\/]src[\\/]ui[\\/](hgrp|wuwa)[\\/]mount\.tsx$/;

export function firstScreenPlugins(): Plugin[] {
  let base = '/';
  return [
    {
      name: 'inline-splash',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace(SPLASH_LINK, () => {
            const css = fs.readFileSync(resolve(import.meta.dirname, 'src/boot.css'), 'utf8');
            return `<style>\n${css}</style>`;
          }),
      },
    },
    {
      name: 'preload-workbench',
      apply: 'build',
      configResolved(config) {
        base = config.base;
      },
      transformIndexHtml: {
        order: 'post',
        handler(_, { bundle, chunk: entry }) {
          if (!bundle || !entry) return undefined;
          const visit = (file: string, seen: Set<string>): Set<string> => {
            const chunk = bundle[file];
            if (chunk?.type !== 'chunk' || seen.has(file)) return seen;
            seen.add(file);
            for (const imported of chunk.imports) visit(imported, seen);
            return seen;
          };
          const workbench = Object.values(bundle).find(
            (chunk) => chunk.type === 'chunk' && WORKBENCH.test(chunk.facadeModuleId ?? ''),
          );
          if (!workbench) return undefined;
          const linked = visit(entry.fileName, new Set());
          const files = [...visit(workbench.fileName, new Set())].filter(
            (file) => !linked.has(file),
          );
          const styles = new Set(
            files.flatMap((file) => {
              const chunk = bundle[file];
              return chunk.type === 'chunk' ? [...(chunk.viteMetadata?.importedCss ?? [])] : [];
            }),
          );
          const link = (attrs: Record<string, string>): HtmlTagDescriptor => ({
            tag: 'link',
            attrs: { ...attrs, crossorigin: '' },
            injectTo: 'head',
          });
          return [
            ...files.map((file) => link({ rel: 'modulepreload', href: base + file })),
            ...[...styles].map((file) => link({ rel: 'preload', as: 'style', href: base + file })),
          ];
        },
      },
    },
  ];
}
