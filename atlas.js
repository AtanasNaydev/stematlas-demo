// 3D viewer for the atlas page.
//
// The viewer knows nothing about anatomy. Everything it shows comes from the page,
// which writes it from the database (Views/Atlas/Index.cshtml):
//   #stage[data-model]          – path to the main GLB file
//   #list button[data-node ...] – one button per selectable object; data-file is the GLB file it is in
//                                 (a big model is split into layers, loaded the first time they are shown)
//   .detail[data-detail]        – structures with a detail view (their parts have data-parent)
// The same code can show any GLB model whose objects are named in the database.

import * as THREE from 'three';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/controls/OrbitControls.js';

const DEFAULT_COLOR = 0xffe3bf;
const SELECTED_COLOR = 0x43dbbf;
// How far the parts move at 100%: each part moves away from the centre of the visible group
// by this share of its own distance from that centre.
const EXPLODE_FACTOR = 0.8;
// Share of the full distance covered per second by the "Разглоби" / "Сглоби" animation.
const EXPLODE_SPEED = 0.8;
// The explode slider has two stages. Up to this share the parts move apart from the centre;
// after it they line up in rows ("every piece"), each at its real size, grouped like the list.
const GRID_START = 0.5;
// Gap between parts in the rows, as a share of the typical part size.
const GRID_GAP = 0.3;

const element = id => document.getElementById(id);
const stage = element('stage');

// ---------- Data from the page ----------

const parts = [...document.querySelectorAll('#list button')].map(button => ({
    button,
    node: button.dataset.node,
    file: button.dataset.file || stage.dataset.model,
    structureId: button.dataset.structure,
    systemId: button.dataset.system,
    parentId: button.dataset.parent ?? null,
    color: button.dataset.color || null,
    opacity: Number(button.dataset.opacity || 1),   // below 1: a see-through layer (skin)
    info: {
        name: button.dataset.name,
        latin: button.dataset.latin ?? '',
        location: button.dataset.location ?? '',
        function: button.dataset.function ?? '',
        description: button.dataset.description ?? '',
    },
    searchText: [button.dataset.name, button.dataset.latin, button.dataset.synonyms, button.dataset.node]
        .join(' ').toLowerCase(),
    // Filled after the part's file is loaded:
    mesh: null,
    home: null,                       // position before any explode
    offset: new THREE.Vector3(),      // how far the part moves at the end of the first stage
    gridOffset: new THREE.Vector3(),  // how far the part moves to its place in the rows
    pin: null,                        // numbered marker in a detail view
}));

const detailButtons = [...document.querySelectorAll('.detail')];
const systemChecks = [...document.querySelectorAll('.system input')];

// Number the parts of each detail group: 1 · Среден мозък, 2 · Мост ...
function numberDetailParts() {
    for (const group of detailButtons) {
        parts.filter(p => p.parentId === group.dataset.detail)
            .forEach((part, index) => {
                part.number = index + 1;
                part.button.textContent = part.number + ' · ' + part.info.name;
            });
    }
}
numberDetailParts();

// ---------- State ----------

const state = {
    systems: [],        // ids of the systems that are shown
    detail: null,       // id of the open detail group, or null
    selected: null,     // the selected part, or null
    isolated: false,    // only the selected part is visible
    explode: 0,         // current explode amount, 0..1
    explodeTarget: 0,   // the animation moves explode towards this value
    ready: false,       // the 3D scene exists (files may still be loading)
};

// Replaced by the real functions once the 3D scene exists.
let frameCamera = () => {};
let requestRender = () => {};
let followExplode = () => {};
let loadShownFiles = () => {};

function isIncluded(part) {
    return state.detail ? part.parentId === state.detail : state.systems.includes(part.systemId);
}

function isVisible(part) {
    return isIncluded(part) && (!state.isolated || part === state.selected);
}

// Parts whose file has been loaded. Until then a part is only in the list.
function inScene(part) {
    return part.mesh !== null;
}

function canExplode() {
    return state.ready && !state.isolated && parts.filter(p => inScene(p) && isVisible(p)).length > 1;
}

// ---------- User interface ----------

function filterList() {
    const query = element('search').value.trim().toLowerCase();
    for (const part of parts)
        part.button.hidden = query ? !part.searchText.includes(query) : !isIncluded(part);
    const count = parts.filter(p => !p.button.hidden).length;
    element('count').textContent = count ? 'Структури · ' + count : 'Няма резултати';
}

function showInfo() {
    const detailGroup = detailButtons.find(b => b.dataset.detail === state.detail);
    const info = state.selected?.info;
    element('facts').hidden = !info;
    element('name').textContent = info?.name ?? detailGroup?.dataset.name ?? 'Избери структура';
    element('latin').textContent = info?.latin ?? detailGroup?.dataset.latin ?? '';
    element('location').textContent = info?.location ?? '';
    element('function').textContent = info?.function ?? '';
    // A fact without text (e.g. no function written yet) is hidden together with its heading.
    for (const id of ['location', 'function']) {
        element(id).hidden = !element(id).textContent;
        element(id).previousElementSibling.hidden = !element(id).textContent;
    }
    element('description').textContent = info?.description
        ?? (detailGroup ? 'Натисни номер върху модела или избери част от списъка.'
                        : 'Натисни върху модела или избери име от списъка.');
}

function refresh() {
    filterList();
    systemChecks.forEach(check => check.checked = state.systems.includes(check.value));
    for (const button of detailButtons) {
        const isOpen = button.dataset.detail === state.detail;
        button.setAttribute('aria-pressed', isOpen);
        // Only the detail views of the shown systems are listed, so the list stays short.
        button.hidden = !isOpen && !detailSystems(button.dataset.detail).some(id => state.systems.includes(id));
    }
    showInfo();

    for (const part of parts) {
        part.button.setAttribute('aria-pressed', part === state.selected);
        if (!inScene(part)) continue;
        part.mesh.visible = isVisible(part);
        part.mesh.material.color.set(part === state.selected ? SELECTED_COLOR : part.color ?? DEFAULT_COLOR);
        if (part.pin) {
            part.pin.hidden = !state.detail || !part.mesh.visible;
            part.pin.setAttribute('aria-pressed', part === state.selected);
        }
    }

    element('solo').disabled = !state.selected || !state.ready;
    element('solo').textContent = state.isolated ? 'Покажи всички' : 'Изолирай';
    for (const id of ['distance', 'spread', 'join']) element(id).disabled = !canExplode();
    element('hint').textContent = hintText();
    if (state.ready) element('status').textContent = state.systems.length ? '' : 'Избери поне една система.';
    requestRender();
}

// Opens a new view: which systems, which detail group, which part is selected.
function show(systemIds, detailId = null, selectedPart = null) {
    state.systems = systemIds;
    state.detail = detailId;
    state.selected = selectedPart;
    state.isolated = false;
    element('search').value = '';
    if (state.ready) prepareExplode();
    setExplode(0);
    state.explodeTarget = 0;
    refresh();
    frameCamera();
    loadShownFiles();
}

function select(part) {
    if (!isIncluded(part)) return show([part.systemId], null, part);
    state.selected = part;
    element('search').value = '';
    refresh();
    if (state.isolated) frameCamera();
}

// The systems of the parts in a detail group.
function detailSystems(groupId) {
    const groupParts = parts.filter(p => p.parentId === groupId);
    return [...new Set(groupParts.map(p => p.systemId))];
}

function openDetail(groupId) {
    show(detailSystems(groupId), state.detail === groupId ? null : groupId);
}

for (const part of parts) part.button.onclick = () => select(part);
systemChecks.forEach(check => check.onchange =
    () => show(systemChecks.filter(c => c.checked).map(c => c.value)));
document.querySelectorAll('.system button').forEach(b => b.onclick = () => show([b.dataset.system]));
detailButtons.forEach(b => b.onclick = () => openDetail(b.dataset.detail));
element('search').oninput = filterList;
element('solo').onclick = () => {
    state.isolated = !state.isolated;
    refresh();
    frameCamera();
};
element('distance').oninput = event => {
    state.explodeTarget = Number(event.target.value) / 100;
    setExplode(state.explodeTarget);
    requestRender();
};
element('spread').onclick = () => {
    // The rows face the front, so the camera turns there first.
    frameCamera([0, 0, 1]);
    state.explodeTarget = 1;
    requestRender();
};
element('join').onclick = () => { state.explodeTarget = 0; requestRender(); };
// All systems of the model at once – the whole body.
if (element('whole')) element('whole').onclick = () => show(systemChecks.map(check => check.value));
element('reset').onclick = () => show(state.systems.length ? state.systems : [systemChecks[0]?.value], state.detail);

// ---------- Exploded view ----------

// Each visible part gets an offset pointing away from the centre of the visible group.
// Parts far from the centre move more, so the gaps between neighbours grow evenly.
// A part nested deep inside a bigger one (a cavity inside a wall) would stay hidden that way,
// so it moves at least far enough to come out of the bigger part's box.
function prepareExplode() {
    setExplode(0);
    const included = parts.filter(p => inScene(p) && isIncluded(p));
    const boxes = included.map(part => new THREE.Box3().setFromObject(part.mesh));
    const centers = boxes.map(box => box.getCenter(new THREE.Vector3()));
    const groupCenter = new THREE.Vector3();
    centers.forEach(c => groupCenter.add(c));
    groupCenter.divideScalar(Math.max(centers.length, 1));

    for (const part of parts) {
        part.offset.set(0, 0, 0);
        part.gridOffset.set(0, 0, 0);
    }
    included.forEach((part, i) => {
        const offset = new THREE.Vector3().subVectors(centers[i], groupCenter).multiplyScalar(EXPLODE_FACTOR);
        const escape = escapeOffset(i, boxes, centers, groupCenter);
        if (escape && escape.length() > offset.length()) offset.copy(escape);
        // The offsets are measured in the scene; the mesh moves in its parent's coordinates.
        const parent = part.mesh.parent;
        const from = parent.worldToLocal(centers[i].clone());
        part.offset.copy(parent.worldToLocal(centers[i].clone().add(offset))).sub(from);
    });
    prepareGrid(included, boxes, centers, groupCenter);
}

// Places the parts in rows in front of the viewer (the X–Y plane, seen with "Отпред").
// Parts keep their size and turn, so a femur is still longer than a finger bone.
// The parts of one group (same parent structure, or no parent in the same system) stay together
// in the order of the list, and each group starts a new row.
function prepareGrid(included, boxes, centers, groupCenter) {
    if (!included.length) return;
    const groupOf = part => part.parentId ?? 'system-' + part.systemId;
    const firstIndex = new Map();
    included.forEach((part, i) => {
        if (!firstIndex.has(groupOf(part))) firstIndex.set(groupOf(part), i);
    });
    const order = included.map((part, i) => i)
        .sort((a, b) => firstIndex.get(groupOf(included[a])) - firstIndex.get(groupOf(included[b])) || a - b);

    const sizes = boxes.map(box => box.getSize(new THREE.Vector3()));
    const longSides = sizes.map(size => Math.max(size.x, size.y)).sort((a, b) => a - b);
    const gap = longSides[Math.floor(longSides.length / 2)] * GRID_GAP;

    // Fills rows up to the given width; a new group always starts a new row.
    function layOut(rowWidth) {
        const rows = [];
        let row = null;
        for (const i of order) {
            const size = sizes[i];
            const group = groupOf(included[i]);
            if (!row || row.group !== group || row.width + size.x > rowWidth) {
                row = { group, width: 0, height: 0, items: [] };
                rows.push(row);
            }
            row.items.push({ i, x: row.width + size.x / 2 });
            row.width += size.x + gap;
            row.height = Math.max(row.height, size.y);
        }
        const width = Math.max(...rows.map(r => r.width - gap));
        const height = rows.reduce((sum, r) => sum + r.height + gap, -gap);
        return { rows, width, height };
    }

    // The block should have about the shape of the 3D view. The first guess comes from the area
    // of the parts; short groups leave rows half empty, so the rows get wider until the block fits.
    const area = sizes.reduce((sum, size) => sum + (size.x + gap) * (size.y + gap), 0);
    const aspect = stage.clientWidth / stage.clientHeight || 1;
    let rowWidth = Math.max(Math.sqrt(area * aspect), ...sizes.map(size => size.x));
    let layout = layOut(rowWidth);
    for (let tries = 0; tries < 12 && layout.width < layout.height * aspect * 0.9; tries++) {
        rowWidth *= 1.2;
        layout = layOut(rowWidth);
    }
    const rows = layout.rows;
    const totalHeight = layout.height;
    let top = groupCenter.y + totalHeight / 2;
    for (const r of rows) {
        const left = groupCenter.x - (r.width - gap) / 2;
        for (const item of r.items) {
            const target = new THREE.Vector3(left + item.x, top - r.height / 2, groupCenter.z);
            const parent = included[item.i].mesh.parent;
            const from = parent.worldToLocal(centers[item.i].clone());
            included[item.i].gridOffset.copy(parent.worldToLocal(target)).sub(from);
        }
        top -= r.height + gap;
    }
}

// How far each stage has gone for a slider value 0..1.
const radialShare = amount => Math.min(amount / GRID_START, 1);

function gridShare(amount) {
    const t = Math.max(0, (amount - GRID_START) / (1 - GRID_START));
    return t * t * (3 - 2 * t);   // starts and ends softly
}

// Offset that takes part i fully out of every bigger part it is nested in, or null.
// "Nested" means its centre lies in the inner half of the other part's box, so neighbours
// that only touch (a row of parts side by side) are not affected.
function escapeOffset(i, boxes, centers, groupCenter) {
    const size = boxes[i].getSize(new THREE.Vector3());
    const containers = boxes.filter((box, j) => j !== i
        && box.getSize(new THREE.Vector3()).lengthSq() > size.lengthSq()
        && box.clone().expandByVector(box.getSize(new THREE.Vector3()).multiplyScalar(-0.25)).containsPoint(centers[i]));
    if (!containers.length) return null;

    // Away from the group centre; a part right at the centre goes away from its container instead.
    const direction = new THREE.Vector3().subVectors(centers[i], groupCenter);
    if (direction.lengthSq() < 1e-12) direction.subVectors(centers[i], containers[0].getCenter(new THREE.Vector3()));
    if (direction.lengthSq() < 1e-12) return null;
    direction.normalize();

    // Distance along the direction to the far side of each container, plus half of this part.
    const halfOwnSize = (Math.abs(direction.x) * size.x + Math.abs(direction.y) * size.y
        + Math.abs(direction.z) * size.z) / 2;
    let distance = 0;
    for (const box of containers) {
        let exit = Infinity;
        for (const axis of ['x', 'y', 'z']) {
            if (Math.abs(direction[axis]) < 1e-6) continue;
            const wall = direction[axis] > 0 ? box.max[axis] : box.min[axis];
            exit = Math.min(exit, (wall - centers[i][axis]) / direction[axis]);
        }
        distance = Math.max(distance, exit + halfOwnSize);
    }
    return direction.multiplyScalar(distance);
}

function placeParts(amount) {
    const radial = radialShare(amount);
    const grid = gridShare(amount);
    for (const part of parts) {
        if (!part.mesh) continue;
        part.mesh.position.copy(part.home)
            .addScaledVector(part.offset, radial * (1 - grid))
            .addScaledVector(part.gridOffset, grid);
    }
}

function setExplode(amount) {
    const previous = state.explode;
    state.explode = amount;
    placeParts(amount);
    followExplode(previous, amount);
    element('distance').value = Math.round(amount * 100);
    element('percent').value = element('distance').value + '%';
    element('hint').textContent = hintText();
}

function hintText() {
    if (state.isolated) return 'Изолирана структура. Избери „Покажи всички“ за връщане.';
    if (state.explode > GRID_START) return 'Всяка част е в истинския си размер, подредена по групи. Гледай „Отпред“.';
    return 'Разстоянията при разглобяване са условни.';
}

// ---------- Starting view from the address, e.g. /Atlas?structure=7 ----------

const params = new URLSearchParams(location.search);
const startPart = parts.find(p => p.structureId === params.get('structure'));
const startDetail = detailButtons.find(b => b.dataset.detail === params.get('structure'));
const startSystem = systemChecks.find(c => c.value === params.get('system'));
if (startPart) show([startPart.systemId], null, startPart);
else if (startDetail) openDetail(startDetail.dataset.detail);
else show([startSystem?.value ?? systemChecks[0]?.value].filter(Boolean));

// ---------- 3D scene ----------

async function start() {
    // Phones and weak computers get a lighter picture: no edge smoothing, normal resolution and a simpler
    // material. With the whole body (about 900 parts) on screen this keeps the view smooth.
    const lightMode = matchMedia('(pointer: coarse)').matches
        || (navigator.hardwareConcurrency ?? 8) <= 4
        || (navigator.deviceMemory ?? 8) <= 4;
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: !lightMode });
    // Limit the resolution on high-density screens; old school computers have weak graphics.
    renderer.setPixelRatio(lightMode ? 1 : Math.min(devicePixelRatio, 1.5));
    const canvas = renderer.domElement;
    stage.append(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.001, 10);
    const controls = new OrbitControls(camera, canvas);
    scene.add(new THREE.HemisphereLight(0xfff6ed, 0xadc8ed, 1.4));
    for (const [x, y, z] of [[3, 4, 2], [-2, 2, -4]]) {
        const light = new THREE.DirectionalLight(0xfff1db, 2);
        light.position.set(x, y, z);
        scene.add(light);
    }

    // ---------- Files ----------
    // Each GLB file is downloaded once, the first time one of its parts is shown.
    const loader = new GLTFLoader();
    const files = new Map();      // path -> Promise that resolves when the file is in the scene

    function loadFile(path) {
        if (!files.has(path)) files.set(path, loader.loadAsync(path).then(gltf => addToScene(path, gltf)));
        return files.get(path);
    }

    function addToScene(path, gltf) {
        scene.add(gltf.scene);
        const fileParts = parts.filter(p => p.file === path);

        // Objects that are not linked to a structure in the database have no name or text to show,
        // and no system that could hide them, so they are not drawn.
        const linked = new Set(fileParts.map(p => p.node));
        gltf.scene.traverse(object => {
            if (object.isMesh && !linked.has(object.name)) object.visible = false;
        });

        // A name from the database that is not in the file (renamed or deleted object) must not stop
        // the whole atlas: that one structure leaves the list and everything else keeps working.
        const missing = fileParts.filter(part => !gltf.scene.getObjectByName(part.node)?.isMesh);
        for (const part of missing) {
            console.warn('Обектът „' + part.node + '“ липсва в ' + path + '; „' + part.info.name + '“ е скрит от списъка.');
            part.button.hidden = true;
            parts.splice(parts.indexOf(part), 1);
            if (state.selected === part) state.selected = null;
        }
        if (missing.length) numberDetailParts();

        for (const part of fileParts.filter(p => !missing.includes(p))) {
            part.mesh = gltf.scene.getObjectByName(part.node);
            part.mesh.material = lightMode
                ? new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })
                : new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
            if (part.opacity < 1) {
                // Drawn after the solid parts and without hiding them.
                part.mesh.material.transparent = true;
                part.mesh.material.opacity = part.opacity;
                part.mesh.material.depthWrite = false;
                part.mesh.renderOrder = 1;
            }
            part.home = part.mesh.position.clone();
            if (part.number) {
                part.pin = document.createElement('button');
                part.pin.className = 'pin';
                part.pin.textContent = part.number;
                part.pin.setAttribute('aria-label', part.info.name);
                part.pin.onclick = () => select(part);
                stage.append(part.pin);
            }
        }
    }

    // Loads the files of the shown parts that are not loaded yet, then redraws the view.
    let loading = 0;
    loadShownFiles = async () => {
        const needed = [...new Set(parts.filter(isIncluded).map(p => p.file))].filter(path => !files.has(path));
        if (!needed.length) return;
        loading++;
        element('status').textContent = 'Зареждане на 3D модела…';
        try {
            await Promise.all(needed.map(loadFile));
        } catch (error) {
            console.error(error);
            element('status').textContent = 'Част от 3D модела не можа да се зареди. Опитай да презаредиш страницата.';
            return;
        } finally {
            loading--;
        }
        if (loading) return;
        prepareExplode();
        refresh();
        frameCamera();
    };

    // Only draw when something changed. A scene that is drawn 60 times per second
    // without moving wastes the graphics card and battery of older devices.
    let renderNeeded = true;
    requestRender = () => { renderNeeded = true; };
    controls.addEventListener('change', requestRender);

    // Camera distances that fit the visible parts when assembled, at the end of the first stage
    // and in rows. While the parts move, the camera moves back between them (followExplode),
    // so the start view can be close and the moved parts still stay on screen.
    const fit = { assembled: 0, exploded: 0, grid: 0 };
    const fitDistance = amount => {
        const exploded = fit.assembled + (fit.exploded - fit.assembled) * radialShare(amount);
        return exploded + (fit.grid - exploded) * gridShare(amount);
    };

    // Box around the visible parts at the given explode amount.
    function visibleBounds(visible, amount) {
        placeParts(amount);
        const bounds = new THREE.Box3();
        for (const part of visible) bounds.union(new THREE.Box3().setFromObject(part.mesh));
        placeParts(state.explode);
        return bounds;
    }

    // Distance from the target, along the view direction, at which every corner of the box
    // is inside the picture, with a margin so the parts do not touch the edges.
    function distanceToFit(bounds, direction) {
        const tanHalfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const tanHalfWidth = tanHalfHeight * camera.aspect;
        const right = new THREE.Vector3().crossVectors(camera.up, direction);
        if (right.lengthSq() < 1e-12) right.set(1, 0, 0);   // looking straight up or down
        right.normalize();
        const up = new THREE.Vector3().crossVectors(direction, right);
        let distance = 0;
        for (const x of [bounds.min.x, bounds.max.x])
            for (const y of [bounds.min.y, bounds.max.y])
                for (const z of [bounds.min.z, bounds.max.z]) {
                    const corner = new THREE.Vector3(x, y, z).sub(controls.target);
                    const towardsCamera = corner.dot(direction);
                    distance = Math.max(distance,
                        towardsCamera + Math.abs(corner.dot(right)) / tanHalfWidth,
                        towardsCamera + Math.abs(corner.dot(up)) / tanHalfHeight);
                }
        return distance * 1.25;
    }

    // Points the camera at the visible parts so they fill the view.
    frameCamera = (direction) => {
        const visible = parts.filter(p => inScene(p) && p.mesh.visible);
        if (!visible.length) return;

        direction ??= state.detail ? [1, 0, 0.35]
            : state.systems.length === 1 ? [1, 0.2, 0.65]
            : [0, 0, 1];
        const view = new THREE.Vector3(...direction).normalize();

        // An isolated part stays where it is, so it is measured where it is now.
        const assembled = visibleBounds(visible, canExplode() ? 0 : state.explode);
        assembled.getCenter(controls.target);
        fit.assembled = distanceToFit(assembled, view);
        fit.exploded = canExplode() ? distanceToFit(visibleBounds(visible, GRID_START), view) : fit.assembled;
        fit.grid = canExplode() ? distanceToFit(visibleBounds(visible, 1), view) : fit.assembled;
        const distance = fitDistance(state.explode);
        const farthest = Math.max(fit.exploded, fit.grid);

        camera.position.copy(view).multiplyScalar(distance).add(controls.target);
        camera.near = fit.assembled / 100;
        camera.far = farthest * 20;
        camera.updateProjectionMatrix();
        controls.minDistance = fit.assembled / 10;
        controls.maxDistance = farthest * 5;
        controls.update();
        requestRender();
    };

    // Keeps the user's angle and zoom while the parts move apart or together.
    followExplode = (previous, amount) => {
        const before = fitDistance(previous);
        if (!before || previous === amount) return;
        const offset = camera.position.clone().sub(controls.target);
        offset.multiplyScalar(fitDistance(amount) / before);
        camera.position.copy(controls.target).add(offset);
        controls.update();
    };
    element('front').onclick = () => frameCamera([0, 0, 1]);
    element('side').onclick = () => frameCamera([1, 0, 0]);
    element('back').onclick = () => frameCamera([0, 0, -1]);

    // The main file is needed for every view; the other files follow when their parts are shown.
    await loadFile(stage.dataset.model);
    state.ready = true;
    prepareExplode();
    refresh();
    frameCamera();
    await loadShownFiles();

    // Click (not drag) on the model: a ray goes from the camera through the clicked point
    // and the first visible part it hits is selected.
    const raycaster = new THREE.Raycaster();
    let press = null;
    canvas.addEventListener('pointerdown', e => press = e.isPrimary && e.button === 0 ? e : null);
    canvas.addEventListener('pointermove', e => {
        if (press && Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) > 5) press = null;
    });
    canvas.addEventListener('pointerup', e => {
        if (!press || e.pointerId !== press.pointerId) return;
        press = null;
        const rect = canvas.getBoundingClientRect();
        const pointer = new THREE.Vector2(
            2 * (e.clientX - rect.left) / rect.width - 1,
            1 - 2 * (e.clientY - rect.top) / rect.height);
        raycaster.setFromCamera(pointer, camera);
        const visibleMeshes = parts.filter(p => inScene(p) && p.mesh.visible).map(p => p.mesh);
        // A see-through layer (skin) is picked only when no solid part is behind it.
        const hits = raycaster.intersectObjects(visibleMeshes);
        const hit = hits.find(h => !h.object.material.transparent) ?? hits[0];
        if (hit) select(parts.find(p => p.mesh === hit.object));
    });

    new ResizeObserver(() => {
        const previousAspect = camera.aspect;
        camera.aspect = stage.clientWidth / stage.clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(stage.clientWidth, stage.clientHeight, false);
        if (Math.abs(camera.aspect - previousAspect) > 0.3) frameCamera();
        requestRender();
    }).observe(stage);

    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
        const elapsed = clock.getDelta();
        const animating = state.explode !== state.explodeTarget;
        if (animating) {
            const step = elapsed * EXPLODE_SPEED;
            setExplode(state.explode < state.explodeTarget
                ? Math.min(state.explodeTarget, state.explode + step)
                : Math.max(state.explodeTarget, state.explode - step));
        }
        if (!animating && !renderNeeded) return;
        renderNeeded = false;
        renderer.render(scene, camera);
        placePins(camera);
    });
}

// Keeps the numbered markers on top of their parts.
function placePins(camera) {
    for (const part of parts) {
        if (!part.pin || part.pin.hidden) continue;
        const point = new THREE.Box3().setFromObject(part.mesh).getCenter(new THREE.Vector3()).project(camera);
        part.pin.style.left = (point.x + 1) * 50 + '%';
        part.pin.style.top = (1 - point.y) * 50 + '%';
        part.pin.style.visibility = Math.abs(point.z) <= 1 ? 'visible' : 'hidden';
    }
}

// Without WebGL (old computer, disabled graphics) the list and the information card still work.
start().catch(error => {
    console.error(error);
    state.ready = false;
    stage.replaceChildren(element('status'));
    element('status').textContent = '3D изгледът е недостъпен. Избери име от списъка за учебната карта.';
    document.querySelectorAll('article button, input[type=range]').forEach(c => c.disabled = true);
    refresh();
});
