// 3D Minecraft player viewer built on skinview3d, plus a hand-made armor layer
// (skinview3d has no armor support).
//
// Console / module API:
//   mcViewer.setAnimation("walk" | "run" | "idle" | "fly" | "wave" | "crouch" | "swim" | "hit" | null, { speed })
//   mcViewer.setArmor({ material: "diamond", helmet: true, chestplate: true, leggings: true, boots: true })
//   mcViewer.setArmor(null)
//   mcViewer.setSkin("./assets/minecraft/other-skin.png")
import * as THREE from "three";
import * as skinview3d from "skinview3d";

const SKIN_URL = "./assets/minecraft/skin.png";
const ARMOR_DIR = "./assets/minecraft";
// Armor worn on page load; null for none. Textures: ARMOR_DIR/<material>_layer_{1,2}.png
// e.g. { material: "netherite", helmet: true, chestplate: true, leggings: true, boots: true }
const DEFAULT_ARMOR = null;
// Starting view: diagonal, model facing the viewer's left (radians around the vertical axis).
const MODEL_YAW = -Math.PI / 4;
// Clicking the model steps through these, looping back to the start.
const ANIMATION_CYCLE = ["walk", "run", "fly", "idle", "swim"];
const FALLBACK_IMG = "./assets/pikachu-wip.webp";

const container = document.getElementById("mcViewer");

// Animations

const ANIMATIONS = {
    idle: () => new skinview3d.IdleAnimation(),
    walk: () => Object.assign(new skinview3d.WalkingAnimation(), { headBobbing: false }),
    run: () => new skinview3d.RunningAnimation(),
    fly: () => new skinview3d.FlyingAnimation(),
    wave: () => new skinview3d.WaveAnimation("right"),
    crouch: () => new skinview3d.CrouchAnimation(),
    swim: () => new skinview3d.SwimAnimation(),
    hit: () => new skinview3d.HitAnimation(),
};

// Armor
//
// In-game, armor is not a skin remap. It is a second set of boxes slightly larger
// than the body, textured with a 64x32 armor texture:
//   layer_1 (helmet, chestplate, boots), boxes inflated by 1px
//   layer_2 (leggings), boxes inflated by 0.5px
// Each box is parented to skinview3d's body-part group, so it follows every animation.

// Offsets of each box's center relative to its skinview3d BodyPart group (see skinview3d model.js).
// Armor arms are always 4px wide and use the classic-arm position, also on slim skins (as in-game).
const PART_OFFSETS = {
    head: [0, 4, 0],
    body: [0, 0, 0],
    rightArm: [-1, -4, 0],
    leftArm: [1, -4, 0],
    rightLeg: [0, -6, 0],
    leftLeg: [0, -6, 0],
};

// [part, layer, u, v, w, h, d, inflate, mirror]
const ARMOR_PIECES = {
    helmet: [["head", 1, 0, 0, 8, 8, 8, 1, false]],
    chestplate: [
        ["body", 1, 16, 16, 8, 12, 4, 1, false],
        ["rightArm", 1, 40, 16, 4, 12, 4, 1, false],
        ["leftArm", 1, 40, 16, 4, 12, 4, 1, true],
    ],
    leggings: [
        ["body", 2, 16, 16, 8, 12, 4, 0.5, false],
        ["rightLeg", 2, 0, 16, 4, 12, 4, 0.5, false],
        ["leftLeg", 2, 0, 16, 4, 12, 4, 0.5, true],
    ],
    boots: [
        ["rightLeg", 1, 0, 16, 4, 12, 4, 1, false],
        ["leftLeg", 1, 0, 16, 4, 12, 4, 1, true],
    ],
};

// Same box-UV layout skinview3d uses for skins (face order: +x, -x, +y, -y, +z, -z).
function setBoxUVs(box, u, v, w, h, d, texW, texH) {
    const face = (x1, y1, x2, y2) => [
        [x1 / texW, 1 - y2 / texH],
        [x2 / texW, 1 - y2 / texH],
        [x2 / texW, 1 - y1 / texH],
        [x1 / texW, 1 - y1 / texH],
    ];
    const top = face(u + d, v, u + w + d, v + d);
    const bottom = face(u + w + d, v, u + w * 2 + d, v + d);
    const left = face(u, v + d, u + d, v + d + h);
    const front = face(u + d, v + d, u + w + d, v + d + h);
    const right = face(u + w + d, v + d, u + w + d * 2, v + h + d);
    const back = face(u + w + d * 2, v + d, u + w * 2 + d * 2, v + h + d);
    const order = q => [q[3], q[2], q[0], q[1]];
    const faces = [order(right), order(left), order(top), [bottom[0], bottom[1], bottom[3], bottom[2]], order(front), order(back)];
    box.attributes.uv.set(new Float32Array(faces.flat(2)));
    box.attributes.uv.needsUpdate = true;
}

const textureLoader = new THREE.TextureLoader();
const textureCache = new Map();

function loadArmorTexture(material, layer) {
    const url = `${ARMOR_DIR}/${material}_layer_${layer}.png`;
    if (!textureCache.has(url)) {
        const promise = textureLoader.loadAsync(url).then(tex => {
            tex.magFilter = THREE.NearestFilter;
            tex.minFilter = THREE.NearestFilter;
            tex.generateMipmaps = false;
            tex.colorSpace = THREE.SRGBColorSpace;
            return tex;
        });
        promise.catch(() => textureCache.delete(url));
        textureCache.set(url, promise);
    }
    return textureCache.get(url);
}

function makeArmorMaterial(map) {
    return new THREE.MeshStandardMaterial({
        map,
        side: THREE.DoubleSide,
        transparent: true,
        alphaTest: 1e-5,
        // Draw armor on top of the skin's outer layer where they share a size (leggings vs. legs).
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
    });
}

let armorMeshes = [];
let armorRequest = 0;

function clearArmor() {
    for (const mesh of armorMeshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.material.dispose();
    }
    armorMeshes = [];
}

async function setArmor(config) {
    const request = ++armorRequest;
    if (!config) {
        clearArmor();
        return;
    }
    const { material, ...slots } = config;
    const pieces = Object.entries(ARMOR_PIECES)
        .filter(([slot]) => slots[slot])
        .flatMap(([, list]) => list);
    const layers = [...new Set(pieces.map(p => p[1]))];

    let textures;
    try {
        const loaded = await Promise.all(layers.map(l => loadArmorTexture(material, l)));
        textures = Object.fromEntries(layers.map((l, i) => [l, loaded[i]]));
    } catch (err) {
        console.warn(`[mc-viewer] Could not load armor textures for "${material}" from ${ARMOR_DIR}/`, err);
        return;
    }
    if (request !== armorRequest) return; // a newer setArmor call superseded this one

    clearArmor();
    const skin = viewer.playerObject.skin;
    for (const [part, layer, u, v, w, h, d, inflate, mirror] of pieces) {
        const geometry = new THREE.BoxGeometry(w + inflate * 2, h + inflate * 2, d + inflate * 2);
        setBoxUVs(geometry, u, v, w, h, d, 64, 32);
        const mesh = new THREE.Mesh(geometry, makeArmorMaterial(textures[layer]));
        mesh.position.set(...PART_OFFSETS[part]);
        // Minecraft mirrors the left limbs' texture; a negative X scale does the same.
        if (mirror) mesh.scale.x = -1;
        mesh.name = `armor:${part}`;
        skin[part].add(mesh);
        armorMeshes.push(mesh);
    }
}

// Viewer

let viewer;

function showFallback() {
    const img = Object.assign(document.createElement("img"), {
        className: "side-image",
        src: FALLBACK_IMG,
        alt: "WIP",
    });
    container.replaceWith(img);
}

function setAnimation(name, { speed = 1 } = {}) {
    if (!name) {
        viewer.animation = null;
        return;
    }
    const make = ANIMATIONS[name];
    if (!make) throw new Error(`Unknown animation "${name}". Options: ${Object.keys(ANIMATIONS).join(", ")}`);
    const anim = make();
    anim.speed = speed;
    viewer.animation = anim;
}

function setSkin(url, options) {
    return viewer.loadSkin(url, options);
}

let cycleIndex = 0;

function nextAnimation() {
    cycleIndex = (cycleIndex + 1) % ANIMATION_CYCLE.length;
    setAnimation(ANIMATION_CYCLE[cycleIndex]);
}

// A click on the model (not the empty canvas around it) advances the animation cycle.
// Drags still rotate the view: a press that moves more than a few pixels is not a click.
function setupClickToCycle(canvas) {
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const hitsModel = event => {
        const rect = canvas.getBoundingClientRect();
        pointer.set(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(pointer, viewer.camera);
        return raycaster.intersectObject(viewer.playerObject.skin, true).length > 0;
    };

    let down = null;
    canvas.addEventListener("pointerdown", e => {
        down = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener("pointerup", e => {
        const moved = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
        down = null;
        if (!moved && hitsModel(e)) nextAnimation();
    });
    canvas.addEventListener("pointermove", e => {
        if (e.buttons) return;
        canvas.classList.toggle("over-model", hitsModel(e));
    });
}

try {
    const canvas = container.querySelector("canvas");
    viewer = new skinview3d.SkinViewer({
        canvas,
        width: container.clientWidth || 300,
        height: container.clientHeight || 400,
        zoom: 0.8,
        enableControls: true,
    });
    setAnimation(ANIMATION_CYCLE[cycleIndex]);
    viewer.background = null; // transparent
    viewer.playerWrapper.rotation.x = 0.25;
    viewer.playerWrapper.rotation.y = MODEL_YAW;
    viewer.controls.enableZoom = false; // don't hijack page scroll
    viewer.controls.enablePan = false;

    await viewer.loadSkin(SKIN_URL).catch(err => {
        throw new Error(`Skin not found at ${SKIN_URL}`, { cause: err });
    });
    if (DEFAULT_ARMOR) setArmor(DEFAULT_ARMOR); // not awaited: a missing armor texture only logs a warning
    setupClickToCycle(canvas);

    new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (width && height) viewer.setSize(width, height);
    }).observe(container);

    // Stop rendering while the viewer is off-screen.
    new IntersectionObserver(([entry]) => {
        viewer.renderPaused = !entry.isIntersecting;
    }).observe(container);
} catch (err) {
    console.warn("[mc-viewer] Falling back to static image:", err);
    viewer?.dispose();
    viewer = undefined;
    showFallback();
}

const api = {
    get viewer() { return viewer; },
    setAnimation: (...a) => viewer && setAnimation(...a),
    setArmor: (...a) => viewer && setArmor(...a),
    setSkin: (...a) => viewer && setSkin(...a),
    animations: Object.keys(ANIMATIONS),
};
window.mcViewer = api;
export default api;
