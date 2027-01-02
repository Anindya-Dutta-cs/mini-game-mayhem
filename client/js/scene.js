// Three.js world: hub arena + per-mini-game environments, local prediction
// with soft reconciliation to the server-authoritative 20 Hz snapshots,
// remote players interpolated, mouse aim and click-to-act.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PALETTE } from './shared.js';
import { buildEnvironment, applyGameVisuals, clearEnvironment } from './games/index.js';
import { spawnPushFx } from './games/sumo-arena.js';
import { spawnBoomFx } from './games/bomb-tag.js';
import { loadCharacter } from './character/CharacterLoader.js';
import { CharacterController } from './character/CharacterController.js';
import { WornItems } from './shop/WornItems.js';
import { buildCar, disposeCar } from './racing/FormulaCar.js';
import { Sfx } from './sfx.js';

const HUB_RADIUS = 20;
const JUMP_SPEED = 7.5;
const GRAVITY = 22;

const _tmpV = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function makeNameTag(name, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = '700 26px "Noto Sans SC", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(10, 14, 30, 0.7)';
  ctx.strokeText(name, 128, 32);
  ctx.fillStyle = color;
  ctx.fillText(name, 128, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sprite.scale.set(1.9, 0.48, 1);
  sprite.position.y = 2.25;
  sprite.renderOrder = 10;
  return sprite;
}

export class GameScene {
  constructor({ canvas, onInput, onAction }) {
    this.canvas = canvas;
    this.onInput = onInput;
    this.onAction = onAction;

    this.players = new Map(); // id -> { group, body, tag, target, tYaw, vy, onGround, name, colorIndex, isLocal, ghostT, baseColor, st, car? }
    this.clouds = [];
    this.localId = null;
    this.hardSnap = true;
    this.keys = new Set();
    // Racing mode: players are rendered as Formula cars and the racing
    // module owns the local car + camera.
    this.playerMode = 'avatar'; // 'avatar' | 'car'
    this.customCamera = false;
    this.appLobby = null;       // latest lobby state (spectate detection)
    this.raceEmit = null;       // (payload) => void, set by main.js

    // Environment state
    this.envId = 'hub';
    this.gameState = null;   // latest snapshot.g
    this.onGameState = null; // (g) => {} set by main.js
    this.onAnnounce = null;  // (text) => {} set by main.js
    this.inputFrozen = true; // frozen during countdown / spectating / dead

    // Custom GLB character: the GLB is loaded once per page; every player
    // (local and remote) gets an independent clone. Until the model is
    // ready (or if it fails) the old capsule is used as a placeholder.
    this.characterAssets = null;
    this._fallbackWarned = false;
    loadCharacter()
      .then((assets) => {
        if (!this.running) return;
        this.characterAssets = assets;
        const pinned = Object.entries(assets.rootMotionNeutralised || {})
          .filter(([, v]) => v)
          .map(([k]) => k)
          .join(', ');
        console.info(
          `[character] custom model ready — clips: ${assets.animationNames.join(', ') || 'none'}` +
          (pinned ? ` (${pinned} root motion pinned in place)` : '')
        );
        this._upgradePlayersToCharacter();
      })
      .catch((err) => {
        console.error('[character] custom model failed to load — keeping the capsule placeholder:', err);
      });

    this._aimVec = { x: 0, z: 1 };
    this._aimFresh = false; // true once the mouse has aimed at least once
    this._jumpQueued = false;
    this._localStun = 0;   // seconds of input loss while being knocked back
    this._shake = 0;       // decaying camera shake (bomb blasts)
    this._pushClipWarned = false;
    this._serverPos = null;  // { x, y, z, yaw, spd, alive } for the local player
    this._plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._downPt = null;

    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this.clock = new THREE.Clock();
    this.running = true;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9fd4ff);
    this.scene.fog = new THREE.Fog(0x9fd4ff, 60, 140);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 400);
    this.camera.position.set(0, 9, 15);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 26;
    this.controls.maxPolarAngle = 1.35;
    this.controls.target.set(0, 1, 0);

    this.hubGroup = new THREE.Group(); // green outdoor arena (hub only)
    this.envGroup = new THREE.Group(); // per-mini-game environment
    this.scene.add(this.hubGroup, this.envGroup);

    this._buildWorld();

    this._resize = () => this.resize();
    window.addEventListener('resize', this._resize);
    this._onKeyDown = (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      if (e.code === 'Space') this._jumpQueued = true;
      // Ignore auto-repeat so holding F down cannot spam the action.
      if (e.code === 'KeyF' && !e.repeat) this.fireAction();
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);

    this._onMouseMove = (e) => this._updateAim(e);
    canvas.addEventListener('mousemove', this._onMouseMove);
    // Click-to-act: a click is a mouseup close to its mousedown (so camera
    // drags with OrbitControls do not fire the action).
    this._onMouseDown = (e) => { if (e.button === 0) this._downPt = { x: e.clientX, y: e.clientY }; };
    this._onMouseUp = (e) => {
      if (e.button !== 0 || !this._downPt) return;
      // Slightly forgiving threshold: a quick click in the heat of play
      // drifts a few pixels, and eating it as a camera drag made clicks
      // feel dead.
      if (Math.hypot(e.clientX - this._downPt.x, e.clientY - this._downPt.y) < 10) this.fireAction();
      this._downPt = null;
    };
    canvas.addEventListener('mousedown', this._onMouseDown);
    canvas.addEventListener('mouseup', this._onMouseUp);

    this._sendInterval = setInterval(() => this._sendInput(), 50);
    this.resize();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _buildWorld() {
    const g = this.hubGroup;

    const hemi = new THREE.HemisphereLight(0xd9ecff, 0x77b35c, 0.95);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff3da, 1.5);
    sun.position.set(18, 28, 12);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -30;
    sun.shadow.camera.right = 30;
    sun.shadow.camera.top = 30;
    sun.shadow.camera.bottom = -30;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 80;
    sun.shadow.bias = -0.0004;
    this.scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(500, 500),
      new THREE.MeshStandardMaterial({ color: 0x74b85c, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    g.add(ground);

    const platform = new THREE.Mesh(
      new THREE.CircleGeometry(HUB_RADIUS, 72),
      new THREE.MeshStandardMaterial({ color: 0x8fd486, roughness: 0.95 })
    );
    platform.rotation.x = -Math.PI / 2;
    platform.position.y = 0.02;
    platform.receiveShadow = true;
    g.add(platform);

    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(2.4, 48),
      new THREE.MeshStandardMaterial({ color: 0xffd43b, roughness: 0.8 })
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.035;
    pad.receiveShadow = true;
    g.add(pad);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(HUB_RADIUS, 0.3, 12, 96),
      new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.6 })
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.1;
    g.add(rim);

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a5a33, roughness: 1 });
    const leafColors = [0x2f9e44, 0x37b24d, 0x2b8a3e];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + Math.random() * 0.3;
      const r = 22 + Math.random() * 9;
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.26, 1, 8), trunkMat);
      trunk.position.y = 0.5;
      trunk.castShadow = true;
      const leaves = new THREE.Mesh(
        new THREE.ConeGeometry(0.95, 2.1, 8),
        new THREE.MeshStandardMaterial({ color: leafColors[i % leafColors.length], roughness: 0.9, flatShading: true })
      );
      leaves.position.y = 1.9;
      leaves.castShadow = true;
      tree.add(trunk, leaves);
      tree.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      tree.scale.setScalar(0.8 + Math.random() * 0.7);
      g.add(tree);
    }

    const rockMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ab, roughness: 1, flatShading: true });
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 21.5 + Math.random() * 8;
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5 + Math.random() * 0.5, 0), rockMat);
      rock.position.set(Math.cos(a) * r, 0.25, Math.sin(a) * r);
      rock.rotation.set(Math.random(), Math.random(), Math.random());
      rock.castShadow = true;
      g.add(rock);
    }

    const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
    for (let i = 0; i < 8; i++) {
      const cloud = new THREE.Group();
      for (let j = 0; j < 3; j++) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(1.1 + Math.random() * 0.9, 10, 8), cloudMat);
        puff.position.set(j * 1.4 - 1.4 + Math.random(), Math.random() * 0.4, Math.random() * 0.8);
        puff.scale.y = 0.55;
        cloud.add(puff);
      }
      cloud.position.set((Math.random() - 0.5) * 90, 13 + Math.random() * 8, (Math.random() - 0.5) * 90);
      this.clouds.push(cloud);
      g.add(cloud);
    }
  }

  /* ------------------------------------------------ environment */

  setEnvironment(envId, meta) {
    clearEnvironment(this);
    this.envId = envId || 'hub';
    this.gameState = null;
    const racing = this.envId === 'grand-prix';
    this.customCamera = racing; // the racing camera drives the camera
    this.controls.enabled = !racing; // no orbit drags while racing
    const wantMode = racing ? 'car' : 'avatar';
    if (wantMode !== this.playerMode) {
      // Swap every player between characters and Formula cars.
      this.playerMode = wantMode;
      this._rebuildPlayers();
    }
    this.hubGroup.visible = this.envId === 'hub';
    if (this.envId !== 'hub') buildEnvironment(this, this.envId, meta || {});
  }

  // Rebuild all player entries in the new playerMode, preserving transforms.
  _rebuildPlayers() {
    for (const [id, p] of [...this.players]) {
      const keep = { name: p.name, colorIndex: p.colorIndex, isLocal: p.isLocal, target: p.target.clone(), tYaw: p.tYaw };
      this._disposePlayer(p);
      this.players.delete(id);
      const np = this._createPlayer(id, keep.name, keep.colorIndex, keep.isLocal);
      np.target.copy(keep.target);
      np.tYaw = keep.tYaw;
      np.group.position.copy(keep.target);
    }
    this.hardSnap = true;
    // Mode flip disposed the WornItems with the characters; rebuilds happen
    // when leaving a race (avatars come back) — dress everyone again.
    if (this.appLobby && this.playerMode === 'avatar') this.applyEquipped(this.appLobby.players || []);
  }

  // Shop outfits from a lobby:state: { id, equipped } rows. Applied to
  // every matching player (new seats get items as soon as their models
  // load — WornItems re-attaches on the character upgrade).
  applyEquipped(playerRows) {
    if (!Array.isArray(playerRows)) return;
    for (const row of playerRows) {
      const p = this.players.get(row.id);
      if (p && p.worn) p.worn.setEquipped(row.equipped || null);
    }
  }

  // Shared teardown of one player entry (character or car).
  _disposePlayer(p) {
    this.scene.remove(p.group);
    if (p.worn) {
      p.worn.dispose();
      p.worn = null;
    }
    if (p.char) {
      p.char.dispose();
      p.char = null;
    }
    if (p.car) {
      disposeCar(p.car);
      p.car = null;
    }
    if (p.body) {
      p.body.geometry.dispose();
      p.body.material.dispose();
      p.body = null;
    }
  }

  // Create (or refresh) a player entry; used by the racing grid so all cars
  // exist before the first snapshot arrives.
  ensurePlayer(id, name, colorIndex, isLocal) {
    let p = this.players.get(id);
    if (!p) {
      p = this._createPlayer(id, name, colorIndex, isLocal);
    } else {
      this._refreshLook(p, name, colorIndex);
    }
    if (isLocal) this.localId = id;
    return p;
  }

  /* ------------------------------------------------ players */

  setLocalPlayer(id, me) {
    this.localId = id;
    let p = this.players.get(id);
    if (!p) {
      p = this._createPlayer(id, me.name, me.colorIndex, true);
    } else {
      this._refreshLook(p, me.name, me.colorIndex);
    }
    this.hardSnap = true;
  }

  _createPlayer(id, name, colorIndex, isLocal) {
    const color = PALETTE[colorIndex % PALETTE.length];
    const group = new THREE.Group();
    let body = null;
    let char = null;
    if (this.playerMode === 'car') {
      // Racing mode: a procedural Formula car (placeholder until a custom
      // vehicle model is provided) that reacts to the physics visually.
      const car = buildCar(color);
      group.add(car.group);
      const tag = makeNameTag(name, color);
      tag.position.y = 2.35;
      group.add(tag);
      if (isLocal) {
        const marker = new THREE.Mesh(
          new THREE.ConeGeometry(0.14, 0.34, 8),
          new THREE.MeshStandardMaterial({ color: 0xffd43b })
        );
        marker.position.y = 2.85;
        marker.rotation.x = Math.PI;
        group.add(marker);
      }
      this.scene.add(group);
      const p = {
        group,
        body: null,
        char: null,
        car,
        tag,
        target: new THREE.Vector3(0, 0, 0),
        tYaw: 0,
        vy: 0,
        onGround: true,
        name,
        colorIndex,
        isLocal,
        st: '',
        baseColor: new THREE.Color(color),
        ghostT: -1,
        animMoving: false,
        animAirborne: false,
        prevTarget: null,
        lastSnapY: null,
        dc: false,
      };
      this.players.set(id, p);
      return p;
    }
    if (this.characterAssets) {
      // Custom GLB character, tinted in this player's palette colour.
      char = new CharacterController(this.characterAssets, { tint: new THREE.Color(color) });
      group.add(char.root);
    } else {
      // Placeholder capsule until the GLB finishes loading.
      if (!this._fallbackWarned) {
        this._fallbackWarned = true;
        console.warn('[character] capsule placeholder in use until the custom model loads');
      }
      body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.42, 0.85, 6, 16),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.55 })
      );
      body.position.y = 0.86;
      body.castShadow = true;
      group.add(body);
    }
    const tag = makeNameTag(name, color);
    group.add(tag);
    if (isLocal) {
      const marker = new THREE.Mesh(
        new THREE.ConeGeometry(0.14, 0.34, 8),
        new THREE.MeshStandardMaterial({ color: 0xffd43b })
      );
      marker.position.y = 2.75;
      marker.rotation.x = Math.PI;
      group.add(marker);
    }
    this.scene.add(group);
    // Shop outfits: hats/wigs/shirts/pants/dresses worn by this player.
    // Follows the character bones every frame (lobby + all mini-games; the
    // racing mode replaces players with cars, so outfits pause there).
    const worn = this.playerMode === 'avatar' ? new WornItems(group) : null;
    if (worn && char) worn.attachCharacter(char.root);
    const p = {
      group,
      body,
      char,
      worn,
      tag,
      target: new THREE.Vector3(0, 0, 0),
      tYaw: 0,
      vy: 0,
      onGround: true,
      name,
      colorIndex,
      isLocal,
      st: '',
      baseColor: new THREE.Color(color),
      ghostT: -1,
      // Animation inputs (movement is derived, not part of the protocol):
      animMoving: false,
      animAirborne: false,
      prevTarget: null,
      lastSnapY: null,
      dc: false,
    };
    this.players.set(id, p);
    return p;
  }

  // Swap placeholder capsules for the custom character once the GLB has
  // loaded (covers players that joined before it finished downloading).
  _upgradePlayersToCharacter() {
    for (const p of this.players.values()) {
      if (p.char) continue;
      p.char = new CharacterController(this.characterAssets, { tint: p.baseColor });
      p.group.add(p.char.root);
      if (p.worn) p.worn.attachCharacter(p.char.root);
      if (p.body) {
        p.group.remove(p.body);
        p.body.geometry.dispose();
        p.body.material.dispose();
        p.body = null;
      }
      this._applyTintForStatus(p);
      if (p.st === 'frozen' || p.st === 'ghost') p.char.setPaused(true);
    }
  }

  // Tint helper working for both the GLB character and the fallback capsule.
  _setPlayerTint(p, color) {
    if (p.char) p.char.setTint(color);
    else if (p.body) p.body.material.color.copy(color);
  }

  _applyTintForStatus(p) {
    if (p.st === 'frozen') this._setPlayerTint(p, 0x9fd8ff);
    else if (p.st === 'finish') this._setPlayerTint(p, 0xffd54a);
    else this._setPlayerTint(p, p.baseColor);
  }

  _refreshLook(p, name, colorIndex) {
    if (p.name === name && p.colorIndex === colorIndex) return;
    p.baseColor = new THREE.Color(PALETTE[colorIndex % PALETTE.length]);
    this._applyTintForStatus(p);
    if (p.name !== name) {
      p.group.remove(p.tag);
      p.tag = makeNameTag(name, PALETTE[colorIndex % PALETTE.length]);
      p.group.add(p.tag);
    }
    p.name = name;
    p.colorIndex = colorIndex;
  }

  applySnapshot(snap) {
    const seen = new Set();
    for (const raw of snap.players) {
      seen.add(raw.id);
      if (raw.id === this.localId) {
        if (this.hardSnap) {
          const me = this.players.get(raw.id);
          if (me) {
            me.group.position.set(raw.x, raw.y, raw.z);
            me.group.rotation.y = raw.r;
            me.vy = 0;
            me.onGround = raw.y <= 0.01;
          }
          this.hardSnap = false;
        }
        this._serverPos = { x: raw.x, y: raw.y, z: raw.z, yaw: raw.r, spd: raw.spd, al: raw.al, sp: raw.sp };
        this._applyStatus(this.players.get(raw.id), raw);
        continue;
      }
      let p = this.players.get(raw.id);
      if (!p) p = this._createPlayer(raw.id, raw.n, raw.c, false);
      else this._refreshLook(p, raw.n, raw.c);
      p.target.set(raw.x, raw.y, raw.z);
      p.tYaw = raw.r;
      // Animation inputs, derived from snapshot deltas (20 Hz): a moved
      // target means the remote player is moving; a changed height means
      // they are airborne (jump / fall).
      p.animMoving = p.prevTarget ? p.target.distanceToSquared(p.prevTarget) > 0.0004 : false;
      p.animAirborne = p.lastSnapY != null && Math.abs(raw.y - p.lastSnapY) > 0.01;
      if (p.prevTarget) p.prevTarget.copy(p.target);
      else p.prevTarget = p.target.clone();
      p.lastSnapY = raw.y;
      p.dc = !!raw.dc;
      this._applyStatus(p, raw);
    }
    for (const [id, p] of [...this.players]) {
      if (!seen.has(id)) {
        this._disposePlayer(p);
        this.players.delete(id);
      }
    }
    this.gameState = snap.g || this.gameState;
  }

  _applyStatus(p, raw) {
    if (!p) return;
    const st = raw.st || '';
    if (p.st !== st) {
      const wasGhost = p.st === 'ghost';
      p.st = st;
      p.ghostT = (!raw.al && st === 'ghost') ? 0 : -1;
      if (wasGhost && st !== 'ghost') {
        // respawn after falling: reset the tumble
        p.group.rotation.x = 0;
        p.group.position.y = 0;
      }
      // A dash (sumo) is an instant server-side lunge; a push starts with
      // the attacker turning toward the push direction. Snap the local
      // player onto it instead of letting the soft sync smear the turn.
      if ((st === 'dash' || st === 'push') && raw.id === this.localId) this.hardSnap = true;
      // Status reactions on the custom character: frozen players freeze
      // mid-pose, ghosts hold their last pose while tumbling, everyone
      // else keeps animating.
      if (st === 'frozen') {
        this._setPlayerTint(p, 0x9fd8ff);
        if (p.char) p.char.setPaused(true);
      } else {
        this._applyTintForStatus(p);
        if (p.char) p.char.setPaused(st === 'ghost');
      }
    }
    p.group.visible = !raw.sp && (raw.al || st === 'frozen' || st === 'ghost' || st === 'finish');
  }

  /* ------------------------------------------------ input + aim */

  _updateAim(e) {
    const me = this.localId ? this.players.get(this.localId) : null;
    if (!me) return;
    const rect = this.canvas.getBoundingClientRect();
    this._ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this._ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this._ray.setFromCamera(this._ndc, this.camera);
    const pt = _tmpV.set(0, 0, 0);
    if (this._ray.ray.intersectPlane(this._plane, pt)) {
      const dx = pt.x - me.group.position.x;
      const dz = pt.z - me.group.position.z;
      const l = Math.hypot(dx, dz);
      if (l > 0.4) {
        this._aimVec.x = dx / l;
        this._aimVec.z = dz / l;
        this._aimFresh = true;
      }
    }
  }

  fireAction() {
    if (this.onAction && !this.inputFrozen) {
      // Only attach an aim once the mouse has actually aimed - otherwise a
      // keyboard-only player would shoot/dash toward an arbitrary default.
      const aim = this._aimFresh ? { x: this._aimVec.x, z: this._aimVec.z } : null;
      this.onAction(aim ? { aim } : {});
    }
  }

  // Server-broadcast sumo push impact: { a, d: [dx, dz], hits: [{ id, x, z }] }.
  // Drives impact particles, the thump sound and - for a local victim -
  // snapping onto the server's flight path instead of fighting it.
  pushImpact(data) {
    if (!data || typeof data !== 'object') return;
    const hits = Array.isArray(data.hits) ? data.hits : [];
    if (this.envId === 'sumo-arena') {
      const d = Array.isArray(data.d) ? data.d : [0, 0];
      for (const h of hits) {
        if (!h || !Number.isFinite(h.x) || !Number.isFinite(h.z)) continue;
        spawnPushFx(this, h.x, h.z, d[0] || 0, d[1] || 0);
      }
    }
    if (hits.length) Sfx.push();
    if (this.localId && hits.some((h) => h && h.id === this.localId)) {
      this.hardSnap = true; // snap onto the knockback flight path
      this._localStun = 0.45; // stop predicting inputs while being shoved
    }
  }

  // Server-broadcast bomb explosion: { x, z, victim, rd, kn: [ids] }.
  // Drives the explosion visual and boom sound for everyone, a camera
  // shake scaled by proximity to the blast, and - for local players
  // caught in the radius - snapping onto the server's knockback flight
  // path instead of fighting it with local prediction.
  bombBoom(data) {
    if (!data || typeof data !== 'object') return;
    if (this.envId === 'bomb-tag' && Number.isFinite(data.x) && Number.isFinite(data.z)) {
      spawnBoomFx(this, data.x, data.z);
    }
    Sfx.boom();
    const d = Math.hypot(
      this.controls.target.x - (Number.isFinite(data.x) ? data.x : 0),
      this.controls.target.z - (Number.isFinite(data.z) ? data.z : 0)
    );
    this._shake = Math.max(this._shake, Math.max(0.2, 1 - d / 20));
    if (this.localId && Array.isArray(data.kn) && data.kn.includes(this.localId)) {
      this.hardSnap = true; // snap onto the blast knockback path
      this._localStun = 0.45;
    }
  }

  _moveVector() {
    const me = this.localId ? this.players.get(this.localId) : null;
    if (!me) return null;
    const f = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0)
      - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const s = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0)
      - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    if (f === 0 && s === 0) return { mx: 0, mz: 0 };
    this.camera.getWorldDirection(this._fwd);
    this._fwd.y = 0;
    if (this._fwd.lengthSq() < 1e-6) this._fwd.set(0, 0, -1);
    this._fwd.normalize();
    this._right.crossVectors(this._fwd, _up).normalize();
    this._move.copy(this._fwd).multiplyScalar(f).addScaledVector(this._right, s);
    if (this._move.lengthSq() > 0) this._move.normalize();
    return { mx: +this._move.x.toFixed(3), mz: +this._move.z.toFixed(3) };
  }

  _sendInput() {
    const me = this.localId ? this.players.get(this.localId) : null;
    if (!me || !this.onInput) return;
    const mv = this._moveVector() || { mx: 0, mz: 0 };
    const payload = { mx: mv.mx, mz: mv.mz, aim: { x: this._aimVec.x, z: this._aimVec.z } };
    if (this._jumpQueued) {
      payload.j = true;
      this._jumpQueued = false;
    }
    this.onInput(payload);
  }

  /* ------------------------------------------------ main loop */

  _loop() {
    if (!this.running) return;
    requestAnimationFrame(this._loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);

    const me = this.localId ? this.players.get(this.localId) : null;
    // In racing mode the Grand Prix module owns the local car physics.
    if (me && this.playerMode !== 'car') this._updateLocal(me, dt);

    for (const [id, p] of this.players) {
      if (id === this.localId) continue;
      if (p.ghostT >= 0) {
        // fell off: tumble and sink
        p.ghostT += dt;
        p.group.position.y -= 4.5 * dt;
        p.group.rotation.x += 3 * dt;
        if (p.group.position.y < -9) p.group.visible = false;
        continue;
      }
      p.group.position.lerp(p.target, 1 - Math.exp(-12 * dt));
      p.group.rotation.y = lerpAngle(p.group.rotation.y, p.tYaw, 1 - Math.exp(-12 * dt));
    }

    // Custom character animation states: idle when stationary, run while
    // moving, jump while airborne, push while shoving, dance for maze
    // finishers. Every player has an independent mixer, so animations never
    // interfere.
    for (const [id, p] of this.players) {
      if (!p.char || !p.group.visible) continue; // cars / spectating / eliminated
      if (p.ghostT >= 0 || p.dc) continue;         // tumbling / brief disconnect
      let state;
      if (p.st === 'finish') {
        state = 'dance';
      } else if (p.st === 'push') {
        state = 'push';
      } else {
        const airborne = (id === this.localId) ? !p.onGround : p.animAirborne;
        state = airborne ? 'jump' : (p.animMoving ? 'run' : 'idle');
      }
      const ok = p.char.setAnimState(state);
      if (state === 'push' && !ok) this._warnPushClipOnce();
      p.char.update(dt);
    }

    // Worn shop items follow their anchor bones every frame (mixer above
    // has already stepped the skeleton this frame).
    for (const p of this.players.values()) {
      if (p.worn) p.worn.update();
    }

    if (me && !this.customCamera) {
      this.controls.target.lerp(_tmpV.copy(me.group.position).setY(1.1), 1 - Math.exp(-10 * dt));
    }

    // Per-game visuals run in every environment (coins spin, bombs blink...)
    if (this.envId !== 'hub') {
      applyGameVisuals(this, this.envId, this.gameState, dt);
      if (this.gameState && this.onGameState) this.onGameState(this.gameState);
    } else {
      const t = this.clock.elapsedTime;
      for (const cloud of this.clouds) {
        cloud.position.x += dt * 0.6;
        if (cloud.position.x > 60) cloud.position.x = -60;
      }
      void t;
    }

    if (!this.customCamera) this.controls.update();

    // Bomb-blast camera shake: a decaying random offset applied after
    // controls.update() (OrbitControls recomputes the position every
    // frame, so the offset never accumulates).
    if (this._shake > 0.01) {
      const s = this._shake * 0.35;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s * 0.6;
      this.camera.position.z += (Math.random() - 0.5) * s;
      this._shake *= Math.exp(-5 * dt);
    }

    this.renderer.render(this.scene, this.camera);
  }

  _warnPushClipOnce() {
    if (this._pushClipWarned) return;
    this._pushClipWarned = true;
    console.warn(
      '[character] the model has no "push" clip — the push animation is ' +
      'unavailable (no other clip is substituted); the shove still works.'
    );
  }

  _updateLocal(me, dt) {
    // Predict our own movement, then softly reconcile to the server.
    if (me.ghostT >= 0) {
      me.ghostT += dt;
      me.group.position.y -= 4.5 * dt;
      me.group.rotation.x += 3 * dt;
      if (me.group.position.y < -9) me.group.visible = false;
      this.inputFrozen = true;
      return;
    }

    const canMove = !this.inputFrozen && this._localStun <= 0;
    if (this._localStun > 0) this._localStun -= dt;
    const mv = this._moveVector() || { mx: 0, mz: 0 };
    // While being knocked back the local player still visibly moves, so
    // keep the run animation - it is only the input prediction that stops.
    me.animMoving = this._localStun > 0 || (canMove && (mv.mx !== 0 || mv.mz !== 0));
    if (canMove && (mv.mx !== 0 || mv.mz !== 0)) {
      const speed = (this._serverPos && this._serverPos.spd) || 6.5;
      me.group.position.x += mv.mx * speed * dt;
      me.group.position.z += mv.mz * speed * dt;
      me.group.rotation.y = lerpAngle(me.group.rotation.y, Math.atan2(mv.mx, mv.mz), 1 - Math.exp(-14 * dt));
    }
    if (canMove && this.keys.has('Space') && me.onGround) {
      me.vy = JUMP_SPEED;
      me.onGround = false;
    }
    if (!me.onGround) {
      me.vy -= GRAVITY * dt;
      me.group.position.y += me.vy * dt;
      if (me.group.position.y <= 0) {
        me.group.position.y = 0;
        me.vy = 0;
        me.onGround = true;
      }
    }
    if (this.envId === 'hub') {
      const d = Math.hypot(me.group.position.x, me.group.position.z);
      if (d > HUB_RADIUS - 0.6) {
        const k = (HUB_RADIUS - 0.6) / d;
        me.group.position.x *= k;
        me.group.position.z *= k;
      }
    }

    // Soft reconciliation toward the authoritative position.
    if (this._serverPos && this._serverPos.al !== false && !this._serverPos.sp) {
      const s = this._serverPos;
      const dx = s.x - me.group.position.x;
      const dy = s.y - me.group.position.y;
      const dz = s.z - me.group.position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 3) {
        me.group.position.set(s.x, s.y, s.z);
      } else if (dist > 0.02) {
        const k = 1 - Math.exp(-8 * dt);
        me.group.position.x += dx * k;
        me.group.position.y += dy * k;
        me.group.position.z += dz * k;
      }
      if (!canMove) {
        me.group.rotation.y = lerpAngle(me.group.rotation.y, s.yaw, 1 - Math.exp(-8 * dt));
      }
    }
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.running = false;
    clearInterval(this._sendInterval);
    for (const p of this.players.values()) {
      if (p.char) p.char.dispose();
      if (p.car) disposeCar(p.car);
    }
    window.removeEventListener('resize', this._resize);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.forceContextLoss) this.renderer.forceContextLoss();
    // Replace the canvas so a future GameScene gets a fresh WebGL context.
    const fresh = this.canvas.cloneNode(false);
    this.canvas.replaceWith(fresh);
  }
}
