// Generated from the maintained shared XTOC core/panelsMap.ts. Offline operational geometry only.
var XcomPanelMap = (() => {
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

  // src/core/panelsMap.ts
  var panelsMap_exports = {};
  __export(panelsMap_exports, {
    mapFeatures: () => mapFeatures,
    operationalMapInput: () => operationalMapInput,
    projectOperationalMap: () => projectOperationalMap
  });
  var valid = (p) => Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && Number.isFinite(p[0]) && Math.abs(p[0]) <= 180 && typeof p[1] === "number" && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90;
  var delta = (lon, origin) => (lon - origin + 540) % 360 - 180;
  var metres = (p, origin) => [delta(p[0], origin[0]) * 111195 * Math.max(0.01, Math.cos(origin[1] * Math.PI / 180)), (p[1] - origin[1]) * 111195];
  var sample = (points, count) => points.length <= count ? points.map((p) => [p[0], p[1]]) : Array.from({ length: count }, (_, i) => points[Math.floor(i * (points.length - 1) / (count - 1))]).map((p) => [p[0], p[1]]);
  function mapFeatures(value, kind) {
    const geometry = value.geometry;
    if (!geometry) return [];
    const make = (points, suffix = "", type = kind) => {
      if (!Array.isArray(points) || !points.every(valid) || points.length < (type === "point" ? 1 : 2)) return [];
      return [{ id: (value.id + suffix).slice(0, 512), label: String(value.label || "").slice(0, 32), kind: type || "route", points: sample(points, 32) }];
    };
    if (geometry.type === "Point" && valid(geometry.coordinates)) return make([geometry.coordinates], "", kind || "point");
    if (geometry.type === "LineString") return make(geometry.coordinates);
    if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates)) return make(geometry.coordinates[0], "", "area");
    if (geometry.type === "MultiLineString" && Array.isArray(geometry.coordinates)) return geometry.coordinates.slice(0, 3).flatMap((points, i) => make(points, ":" + i));
    if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) return geometry.coordinates.slice(0, 2).flatMap((polygon, i) => Array.isArray(polygon) ? make(polygon[0], ":" + i, "area") : []);
    return [];
  }
  function operationalMapInput(record, target, position, features, now = Date.now()) {
    if (!record.revision || !valid([target.lon, target.lat])) return void 0;
    const origin = [target.lon, target.lat];
    const fix = position && valid([position.lon, position.lat]) && Number.isFinite(position.at) && position.at > 0 && position.at <= now + 5e3 ? { lat: position.lat, lon: position.lon, at: position.at } : null;
    const endpoint = fix ? metres([fix.lon, fix.lat], origin) : [0, 0];
    const radius = Math.max(1e3, Math.hypot(...endpoint) * 2);
    const candidates = features.filter((f) => {
      if (!f.points.length || !f.points.every(valid)) return false;
      const points = f.points.map((p) => metres(p, origin)), xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
      return Math.min(...xs) <= radius && Math.max(...xs) >= -radius && Math.min(...ys) <= radius && Math.max(...ys) >= -radius;
    });
    const nearby = [];
    for (const kind of ["route", "area", "track", "point"]) {
      const first = candidates.find((feature) => feature.kind === kind);
      if (first) nearby.push(first);
    }
    for (const feature of candidates) if (!nearby.includes(feature) && nearby.length < 8) nearby.push(feature);
    let budget = 96;
    const bounded = [];
    for (const [index, feature] of nearby.entries()) {
      const allowance = Math.floor(budget / (nearby.length - index));
      const points = sample(feature.points, Math.min(feature.kind === "point" ? 1 : 32, allowance));
      if (!points.length) continue;
      budget -= points.length;
      bounded.push({ id: String(feature.id).slice(0, 512), label: String(feature.label || "").slice(0, 32), kind: feature.kind, points });
    }
    return { source: "operational-vectors", record: { ...record }, target: { lat: target.lat, lon: target.lon, label: target.label.slice(0, 32) }, position: fix, features: bounded };
  }
  function clipped(a, b) {
    let x0 = a[0], y0 = a[1], x1 = b[0], y1 = b[1];
    const code = (x, y) => (x < 3 ? 1 : x > 300 ? 2 : 0) | (y < 12 ? 4 : y > 67 ? 8 : 0);
    for (let i = 0; i < 10; i++) {
      const c0 = code(x0, y0), c1 = code(x1, y1);
      if (!(c0 | c1)) return [x0, y0, x1, y1].map(Math.round);
      if (c0 & c1) return void 0;
      const c = c0 || c1;
      let x, y;
      if (c & 8) {
        y = 67;
        x = x0 + (x1 - x0) * (67 - y0) / (y1 - y0);
      } else if (c & 4) {
        y = 12;
        x = x0 + (x1 - x0) * (12 - y0) / (y1 - y0);
      } else if (c & 2) {
        x = 300;
        y = y0 + (y1 - y0) * (300 - x0) / (x1 - x0);
      } else {
        x = 3;
        y = y0 + (y1 - y0) * (3 - x0) / (x1 - x0);
      }
      if (c === c0) {
        x0 = x;
        y0 = y;
      } else {
        x1 = x;
        y1 = y;
      }
    }
  }
  function projectOperationalMap(input, now = Date.now(), sourceOnline = true) {
    const origin = [input.target.lon, input.target.lat], endpoint = input.position ? metres([input.position.lon, input.position.lat], origin) : null;
    const radius = Math.max(1e3, endpoint ? Math.hypot(...endpoint) * 2 : 1e3);
    const fit = [[0, 0], ...endpoint ? [endpoint] : [], ...input.features.flatMap((f) => f.points.map((p) => metres(p, origin)).filter((p) => Math.hypot(...p) <= radius))];
    const xs = fit.map((p) => p[0]), ys = fit.map((p) => p[1]), xmin = Math.min(...xs), xmax = Math.max(...xs), ymin = Math.min(...ys), ymax = Math.max(...ys);
    const scale = Math.max((xmax - xmin) / 280, (ymax - ymin) / 50, 1);
    const pixel = (p) => {
      const m = metres(p, origin);
      return [152 + (m[0] - (xmin + xmax) / 2) / scale, 40 - (m[1] - (ymin + ymax) / 2) / scale];
    };
    const round = (p) => [Math.round(p[0]), Math.round(p[1])];
    const segments = [], markers = [];
    for (const feature of input.features) {
      const points = feature.points.map(pixel);
      if (feature.kind === "point") {
        const p = points[0];
        if (p && p[0] >= 3 && p[0] <= 300 && p[1] >= 12 && p[1] <= 67) markers.push({ x: Math.round(p[0]), y: Math.round(p[1]), label: feature.label || "" });
      } else for (let i = 1; i < points.length; i++) {
        const segment = clipped(points[i - 1], points[i]);
        if (segment) segments.push({ kind: feature.kind, points: segment });
      }
    }
    const amount = scale * 48, magnitude = 10 ** Math.floor(Math.log10(amount)), unit = amount / magnitude, metresBar = (unit >= 5 ? 5 : unit >= 2 ? 2 : 1) * magnitude;
    const gpsAt = input.position?.at || 0, status = !gpsAt ? "waiting" : sourceOnline && now >= gpsAt && now - gpsAt <= 6e4 ? "current" : "stale";
    const result = { version: 1, source: input.source, label: "OFFLINE OPERATIONAL VECTORS", width: 304, height: 80, northUp: true, status, gpsAt, record: { ...input.record }, target: round(pixel(origin)), ...input.position ? { position: round(pixel([input.position.lon, input.position.lat])) } : {}, scale: { pixels: Math.round(metresBar / scale), label: metresBar >= 1e3 ? metresBar / 1e3 + " km" : metresBar + " m" }, segments: segments.slice(0, 88), markers: markers.slice(0, 8), visualRevision: "" };
    result.visualRevision = JSON.stringify([result.target, result.position, result.status, result.scale, result.segments, result.markers]);
    return result;
  }
  return __toCommonJS(panelsMap_exports);
})();
