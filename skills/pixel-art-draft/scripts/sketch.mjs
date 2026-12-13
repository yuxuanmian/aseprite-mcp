// Pixel Art Draft's shared geometry and renderer. No filesystem access.
export const check = (ok, msg) => {
  if (!ok) {
    throw new Error(msg);
  }
};
export const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
export const xy = (p) =>
  Array.isArray(p) && p.length === 2 && p.every((v) => int(v, -4096, 4096));
export const own = (obj, k) => Object.hasOwn(obj, k);

const resolvePoints = (input = {}) => {
  check(
    input && typeof input === "object" && !Array.isArray(input),
    "Expected a points object"
  );
  const points = Object.create(null);
  const resolving = new Set();
  const resolve = (p) => {
    if (xy(p)) {
      return p;
    }
    const tuple = Array.isArray(p) && p.length === 3 ? p : [];
    const [name, dx, dy] = typeof p === "string" ? [p, 0, 0] : tuple;
    check(
      typeof name === "string" && own(input, name) && xy([dx, dy]),
      "Invalid point or unknown joint"
    );
    if (!own(points, name)) {
      check(
        !resolving.has(name) && resolving.size < 64,
        `Cyclic or too deeply nested joint: ${name}`
      );
      resolving.add(name);
      points[name] = resolve(input[name]);
      resolving.delete(name);
    }
    const base = points[name];
    const result = [base[0] + dx, base[1] + dy];
    check(xy(result), "Joint outside coordinate limits");
    return result;
  };
  for (const name of Object.keys(input)) {
    check(name, "Missing joint name");
    resolve(name);
  }
  return { points, resolve };
};
export const color = (doc, k) => {
  check(typeof k === "string", "Expected a color");
  let hex = own(doc.palette ?? {}, k) ? doc.palette[k] : k;
  check(
    typeof hex === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(hex),
    `Bad color ${k}`
  );
  if (hex.length === 4) {
    hex = `#${hex.slice(1).replaceAll(/./gu, (digit) => digit.repeat(2))}`;
  }
  return [...Buffer.from(hex.slice(1), "hex"), 255];
};

const ovalGeometry = (args, pt) => {
  const [center, rx, ry, angle = 0] = args;
  check(
    (args.length === 3 || args.length === 4) &&
      int(rx, 0, 2048) &&
      int(ry, 0, 2048) &&
      Number.isFinite(angle),
    "Expected center, radii 0..2048 and optional angle"
  );
  return { angle, center: pt(center), op: "oval", rx, ry };
};
const geometry = (op, args, pt) => {
  if (op === "oval") {
    return ovalGeometry(args, pt);
  }
  const open = op === "line" || op === "q";
  check(open || op === "poly" || op === "fill", `Unknown shape: ${op}`);
  const [width, ...coords] = open ? args : [1, ...args];
  const widths = Array.isArray(width) ? width : [width];
  check(
    int(widths.length, 1, 1024) && widths.every((d) => int(d, 1, 128)),
    "Expected widths 1..128"
  );
  check(coords.length >= (op === "poly" ? 3 : 2), "Missing points");
  const path = [["M", ...pt(coords[0])]];
  for (let i = 1; i < coords.length; i += 1) {
    const item = coords[i];
    if (op === "q") {
      check(i + 1 < coords.length, "Expected control and endpoint");
      path.push(["Q", ...pt(item), ...pt(coords[i + 1])]);
      i += 1;
    } else if (
      op === "fill" &&
      Array.isArray(item) &&
      item.length === 2 &&
      !xy(item)
    ) {
      path.push(["Q", ...pt(item[0]), ...pt(item[1])]);
    } else {
      path.push(["L", ...pt(item)]);
    }
  }
  if (!open) {
    path.push(["Z"]);
  }
  return { op, path, widths };
};
const parseShape = (doc, shape, resolve) => {
  check(Array.isArray(shape) && shape.length <= 1026, "Malformed shape");
  const [op, key, ...args] = shape;
  check(typeof key === "string", "Expected color or fill/edge");
  const parts = own(doc.palette ?? {}, key) ? [key] : key.split("/");
  check(parts.length <= 2, "Expected color or fill/edge");
  const [fill, border = doc.outline] = parts;
  const hex = (k) => `#${Buffer.from(color(doc, k)).toString("hex", 0, 3)}`;
  return {
    ...geometry(op, args, resolve),
    color: hex(fill),
    ...(border ? { outline: hex(border) } : {}),
  };
};

// Convert quadratic runs to connected pixels. Keep the original single-curve sampling.
const flatten = (path, spend) => {
  const out = [path[0].slice(1)];
  for (const cmd of path.slice(1)) {
    if (cmd[0] === "L") {
      out.push(cmd.slice(1));
    }
    if (cmd[0] !== "Q") {
      continue;
    }
    const a = out.at(-1);
    const c = cmd.slice(1, 3);
    const b = cmd.slice(3);
    const n = Math.max(
      1,
      Math.ceil(
        Math.hypot(c[0] - a[0], c[1] - a[1]) +
          Math.hypot(b[0] - c[0], b[1] - c[1])
      )
    );
    spend(n);
    let prev = a;
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const u = 1 - t;
      const p = a.map((v, k) =>
        Math.round(u * u * v + 2 * u * t * c[k] + t * t * b[k])
      );
      if (p[0] !== prev[0] || p[1] !== prev[1] || n === 1) {
        out.push(p);
      }
      prev = p;
    }

    check(out.length <= 50_000, "Curve too long");
  }
  return out;
};
const render = ([w, h], layers, budget, data = Buffer.alloc(w * h * 4)) => {
  let border = false;
  let ink;
  const spend = (n) => {
    budget.left -= n;
    check(budget.left >= 0, "Sketch too complex. Reduce points or shapes.");
  };
  const pixel = (x, y) => {
    if (x >= 0 && y >= 0 && x < w && y < h) {
      data.set(ink, 4 * (y * w + x));
    }
  };
  const put = (x, y) => {
    if (border) {
      pixel(x - 1, y);
      pixel(x + 1, y);
      pixel(x, y - 1);
      pixel(x, y + 1);
    } else {
      pixel(x, y);
    }
  };
  const oval = ([cx, cy], rx, ry, angle) => {
    if (angle % 360) {
      const radians = ((angle % 360) * Math.PI) / 180;
      const c = Math.cos(radians);
      const s = Math.sin(radians);
      const r = Math.max(rx, ry);
      spend((2 * r + 1) ** 2);
      for (let j = -r; j <= r; j += 1) {
        for (let i = -r; i <= r; i += 1) {
          if (
            ((i * c + j * s) / (rx + 0.5)) ** 2 +
              ((j * c - i * s) / (ry + 0.5)) ** 2 <=
            1
          ) {
            put(cx + i, cy + j);
          }
        }
      }
      return;
    }
    check(
      int(rx, 0, 2048) && int(ry, 0, 2048),
      "Expected integer radii 0..2048"
    );
    spend((2 * rx + 1) * (2 * ry + 1));
    for (let y = -ry; y <= ry; y += 1) {
      const dx = Math.floor((rx + 0.5) * Math.sqrt(1 - (y / (ry + 0.5)) ** 2));
      for (let x = -dx; x <= dx; x += 1) {
        put(cx + x, cy + y);
      }
    }
  };
  // Connected round dabs. Even widths straddle the half pixel down and right.
  const line = ([x, y], [u, v], max, widthAt = () => max) => {
    const steps = Math.max(1, Math.abs(x - u), Math.abs(y - v));
    spend((steps + 1) * max * max);
    for (let i = 0; i <= steps; i += 1) {
      const d = widthAt(i / steps);
      const r = d / 2;
      const start = 1 - Math.ceil(r);
      const delta = d % 2 ? 0 : 0.5;
      const a = Math.round(x + ((u - x) * i) / steps);
      const b = Math.round(y + ((v - y) * i) / steps);
      if (d === 1) {
        put(a, b);
        continue;
      }
      for (let j = start; j <= r; j += 1) {
        for (let k = start; k <= r; k += 1) {
          if ((j - delta) ** 2 + (k - delta) ** 2 <= r * r) {
            put(a + k, b + j);
          }
        }
      }
    }
  };
  const polygon = (points) => {
    const ys = points.map((p) => p[1]);
    const hi = Math.min(h - 1, Math.max(...ys));
    for (let y = Math.max(0, Math.min(...ys)); y <= hi; y += 1) {
      const hits = [];
      spend(points.length);
      for (let i = 0; i < points.length; i += 1) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        if (y1 > y !== y2 > y) {
          hits.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      hits.sort((a, b) => a - b);
      for (let k = 0; k + 1 < hits.length; k += 2) {
        const lo = Math.max(0, Math.ceil(hits[k]));
        const right = Math.min(w - 1, Math.floor(hits[k + 1]));
        spend(Math.max(0, right - lo + 1));
        for (let x = lo; x <= right; x += 1) {
          put(x, y);
        }
      }
    }
    for (let i = 0; i < points.length; i += 1) {
      line(points[i], points[(i + 1) % points.length], 1);
    }
  };

  const stroke = (points, widths) => {
    const distances = [0];
    for (let i = 1; i < points.length; i += 1) {
      const [x, y] = points[i];
      distances.push(
        distances[i - 1] +
          Math.hypot(x - points[i - 1][0], y - points[i - 1][1])
      );
    }
    const max = Math.max(...widths);
    const length = distances.at(-1) || 1;
    for (let i = 1; i < points.length; i += 1) {
      const start = distances[i - 1];
      line(points[i - 1], points[i], max, (t) => {
        const at =
          ((start + t * (distances[i] - start)) / length) * (widths.length - 1);
        const j = Math.floor(at);
        return Math.round(
          widths[j] + ((widths[j + 1] ?? widths[j]) - widths[j]) * (at - j)
        );
      });
    }
  };
  const draw = (shape, points) => {
    if (shape.op === "oval") {
      oval(shape.center, shape.rx, shape.ry, shape.angle);
    } else if (shape.op === "poly" || shape.op === "fill") {
      polygon(points);
    } else {
      stroke(points, shape.widths);
    }
  };
  for (const shapes of layers) {
    for (const shape of shapes) {
      const points = shape.path ? flatten(shape.path, spend) : null;
      if (shape.outline) {
        ink = color({}, shape.outline);
        border = true;
        draw(shape, points);
        border = false;
      }
      ink = color({}, shape.color);
      draw(shape, points);
    }
  }
  return data;
};

export const compileSketch = (doc) => {
  check(
    xy(doc?.size) && doc.size.every((n) => int(n, 1, 2048)),
    "Use size [width,height] in 1..2048"
  );
  const { points, resolve } = resolvePoints(doc.points);
  const entries = doc.layers ?? [["sketch", ...(doc.draw ?? [])]];
  check(
    Array.isArray(entries) &&
      int(entries.length, 1, 256) &&
      !(doc.layers && doc.draw) &&
      (doc.layers || Array.isArray(doc.draw)),
    "Expected layers or draw"
  );
  const layers = [];
  const all = new Map();
  const paths = Object.create(null);
  let count = 0;
  for (const item of entries) {
    const {
      name,
      draw,
      guide = false,
    } = Array.isArray(item) ? { draw: item.slice(1), name: item[0] } : item;
    check(
      typeof name === "string" &&
        name &&
        !all.has(name) &&
        Array.isArray(draw) &&
        typeof guide === "boolean",
      `Missing or duplicate layer ${name}`
    );
    count += draw.length;
    check(count <= 8192, "Too many shapes");
    const shapes = draw.map((shape, i) => {
      try {
        return parseShape(doc, shape, resolve);
      } catch (error) {
        throw new Error(`${name}[${i}]: ${error.message}`, { cause: error });
      }
    });
    all.set(name, shapes);
    if (!guide) {
      layers.push(name);
      paths[name] = shapes;
    }
  }
  const palette = Object.fromEntries(
    Object.keys(doc.palette ?? {}).map((k) => [
      k,
      `#${Buffer.from(color(doc, k)).toString("hex", 0, 3)}`,
    ])
  );
  return {
    layers,
    paint: (names) => {
      const budget = { left: 25_000_000 };
      return names.map((name) => {
        check(own(paths, name), `Missing layer or preview guide: ${name}`);
        return render(doc.size, [paths[name]], budget);
      });
    },
    palette,
    paths,
    points,
    preview: (base) =>
      render(doc.size, all.values(), { left: 25_000_000 }, base),
    size: doc.size,
  };
};
