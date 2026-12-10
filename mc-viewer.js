// 3D Minecraft player viewer built on skinview3d, plus a hand-made armor layer
// (skinview3d has no armor support).
//
// Console / module API:
//   mcViewer.setAnimation("walk" | "run" | "idle" | "fly" | "wave" | "crouch" | "swim" | "hit" | null, { speed })
//   mcViewer.setArmor({ material: "diamond", helmet: true, chestplate: true, leggings: true, boots: true })
//   mcViewer.setArmor(null)
//   mcViewer.setSkin("./assets/minecraft/other-skin.png")
//   mcViewer.die()   // easter egg, also triggered by clicking the model 10 times within 5 s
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
// Easter egg: this many clicks on the model within the window kills the player.
const DEATH_CLICKS = 10;
const DEATH_WINDOW_MS = 5000;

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

// Death easter egg
//
// Mirrors vanilla Minecraft: the body tips 90° onto its side, easing out like
// sqrt(ticks / 20 * 1.6), so it lands after 0.625 s. It is tinted red the whole time,
// then at 1 s it vanishes in a puff of smoke. Times are in seconds.
const FALL_RATE = 1.6;
const POOF_AT = 1;
const RESPAWN_AT = 3;
const PUFF_COUNT = 20;

// The red "hurt" overlay: in-game it is a 30% mix toward red.
function setHurtTint(player, on) {
    player.traverse(obj => {
        const mats = obj.material ? [].concat(obj.material) : [];
        for (const m of mats) {
            if (!m.color || !m.emissive) continue;
            m.color.setScalar(on ? 0.7 : 1);
            m.emissive.setRGB(on ? 0.3 : 0, 0, 0);
        }
    });
}

const puffMaterial = () => new THREE.SpriteMaterial({ transparent: true, depthWrite: false });

function spawnPuffs(parent) {
    const puffs = [];
    for (let i = 0; i < PUFF_COUNT; i++) {
        const sprite = new THREE.Sprite(puffMaterial());
        // Spread over the body lying on its side (see DeathAnimation for its final pose).
        sprite.position.set((Math.random() - 0.5) * 32, -16 + Math.random() * 16, (Math.random() - 0.5) * 8);
        sprite.material.color.setScalar(0.7 + Math.random() * 0.3);
        const size = 2 + Math.random() * 2.5;
        sprite.scale.setScalar(size);
        parent.add(sprite);
        puffs.push({
            sprite,
            size,
            life: 0.5 + Math.random() * 0.6,
            velocity: new THREE.Vector3((Math.random() - 0.5) * 6, 4 + Math.random() * 6, (Math.random() - 0.5) * 6),
        });
    }
    return puffs;
}

function updatePuffs(puffs, age, delta) {
    for (const p of puffs) {
        const k = Math.min(1, age / p.life);
        p.sprite.visible = k < 1;
        p.sprite.position.addScaledVector(p.velocity, delta);
        p.sprite.scale.setScalar(p.size * (1 - 0.6 * k));
        p.sprite.material.opacity = 1 - k;
    }
}

function removePuffs(puffs) {
    for (const p of puffs) {
        p.sprite.removeFromParent();
        p.sprite.material.dispose();
    }
}

class DeathAnimation extends skinview3d.PlayerAnimation {
    constructor(onDone) {
        super();
        this.onDone = onDone;
        this.puffs = null;
        this.done = false;
    }

    animate(player, delta) {
        if (this.done) return;
        const t = this.progress + delta;
        const angle = Math.min(1, Math.sqrt(t * FALL_RATE)) * (Math.PI / 2);
        // Rotate about the body's center and sink it, so it ends up lying on the
        // floor (y = -16) and stays centered in the canvas instead of falling off one side.
        player.rotation.z = angle;
        player.position.y = -8 * (1 - Math.cos(angle));

        if (t >= POOF_AT) {
            if (!this.puffs) {
                player.visible = false;
                setHurtTint(player, false);
                this.puffs = spawnPuffs(player.parent);
            }
            updatePuffs(this.puffs, t - POOF_AT, delta);
        }
        if (t >= RESPAWN_AT) {
            this.done = true;
            if (this.puffs) removePuffs(this.puffs);
            player.visible = true;
            // Swap the animation outside the viewer's render loop.
            queueMicrotask(this.onDone);
        }
    }
}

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

let dying = false;

function die() {
    if (dying) return;
    dying = true;
    const player = viewer.playerObject;
    viewer.animation = new DeathAnimation(() => {
        // Respawn in the default state.
        dying = false;
        player.visible = true;
        setHurtTint(player, false);
        cycleIndex = 0;
        setAnimation(ANIMATION_CYCLE[cycleIndex]);
    });
    setHurtTint(player, true);
}

let clickTimes = [];

function onModelClick() {
    if (dying) return;
    const now = performance.now();
    clickTimes = clickTimes.filter(time => now - time < DEATH_WINDOW_MS);
    clickTimes.push(now);
    if (clickTimes.length >= DEATH_CLICKS) {
        clickTimes = [];
        die();
    } else {
        nextAnimation();
    }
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
        if (!moved && hitsModel(e)) onModelClick();
    });
    canvas.addEventListener("pointermove", e => {
        if (e.buttons) return;
        canvas.classList.toggle("over-model", !dying && hitsModel(e));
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
    die: () => viewer && die(),
    animations: Object.keys(ANIMATIONS),
};
window.mcViewer = api;
export default api;
