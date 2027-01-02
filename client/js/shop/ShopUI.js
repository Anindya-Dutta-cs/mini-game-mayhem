// ShopUI: the "Customise" entry (button under the lobby's Coins & Scores
// board) and the shop pop-up itself:
//   - tabs per category (hats / wigs / shirts / pants / dresses)
//   - a live 3D try-on: the preview pane shows YOUR character wearing the
//     selected item before you spend a coin
//   - Buy (price in coins, multiples of 10) and Wear / Remove per owned item
// All money/slot decisions are made server-side (shop:buy / shop:equip /
// shop:unequip acks); this UI only renders the resulting lobby:state, so a
// modified client can never buy for less or wear an unowned item.
import * as THREE from 'three';
import { socket } from '../net.js';
import { loadCharacter } from '../character/CharacterLoader.js';
import { CharacterController } from '../character/CharacterController.js';
import { WornItems } from './WornItems.js';
import { loadCatalog } from './ShopAssets.js';
import { PALETTE, escapeHtml } from '../shared.js';

const SLOTS = ['hat', 'wig', 'shirt', 'pants', 'dress'];
const TAB_LABELS = { hat: 'Hats', wig: 'Wigs', shirt: 'Shirts', pants: 'Pants', dress: 'Dresses' };

function $(sel) {
  return document.querySelector(sel);
}

export class ShopUI {
  constructor({ onToast, getLobby }) {
    this.onToast = onToast || (() => {});
    this.getLobby = getLobby || (() => null);
    this.catalog = null;
    this.tab = 'hat';
    this.selected = null;   // itemId currently previewed (null = my outfit)
    this.open = false;

    // ---- preview scene ----
    this._previewBuilt = false;
    this._raf = 0;
    this._clock = new THREE.Clock();

    this._bindButton();
    this._bindModal();
    loadCatalog()
      .then((c) => {
        this.catalog = c.items || [];
        this._renderTabs();
        if (this.open) this._renderGrid();
      })
      .catch(() => this.onToast('The shop failed to load its catalog.', 'error'));
  }

  me() {
    const st = this.getLobby();
    if (!st) return null;
    return st.players.find((p) => p.id === socket.id) || null;
  }

  /* ---------------- entry button (below the coins/scores rows) ---------------- */

  _bindButton() {
    const btn = $('#btn-customise');
    if (!btn) return;
    btn.addEventListener('click', () => (this.open ? this.close() : this._open()));
  }

  _bindModal() {
    $('#shop-close').addEventListener('click', () => this.close());
    $('#shop-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'shop-overlay') this.close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open) this.close();
    });
    $('#shop-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      this.tab = b.dataset.tab;
      this.selected = null;
      this._renderTabs();
      this._renderGrid();
      this._syncPreview();
    });
  }

  /* ---------------- lifecycle ---------------- */

  _open() {
    if (!this.catalog) {
      this.onToast('The shop is still loading its catalog...', 'error');
      return;
    }
    this.open = true;
    $('#shop-overlay').classList.remove('hidden');
    this._buildPreview();
    this._renderGrid();
    this._syncPreview();
    this._loop();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    $('#shop-overlay').classList.add('hidden');
    cancelAnimationFrame(this._raf);
  }

  // Called from main.js on every lobby:state while the modal exists.
  onLobbyState(state) {
    const me = state.players.find((p) => p.id === socket.id);
    $('#btn-customise').classList.toggle('hidden', !me);
    if (!this.open) return;
    if (state.state !== 'lobby') return this.close(); // game starting
    this._renderGrid();
    this._syncPreview();
  }

  /* ---------------- tabs + grid ---------------- */

  _renderTabs() {
    if (!this.catalog) return;
    const counts = {};
    for (const it of this.catalog) counts[it.category] = (counts[it.category] || 0) + 1;
    $('#shop-tabs').innerHTML = SLOTS
      .filter((s) => counts[s])
      .map((s) => `<button class="shop-tab${s === this.tab ? ' on' : ''}" data-tab="${s}">${TAB_LABELS[s]}<span class="shop-tab-n">${counts[s]}</span></button>`)
      .join('');
  }

  _itemCard(it, me) {
    const owned = me && (me.owned || []).includes(it.id);
    const worn = me && me.equipped && me.equipped[it.category] === it.id;
    const afford = me && (me.coins || 0) >= it.price;
    const sel = this.selected === it.id;
    let action;
    if (worn) {
      action = `<button class="btn shop-act" data-act="unequip" data-slot="${it.category}">Remove</button>`;
    } else if (owned) {
      action = `<button class="btn primary shop-act" data-act="equip" data-id="${it.id}">Wear</button>`;
    } else {
      action = `<button class="btn primary shop-act${afford ? '' : ' off'}" data-act="buy" data-id="${it.id}">Buy · ${it.price}</button>`;
    }
    return `<div class="shop-card${sel ? ' sel' : ''}${worn ? ' worn' : ''}" data-id="${it.id}" data-cat="${it.category}">
      <div class="shop-card-name">${escapeHtml(it.name)}</div>
      <div class="shop-card-meta"><span class="shop-card-cat">${TAB_LABELS[it.category]}</span>
      ${worn ? '<span class="shop-badge worn">worn</span>' : owned ? '<span class="shop-badge owned">owned</span>' : ''}</div>
      ${action}
    </div>`;
  }

  _renderGrid() {
    if (!this.catalog || !this.open) return;
    const me = this.me();
    $('#shop-coins').textContent = me ? (me.coins || 0) : 0;
    const items = this.catalog.filter((it) => it.category === this.tab);
    $('#shop-grid').innerHTML = items.map((it) => this._itemCard(it, me)).join('');
    $('#shop-grid').querySelectorAll('.shop-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.shop-act')) return; // buttons handle themselves
        this.selected = card.dataset.id;
        this._renderGrid();
        this._syncPreview();
      });
    });
    $('#shop-grid').querySelectorAll('.shop-act').forEach((btn) => {
      btn.addEventListener('click', () => this._act(btn.dataset));
    });
  }

  _act({ act, id, slot }) {
    const event = act === 'buy' ? 'shop:buy' : act === 'equip' ? 'shop:equip' : 'shop:unequip';
    const payload = act === 'unequip' ? { slot } : { itemId: id };
    socket.emit(event, payload, (res) => {
      if (!res || !res.ok) {
        this.onToast((res && res.error) || 'The shop did not respond.', 'error');
        return;
      }
      if (act === 'buy') {
        this.selected = id; // fresh purchase -> straight to trying it on
        this.onToast('Purchased! It is yours forever.');
      }
      // The server broadcasts the fresh lobby:state which re-renders us.
    });
  }

  /* ---------------- try-on preview ---------------- */

  _buildPreview() {
    if (this._previewBuilt) return;
    this._previewBuilt = true;
    const canvas = $('#shop-preview-canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = false;
    this.prev = {
      renderer,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(38, 1, 0.1, 50),
      group: new THREE.Group(),
      char: null,
      worn: null,
    };
    this.prev.scene.background = new THREE.Color(0x10141f);
    this.prev.scene.add(this.prev.group);
    // Bright three-point lighting so worn items read clearly in the try-on:
    // Sketchfab garment materials are mostly rough (near-Lambert) and would
    // turn muddy under the scene lighting used in games.
    this.prev.scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4160, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(2.5, 4, 3);
    this.prev.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 1.2);
    fill.position.set(-3, 2.2, 2.5);
    this.prev.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 1.0);
    rim.position.set(0, 3, -4);
    this.prev.scene.add(rim);
    // Frame the FULL dressed character: the stick figure is chibi-proportioned
    // (its head crown reaches ~2.05, plus worn hats reach ~2.4), so aim a
    // little higher and stand a little further back than for a 1.8 figure.
    this.prev.camera.position.set(0, 1.6, 4.2);
    this.prev.camera.lookAt(0, 1.1, 0);
    const stage = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 1.2, 0.08, 40),
      new THREE.MeshStandardMaterial({ color: 0x2b3350, roughness: 0.6 })
    );
    stage.position.y = -0.04;
    this.prev.scene.add(stage);
    loadCharacter().then((assets) => {
      const me = this.me();
      const color = PALETTE[(me && me.colorIndex) || 0] || '#ff6b6b';
      const char = new CharacterController(assets, { tint: new THREE.Color(color) });
      this.prev.group.add(char.root);
      this.prev.char = char;
      this.prev.worn = new WornItems(this.prev.group);
      this.prev.worn.attachCharacter(char.root);
      this._syncPreview();
    });
    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  _resize() {
    if (!this.prev) return;
    const canvas = $('#shop-preview-canvas');
    const box = $('#shop-preview');
    // Size from the CANVAS' own CSS box so the WebGL buffer matches what is
    // displayed 1:1 (a DPR-scaled buffer on a smaller CSS box both squashes
    // the image vertically and mismatches the camera aspect).
    const w = Math.max(180, canvas.clientWidth || box.clientWidth);
    const h = Math.max(220, canvas.clientHeight || box.clientHeight);
    this.prev.renderer.setPixelRatio(1);
    this.prev.renderer.setSize(w, h, false);
    this.prev.camera.aspect = w / h;
    this.prev.camera.updateProjectionMatrix();
  }

  // The preview outfit = my equipped + the selected item swapped into its
  // slot (with the client-side mirror of the dress exclusivity, so the
  // try-on shows exactly what the server would do).
  _previewEquipped() {
    const me = this.me();
    const eq = {};
    for (const s of SLOTS) eq[s] = (me && me.equipped && me.equipped[s]) || null;
    const it = this.catalog && this.selected ? this.catalog.find((x) => x.id === this.selected) : null;
    if (it) {
      eq[it.category] = it.id;
      if (it.category === 'dress') { eq.shirt = null; eq.pants = null; }
      else if (it.category === 'shirt' || it.category === 'pants') eq.dress = null;
    }
    return eq;
  }

  _syncPreview() {
    if (this.prev && this.prev.worn) this.prev.worn.setEquipped(this._previewEquipped());
  }

  _loop() {
    if (!this.open) return;
    this._raf = requestAnimationFrame(() => this._loop());
    const dt = Math.min(this._clock.getDelta(), 0.1);
    if (this.prev) {
      if (this.prev.char) this.prev.char.update(dt);
      if (this.prev.worn) this.prev.worn.update();
      this.prev.group.rotation.y += dt * 0.55; // slow turntable
      this.prev.renderer.render(this.prev.scene, this.prev.camera);
    }
  }
}
