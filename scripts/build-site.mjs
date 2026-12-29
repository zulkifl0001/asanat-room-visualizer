import fs from 'node:fs';
import path from 'node:path';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.json':'application/json'};
const assets={};
function walk(dir){for(const name of fs.readdirSync(dir)){if(name==='server'||name.startsWith('.'))continue;const file=path.join(dir,name);if(fs.statSync(file).isDirectory())walk(file);else assets['/'+path.relative('dist',file).replaceAll('\\','/')]={type:types[path.extname(file)]||'application/octet-stream',data:fs.readFileSync(file).toString('base64')};}}
walk('dist');
fs.mkdirSync('dist/server',{recursive:true});fs.mkdirSync('dist/.openai',{recursive:true});
fs.writeFileSync('dist/server/index.js',fs.readFileSync('server/site-worker.mjs','utf8')+'\nexport default createWorker('+JSON.stringify(assets)+');\n');
fs.copyFileSync('.openai/hosting.json','dist/.openai/hosting.json');
console.log('Built Worker with '+Object.keys(assets).length+' assets.');
