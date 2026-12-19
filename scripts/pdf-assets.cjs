const fs = require('node:fs');
const path = require('node:path');
const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
const dest = path.resolve(__dirname, '../pdf');
fs.mkdirSync(dest, {recursive:true});
for (const item of ['build/pdf.min.mjs','build/pdf.worker.min.mjs','LICENSE','standard_fonts','cmaps','wasm','iccs']) {
  fs.cpSync(path.join(base,item),path.join(dest,path.basename(item)),{recursive:true});
}
