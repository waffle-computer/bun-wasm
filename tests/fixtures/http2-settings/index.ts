// The parts of node:http2 that need no connection: the frame of the settings, both ways.
import http2 from "node:http2";
const t = (name, run) => { try { console.log(name, JSON.stringify(run())); } catch (error) { console.log(name, "throws", error.name, error.code, error.message); } };
t("default", () => http2.getDefaultSettings());
const settings = [{}, { headerTableSize: 1, enablePush: false, initialWindowSize: 2, maxFrameSize: 16384, maxConcurrentStreams: 3, maxHeaderListSize: 4, enableConnectProtocol: true }, { maxHeaderSize: 9 }, { customSettings: { 9999: 7 } }];
for (const given of settings) t("packed", () => { const packed = http2.getPackedSettings(given); return [packed.toString("hex"), http2.getUnpackedSettings(packed)]; });
for (const given of [{ headerTableSize: -1 }, { maxFrameSize: 1 }, { initialWindowSize: 2 ** 32 }, { enablePush: 1 }, 5, { maxConcurrentStreams: "x" }]) t("bad", () => http2.getPackedSettings(given).length);
for (const given of [Buffer.alloc(5), new Uint8Array(6), "x", Buffer.from("000300000001", "hex")]) t("unpacked", () => http2.getUnpackedSettings(given));
console.log(typeof http2.sensitiveHeaders, String(http2.sensitiveHeaders));
