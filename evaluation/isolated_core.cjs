'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
// Copy the complete runtime Core tree (not tests, backups, or user data).
function coreFiles(root,dir='core') {
 return fs.readdirSync(path.join(root,dir),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(e=>{
  const rel=path.join(dir,e.name);
  if(e.isDirectory()&&e.name!=='tests'&&e.name!=='node_modules')return coreFiles(root,rel);
  return e.isFile()&&/\.(?:js|cjs|json)$/.test(e.name)?[rel]:[];
 });
}
function copyCore(root,target){for(const rel of coreFiles(root)){const to=path.join(target,rel);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(root,rel),to);}}
function hashCore(root){return coreFiles(root).map(rel=>[rel,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,rel))).digest('hex')]);}
module.exports={copyCore,hashCore};
