// assert.Assert and the diff option of AssertionError.
import assert from "node:assert"; import strict from "node:assert/strict";
const g=(n,f)=>{try{console.log(n,f())}catch(e){console.log(n,"throws",e?.name,e?.code,JSON.stringify(e?.message),e?.generatedMessage)}};
const {Assert}=assert;
g("keys",()=>[Object.keys(assert).sort().join(),Object.keys(strict).sort().join(),Object.keys(Assert.prototype).join(),strict.Assert===Assert,Assert.length]);
g("call",()=>Assert());
g("new",()=>{const a=new Assert();return [Object.keys(a),a instanceof Assert,typeof a.ok,a.equal===a.strictEqual]});
g("eq",()=>new Assert().equal(1,"1")); g("eq",()=>new Assert({strict:false}).equal(1,"1"));g("deq",()=>new Assert({strict:false}).deepEqual({a:1},{a:"1"}));g("deq",()=>new Assert().deepEqual({a:1},{a:"1"}));
class A{x=1} class B{x=1}
g("proto",()=>new Assert().deepStrictEqual(new A,new B)); g("proto",()=>new Assert({skipPrototype:true}).deepStrictEqual(new A,new B)); g("proto",()=>new Assert({skipPrototype:true}).deepEqual(new A,{x:1}));
g("proto",()=>new Assert({skipPrototype:true}).deepStrictEqual([new A],[{x:2}]));
g("proto",()=>new Assert({skipPrototype:true}).notDeepStrictEqual(new A,new B)); 
g("proto",()=>new Assert({skipPrototype:true}).partialDeepStrictEqual(new A,new B)); 
g("diff",()=>new Assert({diff:"x"})); g("diff",()=>new Assert({diff:"simple"}).strictEqual("a\nb","a\nc"));
g("diff",()=>new Assert({diff:"full"}).deepStrictEqual(Array.from({length:60},(_, i)=>i),Array.from({length:60},(_, i)=>i===30?-1:i)));
g("ok",()=>new Assert().ok(0)); g("ok",()=>new Assert().ok()); g("fail",()=>new Assert().fail("x"));
g("throws",()=>new Assert().throws(()=>{})); g("dest",()=>{const {strictEqual}=new Assert();strictEqual(1,2)}); g("match",()=>new Assert().match("a",/b/)); g("iferr",()=>new Assert().ifError(new Error("q")));
await new Assert().rejects(Promise.resolve(1)).catch(e=>console.log("rej",e.message));
