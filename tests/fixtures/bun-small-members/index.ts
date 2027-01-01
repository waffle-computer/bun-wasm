// The smaller members of Bun: buffers, lines, UUIDs, forms, and what tells a compiled program from a plain one.
const j=v=>{try{return JSON.stringify(v)}catch{return String(v)}};
const t=async(n,f)=>{try{const r=await f();console.log(n,typeof r==="object"?Bun.inspect(r):String(r))}catch(e){console.log(n,"!",e?.name,e?.code,e?.message)}};
await t("alloc",()=>{const b=Bun.allocUnsafe(5);return b.constructor.name+b.length}); await t("alloc-",()=>Bun.allocUnsafe(-1)); await t("allocx",()=>Bun.allocUnsafe("a")); await t("alloc0",()=>Bun.allocUnsafe());await t("alloc1.5",()=>Bun.allocUnsafe(1.5).length);await t("allocbig",()=>Bun.allocUnsafe(1e12).length);
await t("emb",()=>Bun.embeddedFiles); await t("shrink",()=>Bun.shrink()); await t("standalone",()=>Bun.isStandaloneExecutable);
const u=new TextEncoder().encode("ab\ncé\nd\n");
for(const o of [undefined,0,2,3,-1,5,100,"x",NaN,1.7]) await t("iol "+o,()=>Bun.indexOfLine(u,o)); await t("iol buf",()=>Bun.indexOfLine(u.buffer)); await t("iol str",()=>Bun.indexOfLine("a\nb"));await t("iol none",()=>Bun.indexOfLine());await t("iol u16",()=>Bun.indexOfLine(new Uint16Array([10,2570])));
for(const a of [["www.example.com","dns"],["www.example.com","url"],["a","oid"],["a","x500"],["a","6ba7b810-9dad-11d1-80b4-00c04fd430c8"],["a","dns","hex"],["a","dns","base64"],["a","dns","base64url"],["a","dns","buffer"],["a","DNS"],["a","nope"],["a"],[],["a",new Uint8Array(16)],["a",new Uint8Array(3)],[new Uint8Array([97]),"dns"],["a","dns","bogus"],[1,"dns"],["a",5],[null,"dns"],[new Uint8Array([97]).buffer,"dns"],["","dns"],["a","6ba7b8109dad11d180b400c04fd430c8"],["a","{6ba7b810-9dad-11d1-80b4-00c04fd430c8}"],["a","dns","latin1"],["a","dns","utf8"],["a","dns",5]]) await t("v5 "+j(a),()=>Bun.randomUUIDv5(...a));
const S=(...c)=>new ReadableStream({start(x){for(const y of c)x.enqueue(typeof y==="string"?new TextEncoder().encode(y):y);x.close()}});
const fd=async p=>{const f=await p;return j([...f].map(([k,v])=>[k,typeof v==="string"?v:v.name+":"+v.type]))};
await t("fd1",()=>fd(Bun.readableStreamToFormData(S("a=1&b=%20x")))); await t("fd2",()=>fd(Bun.readableStreamToFormData(S('--B\r\nContent-Disposition: form-data; name="k"\r\n\r\nv\r\n--B\r\nContent-Disposition: form-data; name="f"; filename="n.txt"\r\nContent-Type: text/plain\r\n\r\nhey\r\n--B--\r\n'),"B")));
await t("fd3",()=>fd(Bun.readableStreamToFormData(S('--B\r\nContent-Disposition: form-data; name="k"\r\n\r\nv\r\n--B--\r\n'),"multipart/form-data; boundary=B")));
await t("fd4",()=>fd(Bun.readableStreamToFormData("x")));await t("fd5",()=>fd(Bun.readableStreamToFormData(S("garbage"),"B")));await t("fd6",()=>fd(Bun.readableStreamToFormData(S("a=1"),new TextEncoder().encode("B"))));
// Members that only a look at a real instance finds missing.
await t("timingSafeEqual",()=>[crypto.timingSafeEqual(new Uint8Array([1,2]),new Uint8Array([1,2])),crypto.timingSafeEqual(new Uint8Array([1,2]),new Uint8Array([1,3]))].join());await t("timingSafeEqual",()=>crypto.timingSafeEqual(new Uint8Array(1),new Uint8Array(2)));
await t("ws",()=>{const w=new WebSocket("ws://127.0.0.1:1");w.onerror=()=>{};w.close();return w.URL});
const {OutgoingMessage}=await import("node:http");
await t("message",()=>{const m=new OutgoingMessage();return j([m.closed,m.errored,m.socket,m.writableEnded,m.writableFinished,m.writableLength])});
// Hints that a program can give only in the right form, and what a name resolves to.
const {setMaxIdleHTTPParsers}=await import("node:http");
for(const a of [[],[1],["localhost"],["localhost",80],["localhost","80"],["localhost",65536]]) await t("prefetch "+j(a),()=>Bun.dns.prefetch(...a));
for(const a of [[],["x"],[0],[1.5],[1]]) await t("parsers "+j(a),()=>setMaxIdleHTTPParsers(...a));
await t("resolve",async()=>j(await Bun.dns.resolve("localhost","A")));
