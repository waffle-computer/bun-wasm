// The name under which an agent keeps a connection, and what it shows of its options.
import http from "node:http"; import https from "node:https";
const o=[{},{host:"a",port:1,servername:"b"},{ca:"x",cert:Buffer.from("c"),key:[{pem:"k",passphrase:"p"},"z"],rejectUnauthorized:false,minVersion:"TLSv1.2",honorCipherOrder:true,secureOptions:0,sigalgs:"a",certFile:"/x",allowPartialTrustChain:true},{pfx:[{buf:"q",passphrase:"r"},"s"],passphrase:"t"},{ca:new Uint8Array([1,2]).buffer},{family:4,socketPath:"/s",localAddress:"l"},{family:0}];
for(const x of o){console.log(http.globalAgent.getName(x));console.log(https.globalAgent.getName(x));}
console.log(new https.Agent().getName());

const fields = ["agentKeepAliveTimeoutBuffer", "defaultPort", "keepAliveMsecs", "maxFreeSockets", "maxSockets", "maxTotalSockets", "protocol", "scheduling", "keepAlive", "maxCachedSessions", "totalSocketCount"];
const given = { maxSockets: 3, maxFreeSockets: 4, keepAliveMsecs: 5, maxTotalSockets: 9, scheduling: "fifo", keepAlive: true };
for (const agent of [http.globalAgent, https.globalAgent, new http.Agent(), new https.Agent(given)]) console.log(fields.map(field => `${field}=${agent[field]}`).join(" "));
for (const options of [{ scheduling: "x" }, { maxTotalSockets: "x" }, { maxTotalSockets: 0 }]) {
  try { new http.Agent(options); } catch (error) { console.log(error.name, error.code, error.message); }
}
