// node:module beside its loader: the names, the lookups and SourceMap.
import mod from "node:module"; import {writeFileSync} from "node:fs";
const g=(n,f)=>{try{console.log(n,f())}catch(e){console.log(n,"throws",e?.name,e?.message,e?.code)}};
console.log(Object.keys(mod).sort().map(k=>`${k} ${typeof mod[k]}`).join("\n"));
g("find",()=>mod._findPath("node:fs")); g("find",()=>mod._findPath("/tmp/x",["/tmp"])); g("init",()=>mod._initPaths());g("pre",()=>mod._preloadModules());g("stat",()=>[mod._stat("/tmp"),mod._stat("/tmp/nope"),mod._stat("/etc/hosts")]);
g("lookup",()=>[mod._resolveLookupPaths("fs"),mod._resolveLookupPaths("./x",{filename:"/a/b.js",id:"/a/b.js",paths:["/a/node_modules"]}),mod._resolveLookupPaths("x",{filename:"/a/b.js",paths:["/a/node_modules"]}), mod._resolveLookupPaths("./x")]);
g("isb",()=>["fs","node:fs","bun","bun:sqlite","ws","undici","test","node:test","node-fetch","x","bun:x"].map(x=>mod.isBuiltin(x)));
g("isb",()=>mod.isBuiltin(5)); g("fsm",()=>mod.findSourceMap("/x")); g("reg",()=>mod.register("x"));g("sync",()=>mod.syncBuiltinESMExports());
const map={version:3,sources:["a.ts","b.ts"],names:["foo","bar"],mappings:"AAAA,IAAAA;AACA,CCDAC",file:"o.js",sourcesContent:["x\ny","z"]};
g("sm",()=>{const m=new mod.SourceMap(map);return [m.payload,m.lineLengths,m.findEntry(0,0),m.findEntry(0,5),m.findEntry(1,0),m.findEntry(1,3),m.findEntry(9,9),m.findOrigin(1,1),m.findOrigin(1,6),m.findOrigin(0,0),m.findOrigin(9,9)]});
g("sm2",()=>{const m=new mod.SourceMap(map,{lineLengths:[3,4]});return [m.lineLengths,m.payload===map]});
g("sm3",()=>new mod.SourceMap()); g("sm4",()=>new mod.SourceMap(5));g("sm5",()=>new mod.SourceMap({}));g("sm6",()=>mod.SourceMap(map)); g("sm7",()=>new mod.SourceMap({version:3,sources:["a"],mappings:"!!!"}));
g("sm8",()=>{const m=new mod.SourceMap(map);return [m.findEntry("a"),m.findEntry(),m.findEntry(-1,0),m.findOrigin(),m.findOrigin("a","b")]});
g("sm9",()=>[Object.getOwnPropertyNames(mod.SourceMap.prototype).sort(),mod.SourceMap.length,Object.prototype.toString.call(new mod.SourceMap(map))]);
g("esm",()=>mod.constants);
g("new",()=>{const m=new mod("/tmp/q.js");return [m.exports,m.id]});
g("ext",()=>[Object.keys(mod._extensions),mod._extensions[".js"].length,mod._extensions[".js"].name]);
