import type { Locale } from '../i18n/text';
import type { Messages } from '../hgrp/components/messages';

// The wuwa page's notice, in the shape of the HGRP viewer's (hgrp/components/AboutDialog.tsx)

export const WUWA_ABOUT: Record<Locale, Messages['about']> = {
  en: {
    title: 'About Wuwa Viewer',
    intro:
      'Wuwa Viewer is a personal rendering study: a hobby WebGPU renderer that re-implements the ' +
      'character shading of Wuthering Waves, used to learn and test real-time rendering ' +
      'techniques. It has no commercial purpose of any kind — it is free, carries no ads and ' +
      'earns no revenue.',
    wip: 'It is a work in progress: expect differences from the game and other visual issues.',
    ownership: 'Ownership',
    ownershipText:
      'All characters, models, textures and animations shown here belong to Kuro Games, and ' +
      'ownership of them always remains with the official rights holders. They are used solely ' +
      'for study and non-commercial exchange. This project is unofficial and is not affiliated ' +
      'with or endorsed by Kuro Games.',
    assetFormatText:
      'The viewer does not serve these assets as ordinary model, texture or animation files. They ' +
      'are published only in a private, encrypted package format that this viewer reads for ' +
      'display and that no common tool opens. The site offers no downloads, and nothing it shows may be extracted, redistributed or ' +
      'reused elsewhere.',
    removalBefore:
      'If you hold rights to any of this content and want it removed, please contact the maintainer on ',
    removalAfter: '; it will be taken down promptly.',
    beforeYouStart: 'Before you start',
    requirements:
      'The viewer needs a browser with WebGPU and hardware acceleration — a current desktop ' +
      'Chrome or Edge works best. Each character downloads tens of MB when first put on stage, ' +
      'and each animation up to a few megabytes; downloads stay cached in your browser for ' +
      'later visits. Wi-Fi is recommended on metered connections.',
    credits: 'Credits',
    originalAuthorBefore: 'Originally created by ',
    modifiedByBefore: '; modified and maintained by ',
    attributionAfter: '.',
    builtWith: 'Built with ',
    listSeparator: ', ',
    listLastSeparator: ' and ',
    hdriBefore: '. Environment lighting uses HDRIs from ',
    hdriAfter: ' (CC0).',
    lastUpdated: (date: string) => `Last updated ${date}`,
    gotIt: 'Got it',
  },
  zh: {
    title: '关于 Wuwa Viewer',
    intro:
      'Wuwa Viewer 是一个个人渲染学习项目：用业余时间写的 WebGPU 渲染器，重新实现《鸣潮》' +
      '的角色着色，用来学习和试验实时渲染技术。它没有任何商业目的：免费、无广告、不产生任何收入。',
    wip: '项目仍在开发中：画面会与游戏有出入，也可能有其他显示问题。',
    ownership: '版权归属',
    ownershipText:
      '这里展示的所有角色、模型、贴图和动画均属于库洛游戏（Kuro Games），其所有权始终归官方权利人。' +
      '它们仅用于学习与非商业交流。本项目为非官方项目，与库洛游戏无任何关联，也未获其认可。',
    assetFormatText:
      '本站不以普通的模型、贴图或动画文件提供这些资产：它们只以私有的加密封装格式发布，仅供本查看器读取显示，' +
      '常见工具无法打开。本站不提供任何下载，' +
      '也不允许对其中展示的内容进行提取、二次分发或另作他用。',
    removalBefore: '如果你是相关内容的权利人并希望将其移除，请通过 ',
    removalAfter: ' 联系维护者，我们会尽快下架。',
    beforeYouStart: '使用前须知',
    requirements:
      '查看器需要支持 WebGPU 并开启硬件加速的浏览器，最新的桌面版 Chrome 或 Edge 效果最好。' +
      '每个角色第一次上场时下载几十 MB，每个新动作最多几 MB；下载的内容会缓存在浏览器里，下次访问无需重新下载。' +
      '按流量计费的网络建议使用 Wi-Fi。',
    credits: '致谢',
    originalAuthorBefore: '原作者：',
    modifiedByBefore: '；二次修改与维护：',
    attributionAfter: '。',
    builtWith: '本项目基于 ',
    listSeparator: '、',
    listLastSeparator: ' 和 ',
    hdriBefore: ' 构建。环境光照使用来自 ',
    hdriAfter: ' 的 HDRI（CC0）。',
    lastUpdated: (date: string) => `最后更新于 ${date}`,
    gotIt: '知道了',
  },
};
