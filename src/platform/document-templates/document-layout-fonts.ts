import { readFileSync } from 'node:fs';

const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const fonts = [
  {
    family: 'Inter',
    package: '@fontsource-variable/inter',
    file: 'inter-latin-wght-normal.woff2',
    weight: '400 600',
  },
  {
    family: 'Space Grotesk',
    package: '@fontsource/space-grotesk',
    file: 'space-grotesk-latin-700-normal.woff2',
    weight: '700',
  },
];

let fontStyles: string | undefined;

/** Embed the reference fonts so printing does not depend on fetching the Latin faces. */
export function getDocumentLayoutFontCss(): string {
  return fontStyles ??= fonts.map((font) => {
    const license = readFileSync(require.resolve(`${font.package}/LICENSE`), 'utf8').trim();
    const data = readFileSync(require.resolve(`${font.package}/files/${font.file}`)).toString('base64');
    return [
      `/* ${license} */`,
      `@font-face{font-family:'${font.family}';font-style:normal;font-weight:${font.weight};font-display:block;` +
        `src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${latin}}`,
    ].join('\n');
  }).join('\n');
}
