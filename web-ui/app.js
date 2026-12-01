"use strict";

// Two halves of one canvas: on the left the board and the devices cabled to
// it ("physical connections"), on the right the same devices with the
// topology to configure. A device's upstream-facing ports are its cables to
// the board's channels (where devices plug in, the board's DFPs), its
// downstream-facing ports its cables to the board's bus ports (the board's
// UFPs). A link from a device's DFP (board port p) to another's UFP (channel
// c) is the board connecting channel c to port p.

const STORAGE_KEY = "usb-switchboard-web-ui";
const CHANNELS = 12;
const PORTS = 16;

const COLORS = [
    "#d62728", "#1f77b4", "#2ca02c", "#ff7f0e", "#9467bd", "#17becf",
    "#e377c2", "#8c564b", "#bcbd22", "#3949ab", "#00897b", "#c2185b",
    "#6d4c41", "#7cb342", "#5e35b1", "#f4511e",
];

// Each half is WORLD units wide, scaled to fit.
const WORLD = 1000;
const TITLE_SPACE = 48;  // px

// Left device box size, right device box minimum size
const L_W = 160, L_H = 56;
const R_MIN_W = 160, R_H = 76, R_PORT_PITCH = 52, R_PORT = 14;

// --- The board, positions in mm from kicad/usb-switchboard.kicad_pcb ---

// The real board ends at y 99; it's drawn 7 mm taller so that the bottom
// row's port numbers and the "ports" label fit on it.
const BOARD = { x0: 30, y0: 30, x1: 279.6, y1: 106 };
const BK = 900 / (BOARD.x1 - BOARD.x0);  // units per mm
const BOARD_W = (BOARD.x1 - BOARD.x0) * BK, BOARD_H = (BOARD.y1 - BOARD.y0) * BK;
const BOARD_DEFAULT_POS = { x: 50, y: 70 };  // where the board's corner goes

// board mm -> world units, wherever the board has been dragged to
function mm(x, y) {
    const b = state.board;
    return { x: b.x + (x - BOARD.x0) * BK, y: b.y + (y - BOARD.y0) * BK };
}

function mmLen(l) {
    return l * BK;
}

// Board elements: the channels' USB-A receptacles (J101..J1201) and the bus
// ports' micro-Bs (J10..J25, numbered by position, rows from the top).
// mx, my: position on the board in mm; x, y: in world units (layoutBoard()).
const ELEMENTS = [];
for (let c = 1; c <= CHANNELS; c++) {
    ELEMENTS.push({ kind: "ch", n: c, mx: 22.75 + 15 * c, my: 39, w: mmLen(6), h: mmLen(13) });
}
for (let n = 1; n <= PORTS; n++) {
    ELEMENTS.push({
        kind: "port", n, mx: 221.1 + 10 * ((n - 1) % 4), my: 36 + 19 * Math.floor((n - 1) / 4),
        w: mmLen(3.5), h: mmLen(8),
    });
}

function layoutBoard() {
    for (const e of ELEMENTS) {
        const p = mm(e.mx, e.my);
        e.x = p.x;
        e.y = p.y;
    }
}

function hitBoard(x, y) {
    const b = state.board;
    return x >= b.x && x <= b.x + BOARD_W && y >= b.y && y <= b.y + BOARD_H;
}

function element(kind, n) {
    return ELEMENTS.find((e) => e.kind === kind && e.n === n);
}

// --- State ---

// devices: {id, name (null: default), color, l: {x, y}, r: {x, y}}
// wires: {dev, kind: "ch" | "port", n}: a cable between a device and the board
// links: {ch, port}: the device on channel ch is plugged into the device whose
//   port is cabled to board port `port`
// board: {x, y}: the board's top left corner on the left half
function emptyState() {
    return { nextId: 1, devices: [], wires: [], links: [], board: { ...BOARD_DEFAULT_POS } };
}

let state = emptyState();

function load() {
    try {
        const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (s && Array.isArray(s.devices)) {
            state = Object.assign(emptyState(), s);
        }
    } catch (e) {
        console.warn("couldn't load the saved state", e);
    }
    layoutBoard();
}

function save() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
        console.warn("couldn't save the state", e);
    }
}

function device(id) {
    return state.devices.find((d) => d.id === id);
}

function wireAt(kind, n) {
    return state.wires.find((w) => w.kind === kind && w.n === n);
}

// A device's upstream-facing ports (the channels it's on) and
// downstream-facing ports (the board ports cabled to it), sorted.
function devicePorts(d) {
    const ufp = [], dfp = [];
    for (const w of state.wires) {
        if (w.dev === d.id) {
            (w.kind === "ch" ? ufp : dfp).push(w.n);
        }
    }
    ufp.sort((a, b) => a - b);
    dfp.sort((a, b) => a - b);
    return { ufp, dfp };
}

function category(d) {
    const { ufp, dfp } = devicePorts(d);
    if (ufp.length && dfp.length) return "Hub";
    if (dfp.length) return "Host";
    return "Device";
}

function displayName(d) {
    if (d.name) return d.name;
    const cat = category(d);
    // numbered in the order they were added (the list is in drawing order)
    const n = state.devices.filter((o) => o.id <= d.id && category(o) === cat).length;
    return `${cat} ${n}`;
}

// Links whose ends aren't cabled (or are on the same device) go.
function pruneLinks() {
    const seenCh = new Set(), seenPort = new Set();
    state.links = state.links.filter((l) => {
        const a = wireAt("ch", l.ch), b = wireAt("port", l.port);
        if (!a || !b || a.dev === b.dev || seenCh.has(l.ch) || seenPort.has(l.port)) {
            return false;
        }
        seenCh.add(l.ch);
        seenPort.add(l.port);
        return true;
    });
}

function addDevice() {
    const i = state.devices.length;
    const used = new Set(state.devices.map((d) => d.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[i % COLORS.length];
    const BY = BOARD_DEFAULT_POS.y;
    const top = BY + BOARD_H + 90;
    const d = {
        id: state.nextId++,
        name: null,
        color,
        l: { x: 50 + (i % 5) * 185, y: top + Math.floor(i / 5) % 4 * 90 },
        r: { x: 50 + (i % 4) * 230, y: BY + 30 + Math.floor(i / 4) % 5 * 150 },
    };
    state.devices.push(d);
    save();
    render();
}

function deleteDevice(d) {
    state.devices = state.devices.filter((o) => o !== d);
    state.wires = state.wires.filter((w) => w.dev !== d.id);
    pruneLinks();
    save();
    render();
}

// --- Geometry ---

const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
let cssW = 0, cssH = 0, scale = 1;

function resize() {
    const dpr = window.devicePixelRatio || 1;
    cssW = window.innerWidth;
    cssH = window.innerHeight;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    scale = cssW / 2 / WORLD;
    render();
}

function halfOffset(side) {
    return side === "r" ? cssW / 2 : 0;
}

function worldHeight() {
    return (cssH - TITLE_SPACE) / scale;
}

// screen px -> {side, x, y} in world units
function toWorld(px, py) {
    const side = px < cssW / 2 ? "l" : "r";
    return { side, x: (px - halfOffset(side)) / scale, y: (py - TITLE_SPACE) / scale };
}

function toScreen(side, x, y) {
    return { x: halfOffset(side) + x * scale, y: TITLE_SPACE + y * scale };
}

function rightSize(d) {
    const { ufp, dfp } = devicePorts(d);
    return { w: Math.max(R_MIN_W, R_PORT_PITCH * Math.max(ufp.length, dfp.length) + 40), h: R_H };
}

// A device's ports on the right side: {dir: "u" | "d", n, x, y}
function rightPorts(d) {
    const { ufp, dfp } = devicePorts(d);
    const { w, h } = rightSize(d);
    const out = [];
    ufp.forEach((n, i) => out.push({ dir: "u", n, x: d.r.x + w * (i + 1) / (ufp.length + 1), y: d.r.y }));
    dfp.forEach((n, i) => out.push({ dir: "d", n, x: d.r.x + w * (i + 1) / (dfp.length + 1), y: d.r.y + h }));
    return out;
}

function findRightPort(dir, n) {
    for (const d of state.devices) {
        for (const p of rightPorts(d)) {
            if (p.dir === dir && p.n === n) return { d, p };
        }
    }
    return null;
}

// Where each of a device's cables meets it on the left: on the edge that
// faces the board end, spread out along it.
function leftAnchors(d, skip) {
    const edges = { top: [], bottom: [], left: [], right: [] };
    for (const w of state.wires) {
        if (w.dev !== d.id || w === skip) continue;
        const e = element(w.kind, w.n);
        let edge;
        if (e.y < d.l.y) edge = "top";
        else if (e.y > d.l.y + L_H) edge = "bottom";
        else edge = e.x < d.l.x ? "left" : "right";
        edges[edge].push({ w, e });
    }
    const out = new Map();
    for (const [edge, list] of Object.entries(edges)) {
        const horiz = edge === "top" || edge === "bottom";
        list.sort((a, b) => horiz ? a.e.x - b.e.x : a.e.y - b.e.y);
        list.forEach(({ w }, i) => {
            const f = (i + 1) / (list.length + 1);
            let x, y;
            if (edge === "top") [x, y] = [d.l.x + L_W * f, d.l.y];
            else if (edge === "bottom") [x, y] = [d.l.x + L_W * f, d.l.y + L_H];
            else if (edge === "left") [x, y] = [d.l.x, d.l.y + L_H * f];
            else [x, y] = [d.l.x + L_W, d.l.y + L_H * f];
            out.set(w, { x, y, edge });
        });
    }
    return out;
}

// --- Hit testing (world coordinates) ---

function hitElement(x, y) {
    const pad = mmLen(2);
    return ELEMENTS.find((e) => Math.abs(x - e.x) <= e.w / 2 + pad && Math.abs(y - e.y) <= e.h / 2 + pad);
}

function hitLeftDevice(x, y) {
    for (let i = state.devices.length - 1; i >= 0; i--) {
        const d = state.devices[i];
        if (x >= d.l.x && x <= d.l.x + L_W && y >= d.l.y && y <= d.l.y + L_H) return d;
    }
    return null;
}

function hitRightDevice(x, y) {
    for (let i = state.devices.length - 1; i >= 0; i--) {
        const d = state.devices[i];
        const { w, h } = rightSize(d);
        if (x >= d.r.x && x <= d.r.x + w && y >= d.r.y && y <= d.r.y + h) return d;
    }
    return null;
}

function hitRightPort(x, y) {
    for (let i = state.devices.length - 1; i >= 0; i--) {
        const d = state.devices[i];
        for (const p of rightPorts(d)) {
            if (Math.abs(x - p.x) <= 13 && Math.abs(y - p.y) <= 13) return { d, p };
        }
    }
    return null;
}

function hitDevice(side, x, y) {
    return side === "l" ? hitLeftDevice(x, y) : hitRightDevice(x, y);
}

// --- Drawing ---

const PCB = "#1e5a3c", PCB_EDGE = "#123a26", SILK = "#f2f2ea", METAL = "#c9ccd1";

function bezier(x1, y1, c1x, c1y, c2x, c2y, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x2, y2);
    ctx.stroke();
}

function text(s, x, y, size, color, align = "center", weight = "") {
    ctx.font = `${weight} ${size}px system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillText(s, x, y);
}

function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
}

function drawBoard() {
    const a = mm(BOARD.x0, BOARD.y0), b = mm(BOARD.x1, BOARD.y1);
    roundRect(a.x, a.y, b.x - a.x, b.y - a.y, 6);
    ctx.fillStyle = PCB;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = PCB_EDGE;
    ctx.stroke();

    // channel tiles
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    for (let c = 1; c < CHANNELS; c++) {
        const p = mm(BOARD.x0 + 15 * c, BOARD.y0), q = mm(BOARD.x0 + 15 * c, BOARD.y1);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y + 6);
        ctx.lineTo(q.x, q.y - 6);
        ctx.stroke();
    }

    // the Pico and the power input
    const pico = mm(257, 30), picoEnd = mm(278, 81);
    roundRect(pico.x, pico.y, picoEnd.x - pico.x, picoEnd.y - pico.y, 4);
    ctx.fillStyle = "#2f7d4a";
    ctx.fill();
    text("Pico", (pico.x + picoEnd.x) / 2, (pico.y + picoEnd.y) / 2, 14, SILK);
    // at the bottom edge, as on the real board
    const usbc = mm(269.5, BOARD.y1 - 7.5);
    roundRect(usbc.x, usbc.y, mmLen(9), mmLen(7.5), 3);
    ctx.fillStyle = METAL;
    ctx.fill();

    text("USB Switchboard", mm(36, 0).x, mm(0, BOARD.y1 - 6).y, 18, SILK, "left", "bold");
    text("channels (DFPs)", mm(36, 0).x, mm(0, 57).y, 13, SILK, "left");
    text("ports (UFPs)", mm(236, 0).x, mm(0, BOARD.y1 - 2.5).y, 13, SILK);

    const live = board && boardStatus;
    for (const e of ELEMENTS) {
        const w = wireAt(e.kind, e.n);
        const hidden = drag && drag.type === "wire" && drag.from.kind === e.kind && drag.from.n === e.n;
        roundRect(e.x - e.w / 2, e.y - e.h / 2, e.w, e.h, 2);
        ctx.fillStyle = METAL;
        ctx.fill();
        if (w && !hidden) {
            ctx.lineWidth = 4;
            ctx.strokeStyle = device(w.dev).color;
            ctx.stroke();
        }
        // the slot
        ctx.fillStyle = "#3a3d42";
        if (e.kind === "ch") {
            ctx.fillRect(e.x - mmLen(0.9), e.y - mmLen(5), mmLen(1.8), mmLen(10));
            text(String(e.n), e.x, e.y + e.h / 2 + 14, 14, SILK, "center", "bold");
        } else {
            ctx.fillRect(e.x - mmLen(0.6), e.y - mmLen(2.8), mmLen(1.2), mmLen(5.6));
            text(String(e.n), e.x, e.y + e.h / 2 + 12, 13, SILK, "center", "bold");
        }

        if (live) {
            let color = null;
            if (e.kind === "ch") {
                const ch = boardStatus.channels[e.n - 1];
                if (ch && ch.led) {
                    // the channel's LED, next to its number
                    ctx.beginPath();
                    ctx.arc(e.x - 14, e.y + e.h / 2 + 14, 4, 0, 2 * Math.PI);
                    ctx.fillStyle = "#ffb13d";
                    ctx.fill();
                }
                if (ch && ch.fault) color = "#ff4d4d";
                else if (ch && ch.power) color = "#5cff7a";
                if (ch && (ch.power || ch.follow || ch.fault)) {
                    ctx.beginPath();
                    ctx.arc(e.x, e.y - e.h / 2 - 9, 5, 0, 2 * Math.PI);
                    if (color) {
                        ctx.fillStyle = color;
                        ctx.fill();
                    }
                    if (ch.follow) {
                        ctx.lineWidth = 2;
                        ctx.strokeStyle = "#ffd54d";
                        ctx.stroke();
                    }
                }
            } else if (boardStatus.portVbus[e.n - 1]) {
                ctx.beginPath();
                ctx.arc(e.x + e.w / 2 + 8, e.y - e.h / 2 + 2, 4, 0, 2 * Math.PI);
                ctx.fillStyle = "#5cff7a";
                ctx.fill();
            }
        }
    }
}

function drawLeft() {
    drawBoard();

    const skip = drag && drag.type === "wire" ? drag.wire : null;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    for (const d of state.devices) {
        const anchors = leftAnchors(d, skip);
        ctx.strokeStyle = d.color;
        for (const [w, a] of anchors) {
            const e = element(w.kind, w.n);
            const sy = a.y > e.y ? 1 : -1;
            const k = Math.max(40, Math.abs(a.y - e.y) / 2);
            const ex = e.x, ey = e.y + sy * e.h / 2;
            const c2 = {
                top: [a.x, a.y - k], bottom: [a.x, a.y + k],
                left: [a.x - k, a.y], right: [a.x + k, a.y],
            }[a.edge];
            bezier(ex, ey, ex, ey + sy * k, c2[0], c2[1], a.x, a.y);
        }
    }

    for (const d of state.devices) {
        roundRect(d.l.x, d.l.y, L_W, L_H, 8);
        ctx.fillStyle = "#fff";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = d.color;
        ctx.stroke();
        text(displayName(d), d.l.x + L_W / 2, d.l.y + L_H / 2, 16, "#222", "center", "600");
    }
}

function drawRight() {
    // links, in the color of the device below
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    const live = board && boardStatus;
    for (const l of state.links) {
        if (drag && drag.type === "link" && drag.link === l) continue;
        const up = findRightPort("d", l.port), down = findRightPort("u", l.ch);
        if (!up || !down) continue;
        const k = Math.max(50, Math.abs(down.p.y - up.p.y) / 2);
        ctx.strokeStyle = down.d.color;
        const onBoard = !live || (boardStatus.channels[l.ch - 1] || {}).port === l.port;
        ctx.setLineDash(onBoard ? [] : [10, 8]);
        bezier(up.p.x, up.p.y, up.p.x, up.p.y + k, down.p.x, down.p.y - k, down.p.x, down.p.y);
    }
    ctx.setLineDash([]);

    for (const d of state.devices) {
        const { w, h } = rightSize(d);
        roundRect(d.r.x, d.r.y, w, h, 8);
        ctx.fillStyle = "#fff";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = d.color;
        ctx.stroke();
        text(displayName(d), d.r.x + w / 2, d.r.y + h / 2, 16, "#222", "center", "600");
        for (const p of rightPorts(d)) {
            ctx.fillStyle = p.dir === "u" ? "#fff" : "#333";
            ctx.lineWidth = 2;
            ctx.strokeStyle = "#333";
            ctx.fillRect(p.x - R_PORT / 2, p.y - R_PORT / 2, R_PORT, R_PORT);
            ctx.strokeRect(p.x - R_PORT / 2, p.y - R_PORT / 2, R_PORT, R_PORT);
            if (p.dir === "u") text(`ch ${p.n}`, p.x, p.y + 17, 11, "#777");
            else text(`port ${p.n}`, p.x, p.y - 17, 11, "#777");
        }
    }
}

function drawDragLine() {
    if (!drag || !drag.moved) return;
    if (drag.type === "wire") {
        const e = element(drag.from.kind, drag.from.n);
        ctx.strokeStyle = drag.wire ? device(drag.wire.dev).color : "#555";
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 6]);
        bezier(e.x, e.y, e.x, (e.y + drag.cur.y) / 2, drag.cur.x, (e.y + drag.cur.y) / 2, drag.cur.x, drag.cur.y);
        ctx.setLineDash([]);
    } else if (drag.type === "link") {
        const s = drag.start;
        ctx.strokeStyle = "#555";
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 6]);
        const k = (s.dir === "d" ? 1 : -1) * 50;
        bezier(s.x, s.y, s.x, s.y + k, drag.cur.x, drag.cur.y - k, drag.cur.x, drag.cur.y);
        ctx.setLineDash([]);
    }
}

let renderQueued = false;

function render() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
        renderQueued = false;
        draw();
    });
}

function draw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#f4f3ef";
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.fillStyle = "#ecebe5";
    ctx.fillRect(cssW / 2, 0, cssW / 2, cssH);

    ctx.strokeStyle = "#c8c6bd";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cssW / 2 + 0.5, 0);
    ctx.lineTo(cssW / 2 + 0.5, cssH);
    ctx.stroke();

    text("Physical connections", 16, 24, 18, "#333", "left", "600");
    text("Configured topology", cssW / 2 + 16, 24, 18, "#333", "left", "600");

    for (const side of ["l", "r"]) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(halfOffset(side), 0, cssW / 2, cssH);
        ctx.clip();
        ctx.translate(halfOffset(side), TITLE_SPACE);
        ctx.scale(scale, scale);
        if (side === "l") drawLeft();
        else drawRight();
        if (drag && drag.side === side) drawDragLine();
        ctx.restore();
    }
}

// --- Mouse ---

let drag = null;

function clampToHalf(pos, w, h) {
    pos.x = Math.min(Math.max(pos.x, 0), WORLD - w);
    pos.y = Math.min(Math.max(pos.y, 0), Math.max(0, worldHeight() - h));
}

canvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    commitRename();
    const { side, x, y } = toWorld(ev.clientX, ev.clientY);
    const start = { side, sx: ev.clientX, sy: ev.clientY, moved: false, cur: { x, y } };
    if (side === "l") {
        // devices are drawn over the board
        const d = hitLeftDevice(x, y);
        const e = d ? null : hitElement(x, y);
        if (d) {
            drag = { ...start, type: "move", dev: d, dx: x - d.l.x, dy: y - d.l.y };
        } else if (e) {
            drag = { ...start, type: "wire", from: { kind: e.kind, n: e.n }, wire: wireAt(e.kind, e.n) };
        } else if (hitBoard(x, y)) {
            drag = { ...start, type: "board", dx: x - state.board.x, dy: y - state.board.y };
        }
    } else {
        const hp = hitRightPort(x, y);
        if (hp) {
            const link = state.links.find((l) => hp.p.dir === "u" ? l.ch === hp.p.n : l.port === hp.p.n);
            // picking up a linked port drags its link's other end
            let from = hp.p;
            if (link) {
                const other = hp.p.dir === "u" ? findRightPort("d", link.port) : findRightPort("u", link.ch);
                if (other) from = other.p;
            }
            drag = { ...start, type: "link", start: from, link };
        } else {
            const d = hitRightDevice(x, y);
            if (d) drag = { ...start, type: "move", dev: d, dx: x - d.r.x, dy: y - d.r.y };
        }
    }
    if (drag) {
        if (drag.type === "move") {
            // bring it to the front
            state.devices = state.devices.filter((o) => o !== drag.dev).concat([drag.dev]);
        }
        canvas.setPointerCapture(ev.pointerId);
        render();
    }
});

canvas.addEventListener("pointermove", (ev) => {
    const w = toWorld(ev.clientX, ev.clientY);
    if (!drag) {
        let cursor = "default";
        if (w.side === "l") {
            if (hitLeftDevice(w.x, w.y) || (!hitElement(w.x, w.y) && hitBoard(w.x, w.y))) cursor = "move";
            else if (hitElement(w.x, w.y)) cursor = "crosshair";
        } else {
            if (hitRightPort(w.x, w.y)) cursor = "crosshair";
            else if (hitRightDevice(w.x, w.y)) cursor = "move";
        }
        canvas.style.cursor = cursor;
        return;
    }
    if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 4) return;
    drag.moved = true;
    // coordinates in the half the drag started in
    const x = (ev.clientX - halfOffset(drag.side)) / scale;
    const y = (ev.clientY - TITLE_SPACE) / scale;
    drag.cur = { x, y };
    if (drag.type === "move") {
        const pos = drag.side === "l" ? drag.dev.l : drag.dev.r;
        pos.x = x - drag.dx;
        pos.y = y - drag.dy;
        const size = drag.side === "l" ? { w: L_W, h: L_H } : rightSize(drag.dev);
        clampToHalf(pos, size.w, size.h);
    } else if (drag.type === "board") {
        state.board.x = x - drag.dx;
        state.board.y = y - drag.dy;
        clampToHalf(state.board, BOARD_W, BOARD_H);
        layoutBoard();
    }
    render();
});

function endDrag(ev, cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved || cancelled) {
        render();
        return;
    }
    const x = (ev.clientX - halfOffset(d.side)) / scale;
    const y = (ev.clientY - TITLE_SPACE) / scale;
    const sameSide = toWorld(ev.clientX, ev.clientY).side === d.side;

    if (d.type === "wire") {
        const target = sameSide ? hitLeftDevice(x, y) : null;
        if (d.wire) {
            if (!target) {
                state.wires = state.wires.filter((w) => w !== d.wire);
            } else {
                d.wire.dev = target.id;
            }
        } else if (target) {
            state.wires.push({ dev: target.id, kind: d.from.kind, n: d.from.n });
        }
        pruneLinks();
    } else if (d.type === "link") {
        const hp = sameSide ? hitRightPort(x, y) : null;
        const ownerOfStart = findRightPort(d.start.dir, d.start.n);
        if (d.link) {
            state.links = state.links.filter((l) => l !== d.link);
        }
        if (hp && hp.p.dir !== d.start.dir && ownerOfStart && hp.d !== ownerOfStart.d) {
            const ch = d.start.dir === "u" ? d.start.n : hp.p.n;
            const port = d.start.dir === "d" ? d.start.n : hp.p.n;
            state.links = state.links.filter((l) => l.ch !== ch && l.port !== port);
            state.links.push({ ch, port });
        }
    }
    save();
    render();
}

canvas.addEventListener("pointerup", (ev) => endDrag(ev, false));
canvas.addEventListener("pointercancel", (ev) => endDrag(ev, true));

canvas.addEventListener("dblclick", (ev) => {
    const { side, x, y } = toWorld(ev.clientX, ev.clientY);
    const d = hitDevice(side, x, y);
    if (d) startRename(d, side);
});

canvas.addEventListener("contextmenu", (ev) => {
    const { side, x, y } = toWorld(ev.clientX, ev.clientY);
    const d = hitDevice(side, x, y);
    if (!d) return;
    ev.preventDefault();
    if (confirm(`Delete ${displayName(d)} and its cables?`)) deleteDevice(d);
});

// --- Renaming ---

const renameInput = document.getElementById("rename");
let renaming = null;

function startRename(d, side) {
    renaming = d;
    const pos = side === "l" ? d.l : d.r;
    const size = side === "l" ? { w: L_W, h: L_H } : rightSize(d);
    const a = toScreen(side, pos.x, pos.y);
    renameInput.style.left = `${a.x + 6}px`;
    renameInput.style.top = `${a.y + size.h * scale / 2 - 15}px`;
    renameInput.style.width = `${Math.max(120, size.w * scale - 12)}px`;
    renameInput.style.height = "30px";
    renameInput.value = displayName(d);
    renameInput.placeholder = "default name";
    renameInput.style.display = "block";
    renameInput.focus();
    renameInput.select();
}

function commitRename() {
    if (!renaming) return;
    const name = renameInput.value.trim();
    // empty: back to the default name
    renaming.name = name || null;
    renaming = null;
    renameInput.style.display = "none";
    save();
    render();
}

renameInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
        commitRename();
    } else if (ev.key === "Escape") {
        renaming = null;
        renameInput.style.display = "none";
    }
});
renameInput.addEventListener("blur", commitRename);

// --- The board ---

const statusEl = document.getElementById("status");
const connectBtn = document.getElementById("connect");
const readBtn = document.getElementById("read");
const writeBtn = document.getElementById("write");
let board = null;
let boardStatus = null;
let pollTimer = null;
let busy = false;

// The toolbar shows the result of the last action and the board's state.
let message = { text: "", error: false };
let summary = { text: "", error: false };

function showStatus() {
    statusEl.textContent = [message.text, summary.text].filter((s) => s).join(" · ");
    statusEl.classList.toggle("error", message.error || summary.error);
}

function setStatus(text, error = false) {
    message = { text, error };
    showStatus();
}

function setSummary(text, error = false) {
    summary = { text, error };
    showStatus();
}

function updateButtons() {
    connectBtn.textContent = board ? "Disconnect from board" : "Connect to board";
    readBtn.disabled = !board || busy;
    writeBtn.disabled = !board || busy;
    connectBtn.disabled = busy;
}

function describeStatus(st) {
    let s = `firmware ${st.firmware}, ${(st.railMv / 1000).toFixed(2)} V`;
    const missing = st.channels.filter((c) => !c.present).map((c) => c.channel);
    if (missing.length) s += `, no answer from channel ${missing.join(", ")}`;
    const faults = st.channels.filter((c) => c.fault).map((c) => c.channel);
    if (faults.length) s += `, overcurrent on channel ${faults.join(", ")}`;
    if (st.efuseFault) s += ", eFuse fault";
    return s;
}

async function poll() {
    if (!board || busy) return;
    try {
        boardStatus = await board.status();
        setSummary(describeStatus(boardStatus), boardStatus.efuseFault || boardStatus.channels.some((c) => c.fault));
    } catch (e) {
        setSummary(`status: ${e.message}`, true);
    }
    render();
}

async function connect() {
    if (!Switchboard.supported()) {
        setStatus("This browser doesn't have WebHID (try Chrome or Edge)", true);
        return;
    }
    try {
        board = await Switchboard.choose();
    } catch (e) {
        setStatus(`Couldn't open the board: ${e.message}`, true);
        return;
    }
    if (!board) return;
    setStatus("");
    updateButtons();
    await poll();
    pollTimer = setInterval(poll, 1000);
}

async function disconnect() {
    clearInterval(pollTimer);
    pollTimer = null;
    const b = board;
    board = null;
    boardStatus = null;
    if (b) {
        try {
            await b.close();
        } catch (e) {
            console.warn(e);
        }
    }
    setSummary("");
    setStatus("");
    updateButtons();
    render();
}

if (Switchboard.supported()) {
    navigator.hid.addEventListener("disconnect", (ev) => {
        if (board && ev.device === board.device) {
            disconnect().then(() => setStatus("The board went away", true));
        }
    });
}

async function withBoard(what, fn) {
    if (!board || busy) return;
    busy = true;
    updateButtons();
    try {
        await fn();
    } catch (e) {
        setStatus(`${what}: ${e.message}`, true);
        return;
    } finally {
        busy = false;
        updateButtons();
    }
    await poll();
}

// The device that a channel's device is plugged into, by device.
function hasCycle() {
    const parents = new Map();
    for (const l of state.links) {
        const child = wireAt("ch", l.ch).dev, parent = wireAt("port", l.port).dev;
        if (!parents.has(child)) parents.set(child, []);
        parents.get(child).push(parent);
    }
    const visiting = new Set(), done = new Set();
    const visit = (id) => {
        if (done.has(id)) return false;
        if (visiting.has(id)) return true;
        visiting.add(id);
        for (const p of parents.get(id) || []) {
            if (visit(p)) return true;
        }
        visiting.delete(id);
        done.add(id);
        return false;
    };
    return state.devices.some((d) => visit(d.id));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Makes the board match the links. A channel plugged into a host (a device
// with no upstream-facing ports) is powered; one plugged into a hub follows
// the VBUS on its port, as on a real hub. Channels that change are unplugged
// first (power off, 0.2 s, data lines), then plugged in; the rest are left
// alone.
async function writeConfig() {
    pruneLinks();
    if (hasCycle()) {
        setStatus("Not written: a hub would end up below itself", true);
        return;
    }
    await withBoard("Write", async () => {
        const st = await board.status();
        const want = [];
        for (let c = 1; c <= CHANNELS; c++) {
            const l = state.links.find((l) => l.ch === c);
            if (!l) {
                want.push({ c, port: 0, mode: "off" });
                continue;
            }
            const owner = wireAt("port", l.port).dev;
            const ownerIsHub = state.wires.some((w) => w.dev === owner && w.kind === "ch");
            want.push({ c, port: l.port, mode: ownerIsHub ? "follow" : "power" });
        }
        const changed = want.filter((w) => {
            const cur = st.channels[w.c - 1];
            const mode = cur.follow ? "follow" : cur.power ? "power" : "off";
            return cur.port !== w.port || mode !== w.mode;
        });
        // a channel's LED is on while it's connected to a port
        const led = st.channels.map((ch) => ch.led);
        const setLed = async (c, on) => {
            if (led[c - 1] !== on) {
                await board.led(c, on);
                led[c - 1] = on;
            }
        };
        const ledsWrong = want.some((w) => led[w.c - 1] !== (w.port !== 0));
        if (changed.length === 0 && !ledsWrong) {
            setStatus("The board already has this configuration");
            return;
        }
        let unplugged = false;
        for (const w of changed) {
            const cur = st.channels[w.c - 1];
            if (cur.power || cur.follow) {
                await board.power(w.c, false);
                unplugged = true;
            }
        }
        if (unplugged) await sleep(200);
        for (const w of changed) {
            if (st.channels[w.c - 1].port) await board.connect(w.c, 0);
            await setLed(w.c, false);
        }
        // the ones under hosts first, so that hubs are up before their devices
        const plug = changed.filter((w) => w.port).sort((a, b) => (a.mode === "power" ? 0 : 1) - (b.mode === "power" ? 0 : 1));
        for (const w of plug) {
            await board.connect(w.c, w.port);
            await setLed(w.c, true);
        }
        for (const w of plug) {
            if (w.mode === "power") await board.power(w.c, true);
            else await board.follow(w.c, true);
        }
        // and the ones that didn't change but had their LED the wrong way
        for (const w of want) await setLed(w.c, w.port !== 0);
        setStatus(changed.length
            ? `Written (${changed.length} channel${changed.length === 1 ? "" : "s"} changed)`
            : "Written (LEDs only)");
    });
}

async function readConfig() {
    await withBoard("Read", async () => {
        const st = await board.status();
        const links = [], unknown = [];
        for (const ch of st.channels) {
            if (!ch.port) continue;
            const a = wireAt("ch", ch.channel), b = wireAt("port", ch.port);
            if (a && b && a.dev !== b.dev) links.push({ ch: ch.channel, port: ch.port });
            else unknown.push(`${ch.channel}→${ch.port}`);
        }
        state.links = links;
        save();
        render();
        if (unknown.length) {
            setStatus(`Read; not shown (no cables for them on the left): channel→port ${unknown.join(", ")}`, true);
        } else {
            setStatus(`Read (${links.length} connection${links.length === 1 ? "" : "s"})`);
        }
    });
}

connectBtn.addEventListener("click", () => (board ? disconnect() : connect()));
readBtn.addEventListener("click", readConfig);
writeBtn.addEventListener("click", writeConfig);
document.getElementById("add").addEventListener("click", addDevice);
window.addEventListener("resize", resize);

load();
pruneLinks();
updateButtons();
if (!Switchboard.supported()) {
    setStatus("No WebHID in this browser: the board can't be used from it", true);
}
resize();
