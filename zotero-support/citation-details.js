window.addEventListener('load', () => {
  const draft = window.arguments[0];
  try {
    Services.scriptloader.loadSubScript('chrome://zotero/content/customElements.js', window);
    window.ZoteroPane = Zotero.getMainWindow().ZoteroPane;
    const scroll = document.getElementById('citation-scroll');
    const info = document.createXULElement('info-box');
    scroll.appendChild(info);
    info.mode = 'edit';
    info.saveOnEdit = false;
    info.showTypeMenu = false;
    info.tabType = 'library';
    info.item = draft.item;
    info.open = true;
    info.collapsible = false;
    info.render();
    const type = document.getElementById('citation-type');
    type.textContent = Zotero.ItemTypes.getLocalizedString(draft.item.itemTypeID);
    const identifier = document.getElementById('citation-identifier');
    const lookup = document.getElementById('citation-look-up');
    const status = document.getElementById('citation-lookup-status');
    const apply = document.getElementById('citation-apply');
    const extra = draft.item.getField('extra');
    identifier.value = draft.item.getField('DOI') || /^DOI:\s*(\S+)/im.exec(extra)?.[1]
      || /^PMID:\s*(\d+)/im.exec(extra)?.[1] || draft.identifier || '';
    document.getElementById('citation-lookup').addEventListener('submit', async event => {
      event.preventDefault();
      if (lookup.disabled) return;
      lookup.disabled = apply.disabled = identifier.disabled = true;
      status.hidden = false; status.textContent = 'Looking up citation…';
      try {
        await info.blurOpenField();
        if (window.closed) return;
        const result = await draft.lookup(identifier.value);
        if (window.closed) return;
        await info.blurOpenField();
        if (window.closed) return;
        const updated = draft.applyLookup(draft.item, result, draft.documentType);
        info.item = updated.item;
        // Zotero caches Info renders by item ID. Both unsaved drafts have no
        // ID, so use the same forced refresh as Zotero's duplicate merge pane.
        await info._forceRenderAll();
        if (window.closed) return;
        draft.item = updated.item;
        draft.documentType = updated.documentType;
        draft.lookedUp = true;
        type.textContent = Zotero.ItemTypes.getLocalizedString(draft.item.itemTypeID);
        status.textContent = updated.retainedType
          ? 'Citation found. Review the updated fields. The item type is still ' + type.textContent + '.'
          : 'Citation found. Review the updated fields, then choose Use citation.';
      } catch (error) {
        if (!window.closed) status.textContent = error.message;
      } finally {
        if (!window.closed) lookup.disabled = apply.disabled = identifier.disabled = false;
      }
    });
    const resize = new ResizeObserver(() => {
      const height = Math.min(window.outerHeight + scroll.scrollHeight - scroll.clientHeight, screen.availHeight - 48);
      if (height <= window.outerHeight + 2) return;
      window.resizeTo(window.outerWidth, height);
      if (window.screenY + height > screen.availTop + screen.availHeight - 16) {
        window.moveTo(window.screenX, screen.availTop + screen.availHeight - height - 16);
      }
    });
    resize.observe(info);
    document.getElementById('citation-cancel').addEventListener('click', () => window.close());
    apply.addEventListener('click', () => {
      info.blurOpenField();
      draft.accepted = true;
      window.close();
    });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) window.close();
    });
  } catch (error) {
    draft.error = 'Couldn’t open Zotero’s citation editor. ' + error.message;
    globalThis.Zotero?.logError(error);
    window.close();
  }
}, {once: true});
