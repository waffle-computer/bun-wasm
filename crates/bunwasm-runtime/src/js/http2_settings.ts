// The part of node:http2 that needs no connection: its constants and settings, from Bun's
// src/js/node/http2.ts (docs/bun-patches/node-http2-settings.md). Sessions are not here yet.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Settings = Record<string, unknown>;
  const { error } = internal.require("node_checks");
  const { Buffer } = internal.require("buffer");
  const Id = { HeaderTableSize: 1, EnablePush: 2, MaxConcurrentStreams: 3, InitialWindowSize: 4, MaxFrameSize: 5, MaxHeaderListSize: 6, EnableConnectProtocol: 8 } as const;
  const SETTING_BYTES = 6;
  const VALUE_OFFSET = 2;
  const UINT16_MAX = 0xffff;
  const UINT32_MAX = 0xffffffff;
  const MAX_ADDITIONAL_SETTINGS = 10;
  const MaxFrameSize = { Least: 16384, Most: 16777215 } as const;
  const defaults = {
    headerTableSize: 4096, enablePush: true, maxConcurrentStreams: UINT32_MAX, initialWindowSize: 65535, maxFrameSize: MaxFrameSize.Least,
    maxHeaderListSize: 65535, maxHeaderSize: 65535, enableConnectProtocol: false,
  };
  const names: Record<number, string> = {
    [Id.HeaderTableSize]: "headerTableSize", [Id.EnablePush]: "enablePush", [Id.MaxConcurrentStreams]: "maxConcurrentStreams",
    [Id.InitialWindowSize]: "initialWindowSize", [Id.MaxFrameSize]: "maxFrameSize", [Id.MaxHeaderListSize]: "maxHeaderListSize",
    [Id.EnableConnectProtocol]: "enableConnectProtocol",
  };
  const switches = new Set(["enablePush", "enableConnectProtocol"]);
  const ranges: Record<string, readonly [least: number, most: number]> = {
    headerTableSize: [0, UINT32_MAX],
    initialWindowSize: [0, 2 ** 31 - 1],
    maxFrameSize: [MaxFrameSize.Least, MaxFrameSize.Most],
    maxConcurrentStreams: [0, UINT32_MAX],
    maxHeaderListSize: [0, UINT32_MAX],
    maxHeaderSize: [0, UINT32_MAX],
  };

  function invalidSetting(Class: ErrorConstructor, name: string, value: unknown) {
    return Object.assign(new Class(`Invalid value for setting "${name}": ${String(value)}`), { code: "ERR_HTTP2_INVALID_SETTING_VALUE" });
  }

  function validateCustom(custom: unknown) {
    if (typeof custom !== "object" || custom === null) throw invalidSetting(RangeError, "customSettings", custom);
    const entries = Object.entries(custom);
    if (entries.length > MAX_ADDITIONAL_SETTINGS) {
      throw Object.assign(new Error("Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS"), { code: "ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS" });
    }
    for (const [key, value] of entries) {
      const id = Number(key);
      if (!Number.isInteger(id) || id < 0 || id > UINT16_MAX) throw invalidSetting(RangeError, key, value);
      if (typeof value !== "number" || !(value >= 0 && value <= UINT32_MAX)) throw invalidSetting(RangeError, key, value);
    }
  }

  function validateSettings(settings: unknown): asserts settings is Settings {
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw error("ERR_INVALID_ARG_TYPE", "TypeError", "settings", "object", settings);
    const given = settings as Settings;
    for (const [name, [least, most]] of Object.entries(ranges)) {
      const value = given[name];
      if (value !== undefined && !(typeof value === "number" && value >= least && value <= most)) throw invalidSetting(RangeError, name, value);
    }
    for (const name of switches) {
      if (given[name] !== undefined && typeof given[name] !== "boolean") throw invalidSetting(TypeError, name, given[name]);
    }
    if (given.customSettings !== undefined) validateCustom(given.customSettings);
  }

  function getPackedSettings(settings?: unknown) {
    if (settings === undefined) return Buffer.alloc(0);
    validateSettings(settings);
    const given: Settings = { ...settings, maxHeaderListSize: settings.maxHeaderListSize ?? settings.maxHeaderSize };
    const standard = Object.entries(names).filter(([, name]) => given[name] !== undefined).map(([id, name]) => [Number(id), Number(given[name])]);
    const custom = Object.entries(given.customSettings ?? {}).map(([id, value]) => [Number(id), Number(value)]);
    custom.sort(([a], [b]) => a - b);
    const entries = standard.concat(custom);
    const packed = Buffer.alloc(entries.length * SETTING_BYTES);
    const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
    for (const [index, [id, value]] of entries.entries()) {
      view.setUint16(index * SETTING_BYTES, id);
      view.setUint32(index * SETTING_BYTES + VALUE_OFFSET, value);
    }
    return packed;
  }

  /** The bytes of one setting. A wider typed array counts by element, as in Node. */
  function readSetting(source: ArrayLike<number>, offset: number): [id: number, value: number] {
    const bytes = new DataView(Uint8Array.from({ length: SETTING_BYTES }, (_, index) => source[offset + index]).buffer);
    return [bytes.getUint16(0), bytes.getUint32(VALUE_OFFSET)];
  }

  function getUnpackedSettings(buf?: unknown, options?: { validate?: boolean }): Settings {
    if (buf === undefined) return { ...defaults };
    if (!ArrayBuffer.isView(buf) || buf instanceof DataView) {
      const received = internal.require("bun_native_errors").received(buf);
      throw Object.assign(new TypeError(`The "buf" argument must be an instance of Buffer or TypedArray. Received ${received}`), { code: "ERR_INVALID_ARG_TYPE" });
    }
    const source = buf as unknown as ArrayLike<number>;
    if (source.length % SETTING_BYTES !== 0) {
      throw Object.assign(new RangeError("Packed settings length must be a multiple of six"), { code: "ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH" });
    }
    const settings: Settings = {};
    const customSettings: Record<string, number> = {};
    for (let offset = 0; offset < source.length; offset += SETTING_BYTES) {
      const [id, value] = readSetting(source, offset);
      const name = names[id];
      if (name === undefined) customSettings[String(id)] = value;
      else settings[name] = switches.has(name) ? value !== 0 : value;
      if (id === Id.MaxHeaderListSize) settings.maxHeaderSize = value;
    }
    if (Object.keys(customSettings).length > 0) settings.customSettings = customSettings;
    if (options?.validate) validateSettings(settings);
    return settings;
  }

  return {
    constants: internal.require("http2_constants"),
    getDefaultSettings: () => getUnpackedSettings(),
    getPackedSettings,
    getUnpackedSettings,
    sensitiveHeaders: Symbol.for("nodejs.http2.sensitiveHeaders"),
  };
})
