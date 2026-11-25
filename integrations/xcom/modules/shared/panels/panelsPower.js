// Generated from shared core/power/autoSetup.ts using the bundled esbuild. Standard device metrics bind automatically.
var XcomPanelPower = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // ../../XTOC/xtoc-web/src/core/power/autoSetup.ts
  var autoSetup_exports = {};
  __export(autoSetup_exports, {
    automaticPowerAssets: () => automaticPowerAssets,
    deviceSourceId: () => deviceSourceId,
    ownPacketAssets: () => ownPacketAssets,
    powerIdentity: () => powerIdentity
  });
  function powerIdentity(value) {
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(value)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    return hash.toString(16).padStart(16, "0");
  }
  function deviceSourceId(kind, address, port) {
    return "device-" + powerIdentity(JSON.stringify([kind, address.toLowerCase(), port ?? 0]));
  }
  var words = (sensor) => `${sensor.entity} ${sensor.label}`.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  var scale = (sensor) => ["kW", "kWh"].includes(sensor.unit) ? 1e3 : 1;
  var battery = (sensor) => sensor.deviceClass ? sensor.deviceClass === "battery" : /\b(battery|soc|state of charge)\b/.test(words(sensor));
  var remaining = (sensor) => !/total|increasing/i.test(sensor.stateClass ?? "") && /\b(remaining|stored|available)\b/.test(words(sensor));
  function stem(sensor) {
    return sensor.entity.replace(/^sensor\./, "").toLowerCase().replace(/(?:state_of_charge|power_factor|apparent_power|active_power|battery_level|battery_percentage)/g, "").replace(/(?:^|_)(?:input|output|charge|charging|discharge|discharging|power|watts?|voltage|volts?|current|amps?|amperes|temperature|energy|remaining|stored|available|soc|pct|percent|wh|kwh|kw|va|pf)(?=_|$)/g, "").replace(/^_+|_+$/g, "").replace(/_+/g, "_");
  }
  function metric(sensor) {
    if (["W", "kW"].includes(sensor.unit)) return "inputW";
    if (sensor.unit === "VA") return "apparentVA";
    if (sensor.unit === "A") return "currentA";
    if (sensor.unit === "V") return "voltageV";
    if (sensor.unit === "%" && battery(sensor)) return "batteryPct";
    if (["Wh", "kWh"].includes(sensor.unit) && remaining(sensor)) return "energyWh";
    if (sensor.unit === "\xB0C" && /battery|cell/.test(words(sensor))) return "temperatureC";
    if (sensor.unit === "" && (sensor.deviceClass === "power_factor" || /power.factor/.test(words(sensor)))) return "powerFactor";
    return void 0;
  }
  function make(source, key, label, role, bindings, kind) {
    return { id: "auto-" + powerIdentity((source.physicalId ?? source.id) + ":" + key), sourceId: source.id, label: label.slice(0, 100), role, kind: kind ?? (role === "storage" ? "battery" : "equipment"), bindings, automatic: true };
  }
  function exactProfile(source) {
    if (source.kind === "renogy-ble") {
      const groups = /* @__PURE__ */ new Map();
      for (const row of source.sensors) if (row.groupId && !row.groupId.endsWith(":status")) groups.set(row.groupId, [...groups.get(row.groupId) ?? [], row]);
      return [...groups].flatMap(([group, rows]) => {
        const role = group.endsWith(":storage") ? "storage" : group.endsWith(":load") ? "load" : "source";
        const bindings2 = [];
        for (const row of rows) {
          const name = row.entity.split(":").at(-1) || "";
          const type = name.endsWith("output_power") ? "outputW" : name.endsWith("input_power") ? "inputW" : name === "battery_level" ? "batteryPct" : name.endsWith("temperature") ? "temperatureC" : name.endsWith("apparent_power") ? "apparentVA" : metric(row);
          if (type && !bindings2.some((b) => b.metric === type)) bindings2.push({ metric: type, entity: row.entity, scale: 1 });
        }
        return bindings2.length ? [make(source, group, rows[0].groupLabel || source.label, role, bindings2, role === "source" && group.endsWith(":solar") ? "solar" : void 0)] : [];
      });
    }
    const mappings = source.kind === "ecoflow-ble" ? [
      ["inputW", ["input_power"]],
      ["outputW", ["output_power"]],
      ["batteryPct", ["battery_level"]],
      ["temperatureC", ["cell_temperature"]]
    ] : source.kind === "sentinel-packet" ? [
      ["inputW", ["inputW"]],
      ["outputW", ["outputW"]],
      ["batteryPct", ["batteryPct"]],
      ["energyWh", ["energyWh"]],
      ["currentA", ["currentA"]],
      ["voltageV", ["voltageV"]],
      ["apparentVA", ["apparentVA"]],
      ["powerFactor", ["powerFactor"]]
    ] : [];
    if (!mappings.length) return null;
    const storage = source.kind === "ecoflow-ble" || source.sensors.some((s) => ["batteryPct", "energyWh", "inputW", "outputW"].includes(s.entity));
    if (!storage) mappings.push(["inputW", ["forwardW"]]);
    const bindings = mappings.flatMap(([metric2, names]) => {
      const row = source.sensors.find((s) => names.includes(s.entity) && s.unit !== "V assumed");
      return row ? [{ metric: metric2, entity: row.entity, scale: scale(row) }] : [];
    });
    const result = bindings.length ? [make(source, "device", source.label, storage ? "storage" : "load", bindings)] : [];
    if (!storage && source.sensors.some((s) => s.entity === "reverseW" && s.value !== null && s.value > 0)) result.push(make(source, "reverse", source.label + " \xB7 reverse flow", "source", [{ metric: "outputW", entity: "reverseW", scale: 1 }]));
    return result;
  }
  function automaticPowerAssets(source) {
    const exact = exactProfile(source);
    if (exact) return exact;
    const usable = source.sensors.filter((s) => metric(s) !== void 0);
    const devices = /* @__PURE__ */ new Map();
    for (const row of usable) {
      const id = row.groupId ?? "";
      devices.set(id, [...devices.get(id) ?? [], row]);
    }
    const result = [];
    for (const [device, rows] of devices) {
      let anchors = rows.filter((s) => ["W", "kW"].includes(s.unit));
      {
        const direction = (s) => /\b(solar|pv|photovoltaic)\b/.test(words(s)) ? "source" : "load";
        for (const role of ["source", "load"]) {
          const totals = anchors.filter((s) => direction(s) === role && (/\b(total|combined|aggregate|sum)\b/.test(words(s)) || !stem(s)));
          if (totals.length === 1) anchors = anchors.filter((s) => direction(s) !== role || s === totals[0]);
        }
      }
      const other = rows.filter((s) => ["A", "VA", "%"].includes(s.unit));
      const primary = anchors.length ? anchors : other.length ? other : rows;
      const channels = /* @__PURE__ */ new Map();
      for (const anchor of primary) if (!channels.has(stem(anchor))) channels.set(stem(anchor), anchor);
      for (const [base, anchor] of channels) {
        const directionalStorage = !base && rows.some((s) => /\b(input|charging)\b/.test(words(s))) && rows.some((s) => /\b(output|discharging)\b/.test(words(s)));
        const related = rows.filter((s) => s === anchor || stem(s) === base || metric(s) !== "inputW" && channels.size === 1 && (!stem(s) || !!device) && (!["batteryPct", "energyWh"].includes(metric(s)) || directionalStorage)).sort((a, b) => (a === anchor ? -2 : stem(a) === base ? -1 : 0) - (b === anchor ? -2 : stem(b) === base ? -1 : 0));
        const storage = metric(anchor) === "batteryPct" || related.some((s) => metric(s) === "batteryPct");
        const solar = !storage && /\b(solar|pv|photovoltaic)\b/.test(words(anchor));
        const role = storage ? "storage" : solar ? "source" : "load";
        const bindings = [];
        for (const row of related) {
          let type = metric(row);
          if (!type) continue;
          if (type === "inputW" && storage) {
            if (/\b(output|discharge|discharging)\b/.test(words(row))) type = "outputW";
            else if (!/\b(input|charge|charging)\b/.test(words(row))) continue;
          } else if (type === "inputW" && solar) type = "outputW";
          if (bindings.some((b) => b.metric === type)) continue;
          bindings.push({ metric: type, entity: row.entity, scale: scale(row) });
        }
        if (!bindings.length) continue;
        const label = anchor.groupLabel || (channels.size === 1 && devices.size === 1 ? source.label : anchor.label);
        result.push(make(source, device + ":" + base, label, role, bindings, solar ? "solar" : void 0));
      }
      for (const row of rows.filter((s) => metric(s) === "batteryPct")) {
        if (result.some((a) => a.bindings.some((b) => b.entity === row.entity))) continue;
        const bindings = [{ metric: "batteryPct", entity: row.entity, scale: 1 }];
        const energy = rows.filter((s) => metric(s) === "energyWh" && stem(s) === stem(row));
        if (energy.length === 1) bindings.push({ metric: "energyWh", entity: energy[0].entity, scale: scale(energy[0]) });
        result.push(make(source, device + ":battery:" + row.entity, row.groupLabel || row.label, "storage", bindings));
      }
    }
    return result.slice(0, 100);
  }
  function ownPacketAssets(source, role, name) {
    const automatic = automaticPowerAssets(source), bank = automatic.find((a) => a.role === "storage"), base = bank ?? automatic[0];
    if (!base) return [];
    const selected = bank ? "storage" : role;
    const bindings = [{ metric: "currentA", entity: "currentA", scale: 1 }, { metric: "voltageV", entity: "voltageV", scale: 1 }, { metric: "apparentVA", entity: "apparentVA", scale: 1 }, { metric: "powerFactor", entity: "powerFactor", scale: 1 }];
    if (selected === "storage") {
      bindings.push({ metric: "inputW", entity: "inputW", scale: 1 }, { metric: "outputW", entity: "outputW", scale: 1 }, { metric: "batteryPct", entity: "batteryPct", scale: 1 }, { metric: "energyWh", entity: "energyWh", scale: 1 });
    } else bindings.push({ metric: selected === "source" ? "outputW" : "inputW", entity: selected === "source" ? "reverseW" : "forwardW", scale: 1 });
    return [{ ...base, label: name, role: selected, kind: selected === "storage" ? "battery" : selected === "source" ? "grid" : "equipment", bindings, automatic: false }];
  }
  return __toCommonJS(autoSetup_exports);
})();
