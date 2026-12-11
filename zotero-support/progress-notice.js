/* A movable notification inside its Zotero window, with the job tracked separately. */
var NotableProgress = {
  jobs: new Set(),
  corners: ['bottom-right', 'bottom-left', 'top-left', 'top-right'],
  positionPref: 'notable.progressCorner',

  start(owner, title, message, {id = 'notable-progress', background = false} = {}) {
    const job = {owner, title, message, id, background};
    this.jobs.add(job);
    if (!background) this.show(job);
    return {
      update: (detail, papers) => {
        if (!this.jobs.has(job) || job.finished) return;
        job.message = detail;
        if (papers?.total > 0) {
          job.percent = Math.max(0, Math.min(99, Math.floor(100 * papers.checked / papers.total)));
        }
        if (this.visible === job) this.updatePanel(job);
      },
      show: () => this.show(job),
      finish: (detail, {warning = false, action} = {}) => {
        if (!this.jobs.has(job) || job.finished) return;
        Object.assign(job, {message: detail, warning, action, finished: true, percent: 100});
        if (!this.visible || this.visible === job || this.visible.finished) this.show(job);
        // Give actionable results longer, and keep them retrievable after the card fades.
        job.timer = setTimeout(() => {
          if (job.action || job.warning || job.hidden) this.removePanel(job);
          else this.close(job);
        }, warning || action ? 12000 : 6000);
      },
      close: () => this.close(job),
    };
  },

  candidate() {
    const recent = [...this.jobs].reverse();
    return recent.find(job => !job.finished && job.hidden)
      || recent.find(job => !job.finished)
      || recent.find(job => job.hidden || job.action || job.warning);
  },

  restore(owner) {
    const job = this.candidate();
    if (!job) return;
    job.hidden = false;
    this.show(job, owner, true);
    if (job.finished) {
      clearTimeout(job.timer);
      job.timer = setTimeout(() => this.close(job), 12000);
    }
    job.hideButton?.focus();
  },

  close(job) {
    clearTimeout(job.timer);
    this.removePanel(job);
    this.jobs.delete(job);
  },

  clear() {
    for (const job of this.jobs) this.close(job);
  },

  removePanel(job) {
    if (this.visible !== job) return;
    job.owner.removeEventListener('unload', job.unload);
    job.panel.remove();
    this.visible = job.panel = job.hideButton = null;
  },

  show(job, owner = job.owner, explicit = false) {
    if (!this.jobs.has(job) || job.hidden) return;
    if (this.visible === job && owner === job.owner) {
      this.updatePanel(job);
      return;
    }
    if (!explicit && job.background && this.visible && !this.visible.finished) return;
    owner = owner && !owner.closed ? owner : Zotero.getMainWindow();
    if (!owner || owner.closed) return;
    if (this.visible) this.removePanel(this.visible);
    for (const previous of this.jobs) {
      if (previous !== job && previous.finished) this.close(previous);
    }
    job.owner = owner;
    this.visible = job;
    const doc = owner.document;
    const previousFocus = doc.activeElement;
    const node = tag => doc.createElementNS('http://www.w3.org/1999/xhtml', tag);
    const button = (label, title, listener) => {
      const control = node('button');
      control.type = 'button';
      control.textContent = label;
      control.setAttribute('aria-label', title);
      control.setAttribute('title', title);
      control.style.pointerEvents = 'auto';
      control.addEventListener('click', listener);
      return control;
    };
    const panel = job.panel = node('section');
    panel.id = job.id;
    panel.setAttribute('aria-label', job.title);
    Object.assign(panel.style, {
      position: 'fixed', zIndex: '10000', boxSizing: 'border-box',
      width: 'min(320px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflow: 'auto',
      padding: '10px 12px', border: '1px solid var(--stroke-secondary, GrayText)',
      borderRadius: '6px', background: 'var(--material-background, Canvas)',
      color: 'var(--fill-primary, CanvasText)', boxShadow: '0 3px 12px #0005',
      font: 'message-box', fontSize: '13px', lineHeight: '1.4',
      overflowWrap: 'anywhere', pointerEvents: 'none',
    });
    const header = node('header');
    Object.assign(header.style, {display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '4px'});
    const title = node('strong');
    title.textContent = job.title;
    Object.assign(title.style, {flex: '1', cursor: 'grab', touchAction: 'none', pointerEvents: 'auto', userSelect: 'none'});
    const move = button('Move', 'Move progress to the next corner', () => {
      const next = (this.corners.indexOf(job.corner) + 1) % this.corners.length;
      this.place(job, this.corners[next], true);
    });
    const hide = job.hideButton = button('Hide', 'Hide progress', () => {
      job.hidden = true;
      const restoreFocus = panel.contains(doc.activeElement);
      this.removePanel(job);
      if (restoreFocus && previousFocus?.isConnected) previousFocus.focus();
    });
    header.append(title, move, hide);
    job.status = node('div');
    job.meter = node('progress');
    Object.assign(job.meter.style, {display: 'block', width: '100%', height: '6px', marginTop: '6px'});
    job.meter.setAttribute('aria-label', job.title + ' progress');
    job.meter.max = 100;
    job.actionButton = button('', '', async () => {
      const action = job.action;
      if (!action) return;
      try {
        await action.run();
        this.close(job);
      } catch (error) {
        Zotero.logError(error);
        Object.assign(job, {message: error.message, warning: true});
        this.updatePanel(job);
      }
    });
    job.actionButton.style.marginTop = '6px';
    panel.append(header, job.status, job.meter, job.actionButton);
    this.place(job, Zotero.Prefs.get(this.positionPref, true));
    this.allowDrag(job, title);
    job.unload = () => {
      this.removePanel(job);
      job.owner = null;
    };
    owner.addEventListener('unload', job.unload, {once: true});
    doc.documentElement.append(panel);
    this.updatePanel(job);
  },

  updatePanel(job) {
    if (this.visible !== job) return;
    job.status.setAttribute('role', job.warning ? 'alert' : 'status');
    if (job.status.textContent !== job.message) job.status.textContent = job.message;
    job.meter.hidden = !!job.warning;
    if (job.percent == null) job.meter.removeAttribute('value');
    else job.meter.value = job.percent;
    job.actionButton.hidden = !job.action;
    if (job.action) {
      job.actionButton.textContent = job.action.label;
      job.actionButton.setAttribute('aria-label', job.action.label);
    }
  },

  place(job, corner, remember = false) {
    job.corner = this.corners.includes(corner) ? corner : this.corners[0];
    const [vertical, horizontal] = job.corner.split('-');
    for (const side of ['top', 'bottom', 'left', 'right']) {
      job.panel.style[side] = [vertical, horizontal].includes(side) ? '16px' : '';
    }
    job.panel.style.transform = '';
    if (remember) Zotero.Prefs.set(this.positionPref, job.corner, true);
  },

  allowDrag(job, title) {
    const panel = job.panel;
    let drag;
    title.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      const rect = job.panel.getBoundingClientRect();
      drag = {rect, id: event.pointerId, x: event.clientX, y: event.clientY};
      title.setPointerCapture(event.pointerId);
    });
    title.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id || job.panel !== panel) return;
      const {rect} = drag;
      const dx = Math.max(-rect.left, Math.min(job.owner.innerWidth - rect.right, event.clientX - drag.x));
      const dy = Math.max(-rect.top, Math.min(job.owner.innerHeight - rect.bottom, event.clientY - drag.y));
      job.panel.style.transform = `translate(${dx}px, ${dy}px)`;
    });
    const end = event => {
      if (event.pointerId !== drag?.id || job.panel !== panel) return;
      const rect = job.panel.getBoundingClientRect(), owner = job.owner;
      const moved = event.type === 'pointerup' && (Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y) > 5);
      drag = null;
      if (!moved) { this.place(job, job.corner); return; }
      const vertical = rect.top + rect.height / 2 < owner.innerHeight / 2 ? 'top' : 'bottom';
      const horizontal = rect.left + rect.width / 2 < owner.innerWidth / 2 ? 'left' : 'right';
      this.place(job, `${vertical}-${horizontal}`, true);
    };
    title.addEventListener('pointerup', end);
    title.addEventListener('pointercancel', end);
    title.addEventListener('lostpointercapture', end);
  },
};
