// Gera public/providers.json (cor + path SVG por provedor) a partir do simple-icons.
// Roda no estágio de build da imagem; a imagem final não carrega o simple-icons.
import { writeFile } from 'node:fs/promises';
import * as icons from 'simple-icons';
import { BRANDS } from '../src/brands.js';

const bySlug = new Map(Object.values(icons).filter((i) => i?.slug).map((i) => [i.slug, i]));
const out = {};
for (const [name, b] of Object.entries(BRANDS)) {
  const icon = b.slug && bySlug.get(b.slug);
  if (b.slug && !icon) throw new Error(`ícone "${b.slug}" não existe no simple-icons`);
  out[name] = icon ? { hex: icon.hex, path: icon.path } : { hex: b.hex, abbr: b.abbr };
}
await writeFile(new URL('../public/providers.json', import.meta.url), JSON.stringify(out));
console.log(`providers.json: ${Object.keys(out).length} provedores`);
