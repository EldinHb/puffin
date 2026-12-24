/* Pane layout. A tree of splits and panes; every pane holds its own tabs.
   Panes are placed absolutely, so every change of the tree is one spring from old to new place. */
const Panes = (() => {
  const GAP = 8, MIN_W = 240, MIN_H = 150;
  let root, focusId, zoomId = null, n = 0;
  const id = () => 'p' + (++n);

  const pane = (tabs, active) => ({ type: 'pane', id: id(), tabs, active: active || tabs[0] });
  const split = (dir, children, sizes) => ({ type: 'split', id: id(), dir, children, sizes: sizes || children.map(() => 1 / children.length) });

  const all = (node = root) => node.type === 'pane' ? [node] : node.children.flatMap(c => all(c));
  const byId = (pid) => all().find(p => p.id === pid);
  const ofTab = (tid) => all().find(p => p.tabs.includes(tid));
  const parentOf = (pid, node = root) => {
    if (node.type === 'pane') return null;
    for (const c of node.children) { if (c.id === pid) return node; const r = parentOf(pid, c); if (r) return r; }
    return null;
  };
  const focused = () => byId(focusId) || all()[0];

  /* Remove empty panes, unwrap single children and merge splits that run the same way. */
  function tidy() {
    const walk = (node) => {
      if (node.type === 'pane') return node.tabs.length ? node : null;
      const kids = [], sizes = [];
      node.children.forEach((c, i) => {
        const k = walk(c); if (!k) return;
        if (k.type === 'split' && k.dir === node.dir) k.children.forEach((g, j) => { kids.push(g); sizes.push(node.sizes[i] * k.sizes[j]); });
        else { kids.push(k); sizes.push(node.sizes[i]); }
      });
      if (!kids.length) return null;
      if (kids.length === 1) return kids[0];
      const sum = sizes.reduce((a, b) => a + b, 0);
      node.children = kids; node.sizes = sizes.map(s => s / sum);
      return node;
    };
    root = walk(root);
    if (zoomId && !(root && byId(zoomId))) zoomId = null;
    if (root && !byId(focusId)) focusId = all()[0].id;
  }

  function rects(W, H) {
    const panes = {}, bars = [];
    const walk = (node, r) => {
      if (node.type === 'pane') { panes[node.id] = r; return; }
      const row = node.dir === 'row', total = (row ? r.w : r.h) - GAP * (node.children.length - 1);
      let at = row ? r.x : r.y;
      node.children.forEach((c, i) => {
        const s = total * node.sizes[i];
        walk(c, row ? { x: at, y: r.y, w: s, h: r.h } : { x: r.x, y: at, w: r.w, h: s });
        at += s;
        if (i < node.children.length - 1) bars.push({ node, i, total, x: row ? at : r.x, y: row ? r.y : at, w: row ? GAP : r.w, h: row ? r.h : GAP });
        at += GAP;
      });
    };
    walk(root, { x: 0, y: 0, w: W, h: H });
    return { panes, bars };
  }

  const detach = (tid) => {
    const p = ofTab(tid); if (!p) return;
    const i = p.tabs.indexOf(tid);
    p.tabs.splice(i, 1);
    if (p.active === tid) p.active = p.tabs[Math.max(0, i - 1)];
  };

  /* edge: left | right | top | bottom. target: a pane id, or 'root' for the whole working area. */
  function splitAt(target, edge, tid) {
    detach(tid);
    const fresh = pane([tid]);
    const dir = edge === 'left' || edge === 'right' ? 'row' : 'col';
    const before = edge === 'left' || edge === 'top';
    const node = target === 'root' ? root : byId(target);
    const parent = target === 'root' ? null : parentOf(target);
    if (parent && parent.dir === dir) {
      const i = parent.children.indexOf(node), half = parent.sizes[i] / 2;
      parent.sizes[i] = half;
      parent.children.splice(before ? i : i + 1, 0, fresh);
      parent.sizes.splice(before ? i : i + 1, 0, half);
    } else {
      const big = target === 'root' && node.type === 'split' ? [1 / 3, 2 / 3] : [.5, .5];
      const s = split(dir, before ? [fresh, node] : [node, fresh], before ? big : [...big].reverse());
      if (parent) parent.children[parent.children.indexOf(node)] = s; else root = s;
    }
    zoomId = null; focusId = fresh.id; tidy();
  }

  function moveTo(pid, tid, index) {
    const to = byId(pid), from = ofTab(tid);
    if (from === to && index != null && index > to.tabs.indexOf(tid)) index--;
    detach(tid);
    to.tabs.splice(index ?? to.tabs.length, 0, tid);
    to.active = tid; focusId = to.id;
    if (zoomId && zoomId !== to.id) zoomId = null;
    tidy();
  }

  function neighbour(pid, edge, W, H) {
    const { panes } = rects(W, H), a = panes[pid];
    const mid = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    let best = null, score = Infinity;
    for (const [k, r] of Object.entries(panes)) {
      if (k === pid) continue;
      const overlapY = Math.min(a.y + a.h, r.y + r.h) - Math.max(a.y, r.y) > 0;
      const overlapX = Math.min(a.x + a.w, r.x + r.w) - Math.max(a.x, r.x) > 0;
      const gap = { left: a.x - (r.x + r.w), right: r.x - (a.x + a.w), top: a.y - (r.y + r.h), bottom: r.y - (a.y + a.h) }[edge];
      if (gap < 0 || !(edge === 'left' || edge === 'right' ? overlapY : overlapX)) continue;
      const off = edge === 'left' || edge === 'right' ? Math.abs(r.y + r.h / 2 - mid.y) : Math.abs(r.x + r.w / 2 - mid.x);
      if (gap * 10 + off < score) { score = gap * 10 + off; best = k; }
    }
    return best;
  }

  /* With other tabs beside it the tab gets its own pane; on its own it joins the next pane. */
  function push(tid, edge, W, H) {
    const p = ofTab(tid);
    if (p.tabs.length > 1) {
      const r = rects(W, H).panes[p.id];
      if (!fits(r, edge)) return 'small';
      splitAt(p.id, edge, tid); return 'split';
    }
    const to = neighbour(p.id, edge, W, H);
    if (!to) return 'none';
    moveTo(to, tid); return 'joined';
  }

  const fits = (r, edge) => edge === 'left' || edge === 'right' ? r.w >= MIN_W * 2 + GAP : r.h >= MIN_H * 2 + GAP;

  const minOf = (node, dir) => {
    if (node.type === 'pane') return dir === 'row' ? MIN_W : MIN_H;
    const m = node.children.map(c => minOf(c, dir));
    return node.dir === dir ? m.reduce((a, b) => a + b, 0) + GAP * (m.length - 1) : Math.max(...m);
  };
  function resizeBar(node, i, total, delta) {
    const pair = node.sizes[i] + node.sizes[i + 1];
    let a = node.sizes[i] * total + delta;
    const lo = Math.min(minOf(node.children[i], node.dir), pair * total / 2);
    const hi = pair * total - Math.min(minOf(node.children[i + 1], node.dir), pair * total / 2);
    a = Math.max(lo, Math.min(hi, a));
    node.sizes[i] = a / total; node.sizes[i + 1] = pair - node.sizes[i];
  }
  /* Resize the pane from the keyboard: move the nearest divider that runs across this direction. */
  function resizePane(pid, edge, W, H) {
    const dir = edge === 'left' || edge === 'right' ? 'row' : 'col';
    let child = byId(pid), par = parentOf(pid);
    while (par && par.dir !== dir) { child = par; par = parentOf(par.id); }
    if (!par) return false;
    const k = par.children.indexOf(child), i = k < par.children.length - 1 ? k : k - 1;
    const total = rects(W, H).bars.find(b => b.node === par).total;
    resizeBar(par, i, total, edge === 'left' || edge === 'top' ? -40 : 40);
    return true;
  }
  const even = (node = root) => { if (node.type === 'split') { node.sizes = node.children.map(() => 1 / node.children.length); node.children.forEach(even); } };

  return {
    GAP, pane, split, all, byId, ofTab, focused, rects, splitAt, moveTo, neighbour, push, fits, resizeBar, resizePane, even,
    set(tree) { root = tree; zoomId = null; focusId = all()[0].id; },
    focus(pid) { focusId = pid; if (zoomId) zoomId = pid; },
    close(tid) { detach(tid); tidy(); },
    zoom(pid) { zoomId = zoomId ? null : pid; if (zoomId) focusId = pid; },
    get root() { return root; }, get focusId() { return focused().id; }, get zoomId() { return zoomId; },
  };
})();
