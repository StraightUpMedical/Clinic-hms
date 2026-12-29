const fs = require('fs');
const path = require('path');
const babel = require('@babel/core');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'assets', 'clinic-compat-20261223');
const source = fs.readFileSync(path.join(root, 'src', 'clinic-source.html'), 'utf8');
fs.mkdirSync(assets, {recursive:true});
function transpile(code, filename) {
  return babel.transformSync(code, {
    filename, sourceType:'script', babelrc:false, configFile:false,
    presets:[[require.resolve('@babel/preset-env'), {
      targets:{safari:'11.1', ios:'11.3'}, modules:false, bugfixes:true, include:['transform-optional-catch-binding']
    }]], comments:true, compact:false
  }).code;
}
const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
const main = scripts.find(m => m[2].includes('// FIREBASE CONFIG'));
const boot = scripts.find(m => m[2].includes('// PIN controls are available'));
if (!main || !boot) throw new Error('Clinic scripts missing');
const appSource = main[2].replace(
  "document.getElementById('pharmacyPediatricSection')?.scrollIntoView({behavior:'smooth',block:'start'})",
  'scrollToPediatricSection()');
fs.writeFileSync(path.join(assets, 'clinic-app.js'), transpile(appSource, 'clinic-app.js'));
fs.appendFileSync(path.join(assets, 'clinic-app.js'), "\nfunction scrollToPediatricSection() { var section = document.getElementById('pharmacyPediatricSection'); if (section) { try { section.scrollIntoView({behavior:'smooth',block:'start'}); } catch (error) { section.scrollIntoView(); } } }\n");
fs.writeFileSync(path.join(assets, 'polyfills.js'),
  fs.readFileSync(require.resolve('core-js-bundle/minified.js'), 'utf8') + '\n' +
  fs.readFileSync(path.join(root, 'scripts', 'clinic-dom-compat.js'), 'utf8'));
fs.copyFileSync(require.resolve('core-js-bundle/LICENSE'), path.join(assets, 'core-js-LICENSE.txt'));
fs.copyFileSync(require.resolve('tailwindcss/LICENSE'), path.join(assets, 'tailwind-LICENSE.txt'));
for (const name of ['firebase-app-compat.js','firebase-auth-compat.js','firebase-firestore-compat.js']) {
  const sdk = fs.readFileSync(path.join(root, 'src', 'vendor', 'firebase-10.12.0', name), 'utf8')
    .replace(/\/\/# sourceMappingURL=.*$/gm, '');
  fs.writeFileSync(path.join(assets, name), transpile(sdk, name));
}
const release = require('crypto').createHash('sha256').update(source).update(fs.readFileSync(path.join(assets, 'clinic-app.js'))).digest('hex').slice(0, 16);
let html = source.replace(main[0], '<script src="./assets/clinic-compat-20261223/clinic-app.js?v=' + release + '"></script>');
html = html.replace(boot[0], '<script>' + transpile(boot[2], 'clinic-boot.js') + '</script>');
html = html.replace(/<script async src="https:\/\/cdn.tailwindcss.com"><\/script>/, '<link rel="stylesheet" href="./assets/clinic-compat-20261223/tailwind.css">');
html = html.replace(/<script src="https:\/\/www.gstatic.com\/firebasejs\/10.12.0\/(firebase-[^"]+)"><\/script>/g,
  (_,name) => '<script src="./assets/clinic-compat-20261223/' + name + '"></script>');
html = html.replace('<script>', '<script src="./assets/clinic-compat-20261223/polyfills.js"></script>\n<script>');
if (!html.includes('polyfills.js') || html.includes('cdn.tailwindcss.com') || html.includes('www.gstatic.com/firebasejs/')) throw new Error('External scripts remain');
fs.writeFileSync(path.join(root, 'index.html'), html);
const colors = ['red','orange','yellow','green','blue','teal','purple','amber','gray','indigo','pink'];
const safelist = colors.flatMap(c => ['bg-'+c+'-100','bg-'+c+'-600','text-'+c+'-700','text-'+c+'-800','border-'+c+'-500']);
postcss([tailwind({content:[{raw:source,extension:'html'}], safelist, theme:{extend:{}}, plugins:[]})])
  .process('@tailwind base;\n@tailwind components;\n@tailwind utilities;', {from:undefined})
  .then(result => fs.writeFileSync(path.join(assets, 'tailwind.css'), result.css))
  .catch(error => { console.error(error); process.exitCode = 1; });
