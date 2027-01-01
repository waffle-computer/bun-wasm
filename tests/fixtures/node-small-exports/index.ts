// Names of node:repl, console, inspector, async_hooks, os and others that few programs read.
import repl from "node:repl"; import con from "node:console"; import insp from "node:inspector"; import cons from "node:constants"; import http2 from "node:http2"; import ah from "node:async_hooks"; import ev from "node:events"; import st from "node:stream"; import url from "node:url"; import http from "node:http"; import os from "node:os"; import dgram from "node:dgram"; import tm from "node:timers"; import fs from "node:fs";
const d=(o,n)=>[Object.getOwnPropertyDescriptor(o,n)?.enumerable,typeof o[n],o[n]?.name].join();
const names=o=>Object.keys(o).sort().join();
const g=(n,f)=>{try{console.log(n,f())}catch(e){console.log(n,"throws",e?.name,e?.code,JSON.stringify(e?.message))}};
g("bm",()=>[repl.builtinModules?.length,repl.builtinModules?.join(),d(repl,"builtinModules"),d(repl,"repl"),d(repl,"writer")]);
g("wr",()=>[repl.writer.length,repl.writer(new Map([[1,{a:{b:{c:{}}}}]])),Object.keys(repl.writer.options).join()]);
for (const c of ["return 1","let a=1","function f(){","`a","class A{}","a:1","","import 'x'","let x; let x;","{","/a","x = {a:1}","{a:1,b:2}"]) g("syn "+c,()=>repl.isValidSyntax(c));
for (const n of ["record","recordEnd","screenshot","takeHeapSnapshot","context"]) g("con "+n,()=>[d(con,n),n==="takeHeapSnapshot"?0:con[n]?.("x")]);
g("insp",()=>[insp.url(),insp.close(),Object.keys(insp),insp.Session.length]);
g("cons",()=>[Object.keys(cons).length,Object.isFrozen(cons),Object.getPrototypeOf(cons)===null,cons===process.binding?.("constants")]);
g("ah",()=>[names(ah),d(ah,"asyncWrapProviders"),ah.asyncWrapProviders.NONE, Object.isFrozen(ah.asyncWrapProviders)]);
g("ah",()=>new ah.AsyncResource("x").emitBefore()); g("ah",()=>new ah.AsyncResource("x").emitAfter());
g("ev",()=>[typeof ev.prototype,d(ev,"EventEmitterAsyncResource")]);
g("st",()=>[typeof st.eos,st.eos===st.finished]);
g("url",()=>[d(url,"URLPattern"),d(url,"fileURLToPathBuffer"),names(url)]);
g("http",()=>[d(http,"WebSocket"),d(http,"CloseEvent"),d(http,"MessageEvent"),http.WebSocket===WebSocket,http.CloseEvent===CloseEvent]);
g("h2",()=>[names(http2),http2.ClientHttp2Session.name]);
g("os",()=>[Object.keys(os.constants),Object.isFrozen(os.constants),d(os,"EOL"),d(os,"devNull"),os.EOL,names(os)]);
g("dg",()=>[names(dgram)]);
g("tm",()=>names(tm));
import c from "node:crypto";
for(const n of ["fips","prng","rng","getFips","webcrypto","constants","randomUUIDv7","subtle"]) console.log(n,typeof c[n],c[n]===c.randomBytes);
console.log(c.fips); try{c.fips=true;console.log(c.fips,c.getFips())}catch(e){console.log(e.message,e.code)} try{c.setFips(1);c.setFips(0)}catch(e){console.log(e.message,e.code)}
console.log(c.getCipherInfo("aes-128-cbc"),Object.keys(c.constants).length,Object.isFrozen(c.constants));
