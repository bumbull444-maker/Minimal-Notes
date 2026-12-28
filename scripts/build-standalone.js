// Собирает один самодостаточный файл minimal-notes.html из index.html + styles.css + app.js.
// Такой файл работает двойным щелчком в любом современном браузере без Node.js и Electron.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

const standaloneCsp =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';";

let out = html
  .replace(
    /<meta http-equiv="Content-Security-Policy"[^>]*>/,
    `<meta http-equiv="Content-Security-Policy" content="${standaloneCsp}">`
  )
  .replace('<link rel="stylesheet" href="styles.css">', () => `<style>\n${css}\n</style>`)
  .replace('<script src="app.js"></script>', () => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`)
  .replace('</title>', '</title>\n  <link rel="icon" href="data:,">');

if (out.includes('href="styles.css"') || out.includes('src="app.js"')) {
  throw new Error('Не удалось встроить CSS или JS в один файл — проверьте шаблон index.html');
}

const target = path.join(root, 'minimal-notes.html');
fs.writeFileSync(target, out, 'utf8');
console.log('STANDALONE_OK:', target, fs.statSync(target).size, 'bytes');
