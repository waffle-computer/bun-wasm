// Bun.XML: what it reads and writes, and its errors.
const j=v=>{try{return JSON.stringify(v)}catch{return String(v)}}; const d=(o,k)=>{const x=Object.getOwnPropertyDescriptor(o,k);return x?`${"value" in x?"v":"a"}${x.writable?"w":""}${x.enumerable?"e":""}${x.configurable?"c":""}`:"none"};
const t=async(n,f)=>{try{const r=await f();console.log(n,typeof r==="object"?Bun.inspect(r):String(r))}catch(e){console.log(n,"!",e?.name,e?.code,e?.message)}};
const X=Bun.XML; console.log(Object.getOwnPropertyNames(X).map(k=>k+d(X,k)+X[k].length),X[Symbol.toStringTag],String(X));
for(const s of ["<a/>","<a>1</a>","<a x='1'><b>2</b><b>3</b>t</a>","<?xml version='1.0'?><!--c--><r><![CDATA[<x>]]>&amp;&#65;</r>","<a><b></a>","","text","<a><b/><c> </c></a>","<n:a xmlns:n='u'/>"]) await t("xml "+s,()=>j(X.parse(s)));
await t("xmlbuf",()=>j(X.parse(new TextEncoder().encode("<a>é</a>"))));await t("xmlpo",()=>j(X.parse("<a x='1'><b/>t</a>",{preserveOrder:true})));await t("xmlund",()=>X.parse());await t("xmlblob",()=>j(X.parse(new Blob(["<a>1</a>"]))));
for(const [i,v] of [{a:1},{a:{b:[1,2],c:null,d:undefined}},{a:{"@x":1,"#text":"t<&"}},{a:[1,2]},"s",null,{},{a:{},b:1},[1],{a:new Date(0)},{a:true,}].entries()) for(const sp of [undefined,2]) await t("xs"+i+" "+sp,()=>j(X.stringify(v,undefined,sp)));
